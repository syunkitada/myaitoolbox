package codextokenusage

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	Version       = 1
	MaxInputSize  = 64 << 10
	MaxLineSize   = 64 << 10
	retentionDays = 30
)

// TokenCounts preserves absent counts as nil. Cache and reasoning fields are
// subsets of input/output and must not be added to TotalTokens.
type TokenCounts struct {
	InputTokens           *int64 `json:"input_tokens,omitempty"`
	CachedInputTokens     *int64 `json:"cached_input_tokens,omitempty"`
	CacheWriteInputTokens *int64 `json:"cache_write_input_tokens,omitempty"`
	OutputTokens          *int64 `json:"output_tokens,omitempty"`
	ReasoningOutputTokens *int64 `json:"reasoning_output_tokens,omitempty"`
	TotalTokens           *int64 `json:"total_tokens,omitempty"`
}

type HookInput struct {
	HookEventName string       `json:"hook_event_name"`
	SessionID     string       `json:"session_id"`
	TurnID        string       `json:"turn_id"`
	AgentID       string       `json:"agent_id"`
	AgentType     string       `json:"agent_type"`
	Model         string       `json:"model"`
	Status        string       `json:"status"`
	TokenUsage    *TokenCounts `json:"token_usage"`
	// Error and all other hook fields are intentionally ignored.
}

type Record struct {
	Version    int          `json:"version"`
	ObservedAt time.Time    `json:"observed_at"`
	SessionID  string       `json:"session_id"`
	TurnID     string       `json:"turn_id,omitempty"`
	AgentID    string       `json:"agent_id,omitempty"`
	AgentType  string       `json:"agent_type,omitempty"`
	Model      string       `json:"model,omitempty"`
	Status     string       `json:"status,omitempty"`
	TokenUsage *TokenCounts `json:"token_usage,omitempty"`
}

// ParseHook validates the bounded input and returns a record only for a
// PostModelRequest event. Fields unrelated to token accounting are discarded.
func ParseHook(input io.Reader, now time.Time) (*Record, error) {
	data, err := io.ReadAll(io.LimitReader(input, MaxInputSize+1))
	if err != nil {
		return nil, fmt.Errorf("read hook input: %w", err)
	}
	if len(data) > MaxInputSize {
		return nil, errors.New("hook input is too large")
	}
	var event HookInput
	if err := json.Unmarshal(data, &event); err != nil {
		return nil, fmt.Errorf("decode hook input: %w", err)
	}
	if event.HookEventName != "PostModelRequest" {
		return nil, nil
	}
	if strings.TrimSpace(event.SessionID) == "" {
		return nil, errors.New("PostModelRequest is missing session_id")
	}
	if event.TokenUsage != nil {
		if err := validateCounts(event.TokenUsage); err != nil {
			return nil, err
		}
	}
	return &Record{
		Version:    Version,
		ObservedAt: now.UTC(),
		SessionID:  event.SessionID,
		TurnID:     event.TurnID,
		AgentID:    event.AgentID,
		AgentType:  event.AgentType,
		Model:      event.Model,
		Status:     event.Status,
		TokenUsage: event.TokenUsage,
	}, nil
}

func validateCounts(counts *TokenCounts) error {
	for name, count := range map[string]*int64{
		"input_tokens":             counts.InputTokens,
		"cached_input_tokens":      counts.CachedInputTokens,
		"cache_write_input_tokens": counts.CacheWriteInputTokens,
		"output_tokens":            counts.OutputTokens,
		"reasoning_output_tokens":  counts.ReasoningOutputTokens,
		"total_tokens":             counts.TotalTokens,
	} {
		if count != nil && (*count < 0 || *count > 1_000_000_000_000) {
			return fmt.Errorf("token_usage.%s is out of range", name)
		}
	}
	return nil
}

type Store struct {
	root string
}

func NewStore(root string) *Store { return &Store{root: root} }

func DefaultRoot() (string, error) {
	stateHome := strings.TrimSpace(os.Getenv("XDG_STATE_HOME"))
	if stateHome == "" || !filepath.IsAbs(stateHome) {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return "", errors.New("cannot determine state directory")
		}
		stateHome = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(stateHome, "myaitoolbox", "mybox", "codex-token-usage"), nil
}

func (s *Store) Append(record Record) error {
	if s.root == "" {
		return errors.New("token usage store path is empty")
	}
	if record.Version != Version || record.SessionID == "" {
		return errors.New("invalid token usage record")
	}
	if record.ObservedAt.IsZero() {
		return errors.New("token usage record is missing observed_at")
	}
	if record.TokenUsage != nil {
		if err := validateCounts(record.TokenUsage); err != nil {
			return err
		}
	}
	daysDir := filepath.Join(s.root, "days")
	if err := os.MkdirAll(daysDir, 0o700); err != nil {
		return fmt.Errorf("create token usage directory: %w", err)
	}
	if err := os.Chmod(s.root, 0o700); err != nil {
		return fmt.Errorf("secure token usage directory: %w", err)
	}
	if err := os.Chmod(daysDir, 0o700); err != nil {
		return fmt.Errorf("secure token usage days directory: %w", err)
	}
	lock, err := os.OpenFile(filepath.Join(s.root, ".lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return fmt.Errorf("open token usage lock: %w", err)
	}
	defer func() { _ = lock.Close() }()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX); err != nil {
		return fmt.Errorf("lock token usage store: %w", err)
	}
	defer func() { _ = unix.Flock(int(lock.Fd()), unix.LOCK_UN) }()
	if err := lock.Chmod(0o600); err != nil {
		return fmt.Errorf("secure token usage lock: %w", err)
	}

	path := filepath.Join(s.root, "days", record.ObservedAt.UTC().Format("2006-01-02")+".jsonl")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open token usage log: %w", err)
	}
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return fmt.Errorf("secure token usage log: %w", err)
	}
	data, err := json.Marshal(record)
	if err == nil {
		data = append(data, '\n')
		_, err = file.Write(data)
	}
	closeErr := file.Close()
	if err != nil {
		return fmt.Errorf("append token usage log: %w", err)
	}
	if closeErr != nil {
		return fmt.Errorf("close token usage log: %w", closeErr)
	}
	s.prune(record.ObservedAt.UTC())
	return nil
}

func (s *Store) prune(now time.Time) {
	directory := filepath.Join(s.root, "days")
	entries, err := os.ReadDir(directory)
	if err != nil {
		return
	}
	cutoff := now.UTC().AddDate(0, 0, -retentionDays)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".jsonl") {
			continue
		}
		date, err := time.Parse("2006-01-02", strings.TrimSuffix(entry.Name(), ".jsonl"))
		if err == nil && date.Before(cutoff) {
			_ = os.Remove(filepath.Join(directory, entry.Name()))
		}
	}
}

func (s *Store) ReadLastDays(now time.Time, days int) ([]Record, error) {
	if days < 1 || days > 31 {
		return nil, errors.New("days must be between 1 and 31")
	}
	if _, err := os.Stat(filepath.Join(s.root, "days")); os.IsNotExist(err) {
		return []Record{}, nil
	} else if err != nil {
		return nil, fmt.Errorf("stat token usage directory: %w", err)
	}
	lock, err := os.Open(filepath.Join(s.root, ".lock"))
	if os.IsNotExist(err) {
		return []Record{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open token usage lock: %w", err)
	}
	defer func() { _ = lock.Close() }()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_SH); err != nil {
		return nil, fmt.Errorf("lock token usage store for reading: %w", err)
	}
	defer func() { _ = unix.Flock(int(lock.Fd()), unix.LOCK_UN) }()
	var records []Record
	utcNow := now.UTC()
	for offset := days - 1; offset >= 0; offset-- {
		date := utcNow.AddDate(0, 0, -offset).Format("2006-01-02")
		path := filepath.Join(s.root, "days", date+".jsonl")
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("stat token usage log: %w", err)
		}
		if !info.Mode().IsRegular() || info.Size() > 64<<20 {
			return nil, fmt.Errorf("invalid token usage log file: %s", date)
		}
		file, err := os.Open(path)
		if err != nil {
			return nil, fmt.Errorf("open token usage log: %w", err)
		}
		scanner := bufio.NewScanner(file)
		scanner.Buffer(make([]byte, 0, 4096), MaxLineSize)
		for scanner.Scan() {
			var record Record
			if err := json.Unmarshal(scanner.Bytes(), &record); err != nil || record.Version != Version || record.SessionID == "" || record.ObservedAt.IsZero() {
				continue
			}
			if record.ObservedAt.After(utcNow.Add(time.Hour)) {
				continue
			}
			record.ObservedAt = record.ObservedAt.UTC()
			records = append(records, record)
		}
		readErr := scanner.Err()
		closeErr := file.Close()
		if readErr != nil {
			return nil, fmt.Errorf("read token usage log: %w", readErr)
		}
		if closeErr != nil {
			return nil, fmt.Errorf("close token usage log: %w", closeErr)
		}
	}
	sort.Slice(records, func(i, j int) bool { return records[i].ObservedAt.Before(records[j].ObservedAt) })
	return records, nil
}
