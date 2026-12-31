package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	_ "modernc.org/sqlite"
)

type app struct {
	db            *sql.DB
	publicBaseURL string
	mu            sync.Mutex
	clients       map[chan string]bool
	mcpHandlers   map[string]http.Handler
}
type message struct {
	TS        string     `json:"ts"`
	Channel   string     `json:"channel"`
	User      string     `json:"user"`
	Text      string     `json:"text"`
	ThreadTS  string     `json:"thread_ts,omitempty"`
	Reactions []reaction `json:"reactions,omitempty"`
	WebURL    string     `json:"web_url,omitempty"`
}
type mcpPostInput struct {
	Channel  string `json:"channel"`
	Text     string `json:"text"`
	ThreadTS string `json:"thread_ts,omitempty"`
}
type mcpReactionInput struct {
	Timestamp string `json:"timestamp"`
	Name      string `json:"name"`
}
type mcpSearchInput struct {
	Query string `json:"query"`
}
type reaction struct {
	Name  string   `json:"name"`
	Users []string `json:"users"`
	Count int      `json:"count"`
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8787", "listen address")
	dbPath := flag.String("db", defaultDatabasePath("myslack"), "SQLite database path")
	webDir := flag.String("web-dir", "web/dist", "directory containing built web assets")
	publicBaseURL := flag.String("public-base-url", "", "public base URL override; defaults to Tailscale Service discovery")
	flag.Parse()
	if e := os.MkdirAll(filepath.Dir(*dbPath), 0o700); e != nil {
		log.Fatal(e)
	}
	db, e := sql.Open("sqlite", *dbPath)
	if e != nil {
		log.Fatal(e)
	}
	defer db.Close()
	resolvedPublicURL, e := resolvePublicBaseURL("svc:myslack", *publicBaseURL)
	if e != nil {
		if strings.TrimSpace(*publicBaseURL) != "" {
			log.Fatal(e)
		}
		log.Printf("Tailscale service URL unavailable; Slack workspace URL will be omitted: %v", e)
	}
	a := &app{db: db, publicBaseURL: resolvedPublicURL, clients: map[chan string]bool{}, mcpHandlers: map[string]http.Handler{}}
	if e = a.init(); e != nil {
		log.Fatal(e)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/auth.test", a.auth)
	mux.HandleFunc("/api/users.list", a.users)
	mux.HandleFunc("/api/conversations.list", a.channels)
	mux.HandleFunc("/api/conversations.history", a.history)
	mux.HandleFunc("/api/chat.postMessage", a.post)
	mux.HandleFunc("/api/reactions.add", a.react(true))
	mux.HandleFunc("/api/reactions.remove", a.react(false))
	mux.HandleFunc("/api/search.messages", a.search)
	mux.HandleFunc("/events", a.events)
	mux.HandleFunc("/api/users.create", a.userCreate)
	mux.HandleFunc("/api/conversations.create", a.channelCreate)
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))
	srv := &http.Server{Addr: *addr, Handler: cors(mux), ReadHeaderTimeout: 5 * time.Second}
	mux.HandleFunc("/mcp", a.mcpRoute)
	log.Printf("myslack listening on %s", *addr)
	log.Fatal(srv.ListenAndServe())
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

func (a *app) init() error {
	_, e := a.db.Exec(`PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,token TEXT NOT NULL UNIQUE); CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,name TEXT NOT NULL,workspace TEXT NOT NULL); CREATE TABLE IF NOT EXISTS messages(ts TEXT PRIMARY KEY,channel TEXT NOT NULL,user TEXT NOT NULL,text TEXT NOT NULL,thread_ts TEXT NOT NULL DEFAULT ''); CREATE TABLE IF NOT EXISTS reactions(ts TEXT NOT NULL,name TEXT NOT NULL,user TEXT NOT NULL,PRIMARY KEY(ts,name,user)); CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL);`)
	if e != nil {
		return e
	}
	var n int
	_ = a.db.QueryRow("SELECT COUNT(*) FROM users").Scan(&n)
	if n == 0 {
		_, e = a.db.Exec(`INSERT INTO workspaces VALUES('TLOCAL','My Workspace'); INSERT INTO users VALUES('UALICE','Alice','xoxb-alice-local'); INSERT INTO users VALUES('UBOB','Bob','xoxb-bob-local'); INSERT INTO channels VALUES('CGENERAL','general','TLOCAL'),('CRANDOM','random','TLOCAL')`)
	}
	return e
}
func (a *app) user(r *http.Request) (string, bool) {
	t := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	var id string
	e := a.db.QueryRow("SELECT id FROM users WHERE token=?", t).Scan(&id)
	return id, e == nil
}
func (a *app) auth(w http.ResponseWriter, r *http.Request) {
	u, ok := a.user(r)
	if !ok {
		fail(w, "invalid_auth")
		return
	}
	response := map[string]any{"ok": true, "user_id": u, "team_id": "TLOCAL"}
	if a.publicBaseURL != "" {
		response["url"] = publicURL(a.publicBaseURL, "/")
	}
	okJSON(w, response)
}
func (a *app) users(w http.ResponseWriter, r *http.Request) {
	rows, e := a.db.Query("SELECT id,name FROM users ORDER BY name")
	if e != nil {
		fail(w, "internal_error")
		return
	}
	defer rows.Close()
	var out []map[string]string
	for rows.Next() {
		var id, n string
		_ = rows.Scan(&id, &n)
		out = append(out, map[string]string{"id": id, "name": n})
	}
	okJSON(w, map[string]any{"ok": true, "members": out})
}
func (a *app) channels(w http.ResponseWriter, r *http.Request) {
	rows, e := a.db.Query("SELECT id,name FROM channels ORDER BY name")
	if e != nil {
		fail(w, "internal_error")
		return
	}
	defer rows.Close()
	var out []map[string]string
	for rows.Next() {
		var id, n string
		_ = rows.Scan(&id, &n)
		out = append(out, map[string]string{"id": id, "name": n})
	}
	okJSON(w, map[string]any{"ok": true, "channels": out})
}
func (a *app) history(w http.ResponseWriter, r *http.Request) {
	ch := r.FormValue("channel")
	rows, e := a.db.Query(`SELECT ts,channel,user,text,thread_ts FROM messages WHERE channel=? ORDER BY ts`, ch)
	if e != nil {
		fail(w, "internal_error")
		return
	}
	defer rows.Close()
	var out []message
	for rows.Next() {
		var m message
		_ = rows.Scan(&m.TS, &m.Channel, &m.User, &m.Text, &m.ThreadTS)
		m.Reactions = a.reactions(m.TS)
		out = append(out, m)
	}
	okJSON(w, map[string]any{"ok": true, "messages": out})
}
func (a *app) post(w http.ResponseWriter, r *http.Request) {
	u, ok := a.user(r)
	if !ok {
		fail(w, "invalid_auth")
		return
	}
	ch, txt := r.FormValue("channel"), r.FormValue("text")
	if ch == "" || txt == "" {
		fail(w, "invalid_arguments")
		return
	}
	if !a.validChannel(ch) {
		fail(w, "channel_not_found")
		return
	}
	thread := r.FormValue("thread_ts")
	if thread != "" && !a.validThread(ch, thread) {
		fail(w, "thread_not_found")
		return
	}
	ts := fmt.Sprintf("%d.%06d", time.Now().Unix(), time.Now().Nanosecond()/1000)
	_, e := a.db.Exec("INSERT INTO messages(ts,channel,user,text,thread_ts) VALUES(?,?,?,?,?)", ts, ch, u, txt, thread)
	if e != nil {
		fail(w, "channel_not_found")
		return
	}
	m := message{TS: ts, Channel: ch, User: u, Text: txt, ThreadTS: thread}
	a.broadcast("message", m)
	okJSON(w, map[string]any{"ok": true, "channel": ch, "ts": ts, "message": m})
}
func (a *app) react(add bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, ok := a.user(r)
		if !ok {
			fail(w, "invalid_auth")
			return
		}
		ts, n := r.FormValue("timestamp"), strings.Trim(r.FormValue("name"), ":")
		if !a.validMessage(ts) {
			fail(w, "message_not_found")
			return
		}
		var e error
		if add {
			_, e = a.db.Exec("INSERT OR IGNORE INTO reactions VALUES(?,?,?)", ts, n, u)
		} else {
			_, e = a.db.Exec("DELETE FROM reactions WHERE ts=? AND name=? AND user=?", ts, n, u)
		}
		if e != nil {
			fail(w, "message_not_found")
			return
		}
		a.broadcast("reaction", map[string]string{"ts": ts, "name": n})
		okJSON(w, map[string]any{"ok": true})
	}
}
func (a *app) search(w http.ResponseWriter, r *http.Request) {
	q := "%" + r.FormValue("query") + "%"
	rows, e := a.db.Query("SELECT ts,channel,user,text,thread_ts FROM messages WHERE text LIKE ? ORDER BY ts DESC", q)
	if e != nil {
		fail(w, "internal_error")
		return
	}
	defer rows.Close()
	var out []message
	for rows.Next() {
		var m message
		_ = rows.Scan(&m.TS, &m.Channel, &m.User, &m.Text, &m.ThreadTS)
		out = append(out, m)
	}
	okJSON(w, map[string]any{"ok": true, "messages": out, "total": len(out)})
}
func (a *app) userCreate(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.user(r); !ok {
		fail(w, "invalid_auth")
		return
	}
	name := r.FormValue("name")
	if strings.TrimSpace(name) == "" {
		fail(w, "invalid_arguments")
		return
	}
	id := fmt.Sprintf("U%d", time.Now().UnixNano())
	token := "xoxb-" + strings.ToLower(id) + "-local"
	_, e := a.db.Exec("INSERT INTO users VALUES(?,?,?)", id, name, token)
	if e != nil {
		fail(w, "internal_error")
		return
	}
	okJSON(w, map[string]string{"id": id, "name": name, "token": token})
}
func (a *app) channelCreate(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.user(r); !ok {
		fail(w, "invalid_auth")
		return
	}
	name := strings.TrimPrefix(strings.TrimSpace(r.FormValue("name")), "#")
	if name == "" {
		fail(w, "invalid_arguments")
		return
	}
	id := fmt.Sprintf("C%d", time.Now().UnixNano())
	_, e := a.db.Exec("INSERT INTO channels VALUES(?,?,?)", id, name, "TLOCAL")
	if e != nil {
		fail(w, "internal_error")
		return
	}
	okJSON(w, map[string]string{"id": id, "name": name})
}
func (a *app) reactions(ts string) []reaction {
	rows, e := a.db.Query("SELECT name,user FROM reactions WHERE ts=? ORDER BY name", ts)
	if e != nil {
		return nil
	}
	defer rows.Close()
	m := map[string][]string{}
	for rows.Next() {
		var n, u string
		_ = rows.Scan(&n, &u)
		m[n] = append(m[n], u)
	}
	out := []reaction{}
	for n, us := range m {
		out = append(out, reaction{Name: n, Users: us, Count: len(us)})
	}
	return out
}
func (a *app) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	ch := make(chan string, 16)
	a.mu.Lock()
	a.clients[ch] = true
	a.mu.Unlock()
	defer func() { a.mu.Lock(); delete(a.clients, ch); a.mu.Unlock() }()
	fl, _ := w.(http.Flusher)
	for {
		select {
		case <-r.Context().Done():
			return
		case s := <-ch:
			_, _ = fmt.Fprintf(w, "data: %s\n\n", s)
			if fl != nil {
				fl.Flush()
			}
		}
	}
}
func (a *app) broadcast(kind string, v any) {
	b, _ := json.Marshal(map[string]any{"type": kind, "data": v})
	a.mu.Lock()
	defer a.mu.Unlock()
	for c := range a.clients {
		select {
		case c <- string(b):
		default:
		}
	}
}
func (a *app) mcpHandler(userID string) http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "myslack", Version: "0.1.0"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "list_channels", Description: "List channels"}, func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
		rows, e := a.db.Query("SELECT id,name FROM channels ORDER BY name")
		if e != nil {
			return nil, nil, e
		}
		defer rows.Close()
		out := []map[string]string{}
		for rows.Next() {
			var id, n string
			if e = rows.Scan(&id, &n); e != nil {
				return nil, nil, e
			}
			out = append(out, map[string]string{"id": id, "name": n, "web_url": webUIURL(a.publicBaseURL, "/channel/"+url.PathEscape(id))})
		}
		return mcpServiceURLContent(a.publicBaseURL, out), out, rows.Err()
	})
	mcp.AddTool(server, &mcp.Tool{Name: "post_message", Description: "Post a message or thread reply"}, func(_ context.Context, _ *mcp.CallToolRequest, in mcpPostInput) (*mcp.CallToolResult, any, error) {

		if !a.validChannel(in.Channel) {
			return nil, nil, fmt.Errorf("channel_not_found")
		}
		if in.ThreadTS != "" && !a.validThread(in.Channel, in.ThreadTS) {
			return nil, nil, fmt.Errorf("thread_not_found")
		}
		ts := fmt.Sprintf("%d.%06d", time.Now().Unix(), time.Now().Nanosecond()/1000)
		_, e := a.db.Exec("INSERT INTO messages(ts,channel,user,text,thread_ts) VALUES(?,?,?,?,?)", ts, in.Channel, userID, in.Text, in.ThreadTS)
		if e != nil {
			return nil, nil, e
		}
		m := message{TS: ts, Channel: in.Channel, User: userID, Text: in.Text, ThreadTS: in.ThreadTS, WebURL: slackMessageWebUIURL(a.publicBaseURL, in.Channel, ts)}
		a.broadcast("message", m)
		return mcpServiceURLContent(a.publicBaseURL, m), m, nil
	})
	mcp.AddTool(server, &mcp.Tool{Name: "add_reaction", Description: "Add message reaction"}, func(_ context.Context, _ *mcp.CallToolRequest, in mcpReactionInput) (*mcp.CallToolResult, any, error) {

		if !a.validMessage(in.Timestamp) {
			return nil, nil, fmt.Errorf("message_not_found")
		}
		_, e := a.db.Exec("INSERT OR IGNORE INTO reactions VALUES(?,?,?)", in.Timestamp, strings.Trim(in.Name, ":"), userID)
		if e == nil {
			a.broadcast("reaction", in)
		}
		var channel string
		_ = a.db.QueryRow("SELECT channel FROM messages WHERE ts=?", in.Timestamp).Scan(&channel)
		result := map[string]any{"ok": e == nil, "web_url": slackMessageWebUIURL(a.publicBaseURL, channel, in.Timestamp)}
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "remove_reaction", Description: "Remove message reaction"}, func(_ context.Context, _ *mcp.CallToolRequest, in mcpReactionInput) (*mcp.CallToolResult, any, error) {

		if !a.validMessage(in.Timestamp) {
			return nil, nil, fmt.Errorf("message_not_found")
		}
		_, e := a.db.Exec("DELETE FROM reactions WHERE ts=? AND name=? AND user=?", in.Timestamp, strings.Trim(in.Name, ":"), userID)
		if e == nil {
			a.broadcast("reaction", in)
		}
		var channel string
		_ = a.db.QueryRow("SELECT channel FROM messages WHERE ts=?", in.Timestamp).Scan(&channel)
		result := map[string]any{"ok": e == nil, "web_url": slackMessageWebUIURL(a.publicBaseURL, channel, in.Timestamp)}
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(server, &mcp.Tool{Name: "search_messages", Description: "Search messages"}, func(_ context.Context, _ *mcp.CallToolRequest, in mcpSearchInput) (*mcp.CallToolResult, any, error) {
		rows, e := a.db.Query("SELECT ts,channel,user,text,thread_ts FROM messages WHERE text LIKE ? ORDER BY ts DESC", "%"+in.Query+"%")
		if e != nil {
			return nil, nil, e
		}
		defer rows.Close()
		out := []message{}
		for rows.Next() {
			var m message
			if e = rows.Scan(&m.TS, &m.Channel, &m.User, &m.Text, &m.ThreadTS); e != nil {
				return nil, nil, e
			}
			m.WebURL = slackMessageWebUIURL(a.publicBaseURL, m.Channel, m.TS)
			out = append(out, m)
		}
		return mcpServiceURLContent(a.publicBaseURL, out), out, rows.Err()
	})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)
}
func (a *app) mcpRoute(w http.ResponseWriter, r *http.Request) {
	userID := r.URL.Query().Get("user_id")
	authenticatedUser, ok := a.user(r)
	if !ok || userID == "" || authenticatedUser != userID {
		http.Error(w, "provide the matching user_id and that user's Bearer token", http.StatusUnauthorized)
		return
	}
	a.mu.Lock()
	handler := a.mcpHandlers[userID]
	if handler == nil {
		handler = a.mcpHandler(userID)
		a.mcpHandlers[userID] = handler
	}
	a.mu.Unlock()
	handler.ServeHTTP(w, r)
}
func (a *app) validChannel(id string) bool {
	var exists bool
	return a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM channels WHERE id=?)", id).Scan(&exists) == nil && exists
}
func (a *app) validMessage(ts string) bool {
	var exists bool
	return a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM messages WHERE ts=?)", ts).Scan(&exists) == nil && exists
}
func (a *app) validThread(channel, ts string) bool {
	var exists bool
	return a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM messages WHERE ts=? AND channel=? AND thread_ts='')", ts, channel).Scan(&exists) == nil && exists
}
func (a *app) validUser(id string) bool {
	var exists bool
	return a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE id=?)", id).Scan(&exists) == nil && exists
}
func okJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, e string) { okJSON(w, map[string]any{"ok": false, "error": e}) }
func cors(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "http://"+r.Host || origin == "https://"+r.Host {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if r.Method == http.MethodOptions {
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			_ = r.ParseForm()
		}
		h.ServeHTTP(w, r)
	})
}
