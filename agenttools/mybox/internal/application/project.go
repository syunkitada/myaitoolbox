package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
)

type ProjectUseCase struct {
	Config domain.ConfigStore
}

func NewProjectUseCase(config domain.ConfigStore) *ProjectUseCase {
	return &ProjectUseCase{Config: config}
}

func (u *ProjectUseCase) List(ctx context.Context) ([]domain.Project, error) {
	cfg, err := u.Config.Load(ctx)
	if err != nil {
		return nil, err
	}
	return cfg.Projects, nil
}

func (u *ProjectUseCase) Default(ctx context.Context) (string, error) {
	cfg, err := u.Config.Load(ctx)
	if err != nil {
		return "", err
	}
	return cfg.DefaultProject, nil
}

func (u *ProjectUseCase) Add(ctx context.Context, path string) (*domain.Project, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	abs = filepath.Clean(abs)
	if info, err := os.Stat(abs); err != nil || !info.IsDir() {
		return nil, fmt.Errorf("%w: %s", domain.ErrInvalidPath, abs)
	}
	project := domain.Project{Path: abs}
	if err := u.Config.Update(ctx, func(cfg *domain.Config) error {
		usedNames := make(map[string]bool, len(cfg.Projects))
		for _, existing := range cfg.Projects {
			usedNames[existing.Name] = true
			if filepath.Clean(existing.Path) == abs {
				project = existing
				if cfg.DefaultProject == "" {
					cfg.DefaultProject = project.Name
				}
				return nil
			}
		}
		project.Name = uniqueProjectName(filepath.Base(abs), abs, usedNames)
		cfg.Projects = append(cfg.Projects, project)
		if cfg.DefaultProject == "" {
			cfg.DefaultProject = project.Name
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return &project, nil
}

func uniqueProjectName(base, path string, usedNames map[string]bool) string {
	if !usedNames[base] {
		return base
	}
	hash := sha256.Sum256([]byte(filepath.Clean(path)))
	name := base + "-" + hex.EncodeToString(hash[:4])
	for suffix := 2; usedNames[name]; suffix++ {
		name = fmt.Sprintf("%s-%s-%d", base, hex.EncodeToString(hash[:4]), suffix)
	}
	return name
}

// PathCandidates returns existing directory paths matching the given prefix so
// the UI can offer real directories when registering a project. An empty prefix
// returns the subdirectories of the user's home directory; a trailing slash
// lists the subdirectories of the directory itself.
func (u *ProjectUseCase) PathCandidates(ctx context.Context, prefix string) ([]string, error) {
	_ = ctx
	prefix = strings.TrimSpace(prefix)
	listChildren := prefix == "" || strings.HasSuffix(prefix, string(filepath.Separator))
	if prefix == "" || prefix == "~" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		prefix = home
	} else if strings.HasPrefix(prefix, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		prefix = filepath.Join(home, prefix[2:])
	}
	prefix = filepath.Clean(prefix)
	if !filepath.IsAbs(prefix) {
		wd, err := os.Getwd()
		if err != nil {
			return nil, err
		}
		prefix = filepath.Join(wd, prefix)
	}

	scanDir := prefix
	match := ""
	if !listChildren {
		scanDir = filepath.Dir(prefix)
		match = filepath.Base(prefix)
	}

	entries, err := os.ReadDir(scanDir)
	if err != nil {
		return nil, nil
	}
	var out []string
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if match != "" && !strings.HasPrefix(e.Name(), match) {
			continue
		}
		out = append(out, filepath.Join(scanDir, e.Name()))
	}
	sort.Strings(out)
	return out, nil
}

// Reorder reorders the projects to match the given names slice. Projects not
// listed in names are appended at the end in their original order.
func (u *ProjectUseCase) Reorder(ctx context.Context, names []string) error {
	return u.Config.Update(ctx, func(cfg *domain.Config) error {
		nameSet := make(map[string]bool, len(names))
		for _, n := range names {
			nameSet[n] = true
		}
		ordered := make([]domain.Project, 0, len(cfg.Projects))
	ByName:
		for _, n := range names {
			for _, p := range cfg.Projects {
				if p.Name == n {
					ordered = append(ordered, p)
					continue ByName
				}
			}
		}
		for _, p := range cfg.Projects {
			if !nameSet[p.Name] {
				ordered = append(ordered, p)
			}
		}
		cfg.Projects = ordered
		return nil
	})
}

func (u *ProjectUseCase) Remove(ctx context.Context, name string) error {
	return u.Config.Update(ctx, func(cfg *domain.Config) error {
		idx := -1
		for i := range cfg.Projects {
			if cfg.Projects[i].Name == name {
				idx = i
				break
			}
		}
		if idx < 0 {
			return fmt.Errorf("%w: project %s", domain.ErrNotFound, name)
		}
		cfg.Projects = append(cfg.Projects[:idx], cfg.Projects[idx+1:]...)
		if cfg.DefaultProject == name {
			cfg.DefaultProject = ""
			if len(cfg.Projects) > 0 {
				cfg.DefaultProject = cfg.Projects[0].Name
			}
		}
		return nil
	})
}

func validatePath(path string) error {
	if path == "" || path == "." || path == ".." ||
		strings.HasPrefix(path, "/") || strings.Contains(path, "..") ||
		strings.ContainsAny(path, `\`) {
		return fmt.Errorf("%w: %q", domain.ErrInvalidPath, path)
	}
	return nil
}
