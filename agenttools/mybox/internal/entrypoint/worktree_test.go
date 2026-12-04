package entrypoint

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/syunkitada/myaitoolbox/mybox/internal/application"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
)

type worktreeConfigStore struct {
	cfg *domain.Config
}

func (s *worktreeConfigStore) Load(context.Context) (*domain.Config, error) {
	copy := *s.cfg
	copy.Projects = append([]domain.Project(nil), s.cfg.Projects...)
	return &copy, nil
}

func (s *worktreeConfigStore) Save(_ context.Context, cfg *domain.Config) error {
	s.cfg = cfg
	return nil
}

func (s *worktreeConfigStore) Update(_ context.Context, fn func(*domain.Config) error) error {
	cfg := *s.cfg
	cfg.Projects = append([]domain.Project(nil), s.cfg.Projects...)
	if err := fn(&cfg); err != nil {
		return err
	}
	s.cfg = &cfg
	return nil
}

type worktreeAPIItem struct {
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

func worktreeGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	return string(out)
}

func initWorktreeTestRepo(t *testing.T, root string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(root, 0o755))
	worktreeGit(t, root, "init", "--initial-branch=main")
	worktreeGit(t, root, "config", "user.email", "worktree-test@example.com")
	worktreeGit(t, root, "config", "user.name", "Worktree Test")
	require.NoError(t, os.WriteFile(filepath.Join(root, "README.md"), []byte("initial\n"), 0o644))
	worktreeGit(t, root, "add", "README.md")
	worktreeGit(t, root, "commit", "-m", "initial")
}

func newWorktreeTestServer(t *testing.T, mainPath string) (*Server, *worktreeConfigStore) {
	t.Helper()
	s, app := newTestServer(t)
	app.Project.Path = mainPath
	app.Config = &domain.Config{Projects: []domain.Project{{Name: "main", Path: mainPath}}, DefaultProject: "main"}
	store := &worktreeConfigStore{cfg: &domain.Config{
		Projects:       []domain.Project{{Name: "main", Path: mainPath}},
		DefaultProject: "main",
	}}
	s.projects = application.NewProjectUseCase(store)
	s.apps["main"] = app
	s.apps[app.Project.Name] = app
	s.defaultProject = "main"
	return s, store
}

func doWorktreeRequest(t *testing.T, s *Server, method, target string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var r *http.Request
	if body == nil {
		r = httptest.NewRequest(method, target, nil)
	} else {
		b, err := json.Marshal(body)
		require.NoError(t, err)
		r = httptest.NewRequest(method, target, bytes.NewReader(b))
		r.Header.Set("Content-Type", "application/json")
	}
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("X-Project", "main")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, r)
	return rec
}

func TestListGitWorktreesReturnsLinkedWorktreesAndProjectContext(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	linkedPath := filepath.Join(t.TempDir(), "feature-tree")
	worktreeGit(t, mainPath, "worktree", "add", "-b", "feature", "--", linkedPath)
	require.NoError(t, os.WriteFile(filepath.Join(linkedPath, "changed.txt"), []byte("changed\n"), 0o644))

	s, store := newWorktreeTestServer(t, mainPath)
	store.cfg.Projects = append(store.cfg.Projects, domain.Project{Name: "feature-tree", Path: linkedPath})
	rec := doWorktreeRequest(t, s, http.MethodGet, "/api/git/worktrees", nil)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	items := decode[[]worktreeAPIItem](t, rec)
	require.Len(t, items, 2)
	var main, linked worktreeAPIItem
	for _, item := range items {
		if item.Path == mainPath {
			main = item
		}
		if item.Path == linkedPath {
			linked = item
		}
	}
	assert.True(t, main.Main)
	assert.True(t, main.Current)
	assert.False(t, main.Dirty)
	assert.Equal(t, "feature", linked.Branch)
	assert.True(t, linked.Dirty)
	assert.Equal(t, "feature-tree", linked.ProjectName)
}

func TestCreateGitWorktreeCreatesAndRegistersSeparateProject(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	s, store := newWorktreeTestServer(t, mainPath)
	worktreePath := filepath.Join(t.TempDir(), "agent-worktree")

	rec := doWorktreeRequest(t, s, http.MethodPost, "/api/git/worktrees", map[string]string{
		"path": worktreePath, "branch": "agent/task-1",
	})
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	created := decode[worktreeAPIItem](t, rec)
	assert.Equal(t, worktreePath, created.Path)
	assert.Equal(t, "agent/task-1", created.Branch)
	assert.Equal(t, "agent-worktree", created.ProjectName)
	assert.DirExists(t, worktreePath)
	assert.Equal(t, "agent/task-1", string(bytes.TrimSpace([]byte(worktreeGit(t, worktreePath, "branch", "--show-current")))))
	require.Len(t, store.cfg.Projects, 2)
}

func TestDeleteGitWorktreeProtectsDirtyChangesUnlessForced(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	linkedPath := filepath.Join(t.TempDir(), "agent-worktree")
	worktreeGit(t, mainPath, "worktree", "add", "-b", "agent/task", "--", linkedPath)
	s, store := newWorktreeTestServer(t, mainPath)
	store.cfg.Projects = append(store.cfg.Projects, domain.Project{Name: "agent-worktree", Path: linkedPath})
	require.NoError(t, os.WriteFile(filepath.Join(linkedPath, "uncommitted.txt"), []byte("keep me?\n"), 0o644))

	rec := doWorktreeRequest(t, s, http.MethodDelete, "/api/git/worktrees", map[string]any{"path": linkedPath})
	assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	assert.FileExists(t, filepath.Join(linkedPath, "uncommitted.txt"))

	rec = doWorktreeRequest(t, s, http.MethodDelete, "/api/git/worktrees", map[string]any{"path": linkedPath, "force": true})
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	assert.NoDirExists(t, linkedPath)
	assert.Len(t, store.cfg.Projects, 1)
}

func TestDeleteGitWorktreeRejectsMainAndUnrelatedPaths(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	s, _ := newWorktreeTestServer(t, mainPath)

	rec := doWorktreeRequest(t, s, http.MethodDelete, "/api/git/worktrees", map[string]any{"path": mainPath, "force": true})
	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())

	unrelated := t.TempDir()
	rec = doWorktreeRequest(t, s, http.MethodDelete, "/api/git/worktrees", map[string]any{"path": unrelated, "force": true})
	assert.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
}

func TestDeleteGitWorktreePrunesMissingWorktreeAndProjectRegistration(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	linkedPath := filepath.Join(t.TempDir(), "removed-worktree")
	worktreeGit(t, mainPath, "worktree", "add", "-b", "agent/removed", "--", linkedPath)
	s, store := newWorktreeTestServer(t, mainPath)
	store.cfg.Projects = append(store.cfg.Projects, domain.Project{Name: "removed-worktree", Path: linkedPath})
	require.NoError(t, os.RemoveAll(linkedPath))

	listed := doWorktreeRequest(t, s, http.MethodGet, "/api/git/worktrees", nil)
	require.Equal(t, http.StatusOK, listed.Code, listed.Body.String())
	items := decode[[]worktreeAPIItem](t, listed)
	require.Len(t, items, 2)
	var stale worktreeAPIItem
	for _, item := range items {
		if item.Path == linkedPath {
			stale = item
		}
	}
	assert.True(t, stale.Prunable)
	assert.False(t, stale.Exists)

	rec := doWorktreeRequest(t, s, http.MethodDelete, "/api/git/worktrees", map[string]any{"path": linkedPath})
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
	assert.Len(t, store.cfg.Projects, 1)
	assert.NotContains(t, worktreeGit(t, mainPath, "worktree", "list", "--porcelain"), linkedPath)
}

func TestPruningMissingWorktreeDoesNotForgetFilesInAnotherStaleWorktree(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	missingPath := filepath.Join(t.TempDir(), "missing-worktree")
	remainingPath := filepath.Join(t.TempDir(), "remaining-worktree")
	worktreeGit(t, mainPath, "worktree", "add", "-b", "agent/missing", "--", missingPath)
	worktreeGit(t, mainPath, "worktree", "add", "-b", "agent/remaining", "--", remainingPath)
	s, _ := newWorktreeTestServer(t, mainPath)
	require.NoError(t, os.RemoveAll(missingPath))
	require.NoError(t, os.Remove(filepath.Join(remainingPath, ".git")))

	rec := doWorktreeRequest(t, s, http.MethodDelete, "/api/git/worktrees", map[string]any{"path": missingPath})
	assert.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	assert.FileExists(t, filepath.Join(remainingPath, "README.md"))
	assert.Contains(t, worktreeGit(t, mainPath, "worktree", "list", "--porcelain"), missingPath)
}

func TestGitWorktreeMutationsRequireLoopback(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	s, _ := newWorktreeTestServer(t, mainPath)
	req := httptest.NewRequest(http.MethodPost, "/api/git/worktrees", strings.NewReader(`{"path":"/tmp/new","branch":"new"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Project", "main")
	req.RemoteAddr = "198.51.100.10:1234"
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	assert.Equal(t, http.StatusForbidden, rec.Code)
}

func TestGitWorktreeMutationsRejectCrossOriginRequests(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	s, _ := newWorktreeTestServer(t, mainPath)
	req := httptest.NewRequest(http.MethodPost, "/api/git/worktrees", strings.NewReader(`{"path":"/tmp/new","branch":"new"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Project", "main")
	req.Header.Set("Origin", "https://attacker.example")
	req.Host = "127.0.0.1:8080"
	req.RemoteAddr = "127.0.0.1:1234"
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	assert.Equal(t, http.StatusForbidden, rec.Code)
}

func TestGitWorktreeCreationRejectsNonJSONFormRequests(t *testing.T) {
	mainPath := t.TempDir()
	initWorktreeTestRepo(t, mainPath)
	s, _ := newWorktreeTestServer(t, mainPath)
	worktreePath := filepath.Join(t.TempDir(), "csrf-worktree")
	req := httptest.NewRequest(http.MethodPost, "/api/git/worktrees", strings.NewReader(`{"path":"`+worktreePath+`","branch":"agent/csrf"}`))
	req.Header.Set("Content-Type", "text/plain")
	req.Header.Set("X-Project", "main")
	req.RemoteAddr = "127.0.0.1:1234"
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)

	assert.Equal(t, http.StatusUnsupportedMediaType, rec.Code)
	assert.NoDirExists(t, worktreePath)
}
