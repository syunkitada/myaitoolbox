package entrypoint

import (
	"bufio"
	"encoding/json"
	"os"
	"testing"
)

func TestListCodexThreadTitlesMatchesSessionIDs(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()

	process := &codexAppServerProcess{stdin: writer, done: make(chan struct{}), pending: make(map[string]chan codexRPCResult)}
	responseDone := make(chan error, 1)
	go func() {
		line, readErr := bufio.NewReader(reader).ReadBytes('\n')
		if readErr != nil {
			responseDone <- readErr
			return
		}
		var request struct {
			ID json.RawMessage `json:"id"`
		}
		if err := json.Unmarshal(line, &request); err != nil {
			responseDone <- err
			return
		}
		response, err := json.Marshal(map[string]any{
			"id": request.ID,
			"result": map[string]any{"data": []map[string]any{
				{"id": "named-session", "name": "Review token usage"},
				{"id": "preview-session", "preview": "Explain the weekly totals"},
			}, "nextCursor": nil},
		})
		if err == nil {
			process.handleRPCMessage(response)
		}
		responseDone <- err
	}()

	titles := listCodexThreadTitles(t.Context(), process, map[string]struct{}{
		"named-session":   {},
		"preview-session": {},
	})
	if err := <-responseDone; err != nil {
		t.Fatal(err)
	}
	if titles["named-session"] != "Review token usage" {
		t.Fatalf("named session title = %q", titles["named-session"])
	}
	if titles["preview-session"] != "Explain the weekly totals" {
		t.Fatalf("preview title = %q", titles["preview-session"])
	}
}
