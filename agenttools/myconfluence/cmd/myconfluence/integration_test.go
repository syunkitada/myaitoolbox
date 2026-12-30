package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"database/sql"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	_ "modernc.org/sqlite"
)

func testApp(t *testing.T) *app {
	t.Helper()
	db, e := sql.Open("sqlite", ":memory:")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { db.Close() })
	_, e = db.Exec(`PRAGMA foreign_keys=ON; CREATE TABLE spaces(key TEXT PRIMARY KEY,name TEXT NOT NULL); CREATE TABLE pages(id INTEGER PRIMARY KEY AUTOINCREMENT,space TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL DEFAULT '',parent_id INTEGER NOT NULL DEFAULT 0,updated TEXT NOT NULL,FOREIGN KEY(space) REFERENCES spaces(key)); CREATE TABLE comments(id INTEGER PRIMARY KEY AUTOINCREMENT,page_id INTEGER NOT NULL,body TEXT NOT NULL,author TEXT NOT NULL,created TEXT NOT NULL,FOREIGN KEY(page_id) REFERENCES pages(id)); INSERT INTO spaces VALUES('DEMO','Demo Space');`)
	if e != nil {
		t.Fatal(e)
	}
	return &app{db}
}
func TestHTTPAndMCPPageWorkflow(t *testing.T) {
	a := testApp(t)
	h := http.NewServeMux()
	h.HandleFunc("/api/spaces", a.spaces)
	h.HandleFunc("/api/pages", a.pages)
	h.HandleFunc("/api/pages/", a.page)
	h.HandleFunc("/api/search", a.search)
	h.Handle("/mcp", mcpHandler(a))
	srv := httptest.NewServer(h)
	defer srv.Close()
	do := func(method, path, body string) int {
		t.Helper()
		r, e := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		resp, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		return resp.StatusCode
	}
	if got := do("POST", "/api/pages", `{"space":"DEMO","title":"   ","body":"invalid"}`); got != 400 {
		t.Fatalf("blank title create status %d", got)
	}
	if got := do("POST", "/api/pages", `{"space":"DEMO","title":"Alpha","body":"before"}`); got != 201 {
		t.Fatalf("create status %d", got)
	}
	if got := do("PUT", "/api/pages/1", `{"title":"  ","body":"invalid"}`); got != 400 {
		t.Fatalf("blank title update status %d", got)
	}
	if got := do("GET", "/api/search?q=Alpha", ""); got != 200 {
		t.Fatalf("search status %d", got)
	}
	if got := do("PUT", "/api/pages/1", `{"title":"Alpha updated","body":"after"}`); got != 200 {
		t.Fatalf("update status %d", got)
	}
	if got := do("POST", "/api/pages/1/comments", `{"body":"note"}`); got != 201 {
		t.Fatalf("comment status %d", got)
	}
	if got := do("GET", "/api/pages/1/comments", ""); got != 200 {
		t.Fatalf("comments status %d", got)
	}
	if got := do("PUT", "/api/pages/999", `{"title":"x","body":"y"}`); got != 404 {
		t.Fatalf("missing page update status %d", got)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	clientSessionCtx := context.Background()
	session, e := client.Connect(context.Background(), &mcp.StreamableClientTransport{Endpoint: srv.URL + "/mcp"}, nil)
	if e != nil {
		t.Fatal(e)
	}
	defer session.Close()
	invalidCreate, e := session.CallTool(clientSessionCtx, &mcp.CallToolParams{Name: "create_page", Arguments: map[string]any{"space": "DEMO", "title": "   "}})
	if e != nil || !invalidCreate.IsError {
		t.Fatalf("blank MCP create title should fail: result=%v err=%v", invalidCreate, e)
	}
	invalidUpdate, e := session.CallTool(clientSessionCtx, &mcp.CallToolParams{Name: "update_page", Arguments: map[string]any{"id": 1, "title": "  ", "body": "changed"}})
	if e != nil || !invalidUpdate.IsError {
		t.Fatalf("blank MCP update title should fail: result=%v err=%v", invalidUpdate, e)
	}
	created, e := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "create_page", Arguments: map[string]any{"space": "DEMO", "title": "MCP page", "body": "mcp body"}})
	if e != nil || created.IsError {
		t.Fatalf("MCP create: result=%v err=%v", created, e)
	}
	listed, e := session.ListTools(context.Background(), nil)
	if e != nil {
		t.Fatal(e)
	}
	found := false
	for _, tool := range listed.Tools {
		if tool.Name == "search_pages" {
			found = true
		}
	}
	if !found {
		t.Fatal("search_pages tool missing")
	}
	result, e := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "search_pages", Arguments: map[string]any{"query": "MCP page"}})
	if e != nil || result.IsError {
		t.Fatalf("MCP search: result=%v err=%v", result, e)
	}
	b, _ := json.Marshal(result)
	if !strings.Contains(string(b), "MCP page") {
		t.Fatalf("MCP search result missing page: %s", b)
	}
}
