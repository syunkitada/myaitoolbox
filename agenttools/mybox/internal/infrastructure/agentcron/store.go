package agentcron

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/goccy/go-yaml"
	"github.com/robfig/cron/v3"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/fsutil"
	"golang.org/x/sys/unix"
)

const definitionsDir = "_agent_crons"

var (
	ErrSchedulerLocked = errors.New("cron scheduler lock is held")
	ErrAlreadyExists   = errors.New("cron already exists")
	ErrNotFound        = errors.New("cron not found")
)

type Definition struct {
	Name       string    `yaml:"name" json:"name"`
	Expression string    `yaml:"cron" json:"cron"`
	Timezone   string    `yaml:"timezone" json:"timezone"`
	Prompt     string    `yaml:"prompt" json:"prompt"`
	CreatedAt  time.Time `yaml:"created_at" json:"created_at"`
}

type Run struct {
	ID                 string      `yaml:"run_id" json:"run_id"`
	Name               string      `yaml:"name" json:"name"`
	ScheduledAt        time.Time   `yaml:"scheduled_at" json:"scheduled_at"`
	Status             string      `yaml:"status" json:"status"`
	SessionID          *string     `yaml:"session_id" json:"session_id"`
	StartedAt          time.Time   `yaml:"started_at" json:"started_at"`
	FinishedAt         *time.Time  `yaml:"finished_at" json:"finished_at"`
	FailureReason      *string     `yaml:"failure_reason" json:"failure_reason"`
	ArchivedAt         *time.Time  `yaml:"archived_at,omitempty" json:"archived_at,omitempty"`
	ArchiveAttemptedAt *time.Time  `yaml:"archive_attempted_at,omitempty" json:"archive_attempted_at,omitempty"`
	ArchiveError       *string     `yaml:"archive_error,omitempty" json:"archive_error,omitempty"`
	TokenUsage         *TokenUsage `yaml:"token_usage,omitempty" json:"token_usage,omitempty"`
}

// TokenUsage is the final cumulative usage reported by Codex for a cron run's
// thread. Each cron run starts a fresh thread, so this total belongs to one run.
type TokenUsage struct {
	TotalTokens           int64 `yaml:"total_tokens" json:"total_tokens"`
	InputTokens           int64 `yaml:"input_tokens" json:"input_tokens"`
	CachedInputTokens     int64 `yaml:"cached_input_tokens" json:"cached_input_tokens"`
	CacheWriteInputTokens int64 `yaml:"cache_write_input_tokens" json:"cache_write_input_tokens"`
	OutputTokens          int64 `yaml:"output_tokens" json:"output_tokens"`
	ReasoningOutputTokens int64 `yaml:"reasoning_output_tokens" json:"reasoning_output_tokens"`
}

type State struct {
	LastScheduledAt *time.Time `yaml:"last_scheduled_at,omitempty"`
	ActiveRunID     *string    `yaml:"active_run_id,omitempty"`
}

type Store struct {
	projectRoot string
	projectName string
	runtimeRoot string
}

func NewStore(projectRoot, projectName string) *Store {
	return &Store{
		projectRoot: projectRoot,
		projectName: projectName,
		runtimeRoot: RuntimeDir(projectName),
	}
}

func RuntimeDir(projectName string) string {
	stateHome := strings.TrimSpace(os.Getenv("XDG_STATE_HOME"))
	if stateHome == "" || !filepath.IsAbs(stateHome) {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			stateHome = "."
		} else {
			stateHome = filepath.Join(home, ".local", "state")
		}
	}
	root := filepath.Join(stateHome, "myaitoolbox", "mybox", "agent-cron")
	projectDirName := projectName
	if projectDirName == "" || projectDirName == "." || projectDirName == ".." || filepath.IsAbs(projectDirName) || filepath.Clean(projectDirName) != projectDirName || strings.ContainsAny(projectDirName, `/\\`) {
		projectDirName = "project-" + url.QueryEscape(projectName)
	}
	if projectDirName == "project-" {
		projectDirName = "project-unnamed"
	}
	readable := filepath.Join(root, projectDirName)
	hash := sha256.Sum256([]byte(projectName))
	legacy := filepath.Join(root, hex.EncodeToString(hash[:]))
	return migrateLegacyRuntimeDir(root, legacy, readable)
}

func migrateLegacyRuntimeDir(root, legacy, readable string) string {
	if legacy == readable {
		return readable
	}
	info, err := os.Lstat(legacy)
	if os.IsNotExist(err) {
		return readable
	}
	if err != nil || !info.IsDir() {
		return readable
	}
	if target, err := os.Readlink(legacy); err == nil && filepath.Clean(filepath.Join(filepath.Dir(legacy), target)) == readable {
		return readable
	}
	if _, err := os.Lstat(readable); err == nil {
		// Keep using the legacy directory rather than split state if both layouts exist.
		return legacy
	} else if !os.IsNotExist(err) {
		return legacy
	}
	lockPath := filepath.Join(legacy, "locks", "scheduler.lock")
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o755); err != nil {
		return legacy
	}
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return legacy
	}
	defer func() { _ = lock.Close() }()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return legacy
	}
	defer func() { _ = unix.Flock(int(lock.Fd()), unix.LOCK_UN) }()
	if err := os.Rename(legacy, readable); err != nil {
		return legacy
	}
	if err := os.Symlink(filepath.Base(readable), legacy); err != nil {
		return readable
	}
	return readable
}

func ValidateName(name string) error {
	runes := []rune(name)
	if name != strings.TrimSpace(name) || len(runes) == 0 || len(runes) > 80 || strings.HasSuffix(name, ".") || name == "." || name == ".." {
		return fmt.Errorf("cron name must be 1 to 80 Unicode letters or numbers, dots, underscores, or hyphens and start with a letter or number")
	}
	for index, character := range runes {
		valid := unicode.IsLetter(character) || unicode.IsNumber(character)
		if index > 0 && (character == '.' || character == '_' || character == '-') {
			valid = true
		}
		if !valid {
			return fmt.Errorf("cron name contains a character that is not supported in directory names")
		}
	}
	base := strings.ToUpper(strings.SplitN(name, ".", 2)[0])
	if base == "CON" || base == "PRN" || base == "AUX" || base == "NUL" ||
		(len(base) == 4 && (strings.HasPrefix(base, "COM") || strings.HasPrefix(base, "LPT")) && base[3] >= '1' && base[3] <= '9') {
		return fmt.Errorf("cron name %q is reserved on supported filesystems", name)
	}
	return nil
}

func ValidateDefinition(def Definition) error {
	if err := ValidateName(def.Name); err != nil {
		return err
	}
	if len(strings.Fields(def.Expression)) != 5 {
		return errors.New("cron expression must have exactly five fields")
	}
	if _, err := cron.ParseStandard(def.Expression); err != nil {
		return fmt.Errorf("invalid cron expression: %w", err)
	}
	if _, err := time.LoadLocation(def.Timezone); err != nil {
		return fmt.Errorf("invalid IANA timezone %q: %w", def.Timezone, err)
	}
	if def.Timezone == "Local" {
		return errors.New("timezone must be an IANA name, not Local")
	}
	if strings.TrimSpace(def.Prompt) == "" {
		return errors.New("cron prompt must not be empty")
	}
	return nil
}

func (s *Store) Create(ctx context.Context, def Definition) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := ValidateDefinition(def); err != nil {
		return err
	}
	release, err := s.AcquireCronLock(ctx, def.Name)
	if err != nil {
		return err
	}
	defer release()
	if def.CreatedAt.IsZero() {
		def.CreatedAt = time.Now().UTC()
	}
	root := filepath.Join(s.projectRoot, definitionsDir)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return err
	}
	finalDir := filepath.Join(root, def.Name)
	if _, err := os.Lstat(finalDir); err == nil {
		return fmt.Errorf("%w: %q", ErrAlreadyExists, def.Name)
	} else if !os.IsNotExist(err) {
		return err
	}
	tmpDir, err := os.MkdirTemp(root, "."+def.Name+".tmp-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()
	data, err := yaml.Marshal(def)
	if err != nil {
		return err
	}
	if err := fsutil.WriteFileAtomic(filepath.Join(tmpDir, "cron.yaml"), data, 0o644); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if _, err := os.Lstat(finalDir); err == nil {
		return fmt.Errorf("%w: %q", ErrAlreadyExists, def.Name)
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(tmpDir, finalDir); err != nil {
		if _, statErr := os.Lstat(finalDir); statErr == nil {
			return fmt.Errorf("%w: %q", ErrAlreadyExists, def.Name)
		}
		return err
	}
	return nil
}

func (s *Store) List(ctx context.Context) ([]Definition, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	root := filepath.Join(s.projectRoot, definitionsDir)
	entries, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return []Definition{}, nil
	}
	if err != nil {
		return nil, err
	}
	definitions := make([]Definition, 0, len(entries))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		if err := ValidateName(entry.Name()); err != nil {
			continue
		}
		path := filepath.Join(root, entry.Name(), "cron.yaml")
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("cron definition %q is not a regular file", entry.Name())
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		var def Definition
		if err := yaml.Unmarshal(data, &def); err != nil {
			return nil, fmt.Errorf("read cron %q: %w", entry.Name(), err)
		}
		if def.Name != entry.Name() {
			return nil, fmt.Errorf("cron directory %q does not match definition name %q", entry.Name(), def.Name)
		}
		if err := ValidateDefinition(def); err != nil {
			return nil, fmt.Errorf("cron %q: %w", def.Name, err)
		}
		definitions = append(definitions, def)
	}
	sort.Slice(definitions, func(i, j int) bool { return definitions[i].Name < definitions[j].Name })
	return definitions, nil
}

func (s *Store) Find(ctx context.Context, name string) (Definition, error) {
	if err := ValidateName(name); err != nil {
		return Definition{}, err
	}
	definitions, err := s.List(ctx)
	if err != nil {
		return Definition{}, err
	}
	for _, def := range definitions {
		if def.Name == name {
			return def, nil
		}
	}
	return Definition{}, fmt.Errorf("%w: %q", ErrNotFound, name)
}

func (s *Store) Delete(ctx context.Context, name string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := ValidateName(name); err != nil {
		return err
	}
	release, err := s.AcquireCronLock(ctx, name)
	if err != nil {
		return err
	}
	defer release()
	definitionDir := filepath.Join(s.projectRoot, definitionsDir, name)
	info, err := os.Lstat(definitionDir)
	if os.IsNotExist(err) {
		return fmt.Errorf("%w: %q", ErrNotFound, name)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("cron path %q is not a directory", name)
	}
	if err := os.RemoveAll(definitionDir); err != nil {
		return err
	}
	if err := os.Remove(s.statePath(name)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func (s *Store) SaveRun(run Run) error {
	if err := ValidateName(run.Name); err != nil {
		return err
	}
	if run.ID == "" || run.ScheduledAt.IsZero() || run.StartedAt.IsZero() {
		return errors.New("cron run identity and timestamps are required")
	}
	data, err := yaml.Marshal(run)
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(s.runPath(run.Name, run.ID), data, 0o644)
}

func (s *Store) ListRuns(ctx context.Context, name string, limit int) ([]Run, error) {
	if name != "" {
		if err := ValidateName(name); err != nil {
			return nil, err
		}
	}
	root := filepath.Join(s.runtimeRoot, "runs")
	nameDirs := []string{}
	if name != "" {
		nameDirs = append(nameDirs, name)
	} else {
		entries, err := os.ReadDir(root)
		if os.IsNotExist(err) {
			return []Run{}, nil
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			if entry.IsDir() {
				nameDirs = append(nameDirs, entry.Name())
			}
		}
	}
	runs := make([]Run, 0)
	for _, dirName := range nameDirs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entries, err := os.ReadDir(filepath.Join(root, dirName))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			if entry.IsDir() || filepath.Ext(entry.Name()) != ".yaml" {
				continue
			}
			data, err := os.ReadFile(filepath.Join(root, dirName, entry.Name()))
			if err != nil {
				return nil, err
			}
			var run Run
			if err := yaml.Unmarshal(data, &run); err != nil {
				return nil, fmt.Errorf("read cron run %q: %w", entry.Name(), err)
			}
			runs = append(runs, run)
		}
	}
	sort.Slice(runs, func(i, j int) bool { return runs[i].ScheduledAt.After(runs[j].ScheduledAt) })
	if limit > 0 && len(runs) > limit {
		runs = runs[:limit]
	}
	return runs, nil
}

func (s *Store) ListArchivedSessionsSince(ctx context.Context, since time.Time) ([]Run, error) {
	root := filepath.Join(s.runtimeRoot, "runs")
	nameDirs, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return []Run{}, nil
	}
	if err != nil {
		return nil, err
	}
	runs := make([]Run, 0)
	for _, dir := range nameDirs {
		if !dir.IsDir() {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(root, dir.Name()))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if entry.IsDir() || filepath.Ext(entry.Name()) != ".yaml" {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				return nil, err
			}
			if info.ModTime().Before(since) {
				continue
			}
			data, err := os.ReadFile(filepath.Join(root, dir.Name(), entry.Name()))
			if err != nil {
				return nil, err
			}
			var run Run
			if err := yaml.Unmarshal(data, &run); err != nil {
				return nil, fmt.Errorf("read cron run %q: %w", entry.Name(), err)
			}
			if run.ArchivedAt != nil && run.SessionID != nil {
				runs = append(runs, run)
			}
		}
	}
	return runs, nil
}

func (s *Store) FindRun(name, runID string) (Run, error) {
	if err := ValidateName(name); err != nil {
		return Run{}, err
	}
	if strings.TrimSpace(runID) == "" || strings.ContainsAny(runID, `/\\`) || runID == "." || runID == ".." {
		return Run{}, errors.New("invalid cron run ID")
	}
	data, err := os.ReadFile(s.runPath(name, runID))
	if err != nil {
		return Run{}, err
	}
	var run Run
	if err := yaml.Unmarshal(data, &run); err != nil {
		return Run{}, err
	}
	return run, nil
}

func (s *Store) SaveState(name string, state State) error {
	if err := ValidateName(name); err != nil {
		return err
	}
	data, err := yaml.Marshal(state)
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(s.statePath(name), data, 0o644)
}

func (s *Store) LoadState(name string) (State, error) {
	if err := ValidateName(name); err != nil {
		return State{}, err
	}
	data, err := os.ReadFile(s.statePath(name))
	if os.IsNotExist(err) {
		return State{}, nil
	}
	if err != nil {
		return State{}, err
	}
	var state State
	if err := yaml.Unmarshal(data, &state); err != nil {
		return State{}, err
	}
	return state, nil
}

func (s *Store) AcquireSchedulerLock() (func(), error) {
	path := filepath.Join(s.runtimeRoot, "locks", "scheduler.lock")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		_ = file.Close()
		if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
			return nil, fmt.Errorf("%w for project %q", ErrSchedulerLocked, s.projectName)
		}
		return nil, err
	}
	return func() {
		_ = unix.Flock(int(file.Fd()), unix.LOCK_UN)
		_ = file.Close()
	}, nil
}

// AcquireCronLock serializes definition changes and the start decision for one
// cron across services sharing this project's runtime directory.
func (s *Store) AcquireCronLock(ctx context.Context, name string) (func(), error) {
	if err := ValidateName(name); err != nil {
		return nil, err
	}
	path := filepath.Join(s.runtimeRoot, "locks", "crons", name+".lock")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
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

func (s *Store) statePath(name string) string {
	return filepath.Join(s.runtimeRoot, "state", name+".yaml")
}

func (s *Store) runPath(name, runID string) string {
	return filepath.Join(s.runtimeRoot, "runs", name, runID+".yaml")
}

func NextRunAt(def Definition, now time.Time) (time.Time, error) {
	schedule, err := cron.ParseStandard(def.Expression)
	if err != nil {
		return time.Time{}, err
	}
	location, err := time.LoadLocation(def.Timezone)
	if err != nil {
		return time.Time{}, err
	}
	return schedule.Next(now.In(location)), nil
}
