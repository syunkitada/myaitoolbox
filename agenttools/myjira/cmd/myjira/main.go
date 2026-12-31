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
type issue struct {
	ID     int64          `json:"id"`
	Key    string         `json:"key"`
	Fields map[string]any `json:"fields"`
	Self   string         `json:"self,omitempty"`
	WebURL string         `json:"web_url,omitempty"`
}
type mcpIssue struct {
	ID     int64          `json:"id"`
	Key    string         `json:"key"`
	Fields map[string]any `json:"fields"`
	WebURL string         `json:"web_url,omitempty"`
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8788", "listen address")
	path := flag.String("db", defaultDatabasePath("myjira"), "SQLite database path")
	webDir := flag.String("web-dir", "web/dist", "directory containing built web assets")
	publicBaseURL := flag.String("public-base-url", "", "public base URL override; defaults to Tailscale Service discovery")
	flag.Parse()
	if err := os.MkdirAll(filepath.Dir(*path), 0o700); err != nil {
		log.Fatal(err)
	}
	db, err := sql.Open("sqlite", *path)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	resolvedPublicURL, err := resolvePublicBaseURL("svc:myjira", *publicBaseURL)
	if err != nil {
		if strings.TrimSpace(*publicBaseURL) != "" {
			log.Fatal(err)
		}
		log.Printf("Tailscale service URL unavailable; API self links will be relative: %v", err)
	}
	a := &app{db: db, publicBaseURL: resolvedPublicURL}
	if _, err = db.Exec(`PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS projects(key TEXT PRIMARY KEY,name TEXT NOT NULL); CREATE TABLE IF NOT EXISTS issues(id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT UNIQUE,project_key TEXT NOT NULL,summary TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'To Do',assignee TEXT NOT NULL DEFAULT '',issue_type TEXT NOT NULL DEFAULT 'Task',priority TEXT NOT NULL DEFAULT 'Medium',labels TEXT NOT NULL DEFAULT '[]',due_date TEXT NOT NULL DEFAULT '',FOREIGN KEY(project_key) REFERENCES projects(key)); CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT,issue_key TEXT NOT NULL,body TEXT NOT NULL,author TEXT NOT NULL,created TEXT NOT NULL); CREATE TABLE IF NOT EXISTS links(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,target TEXT NOT NULL,link_type TEXT NOT NULL); CREATE TABLE IF NOT EXISTS users(account_id TEXT PRIMARY KEY,display_name TEXT NOT NULL); INSERT OR IGNORE INTO users VALUES('local-agent','Local Agent'); INSERT OR IGNORE INTO projects VALUES('DEMO','Demo Project');`); err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/rest/api/3/project", a.projects)
	mux.HandleFunc("/rest/api/3/issue", a.issues)
	mux.HandleFunc("/rest/api/3/issue/", a.issue)
	mux.HandleFunc("/rest/api/3/search", a.search)
	mux.HandleFunc("/rest/api/3/users", a.users)
	mux.HandleFunc("/rest/api/3/issuetype", a.metadata("issuetype"))
	mux.HandleFunc("/rest/api/3/priority", a.metadata("priority"))
	mux.HandleFunc("/rest/api/3/issueLink", a.issueLink)
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))
	mux.Handle("/mcp", mcpHandler(a))
	log.Printf("myjira listening on %s", *addr)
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

func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func body(r *http.Request) map[string]any {
	var v map[string]any
	_ = json.NewDecoder(r.Body).Decode(&v)
	return v
}
func (a *app) projects(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		v := body(r)
		k, _ := v["key"].(string)
		n, _ := v["name"].(string)
		if k == "" || n == "" {
			write(w, 400, map[string]string{"error": "key and name required"})
			return
		}
		_, e := a.db.Exec("INSERT INTO projects VALUES(?,?)", strings.ToUpper(k), n)
		if e != nil {
			write(w, 400, map[string]string{"error": e.Error()})
			return
		}
		write(w, 201, map[string]any{"key": strings.ToUpper(k), "name": n})
		return
	}
	rows, e := a.db.Query("SELECT key,name FROM projects ORDER BY key")
	if e != nil {
		write(w, 500, map[string]string{"error": e.Error()})
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var k, n string
		_ = rows.Scan(&k, &n)
		out = append(out, map[string]string{"key": k, "name": n})
	}
	write(w, 200, out)
}
func (a *app) issues(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		write(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	v := body(r)
	f, _ := v["fields"].(map[string]any)
	project, _ := f["project"].(map[string]any)
	pk, _ := project["key"].(string)
	summary, _ := f["summary"].(string)
	if pk == "" || summary == "" {
		write(w, 400, map[string]string{"error": "fields.project.key and fields.summary required"})
		return
	}
	issueType := "Task"
	if x, ok := f["issuetype"].(map[string]any); ok {
		if s, ok := x["name"].(string); ok && s != "" {
			issueType = s
		}
	}
	labels, _ := json.Marshal(f["labels"])
	if string(labels) == "null" {
		labels = []byte("[]")
	}
	res, e := a.db.Exec("INSERT INTO issues(key,project_key,summary,description,issue_type,priority,assignee,labels,due_date) VALUES('',?,?,?,?,?,?,?,?)", strings.ToUpper(pk), summary, text(f["description"]), issueType, nested(f, "priority", "name", "Medium"), nested(f, "assignee", "accountId", ""), string(labels), text(f["duedate"]))
	if e != nil {
		write(w, 400, map[string]string{"error": e.Error()})
		return
	}
	id, _ := res.LastInsertId()
	key := fmt.Sprintf("%s-%d", strings.ToUpper(pk), id)
	_, _ = a.db.Exec("UPDATE issues SET key=? WHERE id=?", key, id)
	i, _ := a.get(key)
	write(w, 201, map[string]any{"id": fmt.Sprint(id), "key": key, "self": i.Self, "web_url": i.WebURL, "fields": i.Fields})
}
func text(v any) string { s, _ := v.(string); return s }
func nested(m map[string]any, k, sub, def string) string {
	switch x := m[k].(type) {
	case map[string]any:
		if value, ok := x[sub].(string); ok {
			return value
		}
	case map[string]string:
		if value, ok := x[sub]; ok {
			return value
		}
	}
	return def
}
func (a *app) get(k string) (issue, error) {
	var i issue
	var project, summary, desc, status, assignee, typ, priority, labels, due string
	e := a.db.QueryRow("SELECT id,key,project_key,summary,description,status,assignee,issue_type,priority,labels,due_date FROM issues WHERE key=?", strings.ToUpper(k)).Scan(&i.ID, &i.Key, &project, &summary, &desc, &status, &assignee, &typ, &priority, &labels, &due)
	if e != nil {
		return i, e
	}
	var ls []string
	_ = json.Unmarshal([]byte(labels), &ls)
	i.Fields = map[string]any{"project": map[string]string{"key": project}, "summary": summary, "description": desc, "status": map[string]string{"name": status}, "assignee": map[string]string{"accountId": assignee}, "issuetype": map[string]string{"name": typ}, "priority": map[string]string{"name": priority}, "labels": ls, "duedate": due}
	i.Self = publicURL(a.publicBaseURL, "/rest/api/3/issue/"+i.Key)
	i.WebURL = webUIURL(a.publicBaseURL, "/issue/"+url.PathEscape(i.Key))
	return i, nil
}

func issueForMCP(i issue) mcpIssue {
	return mcpIssue{ID: i.ID, Key: i.Key, Fields: i.Fields, WebURL: i.WebURL}
}

func issuesForMCP(issues []issue) []mcpIssue {
	out := make([]mcpIssue, len(issues))
	for i, item := range issues {
		out[i] = issueForMCP(item)
	}
	return out
}

func (a *app) updateIssue(key string, fields map[string]any) error {
	if _, err := a.get(key); err != nil {
		return err
	}
	cols := map[string]string{"summary": "summary", "description": "description", "assignee": "assignee", "priority": "priority", "issuetype": "issue_type", "labels": "labels", "duedate": "due_date", "status": "status"}
	for field, col := range cols {
		value, ok := fields[field]
		if !ok {
			continue
		}
		str := text(value)
		switch field {
		case "assignee":
			str = nested(fields, field, "accountId", "")
		case "priority", "issuetype":
			str = nested(fields, field, "name", "")
		case "labels":
			b, err := json.Marshal(value)
			if err != nil {
				return err
			}
			str = string(b)
		}
		if _, err := a.db.Exec("UPDATE issues SET "+col+"=? WHERE key=?", str, strings.ToUpper(key)); err != nil {
			return err
		}
	}
	return nil
}
func (a *app) addComment(key, comment string) (int64, error) {
	if _, err := a.get(key); err != nil {
		return 0, err
	}
	res, err := a.db.Exec("INSERT INTO comments(issue_key,body,author,created) VALUES(?,?,?,?)", strings.ToUpper(key), comment, "local-agent", time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (a *app) issue(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/rest/api/3/issue/")
	parts := strings.Split(rest, "/")
	k := parts[0]
	if len(parts) > 1 && parts[1] == "comment" {
		if r.Method == http.MethodPost {
			v := body(r)
			b := text(v["body"])
			id, e := a.addComment(k, b)
			if e != nil {
				write(w, 404, map[string]string{"error": "issue not found"})
				return
			}
			write(w, 201, map[string]any{"id": id, "body": b, "author": map[string]string{"displayName": "local-agent"}})
			return
		}
		if r.Method != http.MethodGet {
			write(w, 405, map[string]string{"error": "method not allowed"})
			return
		}
		if _, err := a.get(k); err != nil {
			write(w, 404, map[string]string{"error": "issue not found"})
			return
		}
		rows, e := a.db.Query("SELECT id,body,author,created FROM comments WHERE issue_key=? ORDER BY id", k)
		if e != nil {
			write(w, 500, map[string]string{"error": e.Error()})
			return
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var id int64
			var b, u, c string
			_ = rows.Scan(&id, &b, &u, &c)
			out = append(out, map[string]any{"id": id, "body": b, "author": map[string]string{"displayName": u}, "created": c})
		}
		write(w, 200, map[string]any{"comments": out})
		return
	}
	if len(parts) > 1 && parts[1] == "link" && r.Method == http.MethodGet {
		rows, e := a.db.Query("SELECT source,target,link_type FROM links WHERE source=? OR target=?", k, k)
		if e != nil {
			write(w, 500, map[string]string{"error": e.Error()})
			return
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var s, t, typ string
			_ = rows.Scan(&s, &t, &typ)
			out = append(out, map[string]any{"type": map[string]string{"name": typ}, "outwardIssue": map[string]string{"key": s}, "inwardIssue": map[string]string{"key": t}})
		}
		write(w, 200, map[string]any{"issueLinks": out})
		return
	}
	if len(parts) > 1 && parts[1] == "transitions" && r.Method == http.MethodGet {
		write(w, 200, map[string]any{"transitions": []map[string]any{{"id": "todo", "name": "To Do"}, {"id": "progress", "name": "In Progress"}, {"id": "done", "name": "Done"}}})
		return
	}
	switch r.Method {
	case http.MethodGet:
		i, e := a.get(k)
		if e != nil {
			write(w, 404, map[string]string{"error": "issue not found"})
			return
		}
		write(w, 200, i)
	case http.MethodPut:
		v := body(r)
		f, _ := v["fields"].(map[string]any)
		if f == nil {
			f = v
		}
		if err := a.updateIssue(k, f); err != nil {
			write(w, 404, map[string]string{"error": "issue not found"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case http.MethodPost:
		i, e := a.get(k)
		if e != nil {
			write(w, 404, map[string]string{"error": "issue not found"})
			return
		}
		var v map[string]any
		_ = json.NewDecoder(r.Body).Decode(&v)
		transition, _ := v["transition"].(map[string]any)
		id := text(transition["id"])
		status := map[string]string{"todo": "To Do", "progress": "In Progress", "done": "Done"}[id]
		if status == "" {
			status = text(transition["name"])
		}
		if status != "" {
			_, _ = a.db.Exec("UPDATE issues SET status=? WHERE key=?", status, k)
		}
		_ = i
		write(w, 204, nil)
	default:
		write(w, 405, map[string]string{"error": "method not allowed"})
	}
}
func (a *app) metadata(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if kind == "issuetype" {
			write(w, 200, []map[string]any{{"id": "10001", "name": "Task"}, {"id": "10002", "name": "Bug"}, {"id": "10003", "name": "Story"}, {"id": "10004", "name": "Epic"}})
			return
		}
		write(w, 200, []map[string]any{{"id": "1", "name": "Highest"}, {"id": "2", "name": "High"}, {"id": "3", "name": "Medium"}, {"id": "4", "name": "Low"}, {"id": "5", "name": "Lowest"}})
	}
}
func (a *app) users(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		v := body(r)
		n := text(v["displayName"])
		id := text(v["accountId"])
		if id == "" {
			id = fmt.Sprintf("user-%d", time.Now().UnixNano())
		}
		if n == "" {
			write(w, 400, map[string]string{"error": "displayName required"})
			return
		}
		_, e := a.db.Exec("INSERT INTO users VALUES(?,?)", id, n)
		if e != nil {
			write(w, 400, map[string]string{"error": e.Error()})
			return
		}
		write(w, 201, map[string]string{"accountId": id, "displayName": n})
		return
	}
	q := r.URL.Query().Get("query")
	rows, e := a.db.Query("SELECT account_id,display_name FROM users WHERE display_name LIKE ? ORDER BY display_name", "%"+q+"%")
	if e != nil {
		write(w, 500, map[string]string{"error": e.Error()})
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var id, n string
		_ = rows.Scan(&id, &n)
		out = append(out, map[string]string{"accountId": id, "displayName": n})
	}
	write(w, 200, out)
}
func (a *app) issueLink(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		write(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	v := body(r)
	t, _ := v["type"].(map[string]any)
	o, _ := v["outwardIssue"].(map[string]any)
	i, _ := v["inwardIssue"].(map[string]any)
	typ := text(t["name"])
	src, dst := text(o["key"]), text(i["key"])
	if typ == "" || src == "" || dst == "" {
		write(w, 400, map[string]string{"error": "type.name, outwardIssue.key, inwardIssue.key required"})
		return
	}
	if _, e := a.get(src); e != nil {
		write(w, 404, map[string]string{"error": "outward issue not found"})
		return
	}
	if _, e := a.get(dst); e != nil {
		write(w, 404, map[string]string{"error": "inward issue not found"})
		return
	}
	_, e := a.db.Exec("INSERT INTO links(source,target,link_type) VALUES(?,?,?)", src, dst, typ)
	if e != nil {
		write(w, 500, map[string]string{"error": e.Error()})
		return
	}
	w.WriteHeader(201)
}

type jqlCondition struct{ field, operator, value string }

func splitJQLAnd(query string) ([]string, error) {
	var parts []string
	start, quote := 0, rune(0)
	runes := []rune(query)
	for i := 0; i < len(runes); i++ {
		c := runes[i]
		if quote != 0 {
			if c == quote && (i == 0 || runes[i-1] != '\\') {
				quote = 0
			}
			continue
		}
		if c == '"' || c == '\'' {
			quote = c
			continue
		}
		if i+3 <= len(runes) && strings.EqualFold(string(runes[i:i+3]), "AND") && (i == 0 || runes[i-1] == ' ' || runes[i-1] == '\t') && (i+3 == len(runes) || runes[i+3] == ' ' || runes[i+3] == '\t') {
			parts = append(parts, string(runes[start:i]))
			i += 2
			start = i + 1
		}
	}
	if quote != 0 {
		return nil, fmt.Errorf("unterminated quoted value")
	}
	parts = append(parts, string(runes[start:]))
	return parts, nil
}
func parseJQL(query string) ([]jqlCondition, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, nil
	}
	parts, e := splitJQLAnd(query)
	if e != nil {
		return nil, e
	}
	out := []jqlCondition{}
	for _, part := range parts {
		p := strings.TrimSpace(part)
		op := "="
		idx := strings.Index(p, "=")
		if idx < 0 {
			idx = strings.Index(p, "~")
			op = "~"
		}
		if idx < 0 {
			return nil, fmt.Errorf("expected field = value or field ~ value in %q", p)
		}
		field := strings.ToLower(strings.TrimSpace(p[:idx]))
		value := strings.TrimSpace(p[idx+1:])
		if len(value) >= 2 && ((value[0] == '"' && value[len(value)-1] == '"') || (value[0] == '\'' && value[len(value)-1] == '\'')) {
			value = value[1 : len(value)-1]
		}
		if value == "" {
			return nil, fmt.Errorf("empty value for %s", field)
		}
		if field != "project" && field != "status" && field != "assignee" && field != "text" && field != "summary" && field != "key" {
			return nil, fmt.Errorf("unsupported JQL field %q", field)
		}
		if field == "text" || field == "summary" {
			if op != "~" && !(field == "summary" && op == "=") {
				return nil, fmt.Errorf("unsupported operator for %s", field)
			}
		} else if op != "=" {
			return nil, fmt.Errorf("unsupported operator for %s", field)
		}
		out = append(out, jqlCondition{field, op, value})
	}
	return out, nil
}
func (a *app) searchIssues(jql string, start, max int) ([]issue, int, error) {
	conds, e := parseJQL(jql)
	if e != nil {
		return nil, 0, e
	}
	where := []string{"1=1"}
	args := []any{}
	for _, c := range conds {
		switch c.field {
		case "project":
			where = append(where, "project_key = ?")
			args = append(args, strings.ToUpper(c.value))
		case "status":
			where = append(where, "LOWER(status) = LOWER(?)")
			args = append(args, c.value)
		case "assignee":
			where = append(where, "LOWER(assignee) = LOWER(?)")
			args = append(args, c.value)
		case "text":
			where = append(where, "(LOWER(summary) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?) OR LOWER(key) LIKE LOWER(?))")
			term := "%" + c.value + "%"
			args = append(args, term, term, term)
		case "summary":
			if c.operator == "=" {
				where = append(where, "LOWER(summary)=LOWER(?)")
				args = append(args, c.value)
			} else {
				where = append(where, "LOWER(summary) LIKE LOWER(?)")
				args = append(args, "%"+c.value+"%")
			}
		case "key":
			where = append(where, "UPPER(key)=UPPER(?)")
			args = append(args, c.value)
		}
	}
	clause := strings.Join(where, " AND ")
	var total int
	if e = a.db.QueryRow("SELECT COUNT(*) FROM issues WHERE "+clause, args...).Scan(&total); e != nil {
		return nil, 0, e
	}
	if start < 0 {
		start = 0
	}
	if max <= 0 {
		max = 50
	}
	if max > 100 {
		max = 100
	}
	queryArgs := append(append([]any{}, args...), max, start)
	rows, e := a.db.Query("SELECT key FROM issues WHERE "+clause+" ORDER BY id DESC LIMIT ? OFFSET ?", queryArgs...)
	if e != nil {
		return nil, 0, e
	}
	defer rows.Close()
	out := []issue{}
	for rows.Next() {
		var k string
		if e = rows.Scan(&k); e != nil {
			return nil, 0, e
		}
		i, err := a.get(k)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, i)
	}
	return out, total, rows.Err()
}
func (a *app) search(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		write(w, 405, map[string]string{"error": "method not allowed"})
		return
	}
	q := r.URL.Query()
	start, _ := strconv.Atoi(q.Get("startAt"))
	max, _ := strconv.Atoi(q.Get("maxResults"))
	out, total, e := a.searchIssues(q.Get("jql"), start, max)
	if e != nil {
		write(w, 400, map[string]any{"errorMessages": []string{e.Error()}, "errors": map[string]string{}})
		return
	}
	if max <= 0 {
		max = 50
	}
	if max > 100 {
		max = 100
	}
	if start < 0 {
		start = 0
	}
	write(w, 200, map[string]any{"startAt": start, "maxResults": max, "total": total, "issues": out})
}

func mcpHandler(a *app) http.Handler {
	srv := mcp.NewServer(&mcp.Implementation{Name: "myjira", Version: "0.1.0"}, nil)
	mcp.AddTool(srv, &mcp.Tool{Name: "search_issues", Description: "Search Jira-like issues", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"query": map[string]any{"type": "string"}, "startAt": map[string]any{"type": "integer"}, "maxResults": map[string]any{"type": "integer"}}}}, func(ctx context.Context, _ *mcp.CallToolRequest, in struct {
		Query      string `json:"query"`
		StartAt    int    `json:"startAt"`
		MaxResults int    `json:"maxResults"`
	}) (*mcp.CallToolResult, any, error) {
		out, total, e := a.searchIssues(in.Query, in.StartAt, in.MaxResults)
		if e != nil {
			return nil, nil, e
		}
		result := map[string]any{"startAt": in.StartAt, "maxResults": len(out), "total": total, "issues": issuesForMCP(out)}
		return mcpServiceURLContent(a.publicBaseURL, result), result, nil
	})

	mcp.AddTool(srv, &mcp.Tool{Name: "create_issue", Description: "Create an issue in a project", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"project_key": map[string]any{"type": "string"}, "summary": map[string]any{"type": "string"}, "description": map[string]any{"type": "string"}}, "required": []string{"project_key", "summary"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		ProjectKey  string `json:"project_key"`
		Summary     string `json:"summary"`
		Description string `json:"description"`
	}) (*mcp.CallToolResult, any, error) {
		res, e := a.db.Exec("INSERT INTO issues(key,project_key,summary,description) VALUES('',?,?,?)", strings.ToUpper(in.ProjectKey), in.Summary, in.Description)
		if e != nil {
			return nil, nil, e
		}
		id, _ := res.LastInsertId()
		key := fmt.Sprintf("%s-%d", strings.ToUpper(in.ProjectKey), id)
		_, e = a.db.Exec("UPDATE issues SET key=? WHERE id=?", key, id)
		if e != nil {
			return nil, nil, e
		}
		i, e := a.get(key)
		result := issueForMCP(i)
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "update_issue", Description: "Update issue fields or status", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"key": map[string]any{"type": "string"}, "summary": map[string]any{"type": "string"}, "status": map[string]any{"type": "string"}, "assignee": map[string]any{"type": "string"}}, "required": []string{"key"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		Key      string  `json:"key"`
		Summary  string  `json:"summary"`
		Status   string  `json:"status"`
		Assignee *string `json:"assignee"`
	}) (*mcp.CallToolResult, any, error) {
		fields := map[string]any{}
		if in.Summary != "" {
			fields["summary"] = in.Summary
		}
		if in.Status != "" {
			fields["status"] = in.Status
		}
		if in.Assignee != nil {
			fields["assignee"] = map[string]any{"accountId": *in.Assignee}
		}
		if e := a.updateIssue(in.Key, fields); e != nil {
			return nil, nil, e
		}
		i, e := a.get(in.Key)
		result := issueForMCP(i)
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "comment_issue", Description: "Add a comment to an issue", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"key": map[string]any{"type": "string"}, "body": map[string]any{"type": "string"}}, "required": []string{"key", "body"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		Key  string `json:"key"`
		Body string `json:"body"`
	}) (*mcp.CallToolResult, any, error) {
		id, e := a.addComment(in.Key, in.Body)
		if e != nil {
			return nil, nil, e
		}
		i, e := a.get(in.Key)
		if e != nil {
			return nil, nil, e
		}
		result := map[string]any{"id": id, "body": in.Body, "issueKey": in.Key, "web_url": i.WebURL}
		return mcpServiceURLContent(a.publicBaseURL, result), result, nil
	})

	mcp.AddTool(srv, &mcp.Tool{Name: "transition_issue", Description: "Move an issue to a workflow status", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"key": map[string]any{"type": "string"}, "status": map[string]any{"type": "string"}}, "required": []string{"key", "status"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		Key    string `json:"key"`
		Status string `json:"status"`
	}) (*mcp.CallToolResult, any, error) {
		if _, e := a.get(in.Key); e != nil {
			return nil, nil, e
		}
		_, e := a.db.Exec("UPDATE issues SET status=? WHERE key=?", in.Status, in.Key)
		if e != nil {
			return nil, nil, e
		}
		i, e := a.get(in.Key)
		result := issueForMCP(i)
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	mcp.AddTool(srv, &mcp.Tool{Name: "link_issues", Description: "Create a directional link between two issues", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"source": map[string]any{"type": "string"}, "target": map[string]any{"type": "string"}, "type": map[string]any{"type": "string"}}, "required": []string{"source", "target", "type"}}}, func(_ context.Context, _ *mcp.CallToolRequest, in struct {
		Source string `json:"source"`
		Target string `json:"target"`
		Type   string `json:"type"`
	}) (*mcp.CallToolResult, any, error) {
		if _, e := a.get(in.Source); e != nil {
			return nil, nil, e
		}
		if _, e := a.get(in.Target); e != nil {
			return nil, nil, e
		}
		_, e := a.db.Exec("INSERT INTO links(source,target,link_type) VALUES(?,?,?)", in.Source, in.Target, in.Type)
		source, _ := a.get(in.Source)
		target, _ := a.get(in.Target)
		result := map[string]string{"source": in.Source, "target": in.Target, "type": in.Type, "source_web_url": source.WebURL, "target_web_url": target.WebURL}
		return mcpServiceURLContent(a.publicBaseURL, result), result, e
	})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return srv }, nil)
}
