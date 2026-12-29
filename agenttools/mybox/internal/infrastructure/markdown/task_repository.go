package markdown

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/goccy/go-yaml"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/fsutil"
)

type TaskRepository struct {
	root string
}

func NewTaskRepository(root string) *TaskRepository {
	return &TaskRepository{root: root}
}

type taskFields struct {
	Title         string   `yaml:"title"`
	JiraURL       string   `yaml:"jira_url"`
	SlackURL      string   `yaml:"slack_url"`
	Status        string   `yaml:"status"`
	Due           string   `yaml:"due"`
	PendingUntil  string   `yaml:"pending_until"`
	PendingReason string   `yaml:"pending_reason"`
	Tags          []string `yaml:"tags"`
}

var deprecatedTaskMetadataKeys = []string{"priority", "agent_kind", "assignee", "description"}

func (r *TaskRepository) List(ctx context.Context) ([]domain.Task, error) {
	return r.list(filepath.Join(r.root, "_tasks"))
}

func (r *TaskRepository) list(dir string) ([]domain.Task, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var tasks []domain.Task
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		t, err := r.readTask(filepath.Join(dir, e.Name()), e.Name(), false)
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			return nil, err
		}
		tasks = append(tasks, *t)
	}
	return tasks, nil
}

func (r *TaskRepository) readTask(dir string, id string, archived bool) (*domain.Task, error) {
	return r.readTaskFile(filepath.Join(dir, "task.md"), id, archived)
}

func (r *TaskRepository) readTaskFile(path string, id string, archived bool) (*domain.Task, error) {
	content, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	fmStr, body, ok := splitFrontMatter(string(content))
	var f taskFields
	if ok {
		if err := yaml.Unmarshal([]byte(fmStr), &f); err != nil {
			return nil, err
		}
	}
	if f.Status == "" {
		f.Status = string(domain.TaskStatusTodo)
	}
	f.Status = normalizeStoredTaskStatus(f.Status)
	return &domain.Task{
		ID:            id,
		Title:         firstNonEmpty(f.Title, id),
		JiraURL:       f.JiraURL,
		SlackURL:      f.SlackURL,
		Status:        domain.TaskStatus(f.Status),
		Due:           f.Due,
		PendingUntil:  f.PendingUntil,
		PendingReason: f.PendingReason,
		Tags:          f.Tags,
		Created:       createdFromTaskID(id),
		Body:          strings.TrimPrefix(body, "\n"),
		Archived:      archived,
	}, nil
}

func normalizeStoredTaskStatus(status string) string {
	switch status {
	case "blocked":
		return string(domain.TaskStatusAwaitingDependency)
	case "review":
		return string(domain.TaskStatusAwaitingReview)
	default:
		return status
	}
}

func firstNonEmpty(value, fallback string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return fallback
}

// createdFromTaskID derives the creation time from the leading YYYYMMDD
// date prefix of the task directory name (e.g. 20260801_fix-login).
func createdFromTaskID(id string) time.Time {
	if len(id) < 8 {
		return time.Time{}
	}
	t, err := time.ParseInLocation("20060102", id[:8], time.Local)
	if err != nil {
		return time.Time{}
	}
	return t
}

func (r *TaskRepository) Find(ctx context.Context, id string) (*domain.Task, error) {
	if err := validateTaskID(id); err != nil {
		return nil, err
	}
	active := filepath.Join(r.root, "_tasks", id, "task.md")
	if _, err := os.Stat(active); err == nil {
		return r.readTask(filepath.Join(r.root, "_tasks", id), id, false)
	}
	for _, dir := range r.archivedTaskDirs(id) {
		archived := filepath.Join(dir, "task.md")
		if _, err := os.Stat(archived); err == nil {
			return r.readTask(dir, id, true)
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	return nil, fmt.Errorf("%w: task %s", domain.ErrNotFound, id)
}

// archivedTaskDirs lists the current archive layout first, followed by the
// previous layout so projects archived by older mybox versions remain usable.
func (r *TaskRepository) archivedTaskDirs(id string) []string {
	return []string{
		filepath.Join(r.root, "_archives", "_tasks", id),
		filepath.Join(r.root, "_archives", "tasks", id),
	}
}

func (r *TaskRepository) existingArchivedTaskDir(id string) (string, error) {
	dirs := r.archivedTaskDirs(id)
	for _, dir := range dirs {
		if _, err := os.Stat(filepath.Join(dir, "task.md")); err == nil {
			return dir, nil
		} else if !os.IsNotExist(err) {
			return "", err
		}
	}
	return dirs[0], nil
}

func (r *TaskRepository) Create(ctx context.Context, id string, content string) error {
	if err := validateTaskID(id); err != nil {
		return err
	}
	dir := filepath.Join(r.root, "_tasks", id)
	if _, err := os.Stat(dir); err == nil {
		return fmt.Errorf("%w: %s", domain.ErrAlreadyExists, id)
	}
	for _, archivedDir := range r.archivedTaskDirs(id) {
		if _, err := os.Stat(archivedDir); err == nil {
			return fmt.Errorf("%w: %s", domain.ErrAlreadyExists, id)
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	content, err := removeDeprecatedTaskMetadata(content)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(filepath.Join(dir, "task.md"), []byte(content), 0o644)
}

// Rename moves a task directory without changing its contents. The task title
// is derived from the directory name, so a rename is the task name change.
func (r *TaskRepository) Rename(ctx context.Context, oldID string, newID string) error {
	if err := validateTaskID(oldID); err != nil {
		return err
	}
	if err := validateTaskID(newID); err != nil {
		return err
	}
	if oldID == newID {
		return nil
	}

	src := filepath.Join(r.root, "_tasks", oldID)
	if _, err := os.Stat(src); os.IsNotExist(err) {
		src = ""
	} else if err != nil {
		return err
	}
	if src == "" {
		for _, dir := range r.archivedTaskDirs(oldID) {
			if _, err := os.Stat(dir); err == nil {
				src = dir
				break
			} else if !os.IsNotExist(err) {
				return err
			}
		}
	}
	if src == "" {
		return fmt.Errorf("%w: task %s", domain.ErrNotFound, oldID)
	}

	for _, parent := range []string{
		filepath.Join(r.root, "_tasks"),
		filepath.Join(r.root, "_archives", "_tasks"),
		filepath.Join(r.root, "_archives", "tasks"),
	} {
		target := filepath.Join(parent, newID)
		if _, err := os.Stat(target); err == nil {
			return fmt.Errorf("%w: %s", domain.ErrAlreadyExists, newID)
		} else if !os.IsNotExist(err) {
			return err
		}
	}

	dst := filepath.Join(filepath.Dir(src), newID)
	if err := os.Rename(src, dst); err != nil {
		return err
	}
	if isGitRepo(r.root) {
		// Stage both sides in one git invocation. If staging fails, restore the
		// filesystem move so callers never observe a half-renamed task.
		if err := stageGitPaths(ctx, r.root, dst, src); err != nil {
			if rollbackErr := os.Rename(dst, src); rollbackErr != nil {
				return fmt.Errorf("%w; rollback task rename: %v", err, rollbackErr)
			}
			return err
		}
	}
	return nil
}

func removeDeprecatedTaskMetadata(content string) (string, error) {
	fmStr, body, ok := splitFrontMatter(content)
	if !ok {
		return content, nil
	}
	fm, err := parseFrontMatter(fmStr)
	if err != nil {
		return "", err
	}
	changed := false
	for _, key := range deprecatedTaskMetadataKeys {
		if _, exists := fm[key]; exists {
			delete(fm, key)
			changed = true
		}
	}
	if !changed {
		return content, nil
	}
	return buildFrontMatter(fm, body)
}

func (r *TaskRepository) Update(ctx context.Context, task domain.Task) error {
	if err := validateTaskID(task.ID); err != nil {
		return err
	}
	path := filepath.Join(r.root, "_tasks", task.ID, "task.md")
	if task.Archived {
		archivedDir, err := r.existingArchivedTaskDir(task.ID)
		if err != nil {
			return err
		}
		path = filepath.Join(archivedDir, "task.md")
	}
	content, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("%w: %s", domain.ErrNotFound, task.ID)
		}
		return err
	}
	fmStr, body, ok := splitFrontMatter(string(content))
	fm := map[string]any{}
	if ok {
		fm, err = parseFrontMatter(fmStr)
		if err != nil {
			return err
		}
	}
	delete(fm, "id")
	delete(fm, "project")
	delete(fm, "created")
	delete(fm, "created_at")
	delete(fm, "type")
	delete(fm, "task_kind")
	fm["status"] = string(task.Status)
	fm["due"] = task.Due
	if task.Tags == nil {
		task.Tags = []string{}
	}
	fm["tags"] = task.Tags
	if task.Body != "" {
		body = task.Body
	}
	out, err := buildFrontMatter(fm, body)
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, []byte(out), 0o644)
}

func (r *TaskRepository) Archive(ctx context.Context, id string) error {
	if err := validateTaskID(id); err != nil {
		return err
	}
	src := filepath.Join(r.root, "_tasks", id)
	if _, err := os.Stat(src); err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("%w: %s", domain.ErrNotFound, id)
		} else {
			return err
		}
	}
	// ファイルエージェントがタスクディレクトリ内に作る一時作業ディレクトリ
	// （tmp/）はアーカイブ前に削除する。
	if err := removeTaskTmpDir(src); err != nil {
		return err
	}
	dst := filepath.Join(r.root, "_archives", "_tasks", id)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	if err := os.Rename(src, dst); err != nil {
		return err
	}
	// git mv は非追跡ファイル（未コミットの変更）を含むディレクトリで
	// "source directory is empty" 等で失敗するため、os.Rename + 対象パスだけの
	// git add -A で、追跡・非追跡どちらでも移動を正しくステージする。
	if isGitRepo(r.root) {
		if err := stageGitPaths(ctx, r.root, dst); err != nil {
			return err
		}
		return stageDeletedGitPaths(ctx, r.root, src)
	}
	return nil
}

// removeTaskTmpDir deletes the temporary working directory (tmp/) that file
// agents create inside a task directory. An absent tmp entry is skipped.
func removeTaskTmpDir(taskDir string) error {
	tmpDir := filepath.Join(taskDir, "tmp")
	info, err := os.Stat(tmpDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.IsDir() {
		return nil
	}
	return os.RemoveAll(tmpDir)
}

func (r *TaskRepository) Delete(ctx context.Context, id string) error {
	if err := validateTaskID(id); err != nil {
		return err
	}
	regular := filepath.Join(r.root, "_tasks", id)
	targets := append([]string{regular}, r.archivedTaskDirs(id)...)
	var target string
	for _, t := range targets {
		if _, err := os.Stat(t); err == nil {
			target = t
			break
		}
	}
	if target == "" {
		return fmt.Errorf("%w: %s", domain.ErrNotFound, id)
	}

	if err := os.RemoveAll(target); err != nil {
		return err
	}
	// 追跡されていた場合は対象パスだけをステージする。リポジトリ全体を
	// git add -A すると、利用者の無関係な変更までステージしてしまう。
	if isGitRepo(r.root) {
		if err := stageDeletedGitPaths(ctx, r.root, target); err != nil {
			return err
		}
	}
	return nil
}

func stageGitPaths(ctx context.Context, root string, paths ...string) error {
	relPaths, err := relativeGitPaths(root, paths...)
	if err != nil {
		return err
	}
	args := []string{"add", "-A", "--"}
	args = append(args, relPaths...)
	return runGit(ctx, root, args...)
}

func stageDeletedGitPaths(ctx context.Context, root string, paths ...string) error {
	relPaths, err := relativeGitPaths(root, paths...)
	if err != nil {
		return err
	}
	tracked := make([]string, 0, len(relPaths))
	for _, path := range relPaths {
		cmd := exec.CommandContext(ctx, "git", "ls-files", "--error-unmatch", "--", path)
		cmd.Dir = root
		if err := cmd.Run(); err == nil {
			tracked = append(tracked, path)
		} else {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if _, ok := err.(*exec.ExitError); !ok {
				return fmt.Errorf("git ls-files %s: %w", path, err)
			}
		}
	}
	if len(tracked) == 0 {
		return nil
	}
	args := []string{"add", "-u", "--"}
	args = append(args, tracked...)
	return runGit(ctx, root, args...)
}

func relativeGitPaths(root string, paths ...string) ([]string, error) {
	relPaths := make([]string, 0, len(paths))
	for _, path := range paths {
		rel, err := filepath.Rel(root, path)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			return nil, fmt.Errorf("%w: git path %s", domain.ErrInvalidPath, path)
		}
		relPaths = append(relPaths, filepath.ToSlash(rel))
	}
	return relPaths, nil
}

func validateTaskID(id string) error {
	if id == "" || id == "." || id == ".." || strings.ContainsAny(id, `/\`) {
		return fmt.Errorf("%w: %q", domain.ErrInvalidPath, id)
	}
	if utf8.RuneCountInString(id) > domain.MaxTaskDirectoryNameLength {
		return fmt.Errorf("%w: task directory name must be at most %d characters", domain.ErrInvalidPath, domain.MaxTaskDirectoryNameLength)
	}
	return nil
}

func isGitRepo(dir string) bool {
	cmd := exec.Command("git", "-C", dir, "rev-parse", "--is-inside-work-tree")
	out, err := cmd.Output()
	return err == nil && strings.TrimSpace(string(out)) == "true"
}

func runGit(ctx context.Context, dir string, args ...string) error {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}
