package entrypoint

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
)

// gitOpsMu serializes git commands so concurrent UI operations (for example a
// push racing a commit) do not corrupt the repository state. A channel is used
// instead of sync.Mutex so handlers can report a stuck operation instead of
// waiting forever for the lock.
type gitOperationLock struct {
	token      chan struct{}
	stateMu    sync.Mutex
	acquiredAt time.Time
}

func newGitOperationLock() *gitOperationLock {
	token := make(chan struct{}, 1)
	token <- struct{}{}
	return &gitOperationLock{token: token}
}

var (
	gitOpsMu                       = newGitOperationLock()
	gitOpsWaitTimeout              = 10 * time.Second
	gitOpsStuckTimeout             = 5 * time.Minute
	gitCommandTimeout              = 5 * time.Minute
	errGitOperationBusy            = errors.New("git operation is still running; wait a moment and try again")
	errGitOperationStuck           = errors.New("git operation appears to be stuck; restart mybox and try again")
	errGitHTTPSDestinationMismatch = errors.New("git requested credentials for a different or non-HTTPS destination")
)

func (l *gitOperationLock) acquire(ctx context.Context, timeout time.Duration) error {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-l.token:
		l.stateMu.Lock()
		l.acquiredAt = time.Now()
		l.stateMu.Unlock()
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		l.stateMu.Lock()
		acquiredAt := l.acquiredAt
		l.stateMu.Unlock()
		if !acquiredAt.IsZero() && time.Since(acquiredAt) >= gitOpsStuckTimeout {
			return errGitOperationStuck
		}
		return errGitOperationBusy
	}
}

func (l *gitOperationLock) release() {
	l.stateMu.Lock()
	l.acquiredAt = time.Time{}
	l.stateMu.Unlock()
	l.token <- struct{}{}
}

func lockGitOperations(w http.ResponseWriter, r *http.Request) bool {
	if err := gitOpsMu.acquire(r.Context(), gitOpsWaitTimeout); err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return false
		}
		writeError(w, &httpError{status: http.StatusServiceUnavailable, err: err})
		return false
	}
	return true
}

// gitFile describes a single changed file in the detail response.
type gitFile struct {
	Path   string `json:"path"`
	Status string `json:"status"` // staged, unstaged, untracked
	Code   string `json:"code"`   // porcelain status code, e.g. M, A, D, ??,
	Diff   string `json:"diff"`
}

// gitDetail is the response of GET /api/git/status.
type gitDetail struct {
	IsRepo            bool       `json:"is_repo"`
	Branch            string     `json:"branch"`
	Remote            string     `json:"remote"`
	Upstream          string     `json:"upstream"`
	SyncStatus        string     `json:"sync_status"` // no-upstream, up-to-date, push, pull, diverged
	Ahead             int        `json:"ahead"`
	Behind            int        `json:"behind"`
	LastCommitMessage string     `json:"last_commit_message"`
	Staged            []*gitFile `json:"staged"`
	Unstaged          []*gitFile `json:"unstaged"`
	Untracked         []*gitFile `json:"untracked"`
}

// runGitRaw executes git and returns the raw combined output without any
// whitespace trimming. It is used where every byte matters, such as parsing
// `git status --porcelain` whose leading space in column 1 is significant.
//
// Git normally C-quotes non-ASCII pathnames in human-readable output. The
// output is sent to the web UI as UTF-8, so disable that presentation behavior
// for all commands handled by mybox.
func runGitRaw(dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), gitCommandTimeout)
	defer cancel()
	gitArgs := append([]string{"-c", "core.quotePath=false"}, args...)
	cmd := exec.CommandContext(ctx, "git", gitArgs...)
	cmd.Dir = dir
	// CommandContext normally kills only the top-level git process. Git
	// transports such as git-remote-https are child processes; leave them in
	// the same process group so a timeout cannot leave them holding the output
	// pipe and the global Git-operation lock forever.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = time.Second
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func runGit(dir string, args ...string) (string, error) {
	out, err := runGitRaw(dir, args...)
	return strings.TrimSpace(out), err
}

func runGitWithHTTPSCredentials(dir, username, token, remoteURL string, args ...string) (string, error) {
	parsedRemoteURL, err := url.Parse(remoteURL)
	if err != nil || !strings.EqualFold(parsedRemoteURL.Scheme, "https") || parsedRemoteURL.Host == "" {
		return "", errors.New("credentialed push requires a valid HTTPS remote URL")
	}
	helperDir, err := os.MkdirTemp("", "mybox-git-askpass-")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.RemoveAll(helperDir) }()
	helper := filepath.Join(helperDir, "askpass")
	destinationMismatchFile := filepath.Join(helperDir, "destination-mismatch")
	script := `#!/bin/sh
case "$1" in
  *https://*) ;;
  *) : > "$MYBOX_GIT_DESTINATION_MISMATCH_FILE"; exit 1 ;;
esac
authority=${1#*https://}
authority=${authority%%\'*}
authority=${authority%%/*}
authority=${authority##*@}
authority=${authority%:}
if [ "$authority" != "$MYBOX_GIT_HOST" ]; then
  : > "$MYBOX_GIT_DESTINATION_MISMATCH_FILE"
  exit 1
fi
case "$1" in *sername*) printf '%s\n' "$MYBOX_GIT_USERNAME" ;; *) printf '%s\n' "$MYBOX_GIT_TOKEN" ;; esac
`
	if err := os.WriteFile(helper, []byte(script), 0o700); err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), gitCommandTimeout)
	defer cancel()
	gitArgs := append([]string{"-c", "core.quotePath=false", "-c", "credential.helper="}, args...)
	cmd := exec.CommandContext(ctx, "git", gitArgs...)
	cmd.Dir = dir
	cmd.Env = make([]string, 0, len(os.Environ())+5)
	for _, value := range os.Environ() {
		key, _, _ := strings.Cut(value, "=")
		// Git tracing can record environment variable values or HTTP headers.
		// Do not let inherited trace settings capture credentials from askpass.
		if strings.HasPrefix(key, "GIT_TRACE") || key == "GIT_CURL_VERBOSE" {
			continue
		}
		switch key {
		case "GIT_TERMINAL_PROMPT", "GIT_ASKPASS", "MYBOX_GIT_USERNAME", "MYBOX_GIT_TOKEN", "MYBOX_GIT_HOST", "MYBOX_GIT_DESTINATION_MISMATCH_FILE":
			continue
		default:
			cmd.Env = append(cmd.Env, value)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS="+helper, "GIT_TRACE2_ENV_VARS=GIT_PREFIX", "MYBOX_GIT_USERNAME="+username, "MYBOX_GIT_TOKEN="+token, "MYBOX_GIT_HOST="+parsedRemoteURL.Host, "MYBOX_GIT_DESTINATION_MISMATCH_FILE="+destinationMismatchFile)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = time.Second
	out, err := cmd.CombinedOutput()
	if _, statErr := os.Stat(destinationMismatchFile); statErr == nil {
		return "Credentials were withheld because Git requested them for a different or non-HTTPS destination.", errGitHTTPSDestinationMismatch
	}
	return strings.TrimSpace(string(out)), err
}

func gitPushHTTPSURL(dir string) (string, bool) {
	remoteName, err := gitPushRemoteName(dir)
	if err != nil || remoteName == "" {
		return "", false
	}
	if vcs, err := runGit(dir, "config", "--get", "remote."+remoteName+".vcs"); err == nil && vcs != "" {
		return "", false
	}
	urls, err := runGit(dir, "remote", "get-url", "--push", "--all", remoteName)
	if err != nil {
		return "", false
	}
	values := strings.Split(urls, "\n")
	if len(values) != 1 {
		return "", false
	}
	parsed, err := url.Parse(values[0])
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.Host == "" || parsed.User != nil {
		return "", false
	}
	return values[0], true
}

func gitHookPath(dir, hookName string) (string, error) {
	hooksDir, err := runGit(dir, "config", "--path", "--get", "core.hooksPath")
	if err != nil {
		var exitErr *exec.ExitError
		if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
			return "", err
		}
		hooksDir, err = runGit(dir, "rev-parse", "--git-path", "hooks")
		if err != nil {
			return "", err
		}
		if !filepath.IsAbs(hooksDir) {
			hooksDir = filepath.Join(dir, hooksDir)
		}
	} else if hooksDir == "" {
		return "", errors.New("the configured Git hooks directory is empty")
	} else if !filepath.IsAbs(hooksDir) {
		baseDir, baseErr := runGit(dir, "rev-parse", "--show-toplevel")
		if baseErr != nil || baseDir == "" {
			baseDir, baseErr = runGit(dir, "rev-parse", "--absolute-git-dir")
		}
		if baseErr != nil || baseDir == "" {
			return "", errors.New("cannot resolve the configured Git hooks directory")
		}
		hooksDir = filepath.Join(baseDir, hooksDir)
	}
	return filepath.Join(hooksDir, hookName), nil
}

func gitHasExecutableHook(dir, hookName string) (bool, error) {
	hookPath, err := gitHookPath(dir, hookName)
	if err != nil {
		return false, err
	}
	info, err := os.Stat(hookPath)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0, nil
}

func isHTTPSAuthFailure(dir, output string) bool {
	if _, ok := gitPushHTTPSURL(dir); !ok {
		return false
	}
	lower := strings.ToLower(output)
	for _, marker := range []string{"authentication failed", "could not read username", "terminal prompts disabled", "http basic: access denied", "invalid username or password", "access denied"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

func gitPushRemoteName(dir string) (string, error) {
	branch, err := runGit(dir, "branch", "--show-current")
	if err != nil || branch == "" {
		return "", err
	}
	for _, key := range []string{"branch." + branch + ".pushRemote", "remote.pushDefault", "branch." + branch + ".remote"} {
		if value, err := runGit(dir, "config", "--get", key); err == nil && value != "" {
			return value, nil
		}
	}
	return "origin", nil
}

// registerGitRoutes mounts the git API handlers on an echo router. The base
// path is empty when the server runs at the root; it carries the base path
// (for example /mybox) when running behind a reverse proxy.
func (s *Server) registerGitRoutes(e *echo.Echo, basePath string) {
	wrap := func(method, path string, h http.HandlerFunc) {
		e.Add(method, basePath+path, echo.WrapHandler(h))
	}
	wrap(http.MethodGet, "/api/git/status", s.GetGitStatus)
	s.registerWorktreeRoutes(e, basePath)
	wrap(http.MethodGet, "/api/git/file-diff", s.GetGitFileDiff)
	wrap(http.MethodGet, "/api/git/log", s.GetGitLog)
	wrap(http.MethodGet, "/api/git/diff", s.GetGitCommitDiff)
	wrap(http.MethodGet, "/api/git/main-diff", s.GetGitMainDiff)
	wrap(http.MethodGet, "/api/git/branches", s.GetGitBranches)
	wrap(http.MethodPost, "/api/git/checkout", s.PostGitCheckout)
	wrap(http.MethodPost, "/api/git/delete-branch", s.PostGitDeleteBranch)
	wrap(http.MethodPost, "/api/git/commit", s.PostGitCommit)
	wrap(http.MethodPost, "/api/git/fetch", s.PostGitFetch)
	wrap(http.MethodPost, "/api/git/pull", s.PostGitPull)
	wrap(http.MethodPost, "/api/git/push", s.PostGitPush)
	wrap(http.MethodPost, "/api/git/init", s.PostGitInit)
	wrap(http.MethodPost, "/api/git/stage", s.PostGitStage)
	wrap(http.MethodPost, "/api/git/unstage", s.PostGitUnstage)
	wrap(http.MethodPost, "/api/git/discard", s.PostGitDiscard)
}

// isInsideWorkTree reports whether dir lies inside a git work tree. This is
// true both for a repository root and for any subdirectory of a repository,
// so scoped views fall back to the enclosing repository.
func isInsideWorkTree(dir string) bool {
	out, err := runGit(dir, "rev-parse", "--is-inside-work-tree")
	return err == nil && strings.TrimSpace(out) == "true"
}

// repoRoot resolves the absolute root of the git repository containing dir.
// It returns "" when dir is not inside a work tree.
func repoRoot(dir string) string {
	out, err := runGit(dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// gitScopeDir resolves a ?path= scope (a directory relative to the project
// root) into the absolute working directory used for git commands. An empty
// scope uses the project root itself.
func gitScopeDir(app *App, scope string) (string, error) {
	if scope == "" {
		return app.Project.Path, nil
	}
	if err := validateGitPath(scope); err != nil {
		return "", err
	}
	dir := filepath.Join(app.Project.Path, filepath.FromSlash(scope))
	if rel, err := filepath.Rel(app.Project.Path, dir); err != nil ||
		rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("%w: %q", domain.ErrInvalidPath, scope)
	}
	return dir, nil
}

// gitScope returns the working directory implied by the request's optional
// ?path= query parameter.
func (s *Server) gitScope(r *http.Request, app *App) (string, error) {
	return gitScopeDir(app, r.URL.Query().Get("path"))
}

func gitRepoDetail(dir string, includeDiff bool) gitDetail {
	d := gitDetail{}
	if !isInsideWorkTree(dir) {
		return d
	}
	// git status reports paths relative to the repository root regardless of
	// the working directory, so filter the output down to the scope directory
	// (the working directory) when it is not the repository root itself.
	root := repoRoot(dir)
	scopePrefix := ""
	if root != "" && root != dir {
		if rel, err := filepath.Rel(root, dir); err == nil && rel != "." {
			scopePrefix = filepath.ToSlash(rel)
		}
	}
	d.IsRepo = true
	d.Branch, _ = runGit(dir, "branch", "--show-current")
	if d.Branch == "" {
		d.Branch, _ = runGit(dir, "rev-parse", "--abbrev-ref", "HEAD")
	}
	d.LastCommitMessage, _ = runGit(dir, "log", "-1", "--format=%s")
	if remotes, err := runGit(dir, "remote"); err == nil && remotes != "" {
		d.Remote = strings.SplitN(remotes, "\n", 2)[0]
	}
	if upstream, err := runGit(dir, "rev-parse", "--abbrev-ref", "@{upstream}"); err == nil && upstream != "" {
		d.Upstream = upstream
		if counts, err2 := runGit(dir, "rev-list", "--left-right", "--count", upstream+"...HEAD"); err2 == nil {
			parts := strings.Fields(counts)
			if len(parts) == 2 {
				d.Behind, _ = strconv.Atoi(parts[0])
				d.Ahead, _ = strconv.Atoi(parts[1])
			}
		}
	}
	switch {
	case d.Upstream == "":
		d.SyncStatus = "no-upstream"
	case d.Ahead > 0 && d.Behind > 0:
		d.SyncStatus = "diverged"
	case d.Ahead > 0:
		d.SyncStatus = "push"
	case d.Behind > 0:
		d.SyncStatus = "pull"
	default:
		d.SyncStatus = "up-to-date"
	}
	// -z keeps pathnames unquoted and makes the status records unambiguous even
	// when a pathname contains whitespace, quotes, or a newline. For renames
	// and copies, Git emits the destination followed by the source pathname.
	porcelain, _ := runGitRaw(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	d.Staged = []*gitFile{}
	d.Unstaged = []*gitFile{}
	d.Untracked = []*gitFile{}
	statusRecords := strings.Split(porcelain, "\x00")
	for i := 0; i < len(statusRecords); i++ {
		record := statusRecords[i]
		// A porcelain v1 -z record consists of the two status bytes, a
		// separator space, and the pathname.
		if len(record) < 4 || record[2] != ' ' {
			continue
		}
		x, y := record[0], record[1]
		path := record[3:]
		// With -z, rename/copy records contain a second NUL-terminated
		// pathname for the source. The first pathname is the destination,
		// which is what the diff command and file manager care about.
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			if i+1 < len(statusRecords) {
				i++
			}
		}
		// The porcelain output covers the whole repository, so restrict it to
		// the scope directory reported by the working directory.
		if scopePrefix != "" && path != scopePrefix && !strings.HasPrefix(path, scopePrefix+"/") {
			continue
		}
		// Directories are reported as a single untracked entry when they are
		// nested repositories; skip them so the UI cannot stage or discard a
		// complete nested repo as if it were a file.
		if strings.HasSuffix(path, "/") {
			continue
		}
		// Rebase the repository-root-relative path onto the working directory.
		if root != "" {
			if rel, err := filepath.Rel(dir, filepath.Join(root, filepath.FromSlash(path))); err == nil {
				path = rel
			}
		}
		switch {
		case x == '?' && y == '?':
			file := &gitFile{Path: path, Status: "untracked", Code: "??"}
			if includeDiff {
				file.Diff = untrackedDiff(dir, path)
			}
			d.Untracked = append(d.Untracked, file)
		default:
			if x != ' ' && x != '?' {
				file := &gitFile{Path: path, Status: "staged", Code: string(x)}
				if includeDiff {
					file.Diff = gitFileDiff(dir, path, true)
				}
				d.Staged = append(d.Staged, file)
			}
			if y != ' ' && y != '?' {
				file := &gitFile{Path: path, Status: "unstaged", Code: string(y)}
				if includeDiff {
					file.Diff = gitFileDiff(dir, path, false)
				}
				d.Unstaged = append(d.Unstaged, file)
			}
		}
	}
	return d
}

func gitFileDiff(dir, path string, cached bool) string {
	args := []string{"diff"}
	if cached {
		args = append(args, "--cached")
	}
	args = append(args, "--", path)
	out, err := runGitRaw(dir, args...)
	if err != nil {
		return ""
	}
	return strings.TrimRight(out, "\r\n")
}

// untrackedDiff produces a unified diff for a new file by diffing it against
// /dev/null. Git exits with status 1 when files differ, which is expected. The
// path is passed relative to the repo root so the diff header shows the
// repository-relative name.
func untrackedDiff(dir, path string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-c", "core.quotePath=false", "diff", "--no-index", "/dev/null", path)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		var exitErr *exec.ExitError
		if !errors.As(err, &exitErr) {
			return ""
		}
	}
	return strings.TrimRight(string(out), "\n")
}

// gitLogEntry describes a single commit in the log response.
type gitLogEntry struct {
	Hash      string `json:"hash"`
	ShortHash string `json:"short_hash"`
	Author    string `json:"author"`
	Date      string `json:"date"`
	Subject   string `json:"subject"`
}

// gitLogResult is the response of GET /api/git/log.
type gitLogResult struct {
	Commits []*gitLogEntry `json:"commits"`
}

// gitCommitDiffResult is the response of GET /api/git/diff.
type gitCommitDiffResult struct {
	Diff string `json:"diff"`
}

type gitFileDiffResult struct {
	Diff string `json:"diff"`
}

// gitBranchInfo describes a single local branch.
type gitBranchInfo struct {
	Name     string `json:"name"`
	Current  bool   `json:"current"`
	Upstream string `json:"upstream,omitempty"`
}

// gitBranchesResult is the response of GET /api/git/branches.
type gitBranchesResult struct {
	Branches []*gitBranchInfo `json:"branches"`
}

// validateBranchName rejects ref-like names that could confuse git or be used
// to smuggle options. This mirrors git's own ref name rules.
func validateBranchName(name string) error {
	if name == "" {
		return errors.New("branch name is required")
	}
	if strings.HasPrefix(name, "-") {
		return errors.New("branch name must not start with '-'")
	}
	if strings.Contains(name, "..") || strings.HasPrefix(name, "/") || strings.HasSuffix(name, ".") {
		return fmt.Errorf("invalid branch name: %q", name)
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return errors.New("branch name contains invalid characters")
		}
	}
	return nil
}

// gitResult is the response body of mutating git operations.
type gitResult struct {
	Ok                            bool   `json:"ok"`
	Output                        string `json:"output,omitempty"`
	AuthRequired                  bool   `json:"auth_required,omitempty"`
	CredentialDestinationMismatch bool   `json:"credential_destination_mismatch,omitempty"`
}

type gitPushRequest struct {
	Username string `json:"username"`
	Token    string `json:"token"`
}

func writeGitResult(w http.ResponseWriter, status int, result gitResult) {
	writeJSONResponse(w, status, result)
}

func (s *Server) GetGitStatus(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	includeDiff := r.URL.Query().Get("include_diff") != "false"
	detail := gitRepoDetail(dir, includeDiff)
	writeJSONResponse(w, http.StatusOK, detail)
}

func (s *Server) GetGitFileDiff(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	path := r.URL.Query().Get("file")
	if err := validateGitPath(path); err != nil {
		writeError(w, err)
		return
	}
	status := r.URL.Query().Get("status")
	if status != "staged" && status != "unstaged" && status != "untracked" {
		writeError(w, fmt.Errorf("%w: invalid git file status", domain.ErrInvalidArgument))
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if !isInsideWorkTree(dir) {
		writeJSONResponse(w, http.StatusOK, gitFileDiffResult{})
		return
	}
	var diff string
	if status == "untracked" {
		diff = untrackedDiff(dir, path)
	} else {
		diff = gitFileDiff(dir, path, status == "staged")
	}
	writeJSONResponse(w, http.StatusOK, gitFileDiffResult{Diff: diff})
}

// gitLogEntry represents a single commit line in the log format.
// Format: hash\nshort_hash\nauthor\ndate\nsubject (separated by Record Separator 0x1E)

func gitLogParseEntries(dir string, offset, count int) ([]*gitLogEntry, error) {
	args := []string{
		"log",
		"--format=%H%n%h%n%an%n%ai%n%s%x1e",
		"--skip=" + strconv.Itoa(offset),
		"-n", strconv.Itoa(count),
	}
	out, err := runGitRaw(dir, args...)
	if err != nil {
		// git log exits non-zero when there are no commits yet; treat as
		// an empty log rather than an error.
		if strings.Contains(out, "does not have any commits") || strings.TrimSpace(out) == "" {
			return []*gitLogEntry{}, nil
		}
		return nil, fmt.Errorf("git log failed: %s", strings.TrimSpace(out))
	}
	entries := []*gitLogEntry{}
	for _, block := range strings.Split(out, "\x1e") {
		block = strings.TrimSpace(block)
		if block == "" {
			continue
		}
		lines := strings.SplitN(block, "\n", 5)
		if len(lines) < 5 {
			continue
		}
		entries = append(entries, &gitLogEntry{
			Hash:      lines[0],
			ShortHash: lines[1],
			Author:    lines[2],
			Date:      lines[3],
			Subject:   lines[4],
		})
	}
	return entries, nil
}

func (s *Server) GetGitLog(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	offset := 0
	if v := r.URL.Query().Get("offset"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			offset = n
		}
	}
	count := 30
	if v := r.URL.Query().Get("count"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 200 {
			count = n
		}
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if !isInsideWorkTree(dir) {
		writeJSONResponse(w, http.StatusOK, gitLogResult{Commits: []*gitLogEntry{}})
		return
	}
	commits, logErr := gitLogParseEntries(dir, offset, count)
	if logErr != nil {
		writeError(w, logErr)
		return
	}
	writeJSONResponse(w, http.StatusOK, gitLogResult{Commits: commits})
}

func (s *Server) GetGitCommitDiff(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	commitRef := r.URL.Query().Get("ref")
	if commitRef == "" {
		writeError(w, &httpError{status: http.StatusBadRequest, err: errors.New("ref parameter is required")})
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()

	// Check if this is the root commit (no parent).
	isRoot := false
	if _, err := runGit(dir, "rev-parse", "--verify", commitRef+"^"); err != nil {
		isRoot = true
	}

	// Without a scope the diff covers the whole repo. When scoped to a
	// directory, git is run from that directory and `-- .` restricts the
	// change display to the directory (and any repository nested inside).
	scoped := r.URL.Query().Get("path") != "" && dir != app.Project.Path
	var out string
	if isRoot {
		args := []string{"show", commitRef}
		if scoped {
			args = append(args, "--", ".")
		}
		out, err = runGit(dir, args...)
	} else {
		args := []string{"diff", commitRef + "^.." + commitRef}
		if scoped {
			args = append(args, "--", ".")
		}
		out, err = runGit(dir, args...)
	}
	if err != nil {
		writeError(w, fmt.Errorf("failed to get diff for %s: %w", commitRef, err))
		return
	}
	writeJSONResponse(w, http.StatusOK, gitCommitDiffResult{Diff: out})
}

// GetGitMainDiff returns committed changes on the current branch since it
// diverged from the selected ref or origin's default branch.
func (s *Server) GetGitMainDiff(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()

	baseRef := strings.TrimSpace(r.URL.Query().Get("base"))
	if baseRef == "" {
		baseRef, err = runGit(dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
		if err != nil || strings.TrimSpace(baseRef) == "" {
			writeError(w, errors.New("origin default branch is unavailable; set origin/HEAD or specify a branch"))
			return
		}
		baseRef = strings.TrimSpace(baseRef)
	} else {
		if _, err := runGit(dir, "check-ref-format", "--branch", baseRef); err != nil {
			writeError(w, fmt.Errorf("invalid comparison branch: %w", err))
			return
		}
	}
	if _, err := runGit(dir, "rev-parse", "--verify", "--end-of-options", baseRef+"^{commit}"); err != nil {
		writeError(w, fmt.Errorf("comparison branch %q is unavailable: %w", baseRef, err))
		return
	}
	mergeBase, err := runGit(dir, "merge-base", baseRef, "HEAD")
	if err != nil {
		writeError(w, fmt.Errorf("failed to find merge base with %s: %w", baseRef, err))
		return
	}
	args := []string{"diff", strings.TrimSpace(mergeBase) + "..HEAD"}
	if r.URL.Query().Get("path") != "" && dir != app.Project.Path {
		args = append(args, "--", ".")
	}
	out, err := runGit(dir, args...)
	if err != nil {
		writeError(w, fmt.Errorf("failed to get diff against %s: %w", baseRef, err))
		return
	}
	writeJSONResponse(w, http.StatusOK, gitCommitDiffResult{Diff: out})
}

type gitCommitRequest struct {
	Message string `json:"message"`
	// StagedOnly commits only what is already staged; otherwise all changes
	// are added before committing.
	StagedOnly bool `json:"staged_only"`
	// Amend rewrites the most recent commit instead of creating a new one.
	// An empty message then keeps the previous commit message.
	Amend bool `json:"amend"`
}

func (s *Server) GetGitBranches(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if !isInsideWorkTree(dir) {
		writeJSONResponse(w, http.StatusOK, gitBranchesResult{Branches: []*gitBranchInfo{}})
		return
	}

	// Obtain the current branch (empty when HEAD is detached).
	current, _ := runGit(dir, "symbolic-ref", "--short", "-q", "HEAD")

	// List local branches with upstream info.
	out, err := runGitRaw(dir,
		"for-each-ref",
		"--format=%(refname:short)%00%(upstream:short)",
		"refs/heads",
	)
	if err != nil && strings.TrimSpace(out) == "" {
		writeJSONResponse(w, http.StatusOK, gitBranchesResult{Branches: []*gitBranchInfo{}})
		return
	}

	branches := []*gitBranchInfo{}
	for _, line := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\x00", 2)
		name := strings.TrimSpace(parts[0])
		upstream := ""
		if len(parts) > 1 {
			upstream = strings.TrimSpace(parts[1])
		}
		branches = append(branches, &gitBranchInfo{
			Name:     name,
			Current:  name == current,
			Upstream: upstream,
		})
	}
	writeJSONResponse(w, http.StatusOK, gitBranchesResult{Branches: branches})
}

type gitCheckoutRequest struct {
	Branch     string `json:"branch"`
	Create     bool   `json:"create"`
	StartPoint string `json:"start_point,omitempty"`
}

func (s *Server) PostGitCheckout(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	var req gitCheckoutRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := validateBranchName(req.Branch); err != nil {
		writeError(w, &httpError{status: http.StatusBadRequest, err: err})
		return
	}
	if req.StartPoint != "" && req.StartPoint[0] == '-' {
		writeError(w, &httpError{status: http.StatusBadRequest, err: errors.New("start_point must not start with '-'")})
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	var args []string
	if req.Create {
		args = []string{"checkout", "-b", req.Branch}
		if req.StartPoint != "" {
			args = append(args, req.StartPoint)
		}
	} else {
		args = []string{"checkout", req.Branch}
	}
	out, err := runGit(dir, args...)
	if err != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

type gitDeleteBranchRequest struct {
	Branch string `json:"branch"`
}

func (s *Server) PostGitDeleteBranch(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	var req gitDeleteBranchRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if err := validateBranchName(req.Branch); err != nil {
		writeError(w, &httpError{status: http.StatusBadRequest, err: err})
		return
	}

	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	current, _ := runGit(dir, "symbolic-ref", "--short", "-q", "HEAD")
	if strings.TrimSpace(current) == req.Branch {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: "cannot delete the current branch"})
		return
	}
	out, err := runGit(dir, "branch", "-d", "--", req.Branch)
	if err != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

func (s *Server) PostGitCommit(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	var req gitCommitRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Message) == "" && !req.Amend {
		writeError(w, &httpError{status: http.StatusBadRequest, err: errors.New("commit message is required")})
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if !req.StagedOnly {
		// `git add -A` from a subdirectory stages changes across the whole
		// repository, so a scoped commit limits staging to the scope dir with
		// `-- .` to only ever commit changes visible in the view.
		addArgs := []string{"add", "-A"}
		if dir != app.Project.Path {
			addArgs = append(addArgs, "--", ".")
		}
		if out, err := runGit(dir, addArgs...); err != nil {
			writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
			return
		}
	}
	args := []string{"commit"}
	if req.Amend {
		args = append(args, "--amend")
		if strings.TrimSpace(req.Message) == "" {
			args = append(args, "--no-edit")
		} else {
			args = append(args, "-m", req.Message)
		}
	} else {
		args = append(args, "-m", req.Message)
	}
	name, _ := runGit(dir, "config", "user.name")
	email, _ := runGit(dir, "config", "user.email")
	if name == "" || email == "" {
		// Fresh setups often have no git identity configured. Inject a local
		// placeholder instead of surfacing "Please tell me who you are" so the
		// first commit succeeds out of the box.
		args = append([]string{"-c", "user.name=mybox", "-c", "user.email=mybox@local"}, args...)
	}
	out, err := runGit(dir, args...)
	if err != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

func (s *Server) PostGitFetch(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	out, err := runGit(dir, "fetch", "--all", "--prune")
	if err != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

func (s *Server) PostGitPull(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	out, err := runGit(dir, "pull")
	if err != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

func (s *Server) PostGitPush(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	var req gitPushRequest
	if r.Body != nil && r.Body != http.NoBody {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil {
			writeError(w, fmt.Errorf("invalid push request: %w", err))
			return
		}
		if strings.TrimSpace(string(body)) != "" {
			if err := json.Unmarshal(body, &req); err != nil {
				writeError(w, fmt.Errorf("invalid push request: %w", err))
				return
			}
		}
	}
	var out string
	if req.Username != "" && req.Token != "" {
		pushURL, ok := gitPushHTTPSURL(dir)
		if !ok {
			writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: "Credentialed push requires exactly one HTTPS push URL and no custom remote helper."})
			return
		}
		for _, hookName := range []string{"pre-push", "reference-transaction"} {
			hasHook, hookErr := gitHasExecutableHook(dir, hookName)
			if hookErr != nil {
				writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: "Cannot safely check the repository's " + hookName + " hook: " + hookErr.Error()})
				return
			}
			if hasHook {
				writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: "Credentialed push is unavailable because this repository has an executable " + hookName + " hook. Use Git authentication from the command line for this repository."})
				return
			}
		}
		out, err = runGitWithHTTPSCredentials(dir, req.Username, req.Token, pushURL, "push")
	} else {
		out, err = runGit(dir, "push")
	}
	if err != nil {
		destinationMismatch := errors.Is(err, errGitHTTPSDestinationMismatch)
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out, AuthRequired: !destinationMismatch && isHTTPSAuthFailure(dir, out), CredentialDestinationMismatch: destinationMismatch})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

func (s *Server) PostGitInit(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if _, err := runGit(dir, "rev-parse", "--is-inside-work-tree"); err == nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: "already a git repository"})
		return
	}
	out, err := runGit(dir, "init")
	if err != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: out})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: out})
}

type gitPathsRequest struct {
	Paths []string `json:"paths"`
}

func (s *Server) PostGitStage(w http.ResponseWriter, r *http.Request) {
	s.gitPathsOp(w, r, "stage")
}

func (s *Server) PostGitUnstage(w http.ResponseWriter, r *http.Request) {
	s.gitPathsOp(w, r, "unstage")
}

func (s *Server) PostGitDiscard(w http.ResponseWriter, r *http.Request) {
	s.gitPathsOp(w, r, "discard")
}

func (s *Server) gitPathsOp(w http.ResponseWriter, r *http.Request, op string) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	dir, err := s.gitScope(r, app)
	if err != nil {
		writeError(w, err)
		return
	}
	var req gitPathsRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if len(req.Paths) == 0 {
		writeError(w, &httpError{status: http.StatusBadRequest, err: errors.New("no paths specified")})
		return
	}
	for _, p := range req.Paths {
		if err := validateGitPath(p); err != nil {
			writeError(w, err)
			return
		}
	}
	if !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	var (
		opOut string
		opErr error
	)
	switch op {
	case "stage":
		opOut, opErr = runGit(dir, append([]string{"--literal-pathspecs", "add", "--"}, req.Paths...)...)
	case "unstage":
		// reset -q works for both newly added files and staged
		// modifications, including on a repository without commits yet
		// (where restore --staged fails with "could not resolve HEAD").
		opOut, opErr = runGit(dir, append([]string{"--literal-pathspecs", "reset", "-q", "--"}, req.Paths...)...)
	case "discard":
		opOut, opErr = discardPaths(dir, req.Paths)
	}
	if opErr != nil {
		writeGitResult(w, http.StatusOK, gitResult{Ok: false, Output: opOut})
		return
	}
	writeGitResult(w, http.StatusOK, gitResult{Ok: true, Output: opOut})
}

// validateGitPath rejects paths that could escape the project tree or smuggle
// pathspec magic (e.g. :(exclude)…), matching the validation applied to every
// other file-oriented endpoint. Git runs with --literal-pathspecs as a second
// line of defense so the paths are always treated as literal file paths.
func validateGitPath(p string) error {
	if p == "" || p == "." || p == ".." ||
		strings.HasPrefix(p, "/") || strings.HasPrefix(p, ":") ||
		strings.Contains(p, "..") ||
		strings.ContainsAny(p, `\`) {
		return fmt.Errorf("%w: %q", domain.ErrInvalidPath, p)
	}
	return nil
}

// untrackedPath reports whether path is untracked (status ??).
func untrackedPath(dir, path string) bool {
	out, _ := runGitRaw(dir, "--literal-pathspecs", "status", "--porcelain", "--", path)
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "??") {
			return true
		}
	}
	return false
}

// discardPaths reverts modifications of tracked files and deletes untracked
// ones. Untracked files are not covered by git restore, so they are removed
// from the working tree directly.
func discardPaths(dir string, paths []string) (string, error) {
	tracked := make([]string, 0, len(paths))
	for _, p := range paths {
		if untrackedPath(dir, p) {
			if err := os.RemoveAll(filepath.Join(dir, p)); err != nil {
				return "", err
			}
			continue
		}
		tracked = append(tracked, p)
	}
	if len(tracked) == 0 {
		return "", nil
	}
	return runGit(dir, append([]string{"--literal-pathspecs", "restore", "--"}, tracked...)...)
}
