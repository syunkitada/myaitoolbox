package entrypoint

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/labstack/echo/v4"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
)

type gitWorktree struct {
	Path        string `json:"path"`
	Head        string `json:"head"`
	Branch      string `json:"branch"`
	Detached    bool   `json:"detached"`
	Bare        bool   `json:"bare"`
	Current     bool   `json:"current"`
	Main        bool   `json:"main"`
	Exists      bool   `json:"exists"`
	Dirty       bool   `json:"dirty"`
	Locked      bool   `json:"locked"`
	Prunable    bool   `json:"prunable"`
	ProjectName string `json:"project_name"`
}

type createGitWorktreeRequest struct {
	Path       string `json:"path"`
	Branch     string `json:"branch"`
	StartPoint string `json:"start_point,omitempty"`
}

type deleteGitWorktreeRequest struct {
	Path  string `json:"path"`
	Force bool   `json:"force,omitempty"`
}

func (s *Server) registerWorktreeRoutes(e *echo.Echo, basePath string) {
	e.Add(http.MethodGet, basePath+"/api/git/worktrees", echo.WrapHandler(http.HandlerFunc(s.ListGitWorktrees)))
	e.Add(http.MethodPost, basePath+"/api/git/worktrees", echo.WrapHandler(http.HandlerFunc(s.CreateGitWorktree)))
	e.Add(http.MethodDelete, basePath+"/api/git/worktrees", echo.WrapHandler(http.HandlerFunc(s.DeleteGitWorktree)))
}

func (s *Server) ListGitWorktrees(w http.ResponseWriter, r *http.Request) {
	if !requireLoopbackWorktreeRequest(w, r, false) || !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()

	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	root := repoRoot(app.Project.Path)
	if root == "" {
		writeError(w, &httpError{status: http.StatusBadRequest, err: fmt.Errorf("project is not inside a Git worktree")})
		return
	}
	items, err := s.gitWorktrees(r.Context(), root, root)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSONResponse(w, http.StatusOK, items)
}

func (s *Server) CreateGitWorktree(w http.ResponseWriter, r *http.Request) {
	if !requireLoopbackWorktreeRequest(w, r, true) || !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if !requireJSONWorktreeRequest(w, r) {
		return
	}

	var req createGitWorktreeRequest
	if !decodeBody(w, r, &req) {
		return
	}
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	root := repoRoot(app.Project.Path)
	if root == "" {
		writeError(w, &httpError{status: http.StatusBadRequest, err: fmt.Errorf("project is not inside a Git worktree")})
		return
	}

	branch := strings.TrimSpace(req.Branch)
	if branch == "" || strings.HasPrefix(branch, "-") {
		writeError(w, fmt.Errorf("%w: branch is required", domain.ErrInvalidArgument))
		return
	}
	if _, err := runGit(root, "check-ref-format", "refs/heads/"+branch); err != nil {
		writeError(w, fmt.Errorf("%w: invalid branch name %q", domain.ErrInvalidArgument, branch))
		return
	}

	worktreePath, err := prepareGitWorktreePath(req.Path, root)
	if err != nil {
		writeError(w, err)
		return
	}
	startPoint := strings.TrimSpace(req.StartPoint)
	if startPoint == "" {
		startPoint = "HEAD"
	}
	if strings.HasPrefix(startPoint, "-") {
		writeError(w, fmt.Errorf("%w: invalid start point", domain.ErrInvalidArgument))
		return
	}
	startCommit, err := runGit(root, "rev-parse", "--verify", "--end-of-options", startPoint+"^{commit}")
	if err != nil {
		writeError(w, fmt.Errorf("%w: start point %q does not resolve to a commit", domain.ErrInvalidArgument, startPoint))
		return
	}
	if _, err := runGit(root, "worktree", "add", "-b", branch, worktreePath, startCommit); err != nil {
		writeError(w, &httpError{status: http.StatusConflict, err: fmt.Errorf("git worktree add failed: %w", err)})
		return
	}

	createdPath := repoRoot(worktreePath)
	if createdPath == "" {
		writeError(w, &httpError{status: http.StatusInternalServerError, err: fmt.Errorf("created worktree could not be resolved")})
		return
	}
	project, err := s.projects.Add(r.Context(), createdPath)
	if err != nil {
		_, rollbackErr := runGit(root, "worktree", "remove", "--force", createdPath)
		if rollbackErr != nil {
			writeError(w, &httpError{status: http.StatusInternalServerError, err: fmt.Errorf("project registration failed: %w; worktree rollback failed: %v", err, rollbackErr)})
			return
		}
		writeError(w, err)
		return
	}

	items, err := s.gitWorktrees(r.Context(), root, root)
	if err != nil {
		writeError(w, err)
		return
	}
	for i := range items {
		if sameWorktreePath(items[i].Path, createdPath) {
			items[i].ProjectName = project.Name
			writeJSONResponse(w, http.StatusCreated, items[i])
			return
		}
	}
	writeError(w, &httpError{status: http.StatusInternalServerError, err: fmt.Errorf("created worktree is missing from Git worktree list")})
}

func (s *Server) DeleteGitWorktree(w http.ResponseWriter, r *http.Request) {
	if !requireLoopbackWorktreeRequest(w, r, true) || !lockGitOperations(w, r) {
		return
	}
	defer gitOpsMu.release()
	if !requireJSONWorktreeRequest(w, r) {
		return
	}

	var req deleteGitWorktreeRequest
	if !decodeBody(w, r, &req) {
		return
	}
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	root := repoRoot(app.Project.Path)
	if root == "" {
		writeError(w, &httpError{status: http.StatusBadRequest, err: fmt.Errorf("project is not inside a Git worktree")})
		return
	}
	target, err := normalizeExistingWorktreePath(req.Path)
	if err != nil {
		writeError(w, err)
		return
	}
	items, err := s.gitWorktrees(r.Context(), root, root)
	if err != nil {
		writeError(w, err)
		return
	}
	var targetItem *gitWorktree
	for i := range items {
		if sameWorktreePath(items[i].Path, target) {
			targetItem = &items[i]
			break
		}
	}
	if targetItem == nil {
		writeError(w, domain.ErrNotFound)
		return
	}
	if targetItem.Bare || targetItem.Main || targetItem.Current {
		writeError(w, fmt.Errorf("%w: the main or currently selected worktree cannot be removed", domain.ErrInvalidArgument))
		return
	}
	if targetItem.Dirty && !req.Force {
		writeError(w, &httpError{status: http.StatusConflict, err: fmt.Errorf("worktree has uncommitted changes; set force only after confirming you want to discard them")})
		return
	}

	removedPaths := []string{targetItem.Path}
	if targetItem.Prunable {
		if targetItem.Exists {
			writeError(w, &httpError{status: http.StatusConflict, err: fmt.Errorf("worktree metadata is stale but its directory still exists; mybox will not prune or delete that directory")})
			return
		}
		removedPaths = removedPaths[:0]
		for _, item := range items {
			if item.Prunable {
				if item.Exists {
					writeError(w, &httpError{status: http.StatusConflict, err: fmt.Errorf("another stale worktree still has a directory; mybox will not prune metadata while its files remain")})
					return
				}
				removedPaths = append(removedPaths, item.Path)
			}
		}
		if _, err := runGit(root, "worktree", "prune", "--expire", "now"); err != nil {
			writeError(w, &httpError{status: http.StatusConflict, err: fmt.Errorf("git worktree prune failed: %w", err)})
			return
		}
	} else {
		args := []string{"worktree", "remove"}
		if req.Force {
			args = append(args, "--force")
		}
		args = append(args, targetItem.Path)
		if _, err := runGit(root, args...); err != nil {
			writeError(w, &httpError{status: http.StatusConflict, err: fmt.Errorf("git worktree remove failed: %w", err)})
			return
		}
	}

	projects, err := s.projects.List(r.Context())
	if err != nil {
		writeError(w, &httpError{status: http.StatusInternalServerError, err: fmt.Errorf("worktree removed but project configuration could not be read: %w", err)})
		return
	}
	for _, project := range projects {
		removeProject := false
		for _, removedPath := range removedPaths {
			if sameWorktreePath(project.Path, removedPath) {
				removeProject = true
				break
			}
		}
		if removeProject {
			if err := s.projects.Remove(r.Context(), project.Name); err != nil {
				writeError(w, &httpError{status: http.StatusInternalServerError, err: fmt.Errorf("worktree removed but project %q could not be unregistered: %w", project.Name, err)})
				return
			}
			s.mu.Lock()
			delete(s.apps, project.Name)
			s.mu.Unlock()
		}
	}
	s.refreshDefaultProject(r.Context())
	w.WriteHeader(http.StatusNoContent)
}

func requireLoopbackWorktreeRequest(w http.ResponseWriter, r *http.Request, checkOrigin bool) bool {
	if !isLoopbackRemoteAddr(r.RemoteAddr) {
		writeError(w, &httpError{status: http.StatusForbidden, err: fmt.Errorf("git worktree management requires a loopback request")})
		return false
	}
	if !checkOrigin {
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	parsed, err := url.Parse(origin)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host != r.Host || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		writeError(w, &httpError{status: http.StatusForbidden, err: fmt.Errorf("cross-origin Git worktree management request rejected")})
		return false
	}
	return true
}

func requireJSONWorktreeRequest(w http.ResponseWriter, r *http.Request) bool {
	contentType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || contentType != "application/json" {
		writeError(w, &httpError{status: http.StatusUnsupportedMediaType, err: fmt.Errorf("git worktree requests require application/json")})
		return false
	}
	return true
}

func prepareGitWorktreePath(path, repo string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" || !filepath.IsAbs(path) {
		return "", fmt.Errorf("%w: worktree path must be absolute", domain.ErrInvalidPath)
	}
	path = filepath.Clean(path)
	if sameWorktreePath(path, repo) {
		return "", fmt.Errorf("%w: worktree path is the repository root", domain.ErrInvalidPath)
	}
	if _, err := os.Lstat(path); err == nil {
		return "", &httpError{status: http.StatusConflict, err: fmt.Errorf("worktree path already exists: %s", path)}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	parent := filepath.Dir(path)
	info, err := os.Stat(parent)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("%w: worktree parent must be an existing directory", domain.ErrInvalidPath)
	}
	resolvedParent, err := filepath.EvalSymlinks(parent)
	if err != nil {
		return "", err
	}
	return filepath.Join(resolvedParent, filepath.Base(path)), nil
}

func normalizeExistingWorktreePath(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" || !filepath.IsAbs(path) {
		return "", fmt.Errorf("%w: worktree path must be absolute", domain.ErrInvalidPath)
	}
	abs, err := filepath.Abs(filepath.Clean(path))
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return filepath.Clean(resolved), nil
	}
	return filepath.Clean(abs), nil
}

func (s *Server) gitWorktrees(ctx context.Context, root, currentRoot string) ([]gitWorktree, error) {
	out, err := runGitRaw(root, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	items := parseGitWorktreeList(out)
	if len(items) > 0 && !items[0].Bare {
		items[0].Main = true
	}
	projects, err := s.projects.List(ctx)
	if err != nil {
		return nil, err
	}
	projectByPath := make(map[string]string, len(projects))
	for _, project := range projects {
		projectByPath[filepath.Clean(project.Path)] = project.Name
	}
	for i := range items {
		item := &items[i]
		item.Path = filepath.Clean(item.Path)
		item.Current = sameWorktreePath(item.Path, currentRoot)
		item.ProjectName = projectByPath[item.Path]
		if !item.Bare {
			if _, err := os.Stat(item.Path); err == nil {
				item.Exists = true
				if item.Prunable {
					continue
				}
				status, statusErr := runGitRaw(item.Path, "status", "--porcelain=v1", "-z", "--untracked-files=all")
				item.Dirty = statusErr == nil && status != ""
			}
		}
	}
	return items, nil
}

func parseGitWorktreeList(output string) []gitWorktree {
	var items []gitWorktree
	var item gitWorktree
	flush := func() {
		if item.Path != "" {
			item.Branch = strings.TrimPrefix(item.Branch, "refs/heads/")
			items = append(items, item)
		}
		item = gitWorktree{}
	}
	for _, field := range strings.Split(output, "\x00") {
		if field == "" {
			flush()
			continue
		}
		switch {
		case strings.HasPrefix(field, "worktree "):
			item.Path = strings.TrimPrefix(field, "worktree ")
		case strings.HasPrefix(field, "HEAD "):
			item.Head = strings.TrimPrefix(field, "HEAD ")
		case strings.HasPrefix(field, "branch "):
			item.Branch = strings.TrimPrefix(field, "branch ")
		case field == "detached":
			item.Detached = true
		case field == "bare":
			item.Bare = true
		case strings.HasPrefix(field, "locked"):
			item.Locked = true
		case strings.HasPrefix(field, "prunable"):
			item.Prunable = true
		}
	}
	flush()
	return items
}

func sameWorktreePath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	absA, errA := filepath.Abs(filepath.Clean(a))
	absB, errB := filepath.Abs(filepath.Clean(b))
	return errA == nil && errB == nil && absA == absB
}
