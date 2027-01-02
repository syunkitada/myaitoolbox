package config

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/goccy/go-yaml"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/fsutil"
	"golang.org/x/sys/unix"
)

// configMu serializes read-modify-write cycles on config.yaml and state.yaml.
// Both stores back onto files shared by every App instance (one per project),
// so the lock lives at the package level to protect cross-instance updates.
var configMu sync.Mutex

type Store struct {
	path string
}

func NewStore() *Store {
	return &Store{path: configPath()}
}

func configPath() string {
	if p := os.Getenv("MYBOX_CONFIG"); p != "" {
		return p
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "mybox", "config.yaml")
}

type fileConfig struct {
	Projects       []projectEntry  `yaml:"projects"`
	DefaultProject string          `yaml:"default_project"`
	AgentCron      *agentCronEntry `yaml:"agent_cron"`
}

type agentCronEntry struct {
	Enabled *bool `yaml:"enabled"`
}

type projectEntry struct {
	Name string `yaml:"name"`
	Path string `yaml:"path"`
}

func (s *Store) Load(ctx context.Context) (*domain.Config, error) {
	configMu.Lock()
	defer configMu.Unlock()
	return s.loadLocked(ctx)
}

func (s *Store) loadLocked(ctx context.Context) (*domain.Config, error) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			return &domain.Config{AgentCronEnabled: true}, nil
		}
		return nil, err
	}
	var fc fileConfig
	if err := yaml.Unmarshal(data, &fc); err != nil {
		return nil, err
	}
	cfg := &domain.Config{DefaultProject: fc.DefaultProject, AgentCronEnabled: true}
	if fc.AgentCron != nil && fc.AgentCron.Enabled != nil {
		cfg.AgentCronEnabled = *fc.AgentCron.Enabled
		cfg.AgentCronEnabledSet = true
	}
	for _, p := range fc.Projects {
		cfg.Projects = append(cfg.Projects, domain.Project{Name: p.Name, Path: p.Path})
	}
	return cfg, nil
}

// Update applies fn to the persisted config under a global lock, so
// concurrent read-modify-write cycles from different apps cannot drop each
// other's changes.
func (s *Store) Update(ctx context.Context, fn func(*domain.Config) error) error {
	configMu.Lock()
	defer configMu.Unlock()
	cfg, err := s.loadLocked(ctx)
	if err != nil {
		return err
	}
	if err := fn(cfg); err != nil {
		return err
	}
	return s.saveLocked(ctx, cfg)
}

func (s *Store) saveLocked(ctx context.Context, cfg *domain.Config) error {
	enabled := cfg.AgentCronEnabled
	if !cfg.AgentCronEnabledSet {
		// The cron service is opt-out for existing and newly created configs.
		enabled = true
	}
	fc := fileConfig{DefaultProject: cfg.DefaultProject, AgentCron: &agentCronEntry{Enabled: &enabled}}
	for _, p := range cfg.Projects {
		fc.Projects = append(fc.Projects, projectEntry{Name: p.Name, Path: p.Path})
	}
	data, err := yaml.Marshal(fc)
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(s.path, data, 0o644)
}

func (s *Store) Save(ctx context.Context, cfg *domain.Config) error {
	configMu.Lock()
	defer configMu.Unlock()
	return s.saveLocked(ctx, cfg)
}

// SetAgentCronEnabled persists the global cron scheduler switch. If the key
// has never been written, Load treats it as enabled for backwards compatibility.
func (s *Store) SetAgentCronEnabled(ctx context.Context, enabled bool) error {
	release, err := s.acquireAgentCronGate(ctx)
	if err != nil {
		return err
	}
	defer release()
	return s.Update(ctx, func(cfg *domain.Config) error {
		cfg.AgentCronEnabled = enabled
		cfg.AgentCronEnabledSet = true
		return nil
	})
}

// WithAgentCronEnabled holds a process-shared gate while fn starts a scheduled
// session. A concurrent enable/disable waits until that start is committed.
func (s *Store) WithAgentCronEnabled(ctx context.Context, fn func() error) (bool, error) {
	release, err := s.acquireAgentCronGate(ctx)
	if err != nil {
		return false, err
	}
	defer release()
	cfg, err := s.Load(ctx)
	if err != nil {
		return false, err
	}
	if !cfg.AgentCronEnabled {
		return false, nil
	}
	if err := fn(); err != nil {
		return true, err
	}
	return true, nil
}

func (s *Store) acquireAgentCronGate(ctx context.Context) (func(), error) {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(s.path+".agent-cron.lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	for {
		err = unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB)
		if err == nil {
			break
		}
		if !errors.Is(err, unix.EWOULDBLOCK) && !errors.Is(err, unix.EAGAIN) && !errors.Is(err, unix.EINTR) {
			_ = file.Close()
			return nil, err
		}
		timer := time.NewTimer(25 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			_ = file.Close()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
	return func() {
		_ = unix.Flock(int(file.Fd()), unix.LOCK_UN)
		_ = file.Close()
	}, nil
}
