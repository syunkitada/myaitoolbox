package entrypoint

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestStartCodexAppServerDaemon(t *testing.T) {
	binDir := t.TempDir()
	codexPath := filepath.Join(binDir, "codex")
	script := `#!/bin/sh
case "$3" in
  start) exit 0 ;;
  version) printf '%s\n' '{"status":"running","socketPath":"/tmp/codex-control.sock"}' ;;
  *) exit 1 ;;
esac
`
	if err := os.WriteFile(codexPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	socketPath, err := startCodexAppServerDaemon(context.Background(), codexPath, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if socketPath != "/tmp/codex-control.sock" {
		t.Fatalf("daemon socket path = %q, want the path reported by Codex", socketPath)
	}
}

func TestDialCodexAppServerSocket(t *testing.T) {
	socketPath := filepath.Join(t.TempDir(), "app-server.sock")
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_, request, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var message codexRPCMessage
		if json.Unmarshal(request, &message) != nil || message.Method != "initialize" {
			return
		}
		_ = conn.WriteJSON(map[string]any{"id": message.ID, "result": map[string]string{"ready": "yes"}})
	}))
	server.Listener = listener
	server.Start()
	defer server.Close()

	conn, err := dialCodexAppServerSocket(context.Background(), socketPath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if err := conn.WriteJSON(map[string]any{"id": 1, "method": "initialize", "params": map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	if err := conn.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	_, response, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var message codexRPCMessage
	if err := json.Unmarshal(response, &message); err != nil {
		t.Fatal(err)
	}
	if message.Result == nil || !strings.Contains(string(message.Result), `"ready":"yes"`) {
		t.Fatalf("unexpected app-server socket response: %s", response)
	}
}

func TestCodexPathWithinProject(t *testing.T) {
	root := t.TempDir()
	nested := filepath.Join(root, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if !codexPathWithinProject(root, root) {
		t.Fatal("project root should be within itself")
	}
	if !codexPathWithinProject(root, nested) {
		t.Fatal("nested directory should be within the project")
	}
	if codexPathWithinProject(root, outside) {
		t.Fatal("sibling directory should not be within the project")
	}
	if codexPathWithinProject(root, filepath.Join(root, "missing")) {
		t.Fatal("nonexistent paths should not be trusted")
	}

	link := filepath.Join(root, "outside-link")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlinks are unavailable: %v", err)
	}
	if codexPathWithinProject(root, link) {
		t.Fatal("symlink target outside the project should not be within the project")
	}
}

func TestCodexPathWithinProjectCaseInsensitiveFilesystemAlias(t *testing.T) {
	root := t.TempDir()
	projectDir := filepath.Join(root, "MixedCaseProject")
	if err := os.Mkdir(projectDir, 0o755); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(projectDir, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}

	caseVariant := filepath.Join(root, strings.ToLower(filepath.Base(projectDir)))
	projectInfo, err := os.Stat(projectDir)
	if err != nil {
		t.Fatal(err)
	}
	variantInfo, err := os.Stat(caseVariant)
	if err != nil || !os.SameFile(projectInfo, variantInfo) {
		t.Skip("temporary directory is on a case-sensitive filesystem")
	}

	if !codexPathWithinProject(projectDir, caseVariant) {
		t.Fatal("case-only alias of the project directory should be within the project")
	}
	if !codexPathWithinProject(projectDir, filepath.Join(caseVariant, "nested")) {
		t.Fatal("nested path through a case-only alias should be within the project")
	}
}

func TestDeleteAllCodexThreadsIncludesArchivedAndBeyondGlobalScanLimit(t *testing.T) {
	server, app := newTestServer(t)
	outsideDir := t.TempDir()
	deletedFile := filepath.Join(t.TempDir(), "deleted-threads.txt")
	installBulkDeleteFakeCodexAppServer(t, server, app.Project.Path, outsideDir, deletedFile)

	rec := do(t, server, http.MethodDelete, "/api/codex/threads", nil, "X-Project", "test")
	if rec.Code != http.StatusOK {
		t.Fatalf("bulk Codex delete status = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var response struct {
		OK               bool     `json:"ok"`
		DeletedThreadIDs []string `json:"deleted_thread_ids"`
		Error            string   `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if !response.OK || response.Error != "" {
		t.Fatalf("bulk Codex delete response = %+v", response)
	}
	want := []string{"deep-project-thread", "exec-project-thread", "archived-project-thread"}
	if !reflect.DeepEqual(response.DeletedThreadIDs, want) {
		t.Fatalf("deleted thread ids = %v, want %v", response.DeletedThreadIDs, want)
	}
	deleted, err := os.ReadFile(deletedFile)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Fields(string(deleted)); !reflect.DeepEqual(got, want) {
		t.Fatalf("app-server deleted ids = %v, want %v", got, want)
	}
}

func TestDeleteAllCodexThreadsReportsPartialFailure(t *testing.T) {
	server, app := newTestServer(t)
	deletedFile := filepath.Join(t.TempDir(), "deleted-threads.txt")
	installBulkDeleteFakeCodexAppServer(t, server, app.Project.Path, t.TempDir(), deletedFile)
	t.Setenv("MYBOX_TEST_FAIL_DELETE", "archived-project-thread")

	rec := do(t, server, http.MethodDelete, "/api/codex/threads", nil, "X-Project", "test")
	if rec.Code != http.StatusOK {
		t.Fatalf("bulk Codex delete status = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var response struct {
		OK               bool     `json:"ok"`
		DeletedThreadIDs []string `json:"deleted_thread_ids"`
		Error            string   `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.OK || response.Error == "" || !reflect.DeepEqual(response.DeletedThreadIDs, []string{"deep-project-thread", "exec-project-thread"}) {
		t.Fatalf("partial bulk Codex delete response = %+v", response)
	}
}

func TestUnarchiveCodexThreadAcceptsArchivedProjectThread(t *testing.T) {
	server, app := newTestServer(t)
	called := filepath.Join(t.TempDir(), "unarchived.txt")
	installUnarchiveFakeCodexAppServer(t, server, app.Project.Path, called)

	rec := do(t, server, http.MethodPost, "/api/codex/threads/archived-thread/unarchive", nil, "X-Project", "test")
	if rec.Code != http.StatusOK {
		t.Fatalf("unarchive status = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var response map[string]bool
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil || !response["ok"] {
		t.Fatalf("unarchive response = %s, error = %v", rec.Body.String(), err)
	}
	data, err := os.ReadFile(called)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "archived-thread\n" {
		t.Fatalf("unarchived thread ids = %q", data)
	}
}

func installUnarchiveFakeCodexAppServer(t *testing.T, server *Server, projectDir, called string) {
	t.Helper()
	server.codexAppServer.stdioTransport = true
	binDir := t.TempDir()
	script := `#!/bin/sh
if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then
  if [ "$3" = "version" ]; then printf '%s\n' '{"status":"running","socketPath":"/tmp/codex-test.sock"}'; fi
  exit 0
fi
while IFS= read -r line; do
  request_id=$(printf '%s\n' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"id":%s,"result":{}}\n' "$request_id" ;;
    *'"method":"thread/list"'*)
      case "$line" in
        *'"archived":true'*) printf '{"id":%s,"result":{"data":[{"id":"archived-thread","cwd":"%s"}],"nextCursor":null}}\n' "$request_id" "$MYBOX_TEST_PROJECT" ;;
        *) printf '{"id":%s,"result":{"data":[],"nextCursor":null}}\n' "$request_id" ;;
      esac
      ;;
    *'"method":"thread/unarchive"'*)
      thread_id=$(printf '%s\n' "$line" | sed -E 's/.*"threadId":"([^"]+)".*/\1/')
      printf '%s\n' "$thread_id" >> "$MYBOX_TEST_UNARCHIVED_FILE"
      printf '{"id":%s,"result":{"thread":{"id":"%s"}}}\n' "$request_id" "$thread_id"
      ;;
  esac
done
`
	codexPath := filepath.Join(binDir, "codex")
	if err := os.WriteFile(codexPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("MYBOX_TEST_PROJECT", projectDir)
	t.Setenv("MYBOX_TEST_UNARCHIVED_FILE", called)
}

func TestCodexPathWithinProjectRejectsCaseDistinctSibling(t *testing.T) {
	parent := t.TempDir()
	projectDir := filepath.Join(parent, "MixedCaseProject")
	sibling := filepath.Join(parent, "mixedcaseproject")
	if err := os.Mkdir(projectDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(sibling, 0o755); err != nil {
		if errors.Is(err, os.ErrExist) {
			t.Skip("filesystem does not allow case-distinct sibling directories")
		}
		t.Fatal(err)
	}

	if codexPathWithinProject(projectDir, sibling) {
		t.Fatal("case-distinct sibling directory should not be within the project")
	}
}

func TestSupportedCodexServerRequest(t *testing.T) {
	for _, method := range []string{
		"item/commandExecution/requestApproval",
		"item/fileChange/requestApproval",
		"item/permissions/requestApproval",
		"item/tool/requestUserInput",
	} {
		if !supportedCodexServerRequest(method) {
			t.Errorf("expected %q to be supported", method)
		}
	}
	if supportedCodexServerRequest("item/tool/call") {
		t.Fatal("dynamic tool calls must not be accepted as approval requests")
	}
}

func TestNormalizeCodexRequestID(t *testing.T) {
	tests := []struct {
		name string
		id   string
		want string
	}{
		{name: "number", id: `42`, want: "42"},
		{name: "string", id: `"req-1"`, want: "req-1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := normalizeCodexRequestID([]byte(tt.id)); got != tt.want {
				t.Fatalf("normalizeCodexRequestID() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestIsCodexActiveWriterConflict(t *testing.T) {
	if !isCodexActiveWriterConflict(errors.New("codex app-server: thread 01abc already has an active writer")) {
		t.Fatal("active writer conflicts should be recognized")
	}
	if isCodexActiveWriterConflict(errors.New("codex app-server: thread not found")) {
		t.Fatal("unrelated app-server errors should not be treated as writer conflicts")
	}
}

func TestResolveCodexWorkingDirectory(t *testing.T) {
	projectDir := t.TempDir()
	childDir := filepath.Join(projectDir, "web")
	if err := os.Mkdir(childDir, 0o700); err != nil {
		t.Fatal(err)
	}
	filePath := filepath.Join(projectDir, "README.md")
	if err := os.WriteFile(filePath, []byte("readme"), 0o600); err != nil {
		t.Fatal(err)
	}

	got, err := resolveCodexWorkingDirectory(projectDir, childDir)
	if err != nil || got != childDir {
		t.Fatalf("resolveCodexWorkingDirectory() = %q, %v; want %q, nil", got, err, childDir)
	}
	for _, candidate := range []string{t.TempDir(), filePath, filepath.Join(projectDir, "missing"), "web"} {
		if _, err := resolveCodexWorkingDirectory(projectDir, candidate); err == nil {
			t.Errorf("resolveCodexWorkingDirectory(%q) succeeded, want an error", candidate)
		}
	}
}

func TestCodexPromptStartsTurnInRequestedWorkingDirectory(t *testing.T) {
	server, app := newTestServer(t)
	childDir := filepath.Join(app.Project.Path, "web")
	if err := os.Mkdir(childDir, 0o700); err != nil {
		t.Fatal(err)
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()
	process := &codexAppServerProcess{
		stdin:   writer,
		done:    make(chan struct{}),
		pending: make(map[string]chan codexRPCResult),
		manager: server.codexAppServer,
	}
	requests := make(chan error, 1)
	go func() {
		lines := bufio.NewReader(reader)
		for index := 0; index < 2; index++ {
			line, readErr := lines.ReadBytes('\n')
			if readErr != nil {
				requests <- readErr
				return
			}
			var request struct {
				ID     json.RawMessage `json:"id"`
				Method string          `json:"method"`
				Params struct {
					CWD string `json:"cwd"`
				} `json:"params"`
			}
			if err := json.Unmarshal(line, &request); err != nil {
				requests <- err
				return
			}
			result := json.RawMessage(`{"data":[]}`)
			if request.Method == "turn/start" {
				if request.Params.CWD != childDir {
					requests <- fmt.Errorf("turn/start cwd = %q, want %q", request.Params.CWD, childDir)
					return
				}
				result = json.RawMessage(`{}`)
			}
			response, marshalErr := json.Marshal(codexRPCMessage{ID: request.ID, Result: result})
			if marshalErr != nil {
				requests <- marshalErr
				return
			}
			process.handleRPCMessage(response)
		}
		requests <- nil
	}()

	_, err = server.handleCodexClientMessageWithResult(context.Background(), process, codexThreadKey{project: app.Project.Name, thread: "thread-1"}, app.Project.Path, codexClientMessage{
		Type: "prompt",
		Text: "Run the web checks",
		CWD:  childDir,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := <-requests; err != nil {
		t.Fatal(err)
	}
}

func TestGetCodexThreadHistoryDoesNotResumeActiveThread(t *testing.T) {
	server, app := newTestServer(t)
	installFakeCodexAppServer(t, server, app.Project.Path)
	defer server.Shutdown()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/codex/threads/thread-1", nil)
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("history request status = %d, want %d: %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"turn-1"`) {
		t.Fatalf("history response did not contain the stored turn: %s", recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"cwd":"`+app.Project.Path+`"`) {
		t.Fatalf("history response did not include the conversation working directory: %s", recorder.Body.String())
	}
}

func TestCodexThreadStreamReportsWriterConflict(t *testing.T) {
	server, app := newTestServer(t)
	installFakeCodexAppServer(t, server, app.Project.Path)
	defer server.Shutdown()

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-1/stream"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	_, message, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var event struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(message, &event); err != nil {
		t.Fatal(err)
	}
	if event.Type != "writer_conflict" {
		t.Fatalf("stream event type = %q, want writer_conflict; message: %s", event.Type, message)
	}
}

func TestCodexThreadStreamUnsubscribesAfterLastClientDisconnects(t *testing.T) {
	server, app := newTestServer(t)
	unsubscribeFile := filepath.Join(t.TempDir(), "unsubscribed.json")
	installConnectedFakeCodexAppServer(t, server, app.Project.Path, unsubscribeFile)
	defer server.Shutdown()

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-1/stream"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	_, message, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var event struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(message, &event); err != nil {
		t.Fatal(err)
	}
	if event.Type != "ready" {
		t.Fatalf("stream event type = %q, want ready; message: %s", event.Type, message)
	}
	secondConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := secondConn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	_, message, err = secondConn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	event = struct {
		Type string `json:"type"`
	}{}
	if err := json.Unmarshal(message, &event); err != nil {
		t.Fatal(err)
	}
	if event.Type != "ready" {
		t.Fatalf("second stream event type = %q, want ready; message: %s", event.Type, message)
	}
	if err := conn.Close(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if _, err := os.Stat(unsubscribeFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("app-server unsubscribed while another client was still attached: %v", err)
	}
	if err := secondConn.Close(); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if data, err := os.ReadFile(unsubscribeFile); err == nil {
			if !strings.Contains(string(data), `"method":"thread/unsubscribe"`) || !strings.Contains(string(data), `"threadId":"thread-1"`) {
				t.Fatalf("unexpected unsubscribe request: %s", data)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("app-server did not receive thread/unsubscribe after the client disconnected")
}

func TestCodexThreadStreamHandsOffAllClientsToAnotherCodex(t *testing.T) {
	server, app := newTestServer(t)
	unsubscribeFile := filepath.Join(t.TempDir(), "unsubscribed.json")
	installConnectedFakeCodexAppServer(t, server, app.Project.Path, unsubscribeFile)
	defer server.Shutdown()

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-1/stream"
	firstConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = firstConn.Close() }()
	readReady := func(conn *websocket.Conn) {
		t.Helper()
		if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		_, message, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		var event struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(message, &event); err != nil {
			t.Fatal(err)
		}
		if event.Type != "ready" {
			t.Fatalf("stream event type = %q, want ready; message: %s", event.Type, message)
		}
	}
	readReady(firstConn)

	secondConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = secondConn.Close() }()
	readReady(secondConn)
	if err := firstConn.WriteJSON(codexClientMessage{Type: "handoff", RequestID: "handoff-1"}); err != nil {
		t.Fatal(err)
	}
	for _, conn := range []*websocket.Conn{firstConn, secondConn} {
		if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		_, _, err := conn.ReadMessage()
		closeErr, ok := err.(*websocket.CloseError)
		if !ok || closeErr.Code != 4001 || closeErr.Text != "external_handoff" {
			t.Fatalf("stream close = %v, want close code 4001 with external_handoff reason", err)
		}
	}

	data, err := os.ReadFile(unsubscribeFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"method":"thread/unsubscribe"`) || !strings.Contains(string(data), `"threadId":"thread-1"`) {
		t.Fatalf("unexpected unsubscribe request: %s", data)
	}
	key := codexThreadKey{project: app.Project.Name, thread: "thread-1"}
	server.codexAppServer.handoffMu.Lock()
	_, handedOff := server.codexAppServer.handedOff[key]
	server.codexAppServer.handoffMu.Unlock()
	if !handedOff {
		t.Fatal("thread was not marked as handed off")
	}
	p, err := server.codexAppServer.ensure(context.Background(), app.Project.Path)
	if err != nil {
		t.Fatal(err)
	}
	server.codexAppServer.scheduleThreadMonitor(p, key)
	state := server.codexAppServer.threadSubscription(key, p)
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.clients != 0 || state.monitored || state.subscribed {
		t.Fatalf("handoff left a mybox subscription active: clients=%d monitored=%v subscribed=%v", state.clients, state.monitored, state.subscribed)
	}
}

func TestCodexThreadTakeBackDuringHandoffStartsAfterOldStreamsClose(t *testing.T) {
	server, app := newTestServer(t)
	unsubscribeFile := filepath.Join(t.TempDir(), "unsubscribed.json")
	waitFile := filepath.Join(t.TempDir(), "unsubscribe-waiting")
	releaseFile := filepath.Join(t.TempDir(), "release-unsubscribe")
	installConnectedFakeCodexAppServer(t, server, app.Project.Path, unsubscribeFile)
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_WAIT_FILE", waitFile)
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_RELEASE_FILE", releaseFile)
	defer server.Shutdown()

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-1/stream"
	firstConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = firstConn.Close() }()
	readEventType := func(conn *websocket.Conn) (string, []byte) {
		t.Helper()
		if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		_, message, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		var event struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(message, &event); err != nil {
			t.Fatal(err)
		}
		return event.Type, message
	}
	if eventType, message := readEventType(firstConn); eventType != "ready" {
		t.Fatalf("initial stream event type = %q, want ready; message: %s", eventType, message)
	}
	if err := firstConn.WriteJSON(codexClientMessage{Type: "handoff", RequestID: "handoff-race"}); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.WriteFile(releaseFile, []byte("release"), 0o600) }()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(waitFile); err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := os.Stat(waitFile); err != nil {
		t.Fatalf("app-server did not pause the handoff unsubscribe: %v", err)
	}

	takeBackConn, _, err := websocket.DefaultDialer.Dial(wsURL+"?take_back=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = takeBackConn.Close() }()
	// Give the handler time to reach stream registration while the app-server
	// unsubscribe is deliberately paused.
	time.Sleep(100 * time.Millisecond)
	key := codexThreadKey{project: app.Project.Name, thread: "thread-1"}
	server.codexAppServer.clientsMu.Lock()
	registeredClients := len(server.codexAppServer.clients[key])
	server.codexAppServer.clientsMu.Unlock()
	if registeredClients != 1 {
		t.Fatalf("take-back stream registered during handoff: client count = %d, want only the original stream", registeredClients)
	}
	if err := os.WriteFile(releaseFile, []byte("release"), 0o600); err != nil {
		t.Fatal(err)
	}

	if eventType, message := readEventType(takeBackConn); eventType != "ready" {
		t.Fatalf("take-back stream event type = %q, want ready after handoff closes old streams; message: %s", eventType, message)
	}
	if err := firstConn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	_, _, err = firstConn.ReadMessage()
	closeErr, ok := err.(*websocket.CloseError)
	if !ok || closeErr.Code != 4001 || closeErr.Text != "external_handoff" {
		t.Fatalf("old stream close = %v, want close code 4001 with external_handoff reason", err)
	}
}

func TestCodexThreadStreamDoesNotReportDelegatedWhenUnsubscribeFails(t *testing.T) {
	server, app := newTestServer(t)
	unsubscribeFile := filepath.Join(t.TempDir(), "unsubscribed.json")
	installConnectedFakeCodexAppServer(t, server, app.Project.Path, unsubscribeFile)
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_FAIL", "1")
	defer server.Shutdown()

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-1/stream"
	firstConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = firstConn.Close() }()
	readEventType := func(conn *websocket.Conn) (string, []byte) {
		t.Helper()
		if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		_, message, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		var event struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(message, &event); err != nil {
			t.Fatal(err)
		}
		return event.Type, message
	}
	if eventType, message := readEventType(firstConn); eventType != "ready" {
		t.Fatalf("first stream event type = %q, want ready; message: %s", eventType, message)
	}
	if err := firstConn.WriteJSON(codexClientMessage{Type: "handoff", RequestID: "handoff-failed"}); err != nil {
		t.Fatal(err)
	}
	if eventType, message := readEventType(firstConn); eventType != "error" {
		t.Fatalf("handoff failure event type = %q, want error; message: %s", eventType, message)
	}

	secondConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = secondConn.Close() }()
	if eventType, message := readEventType(secondConn); eventType != "handoff_pending" {
		t.Fatalf("new stream event type = %q, want handoff_pending; message: %s", eventType, message)
	}

	takeBackConn, _, err := websocket.DefaultDialer.Dial(wsURL+"?take_back=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = takeBackConn.Close() }()
	if eventType, message := readEventType(takeBackConn); eventType != "handoff_pending" {
		t.Fatalf("take-back event type = %q, want handoff_pending until the uncertain subscription is resolved; message: %s", eventType, message)
	}
	key := codexThreadKey{project: app.Project.Name, thread: "thread-1"}
	server.codexAppServer.handoffMu.Lock()
	_, handedOff := server.codexAppServer.handedOff[key]
	server.codexAppServer.handoffMu.Unlock()
	if !handedOff {
		t.Fatal("failed take-back cleared the handoff marker before the subscription was resolved")
	}
}

func TestCreateCodexThreadUsesGuardianReviewerAndKeepsInitialSubscription(t *testing.T) {
	server, app := newTestServer(t)
	unsubscribeFile := filepath.Join(t.TempDir(), "unsubscribed.json")
	installConnectedFakeCodexAppServer(t, server, app.Project.Path, unsubscribeFile)
	defer server.Shutdown()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/codex/threads", nil)
	server.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("create thread status = %d, want %d: %s", recorder.Code, http.StatusCreated, recorder.Body.String())
	}
	if _, err := os.Stat(unsubscribeFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("new thread subscription was released before its first message: %v", err)
	}

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-1/stream"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	_, message, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var ready struct {
		Type              string `json:"type"`
		ApprovalsReviewer string `json:"approvals_reviewer"`
	}
	if err := json.Unmarshal(message, &ready); err != nil {
		t.Fatal(err)
	}
	if ready.Type != "ready" || ready.ApprovalsReviewer != codexDefaultApprovalsReviewer {
		t.Fatalf("new thread ready event = %+v, want reviewer %q; message: %s", ready, codexDefaultApprovalsReviewer, message)
	}
}

func TestForkCodexThreadCreatesProjectScopedForkWithRequestedWorkingDirectory(t *testing.T) {
	server, app := newTestServer(t)
	unsubscribeFile := filepath.Join(t.TempDir(), "unsubscribed.json")
	installConnectedFakeCodexAppServer(t, server, app.Project.Path, unsubscribeFile)
	defer server.Shutdown()

	forkCWD := filepath.Join(app.Project.Path, "nested")
	if err := os.Mkdir(forkCWD, 0o755); err != nil {
		t.Fatal(err)
	}
	forkRequestFile := filepath.Join(t.TempDir(), "fork-request.json")
	t.Setenv("MYBOX_TEST_FORK_CWD", forkCWD)
	t.Setenv("MYBOX_TEST_FORK_REQUEST_FILE", forkRequestFile)

	recorder := do(t, server, http.MethodPost, "/api/codex/threads/thread-1/fork", map[string]string{"cwd": forkCWD}, "X-Project", app.Project.Name)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("fork Codex thread status = %d, want %d: %s", recorder.Code, http.StatusCreated, recorder.Body.String())
	}
	response := decode[struct {
		ThreadID string  `json:"thread_id"`
		CWD      *string `json:"cwd"`
	}](t, recorder)
	if response.ThreadID != "thread-forked" || response.CWD == nil || *response.CWD != forkCWD {
		t.Fatalf("fork response = %+v, want thread-forked with cwd %q", response, forkCWD)
	}

	forkRequest, err := os.ReadFile(forkRequestFile)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{`"method":"thread/fork"`, `"threadId":"thread-1"`, `"cwd":"` + forkCWD + `"`, `"excludeTurns":true`} {
		if !strings.Contains(string(forkRequest), expected) {
			t.Errorf("thread/fork request does not contain %s: %s", expected, forkRequest)
		}
	}
}

func TestForkCodexThreadRejectsWorkingDirectoryOutsideProject(t *testing.T) {
	server, app := newTestServer(t)
	installFakeCodexAppServer(t, server, app.Project.Path)
	defer server.Shutdown()

	forkRequestFile := filepath.Join(t.TempDir(), "fork-request.json")
	t.Setenv("MYBOX_TEST_FORK_REQUEST_FILE", forkRequestFile)
	recorder := do(t, server, http.MethodPost, "/api/codex/threads/thread-1/fork", map[string]string{"cwd": t.TempDir()}, "X-Project", app.Project.Name)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("fork with outside working directory status = %d, want %d: %s", recorder.Code, http.StatusBadRequest, recorder.Body.String())
	}
	if _, err := os.Stat(forkRequestFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("app-server received a fork request for an outside working directory: %v", err)
	}
}

func TestGetCodexThreadHistoryUsesStartedThreadBeforeItIsMaterialized(t *testing.T) {
	server, app := newTestServer(t)
	installUnmaterializedFakeCodexAppServer(t, server, app.Project.Path)
	defer server.Shutdown()

	create := httptest.NewRecorder()
	server.Handler().ServeHTTP(create, httptest.NewRequest(http.MethodPost, "/api/codex/threads", nil))
	if create.Code != http.StatusCreated {
		t.Fatalf("create thread status = %d, want %d: %s", create.Code, http.StatusCreated, create.Body.String())
	}

	history := httptest.NewRecorder()
	server.Handler().ServeHTTP(history, httptest.NewRequest(http.MethodGet, "/api/codex/threads/thread-new", nil))
	if history.Code != http.StatusOK {
		t.Fatalf("history request status = %d, want %d: %s", history.Code, http.StatusOK, history.Body.String())
	}
	if !strings.Contains(history.Body.String(), `"thread_id":"thread-new"`) || !strings.Contains(history.Body.String(), `"turns":[]`) {
		t.Fatalf("history response did not preserve the started empty thread: %s", history.Body.String())
	}
}

func TestEmptyCodexThreadCanBeReopenedAfterSwitchingAway(t *testing.T) {
	server, app := newTestServer(t)
	installUnmaterializedFakeCodexAppServer(t, server, app.Project.Path)
	defer server.Shutdown()

	create := httptest.NewRecorder()
	server.Handler().ServeHTTP(create, httptest.NewRequest(http.MethodPost, "/api/codex/threads", nil))
	if create.Code != http.StatusCreated {
		t.Fatalf("create thread status = %d, want %d: %s", create.Code, http.StatusCreated, create.Body.String())
	}

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()
	wsURL := "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/api/codex/threads/thread-new/stream"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, ready, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(ready), `"type":"ready"`) {
		t.Fatalf("stream did not attach to the empty thread: %s", ready)
	}
	if err := conn.Close(); err != nil {
		t.Fatal(err)
	}

	server.codexAppServer.mu.Lock()
	p := server.codexAppServer.process
	server.codexAppServer.mu.Unlock()
	key := codexThreadKey{project: app.Project.Name, thread: "thread-new"}
	deadline := time.Now().Add(time.Second)
	for {
		state := server.codexAppServer.threadSubscription(key, p)
		state.mu.Lock()
		clients := state.clients
		state.mu.Unlock()
		if clients == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("WebSocket client did not detach from the empty thread")
		}
		time.Sleep(10 * time.Millisecond)
	}

	list := httptest.NewRecorder()
	server.Handler().ServeHTTP(list, httptest.NewRequest(http.MethodGet, "/api/codex/threads", nil))
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), `"thread_id":"thread-new"`) {
		t.Fatalf("thread list did not retain the empty thread after switching away: status=%d body=%s", list.Code, list.Body.String())
	}
	history := httptest.NewRecorder()
	server.Handler().ServeHTTP(history, httptest.NewRequest(http.MethodGet, "/api/codex/threads/thread-new", nil))
	if history.Code != http.StatusOK {
		t.Fatalf("history request after switching away = %d, want %d: %s", history.Code, http.StatusOK, history.Body.String())
	}
}

func installFakeCodexAppServer(t *testing.T, server *Server, projectDir string) {
	t.Helper()
	server.codexAppServer.stdioTransport = true
	binDir := t.TempDir()
	script := `#!/bin/sh
if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then
  if [ "$3" = "version" ]; then
    printf '%s\n' '{"status":"running","socketPath":"/tmp/codex-test.sock"}'
  fi
  exit 0
fi
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"id":1,"result":{}}'
      ;;
    *'"method":"thread/read"'*)
      printf '{"id":2,"result":{"thread":{"id":"thread-1","cwd":"%s","status":{"type":"notLoaded"}}}}\n' "$MYBOX_TEST_PROJECT"
      ;;
    *'"method":"thread/turns/list"'*)
      printf '%s\n' '{"id":3,"result":{"data":[{"id":"turn-1","status":"completed","items":[]}],"nextCursor":null}}'
      ;;
    *'"method":"thread/resume"'*)
      printf '%s\n' '{"id":3,"error":{"code":-32600,"message":"thread thread-1 already has an active writer"}}'
      ;;
  esac
done
`
	codexPath := filepath.Join(binDir, "codex")
	if err := os.WriteFile(codexPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("MYBOX_TEST_PROJECT", projectDir)
}

func TestResolveCodexPermissionRequestIsTurnScoped(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()

	process := &codexAppServerProcess{stdin: writer, done: make(chan struct{})}
	manager := newCodexAppServerManager()
	manager.pendingRequests["7"] = codexPendingServerRequest{
		id:      json.RawMessage(`7`),
		method:  "item/permissions/requestApproval",
		project: "demo",
		thread:  "thread-1",
		params:  json.RawMessage(`{"permissions":{"network":{"enabled":true}}}`),
		process: process,
	}
	if err := manager.resolveServerRequest("demo", "thread-1", "7", "accept", nil); err != nil {
		t.Fatal(err)
	}

	line, err := bufio.NewReader(reader).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var response struct {
		ID     int `json:"id"`
		Result struct {
			Permissions map[string]any `json:"permissions"`
			Scope       string         `json:"scope"`
		} `json:"result"`
	}
	if err := json.Unmarshal(line, &response); err != nil {
		t.Fatal(err)
	}
	if response.ID != 7 || response.Result.Scope != "turn" {
		t.Fatalf("unexpected permission response: %+v", response)
	}
	if _, ok := response.Result.Permissions["network"]; !ok {
		t.Fatalf("accepted permissions were not forwarded: %+v", response.Result.Permissions)
	}
}

func TestResolveCodexApprovalCanRetryAfterInvalidDecision(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()

	process := &codexAppServerProcess{stdin: writer, done: make(chan struct{})}
	manager := newCodexAppServerManager()
	manager.pendingRequests["7"] = codexPendingServerRequest{
		id:      json.RawMessage(`7`),
		method:  "item/commandExecution/requestApproval",
		project: "demo",
		thread:  "thread-1",
		params:  json.RawMessage(`{"availableDecisions":["accept","decline"]}`),
		process: process,
	}
	if err := manager.resolveServerRequest("demo", "thread-1", "7", "cancel", nil); err == nil {
		t.Fatal("invalid decision should be rejected")
	}
	if err := manager.resolveServerRequest("demo", "thread-1", "7", "decline", nil); err != nil {
		t.Fatalf("valid retry after invalid decision failed: %v", err)
	}

	line, err := bufio.NewReader(reader).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(line), `"decision":"decline"`) {
		t.Fatalf("valid retry did not send the decline decision: %s", line)
	}
}

func TestHandleCodexClientMessageStartsThreadCompaction(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()

	process := &codexAppServerProcess{
		stdin:   writer,
		done:    make(chan struct{}),
		pending: make(map[string]chan codexRPCResult),
	}
	manager := newCodexAppServerManager()
	server := &Server{codexAppServer: manager}
	done := make(chan error, 1)
	go func() {
		done <- server.handleCodexClientMessage(context.Background(), process, codexThreadKey{project: "demo", thread: "thread-1"}, codexClientMessage{Type: "compact"})
	}()

	line, err := bufio.NewReader(reader).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var request struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params struct {
			ThreadID string `json:"threadId"`
		} `json:"params"`
	}
	if err := json.Unmarshal(line, &request); err != nil {
		t.Fatal(err)
	}
	if request.Method != "thread/compact/start" || request.Params.ThreadID != "thread-1" {
		t.Fatalf("unexpected Codex compaction request: %+v", request)
	}
	process.pendingMu.Lock()
	requestID := normalizeCodexRequestID(request.ID)
	response := process.pending[requestID]
	process.pendingMu.Unlock()
	if response == nil {
		t.Fatalf("request %s was not registered as pending", requestID)
	}
	response <- codexRPCResult{result: json.RawMessage(`{}`)}
	if err := <-done; err != nil {
		t.Fatalf("compact command failed: %v", err)
	}
}

func TestHandleCodexClientMessageSetsGuardianApprovalReviewer(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()

	process := &codexAppServerProcess{
		stdin:   writer,
		done:    make(chan struct{}),
		pending: make(map[string]chan codexRPCResult),
	}
	manager := newCodexAppServerManager()
	key := codexThreadKey{project: "demo", thread: "thread-1"}
	manager.threadSubscription(key, process)
	server := &Server{codexAppServer: manager}
	done := make(chan error, 1)
	go func() {
		done <- server.handleCodexClientMessage(context.Background(), process, key, codexClientMessage{Type: "set_approvals_reviewer", ApprovalsReviewer: "guardian_subagent"})
	}()

	line, err := bufio.NewReader(reader).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var request struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params struct {
			ThreadID          string `json:"threadId"`
			ApprovalsReviewer string `json:"approvalsReviewer"`
		} `json:"params"`
	}
	if err := json.Unmarshal(line, &request); err != nil {
		t.Fatal(err)
	}
	if request.Method != "thread/settings/update" || request.Params.ThreadID != key.thread || request.Params.ApprovalsReviewer != "guardian_subagent" {
		t.Fatalf("unexpected approval reviewer update request: %+v", request)
	}
	process.pendingMu.Lock()
	response := process.pending[normalizeCodexRequestID(request.ID)]
	process.pendingMu.Unlock()
	if response == nil {
		t.Fatal("approval reviewer update was not registered as pending")
	}
	response <- codexRPCResult{result: json.RawMessage(`{}`)}
	if err := <-done; err != nil {
		t.Fatalf("approval reviewer update failed: %v", err)
	}
	if manager.threadSubs[codexThreadSubscriptionKey{thread: key, process: process}].getApprovalsReviewer() != "guardian_subagent" {
		t.Fatal("thread subscription did not retain the selected approval reviewer")
	}
	manager.handleNotification(codexRPCMessage{
		Method: "thread/settings/updated",
		Params: json.RawMessage(`{"threadId":"thread-1","threadSettings":{"approvalsReviewer":"auto_review"}}`),
	})
	if manager.threadSubs[codexThreadSubscriptionKey{thread: key, process: process}].getApprovalsReviewer() != "auto_review" {
		t.Fatal("thread settings notification did not refresh the approval reviewer")
	}
}

func TestHandleCodexClientMessageSetsReasoningEffortPreservingModeAndModel(t *testing.T) {
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	defer func() { _ = writer.Close() }()
	process := &codexAppServerProcess{stdin: writer, done: make(chan struct{}), pending: make(map[string]chan codexRPCResult)}
	manager := newCodexAppServerManager()
	key := codexThreadKey{project: "demo", thread: "thread-1"}
	state := manager.threadSubscription(key, process)
	state.collaborationMode = json.RawMessage(`{"mode":"plan","settings":{"model":"gpt-5-codex","reasoning_effort":"medium"}}`)
	server := &Server{codexAppServer: manager}
	done := make(chan error, 1)
	go func() {
		done <- server.handleCodexClientMessage(context.Background(), process, key, codexClientMessage{Type: "set_reasoning_effort", ReasoningEffort: "high"})
	}()
	line, err := bufio.NewReader(reader).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var request struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params struct {
			ThreadID          string `json:"threadId"`
			CollaborationMode struct {
				Mode     string `json:"mode"`
				Settings struct {
					Model  string `json:"model"`
					Effort string `json:"reasoning_effort"`
				} `json:"settings"`
			} `json:"collaborationMode"`
		} `json:"params"`
	}
	if err := json.Unmarshal(line, &request); err != nil {
		t.Fatal(err)
	}
	if request.Method != "thread/settings/update" || request.Params.ThreadID != key.thread || request.Params.CollaborationMode.Mode != "plan" || request.Params.CollaborationMode.Settings.Model != "gpt-5-codex" || request.Params.CollaborationMode.Settings.Effort != "high" {
		t.Fatalf("unexpected reasoning effort update request: %+v", request)
	}
	process.pendingMu.Lock()
	response := process.pending[normalizeCodexRequestID(request.ID)]
	process.pendingMu.Unlock()
	if response == nil {
		t.Fatal("reasoning effort update was not registered as pending")
	}
	response <- codexRPCResult{result: json.RawMessage(`{}`)}
	if err := <-done; err != nil {
		t.Fatalf("reasoning effort update failed: %v", err)
	}
	if got := manager.currentCollaborationMode(process, key); !strings.Contains(string(got), `"reasoning_effort":"high"`) {
		t.Fatalf("stored collaboration mode = %s", got)
	}
	if err := server.handleCodexClientMessage(context.Background(), process, key, codexClientMessage{Type: "set_reasoning_effort", ReasoningEffort: "invalid"}); err == nil {
		t.Fatal("invalid reasoning effort was accepted")
	}
}

func TestCodexThreadSettingsNotificationDoesNotWaitForSubscriptionLock(t *testing.T) {
	manager := newCodexAppServerManager()
	process := &codexAppServerProcess{done: make(chan struct{})}
	key := codexThreadKey{project: "demo", thread: "thread-1"}
	state := manager.threadSubscription(key, process)
	state.mu.Lock()
	completed := make(chan struct{})
	go func() {
		manager.handleNotification(codexRPCMessage{
			Method: "thread/settings/updated",
			Params: json.RawMessage(`{"threadId":"thread-1","threadSettings":{"approvalsReviewer":"auto_review"}}`),
		})
		close(completed)
	}()
	select {
	case <-completed:
		state.mu.Unlock()
	case <-time.After(100 * time.Millisecond):
		state.mu.Unlock()
		<-completed
		t.Fatal("thread settings notification blocked on the subscription state lock")
	}
	if reviewer := state.getApprovalsReviewer(); reviewer != "auto_review" {
		t.Fatalf("approval reviewer = %q, want auto_review", reviewer)
	}
}

func installConnectedFakeCodexAppServer(t *testing.T, server *Server, projectDir, unsubscribeFile string) {
	t.Helper()
	server.codexAppServer.stdioTransport = true
	binDir := t.TempDir()
	script := `#!/bin/sh
if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then
  if [ "$3" = "version" ]; then
    printf '%s\n' '{"status":"running","socketPath":"/tmp/codex-test.sock"}'
  fi
  exit 0
fi
while IFS= read -r line; do
  request_id=$(printf '%s\n' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"id":%s,"result":{}}\n' "$request_id"
      ;;
    *'"method":"thread/read"'*)
      printf '{"id":%s,"result":{"thread":{"id":"thread-1","cwd":"%s","status":{"type":"notLoaded"}}}}\n' "$request_id" "$MYBOX_TEST_PROJECT"
      ;;
    *'"method":"thread/start"'*)
      case "$line" in
        *'"approvalsReviewer":"guardian_subagent"'*)
          printf '{"id":%s,"result":{"thread":{"id":"thread-1","cwd":"%s","status":{"type":"notLoaded"}},"approvalsReviewer":"guardian_subagent"}}\n' "$request_id" "$MYBOX_TEST_PROJECT"
          ;;
        *)
          printf '{"id":%s,"result":{"thread":{"id":"thread-1","cwd":"%s","status":{"type":"notLoaded"}},"approvalsReviewer":"user"}}\n' "$request_id" "$MYBOX_TEST_PROJECT"
          ;;
      esac
      ;;
    *'"method":"thread/fork"'*)
      printf '%s\n' "$line" > "$MYBOX_TEST_FORK_REQUEST_FILE"
      printf '{"id":%s,"result":{"thread":{"id":"thread-forked","cwd":"%s","status":{"type":"notLoaded"}}}}\n' "$request_id" "$MYBOX_TEST_FORK_CWD"
      ;;
    *'"method":"thread/resume"'*)
      printf '{"id":%s,"result":{"thread":{"id":"thread-1"}}}\n' "$request_id"
      ;;
    *'"method":"thread/unsubscribe"'*)
      printf '%s\n' "$line" > "$MYBOX_TEST_UNSUBSCRIBE_FILE"
      if [ -n "$MYBOX_TEST_UNSUBSCRIBE_WAIT_FILE" ]; then
        : > "$MYBOX_TEST_UNSUBSCRIBE_WAIT_FILE"
        (
          while [ ! -e "$MYBOX_TEST_UNSUBSCRIBE_RELEASE_FILE" ]; do sleep 0.01; done
          if [ "$MYBOX_TEST_UNSUBSCRIBE_FAIL" = "1" ]; then
            printf '{"id":%s,"error":{"code":-32000,"message":"unsubscribe failed"}}\n' "$request_id"
          else
            printf '{"id":%s,"result":{"status":"unsubscribed"}}\n' "$request_id"
          fi
        ) &
      elif [ "$MYBOX_TEST_UNSUBSCRIBE_FAIL" = "1" ]; then
        printf '{"id":%s,"error":{"code":-32000,"message":"unsubscribe failed"}}\n' "$request_id"
      else
        printf '{"id":%s,"result":{"status":"unsubscribed"}}\n' "$request_id"
      fi
      ;;
  esac
done
`
	codexPath := filepath.Join(binDir, "codex")
	if err := os.WriteFile(codexPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("MYBOX_TEST_PROJECT", projectDir)
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_FILE", unsubscribeFile)
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_FAIL", "")
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_WAIT_FILE", "")
	t.Setenv("MYBOX_TEST_UNSUBSCRIBE_RELEASE_FILE", "")
}

func installUnmaterializedFakeCodexAppServer(t *testing.T, server *Server, projectDir string) {
	t.Helper()
	server.codexAppServer.stdioTransport = true
	binDir := t.TempDir()
	script := `#!/bin/sh
if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then
  if [ "$3" = "version" ]; then
    printf '%s\n' '{"status":"running","socketPath":"/tmp/codex-test.sock"}'
  fi
  exit 0
fi
while IFS= read -r line; do
  request_id=$(printf '%s\n' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"id":%s,"result":{}}\n' "$request_id"
      ;;
    *'"method":"thread/start"'*)
      printf '{"id":%s,"result":{"thread":{"id":"thread-new","cwd":"%s","status":{"type":"notLoaded"}}}}\n' "$request_id" "$MYBOX_TEST_PROJECT"
      ;;
    *'"method":"thread/read"'*)
      printf '{"id":%s,"error":{"code":-32600,"message":"thread not materialized yet"}}\n' "$request_id"
      ;;
    *'"method":"thread/turns/list"'*)
      printf '{"id":%s,"error":{"code":-32600,"message":"thread not materialized yet"}}\n' "$request_id"
      ;;
    *'"method":"thread/list"'*)
      printf '{"id":%s,"result":{"data":[],"nextCursor":null}}\n' "$request_id"
      ;;
  esac
done
`
	codexPath := filepath.Join(binDir, "codex")
	if err := os.WriteFile(codexPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("MYBOX_TEST_PROJECT", projectDir)
}

func installBulkDeleteFakeCodexAppServer(t *testing.T, server *Server, projectDir, outsideDir, deletedFile string) {
	t.Helper()
	server.codexAppServer.stdioTransport = true
	binDir := t.TempDir()
	script := `#!/bin/sh
if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then
  if [ "$3" = "version" ]; then
    printf '%s\n' '{"status":"running","socketPath":"/tmp/codex-test.sock"}'
  fi
  exit 0
fi
while IFS= read -r line; do
  request_id=$(printf '%s\n' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"id":%s,"result":{}}\n' "$request_id"
      ;;
    *'"method":"thread/list"'*)
      case "$line" in
        *'"sourceKinds":["cli","vscode","exec","appServer","subAgent","subAgentReview","subAgentCompact","subAgentThreadSpawn","subAgentOther","unknown"]'*) ;;
        *) printf '{"id":%s,"error":{"code":-32602,"message":"all source kinds are required"}}\n' "$request_id"; continue ;;
      esac
      cursor=$(printf '%s\n' "$line" | sed -n -E 's/.*"cursor":"([^"]+)".*/\1/p')
      case "$line" in
        *'"archived":true'*)
          data="[{\"id\":\"archived-project-thread\",\"cwd\":\"$MYBOX_TEST_PROJECT\",\"preview\":\"archived\"}]"
          printf '{"id":%s,"result":{"data":%s,"nextCursor":null}}\n' "$request_id" "$data"
          ;;
        *)
          page=0
          if [ -n "$cursor" ]; then page=${cursor#cursor-}; fi
          if [ "$page" -lt 50 ]; then
            data='['
            index=0
            while [ "$index" -lt 100 ]; do
              if [ "$index" -gt 0 ]; then data="$data,"; fi
              data="$data{\"id\":\"outside-${page}-${index}\",\"cwd\":\"$MYBOX_TEST_OUTSIDE\"}"
              index=$((index + 1))
            done
            data="$data]"
            next=$((page + 1))
            printf '{"id":%s,"result":{"data":%s,"nextCursor":"cursor-%s"}}\n' "$request_id" "$data" "$next"
          else
            data="[{\"id\":\"deep-project-thread\",\"cwd\":\"$MYBOX_TEST_PROJECT\",\"preview\":\"old project session\"},{\"id\":\"exec-project-thread\",\"cwd\":\"$MYBOX_TEST_PROJECT\",\"source\":\"exec\",\"preview\":\"non-interactive session\"},{\"id\":\"project-child-thread\",\"parentThreadId\":\"deep-project-thread\",\"cwd\":\"$MYBOX_TEST_PROJECT\",\"preview\":\"child\"},{\"id\":\"outside-project-thread\",\"cwd\":\"$MYBOX_TEST_OUTSIDE\",\"preview\":\"other project\"}]"
            printf '{"id":%s,"result":{"data":%s,"nextCursor":null}}\n' "$request_id" "$data"
          fi
          ;;
      esac
      ;;
    *'"method":"thread/delete"'*)
      thread_id=$(printf '%s\n' "$line" | sed -E 's/.*"threadId":"([^"]+)".*/\1/')
      if [ "$thread_id" = "$MYBOX_TEST_FAIL_DELETE" ]; then
        printf '{"id":%s,"error":{"code":-32000,"message":"delete failed"}}\n' "$request_id"
      else
        printf '%s\n' "$thread_id" >> "$MYBOX_TEST_DELETED_FILE"
        printf '{"id":%s,"result":{}}\n' "$request_id"
      fi
      ;;
  esac
done
`
	codexPath := filepath.Join(binDir, "codex")
	if err := os.WriteFile(codexPath, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("MYBOX_TEST_PROJECT", projectDir)
	t.Setenv("MYBOX_TEST_OUTSIDE", outsideDir)
	t.Setenv("MYBOX_TEST_DELETED_FILE", deletedFile)
	t.Setenv("MYBOX_TEST_FAIL_DELETE", "")
}
