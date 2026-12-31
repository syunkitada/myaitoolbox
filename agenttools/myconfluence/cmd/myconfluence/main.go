package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	_ "modernc.org/sqlite"
)

type app struct {
	db            *sql.DB
	publicBaseURL string
}
type Page struct {
	ID       int64  `json:"id"`
	Space    string `json:"space"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	ParentID int64  `json:"parentId"`
	Updated  string `json:"updated"`
	Self     string `json:"self,omitempty"`
	WebURL   string `json:"web_url,omitempty"`
}

type mcpPage struct {
	ID       int64  `json:"id"`
	Space    string `json:"space"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	ParentID int64  `json:"parentId"`
	Updated  string `json:"updated"`
	WebURL   string `json:"web_url,omitempty"`
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8789", "listen address")
	path := flag.String("db", defaultDatabasePath("myconfluence"), "SQLite database")
	webDir := flag.String("web-dir", "web/dist", "directory containing built web assets")
	publicBaseURL := flag.String("public-base-url", "", "public base URL override; defaults to Tailscale Service discovery")
	flag.Parse()
	if e := os.MkdirAll(filepath.Dir(*path), 0o700); e != nil {
		log.Fatal(e)
	}
	db, e := sql.Open("sqlite", *path)
	if e != nil {
		log.Fatal(e)
	}
	defer db.Close()
	resolvedPublicURL, e := resolvePublicBaseURL("svc:myconfluence", *publicBaseURL)
	if e != nil {
		if strings.TrimSpace(*publicBaseURL) != "" {
			log.Fatal(e)
		}
		log.Printf("Tailscale service URL unavailable; page self links will be relative: %v", e)
	}
	if _, e = db.Exec(`PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS spaces(key TEXT PRIMARY KEY,name TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pages(id INTEGER PRIMARY KEY AUTOINCREMENT,space TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL DEFAULT '',parent_id INTEGER NOT NULL DEFAULT 0,updated TEXT NOT NULL,FOREIGN KEY(space) REFERENCES spaces(key)); CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT,page_id INTEGER NOT NULL,body TEXT NOT NULL,author TEXT NOT NULL,created TEXT NOT NULL,FOREIGN KEY(page_id) REFERENCES pages(id)); INSERT OR IGNORE INTO spaces VALUES('DEMO','Demo Space');`); e != nil {
		log.Fatal(e)
	}
	a := &app{db: db, publicBaseURL: resolvedPublicURL}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/spaces", a.spaces)
	mux.HandleFunc("/api/pages", a.pages)
	mux.HandleFunc("/api/pages/", a.page)
	mux.HandleFunc("/api/search", a.search)
	mux.Handle("/mcp", mcpHandler(a))
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))
	log.Printf("myconfluence listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

func defaultDatabasePath(service string) string {
	dataHome := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(dataHome) {
		home, err := os.UserHomeDir()
		if err != nil {
			log.Fatalf("resolve default database path: %v", err)
		}
		dataHome = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(dataHome, "myaitoolbox", "data", service, service+".db")
}

func respond(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
func read(r *http.Request) (map[string]any, error) {
	var v map[string]any
	if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
		return nil, err
	}
	if v == nil {
		return nil, fmt.Errorf("JSON object required")
	}
	return v, nil
}
func (a *app) spaces(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		respond(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	if r.Method == http.MethodPost {
		v, err := read(r)
		if err != nil {
			respond(w, 400, map[string]string{"error": err.Error()})
			return
		}
		k := strings.ToUpper(str(v["key"]))
		n := str(v["name"])
		if k == "" || n == "" {
			respond(w, 400, map[string]string{"error": "key and name required"})
			return
		}
		_, e := a.db.Exec("INSERT INTO spaces VALUES(?,?)", k, n)
		if e != nil {
			respond(w, 400, map[string]string{"error": e.Error()})
			return
		}
		respond(w, 201, map[string]string{"key": k, "name": n})
		return
	}
	rows, e := a.db.Query("SELECT key,name FROM spaces ORDER BY key")
	if e != nil {
		respond(w, 500, map[string]string{"error": e.Error()})
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var k, n string
		if e := rows.Scan(&k, &n); e != nil {
			respond(w, 500, map[string]string{"error": e.Error()})
			return
		}
		out = append(out, map[string]string{"key": k, "name": n})
	}
	if e := rows.Err(); e != nil {
		respond(w, 500, map[string]string{"error": e.Error()})
		return
	}
	respond(w, 200, out)
}
func str(v any) string { s, _ := v.(string); return s }
func (a *app) pages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		respond(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	if r.Method == http.MethodPost {
		v, err := read(r)
		if err != nil {
			respond(w, 400, map[string]string{"error": err.Error()})
			return
		}
		space := strings.ToUpper(str(v["space"]))
		title := strings.TrimSpace(str(v["title"]))
		if space == "" || title == "" {
			respond(w, 400, map[string]string{"error": "space and title required"})
			return
		}
		parent, _ := v["parentId"].(float64)
		res, e := a.db.Exec("INSERT INTO pages(space,title,body,parent_id,updated) VALUES(?,?,?,?,?)", space, title, str(v["body"]), int64(parent), time.Now().UTC().Format(time.RFC3339))
		if e != nil {
			respond(w, 400, map[string]string{"error": e.Error()})
			return
		}
		id, _ := res.LastInsertId()
		p, _ := a.get(id)
		respond(w, 201, p)
		return
	}
	rows, e := a.db.Query("SELECT id,space,title,body,parent_id,updated FROM pages ORDER BY updated DESC")
	if e != nil {
		respond(w, 500, map[string]string{"error": e.Error()})
		return
	}
	defer rows.Close()
	out := []Page{}
	for rows.Next() {
		var p Page
		if e := rows.Scan(&p.ID, &p.Space, &p.Title, &p.Body, &p.ParentID, &p.Updated); e != nil {
			respond(w, 500, map[string]string{"error": e.Error()})
			return
		}
		p.Self = publicURL(a.publicBaseURL, "/api/pages/"+strconv.FormatInt(p.ID, 10))
		p.WebURL = webUIURL(a.publicBaseURL, "/page/"+strconv.FormatInt(p.ID, 10))
		out = append(out, p)
	}
	if e := rows.Err(); e != nil {
		respond(w, 500, map[string]string{"error": e.Error()})
		return
	}
	respond(w, 200, out)
}
func (a *app) get(id int64) (Page, error) {
	var p Page
	e := a.db.QueryRow("SELECT id,space,title,body,parent_id,updated FROM pages WHERE id=?", id).Scan(&p.ID, &p.Space, &p.Title, &p.Body, &p.ParentID, &p.Updated)
	if e == nil {
		p.Self = publicURL(a.publicBaseURL, "/api/pages/"+strconv.FormatInt(p.ID, 10))
		p.WebURL = webUIURL(a.publicBaseURL, "/page/"+strconv.FormatInt(p.ID, 10))
	}
	return p, e
}

func pageForMCP(p Page) mcpPage {
	return mcpPage{ID: p.ID, Space: p.Space, Title: p.Title, Body: p.Body, ParentID: p.ParentID, Updated: p.Updated, WebURL: p.WebURL}
}
func (a *app) page(w http.ResponseWriter, r *http.Request) {
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/pages/"), "/")
	parts := strings.Split(rest, "/")
	id, e := strconv.ParseInt(parts[0], 10, 64)
	if e != nil {
		respond(w, 400, map[string]string{"error": "invalid page id"})
		return
	}
	if len(parts) > 1 && parts[1] == "comments" {
		if len(parts) != 2 {
			respond(w, 404, map[string]string{"error": "not found"})
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			respond(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		page, err := a.get(id)
		if err != nil {
			respond(w, 404, map[string]string{"error": "page not found"})
			return
		}
		if r.Method == http.MethodPost {
			v, err := read(r)
			if err != nil {
				respond(w, 400, map[string]string{"error": err.Error()})
				return
			}
			b := str(v["body"])
			res, e := a.db.Exec("INSERT INTO comments(page_id,body,author,created) VALUES(?,?,?,?)", id, b, "local-agent", time.Now().UTC().Format(time.RFC3339))
			if e != nil {
				respond(w, 404, map[string]string{"error": "page not found"})
				return
			}
			cid, _ := res.LastInsertId()
			respond(w, 201, map[string]any{"id": cid, "body": b, "author": "local-agent", "web_url": page.WebURL})
			return
		}
		rows, e := a.db.Query("SELECT id,body,author,created FROM comments WHERE page_id=? ORDER BY id", id)
		if e != nil {
			respond(w, 500, map[string]string{"error": e.Error()})
			return
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var cid int64
			var b, u, c string
			_ = rows.Scan(&cid, &b, &u, &c)
			out = append(out, map[string]any{"id": cid, "body": b, "author": u, "created": c})
		}
		respond(w, 200, out)
		return
	}
	switch r.Method {
	case http.MethodGet:
		p, e := a.get(id)
		if e != nil {
			respond(w, 404, map[string]string{"error": "page not found"})
		} else {
			respond(w, 200, p)
		}
	case http.MethodPut:
		v, err := read(r)
		if err != nil {
			respond(w, 400, map[string]string{"error": err.Error()})
			return
		}
		title, titleOK := v["title"].(string)
		body, bodyOK := v["body"].(string)
		if !titleOK || strings.TrimSpace(title) == "" || !bodyOK {
			respond(w, 400, map[string]string{"error": "title and body are required"})
			return
		}
		title = strings.TrimSpace(title)
		res, e := a.db.Exec("UPDATE pages SET title=?,body=?,updated=? WHERE id=?", title, body, time.Now().UTC().Format(time.RFC3339), id)
		if e != nil {
			respond(w, 500, map[string]string{"error": e.Error()})
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			respond(w, 404, map[string]string{"error": "page not found"})
			return
		}
		respond(w, 200, map[string]string{"result": "updated"})
	default:
		respond(w, 405, map[string]string{"error": "method not allowed"})
	}
}
func (a *app) search(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		respond(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	q := "%" + r.URL.Query().Get("q") + "%"
	rows, e := a.db.Query("SELECT id,space,title,body,parent_id,updated FROM pages WHERE title LIKE ? OR body LIKE ? ORDER BY updated DESC", q, q)
	if e != nil {
		respond(w, 500, map[string]string{"error": e.Error()})
		return
	}
	defer rows.Close()
	out := []Page{}
	for rows.Next() {
		var p Page
		if e := rows.Scan(&p.ID, &p.Space, &p.Title, &p.Body, &p.ParentID, &p.Updated); e != nil {
			respond(w, 500, map[string]string{"error": e.Error()})
			return
		}
		p.Self = publicURL(a.publicBaseURL, "/api/pages/"+strconv.FormatInt(p.ID, 10))
		p.WebURL = webUIURL(a.publicBaseURL, "/page/"+strconv.FormatInt(p.ID, 10))
		out = append(out, p)
	}
	if e := rows.Err(); e != nil {
		respond(w, 500, map[string]string{"error": e.Error()})
		return
	}
	respond(w, 200, out)
}
func mcpHandler(a *app) http.Handler {
	srv := mcp.NewServer(&mcp.Implementation{Name: "myconfluence", Version: "0.1.0"}, nil)
	mcp.AddTool(srv, &mcp.Tool{Name: "search_pages", Description: "Search Confluence-like pages by title or body", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"query": map[string]any{"type": "string"}}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		Query string `json:"query"`
	}) (*mcp.CallToolResult, any, error) {
		rows, e := a.db.Query("SELECT id,space,title,body,parent_id,updated FROM pages WHERE title LIKE ? OR body LIKE ? ORDER BY updated DESC", "%"+in.Query+"%", "%"+in.Query+"%")
		if e != nil {
			return nil, nil, e
		}
		defer rows.Close()
		out := []mcpPage{}
		for rows.Next() {
			var p Page
			if e = rows.Scan(&p.ID, &p.Space, &p.Title, &p.Body, &p.ParentID, &p.Updated); e != nil {
				return nil, nil, e
			}
			p.Self = publicURL(a.publicBaseURL, "/api/pages/"+strconv.FormatInt(p.ID, 10))
			p.WebURL = webUIURL(a.publicBaseURL, "/page/"+strconv.FormatInt(p.ID, 10))
			out = append(out, pageForMCP(p))
		}
		return mcpServiceURLContent(a.publicBaseURL, out), out, rows.Err()
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "get_page", Description: "Get a page by numeric ID", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "integer"}}, "required": []string{"id"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		ID int64 `json:"id"`
	}) (*mcp.CallToolResult, any, error) {
		p, e := a.get(in.ID)
		if e != nil {
			return nil, nil, e
		}
		result := pageForMCP(p)
		return mcpServiceURLContent(a.publicBaseURL, result), result, nil
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "create_page", Description: "Create a page in an existing space", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"space": map[string]any{"type": "string"}, "title": map[string]any{"type": "string"}, "body": map[string]any{"type": "string"}}, "required": []string{"space", "title"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		Space string `json:"space"`
		Title string `json:"title"`
		Body  string `json:"body"`
	}) (*mcp.CallToolResult, any, error) {
		space, title := strings.ToUpper(strings.TrimSpace(in.Space)), strings.TrimSpace(in.Title)
		if space == "" || title == "" {
			return nil, nil, fmt.Errorf("space and title are required")
		}
		res, e := a.db.Exec("INSERT INTO pages(space,title,body,updated) VALUES(?,?,?,?)", space, title, in.Body, time.Now().UTC().Format(time.RFC3339))
		if e != nil {
			return nil, nil, e
		}
		id, e := res.LastInsertId()
		if e != nil {
			return nil, nil, e
		}
		p, e := a.get(id)
		result := pageForMCP(p)
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "update_page", Description: "Update a page title and body", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "integer"}, "title": map[string]any{"type": "string"}, "body": map[string]any{"type": "string"}}, "required": []string{"id", "title", "body"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		ID    int64  `json:"id"`
		Title string `json:"title"`
		Body  string `json:"body"`
	}) (*mcp.CallToolResult, any, error) {
		title := strings.TrimSpace(in.Title)
		if title == "" {
			return nil, nil, fmt.Errorf("title is required")
		}
		res, e := a.db.Exec("UPDATE pages SET title=?,body=?,updated=? WHERE id=?", title, in.Body, time.Now().UTC().Format(time.RFC3339), in.ID)
		if e != nil {
			return nil, nil, e
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			return nil, nil, sql.ErrNoRows
		}
		p, e := a.get(in.ID)
		result := pageForMCP(p)
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "add_comment", Description: "Add a comment to a page", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"page_id": map[string]any{"type": "integer"}, "body": map[string]any{"type": "string"}}, "required": []string{"page_id", "body"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		PageID int64  `json:"page_id"`
		Body   string `json:"body"`
	}) (*mcp.CallToolResult, any, error) {
		page, e := a.get(in.PageID)
		if e != nil {
			return nil, nil, e
		}
		res, e := a.db.Exec("INSERT INTO comments(page_id,body,author,created) VALUES(?,?,?,?)", in.PageID, in.Body, "local-agent", time.Now().UTC().Format(time.RFC3339))
		if e != nil {
			return nil, nil, e
		}
		id, e := res.LastInsertId()
		if e != nil {
			return nil, nil, e
		}
		result := map[string]any{"id": id, "page_id": in.PageID, "body": in.Body, "author": "local-agent", "web_url": page.WebURL}
		return mcpServiceURLContent(a.publicBaseURL, result), result, nil
	})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return srv }, nil)
}
