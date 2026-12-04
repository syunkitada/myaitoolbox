package application

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
)

type memoryConfigStore struct {
	cfg *domain.Config
}

func (s *memoryConfigStore) Load(ctx context.Context) (*domain.Config, error) {
	return s.cfg, nil
}

func (s *memoryConfigStore) Save(ctx context.Context, cfg *domain.Config) error {
	s.cfg = cfg
	return nil
}

func (s *memoryConfigStore) Update(ctx context.Context, fn func(*domain.Config) error) error {
	cfg := &domain.Config{DefaultProject: s.cfg.DefaultProject, Projects: append([]domain.Project(nil), s.cfg.Projects...)}
	if err := fn(cfg); err != nil {
		return err
	}
	s.cfg = cfg
	return nil
}

func TestProjectAddSetsDefault(t *testing.T) {
	store := &memoryConfigStore{cfg: &domain.Config{}}
	uc := NewProjectUseCase(store)
	ctx := context.Background()
	dir := t.TempDir()

	proj, err := uc.Add(ctx, dir)
	require.NoError(t, err)
	assert.Equal(t, filepath.Base(dir), proj.Name)

	cfg, _ := store.Load(ctx)
	assert.Equal(t, proj.Name, cfg.DefaultProject)
}

func TestProjectAddSamePathIsIdempotent(t *testing.T) {
	store := &memoryConfigStore{cfg: &domain.Config{}}
	uc := NewProjectUseCase(store)
	dir := t.TempDir()

	first, err := uc.Add(context.Background(), dir)
	require.NoError(t, err)
	second, err := uc.Add(context.Background(), dir)
	require.NoError(t, err)

	assert.Equal(t, first, second)
	assert.Len(t, store.cfg.Projects, 1)
}

func TestProjectAddSamePathSetsMissingDefault(t *testing.T) {
	dir := t.TempDir()
	store := &memoryConfigStore{cfg: &domain.Config{Projects: []domain.Project{{Name: "custom-name", Path: dir}}}}
	uc := NewProjectUseCase(store)

	project, err := uc.Add(context.Background(), dir)
	require.NoError(t, err)

	assert.Equal(t, "custom-name", project.Name)
	assert.Equal(t, "custom-name", store.cfg.DefaultProject)
	assert.Len(t, store.cfg.Projects, 1)
}

func TestProjectAddSameBasenameUsesUniqueNames(t *testing.T) {
	root := t.TempDir()
	firstPath := filepath.Join(root, "one", "shared")
	secondPath := filepath.Join(root, "two", "shared")
	thirdPath := filepath.Join(root, "three", "shared")
	require.NoError(t, os.MkdirAll(firstPath, 0o755))
	require.NoError(t, os.MkdirAll(secondPath, 0o755))
	require.NoError(t, os.MkdirAll(thirdPath, 0o755))
	store := &memoryConfigStore{cfg: &domain.Config{}}
	uc := NewProjectUseCase(store)

	first, err := uc.Add(context.Background(), firstPath)
	require.NoError(t, err)
	second, err := uc.Add(context.Background(), secondPath)
	require.NoError(t, err)

	assert.Equal(t, "shared", first.Name)
	assert.Regexp(t, `^shared-[a-f0-9]{8}$`, second.Name)
	assert.Len(t, store.cfg.Projects, 2)

	// A later worktree must not reuse an old project key and inherit its agent context.
	store.cfg.Projects = store.cfg.Projects[:1]
	third, err := uc.Add(context.Background(), thirdPath)
	require.NoError(t, err)
	assert.NotEqual(t, second.Name, third.Name)

	secondAgain, err := uc.Add(context.Background(), secondPath)
	require.NoError(t, err)
	assert.Equal(t, second.Name, secondAgain.Name)
}

func TestProjectAddInvalidDir(t *testing.T) {
	uc := NewProjectUseCase(&memoryConfigStore{cfg: &domain.Config{}})
	_, err := uc.Add(context.Background(), "/nonexistent/path/xyz")
	assert.ErrorIs(t, err, domain.ErrInvalidPath)
}

func TestProjectRemoveClearsDefault(t *testing.T) {
	store := &memoryConfigStore{cfg: &domain.Config{}}
	uc := NewProjectUseCase(store)
	ctx := context.Background()
	dir := t.TempDir()
	proj, err := uc.Add(ctx, dir)
	require.NoError(t, err)

	require.NoError(t, uc.Remove(ctx, proj.Name))
	cfg, _ := store.Load(ctx)
	assert.Empty(t, cfg.Projects)
	assert.Empty(t, cfg.DefaultProject)
}

func TestProjectRemoveSelectsNextDefault(t *testing.T) {
	first := t.TempDir()
	second := t.TempDir()
	store := &memoryConfigStore{cfg: &domain.Config{Projects: []domain.Project{
		{Name: filepath.Base(first), Path: first},
		{Name: filepath.Base(second), Path: second},
	}, DefaultProject: filepath.Base(first)}}
	uc := NewProjectUseCase(store)

	require.NoError(t, uc.Remove(context.Background(), filepath.Base(first)))
	cfg, _ := store.Load(context.Background())
	assert.Equal(t, filepath.Base(second), cfg.DefaultProject)
}

func TestProjectRemoveMissing(t *testing.T) {
	uc := NewProjectUseCase(&memoryConfigStore{cfg: &domain.Config{}})
	err := uc.Remove(context.Background(), "nope")
	assert.ErrorIs(t, err, domain.ErrNotFound)
}

func TestPathCandidates(t *testing.T) {
	uc := NewProjectUseCase(&memoryConfigStore{cfg: &domain.Config{}})
	ctx := context.Background()

	root := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(root, "docs"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(root, "notes"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(root, "notes", "deep.md"), []byte("x"), 0o644))

	// Prefix matches existing directories only.
	got, err := uc.PathCandidates(ctx, filepath.Join(root, "doc"))
	require.NoError(t, err)
	assert.Equal(t, []string{filepath.Join(root, "docs")}, got)

	// Trailing slash lists subdirectories.
	got, err = uc.PathCandidates(ctx, filepath.Join(root, "docs")+string(filepath.Separator))
	require.NoError(t, err)
	assert.Empty(t, got)

	// Non-existent prefix yields no candidates.
	got, err = uc.PathCandidates(ctx, filepath.Join(root, "missing"))
	require.NoError(t, err)
	assert.Empty(t, got)

	// Files and hidden entries are never suggested.
	got, err = uc.PathCandidates(ctx, filepath.Join(root, "notes"))
	require.NoError(t, err)
	assert.Equal(t, []string{filepath.Join(root, "notes")}, got)
}
