package main

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/syunkitada/myaitoolbox/mycodex-token-collector/codextokenusage"
)

func TestRunRecordsPostModelRequestWithoutServer(t *testing.T) {
	stateHome := t.TempDir()
	t.Setenv("XDG_STATE_HOME", stateHome)
	input := `{"hook_event_name":"PostModelRequest","session_id":"session-1","model":"gpt-6","status":"completed","token_usage":{"input_tokens":10,"output_tokens":2,"total_tokens":12}}`
	if err := run(strings.NewReader(input), time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	root, err := codextokenusage.DefaultRoot()
	if err != nil {
		t.Fatal(err)
	}
	records, err := codextokenusage.NewStore(root).ReadLastDays(time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC), 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 || records[0].SessionID != "session-1" {
		t.Fatalf("records = %#v, want one session-1 record", records)
	}
}

func TestRunIgnoresOtherEvents(t *testing.T) {
	stateHome := t.TempDir()
	t.Setenv("XDG_STATE_HOME", stateHome)
	if err := run(strings.NewReader(`{"hook_event_name":"Stop","session_id":"session-1"}`), time.Now()); err != nil {
		t.Fatal(err)
	}
	root, err := codextokenusage.DefaultRoot()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatalf("collector created store for unrelated event: stat err = %v", err)
	}
}
