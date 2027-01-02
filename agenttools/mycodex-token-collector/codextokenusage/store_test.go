package codextokenusage

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseHookKeepsOnlyUsageFields(t *testing.T) {
	now := time.Date(2027, 1, 2, 3, 4, 5, 0, time.FixedZone("JST", 9*60*60))
	input := `{"hook_event_name":"PostModelRequest","session_id":"sess-1","turn_id":"turn-1","agent_id":"agent-1","agent_type":"explorer","model":"gpt-6","status":"completed","error":"secret error","cwd":"/secret/path","transcript_path":"/secret/transcript","prompt":"secret prompt","token_usage":{"input_tokens":100,"cached_input_tokens":30,"cache_write_input_tokens":5,"output_tokens":20,"reasoning_output_tokens":8,"total_tokens":120}}`

	record, err := ParseHook(strings.NewReader(input), now)
	if err != nil {
		t.Fatal(err)
	}
	if record == nil {
		t.Fatal("expected record")
	}
	if record.ObservedAt.Location() != time.UTC || record.ObservedAt.Hour() != 18 {
		t.Fatalf("ObservedAt = %v, want UTC-normalized time", record.ObservedAt)
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	text := string(encoded)
	for _, forbidden := range []string{"secret error", "secret/path", "secret/transcript", "secret prompt"} {
		if strings.Contains(text, forbidden) {
			t.Errorf("record leaked %q: %s", forbidden, text)
		}
	}
	if !strings.Contains(text, `"total_tokens":120`) || !strings.Contains(text, `"agent_id":"agent-1"`) {
		t.Fatalf("record omitted expected usage fields: %s", text)
	}
}

func TestParseHookSkipsOtherEventsAndPreservesMissingUsage(t *testing.T) {
	record, err := ParseHook(strings.NewReader(`{"hook_event_name":"Stop","session_id":"sess-1"}`), time.Now())
	if err != nil || record != nil {
		t.Fatalf("ParseHook(other event) = (%v, %v), want (nil, nil)", record, err)
	}
	record, err = ParseHook(strings.NewReader(`{"hook_event_name":"PostModelRequest","session_id":"sess-1","token_usage":null}`), time.Now())
	if err != nil || record == nil || record.TokenUsage != nil {
		t.Fatalf("ParseHook(missing usage) = (%v, %v), want record with nil usage", record, err)
	}
}

func TestParseHookRejectsInvalidInput(t *testing.T) {
	tests := []struct {
		name  string
		input string
	}{
		{name: "missing session", input: `{"hook_event_name":"PostModelRequest"}`},
		{name: "negative count", input: `{"hook_event_name":"PostModelRequest","session_id":"s","token_usage":{"input_tokens":-1}}`},
		{name: "oversized", input: `{"hook_event_name":"PostModelRequest","session_id":"s","padding":"` + strings.Repeat("x", MaxInputSize) + `"}`},
		{name: "malformed", input: `{`},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := ParseHook(strings.NewReader(test.input), time.Now()); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestStoreAppendAndReadLastDays(t *testing.T) {
	root := t.TempDir()
	store := NewStore(root)
	now := time.Date(2027, 1, 2, 23, 0, 0, 0, time.UTC)
	old := now.AddDate(0, 0, -8)
	for _, record := range []Record{
		{Version: Version, ObservedAt: now, SessionID: "new", TokenUsage: &TokenCounts{TotalTokens: int64Ptr(20)}},
		{Version: Version, ObservedAt: old, SessionID: "old", TokenUsage: &TokenCounts{TotalTokens: int64Ptr(40)}},
	} {
		if err := store.Append(record); err != nil {
			t.Fatal(err)
		}
	}
	records, err := store.ReadLastDays(now, 7)
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 || records[0].SessionID != "new" {
		t.Fatalf("ReadLastDays() = %#v, want only new record", records)
	}
	info, err := os.Stat(filepath.Join(root, "days", "2027-01-02.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("file mode = %o, want 600", info.Mode().Perm())
	}
	info, err = os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("directory mode = %o, want 700", info.Mode().Perm())
	}
	info, err = os.Stat(filepath.Join(root, "days"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("days directory mode = %o, want 700", info.Mode().Perm())
	}
}

func TestStoreConcurrentAppendsProduceValidLines(t *testing.T) {
	root := t.TempDir()
	store := NewStore(root)
	now := time.Now().UTC()
	const workers = 24
	var wg sync.WaitGroup
	errCh := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errCh <- store.Append(Record{Version: Version, ObservedAt: now, SessionID: "session", TokenUsage: &TokenCounts{TotalTokens: int64Ptr(1)}})
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		if err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(root, "days", now.Format("2006-01-02")+".jsonl")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if count := bytes.Count(data, []byte("\n")); count != workers {
		t.Fatalf("line count = %d, want %d", count, workers)
	}
	if _, err := store.ReadLastDays(now, 1); err != nil {
		t.Fatalf("ReadLastDays() after concurrent appends: %v", err)
	}
}

func TestStorePrunesRecordsOlderThanThirtyDays(t *testing.T) {
	root := t.TempDir()
	store := NewStore(root)
	now := time.Date(2027, 1, 31, 12, 0, 0, 0, time.UTC)
	old := now.AddDate(0, 0, -(retentionDays + 1))
	for _, record := range []Record{
		{Version: Version, ObservedAt: old, SessionID: "old"},
		{Version: Version, ObservedAt: now, SessionID: "new"},
	} {
		if err := store.Append(record); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "days", old.Format("2006-01-02")+".jsonl")); !os.IsNotExist(err) {
		t.Fatalf("old daily file was not pruned: %v", err)
	}
}

func int64Ptr(value int64) *int64 { return &value }
