package main

import (
	"database/sql"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func TestParseJQLConditions(t *testing.T) {
	got, err := parseJQL(`project = DEMO AND status = "In Progress" AND assignee = local-agent AND text ~ "urgent task"`)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 {
		t.Fatalf("got %d conditions, want 4", len(got))
	}
	if got[3].field != "text" || got[3].value != "urgent task" {
		t.Fatalf("unexpected text condition: %#v", got[3])
	}
}

func TestParseJQLRejectsUnknownFieldAndUnclosedQuote(t *testing.T) {
	for _, q := range []string{`wat = value`, `summary ~ "unfinished`} {
		if _, err := parseJQL(q); err == nil {
			t.Errorf("parseJQL(%q) succeeded, want error", q)
		}
	}
}

func TestSearchIssuesFiltersAndPaginates(t *testing.T) {
	db, err := sql.Open("sqlite", t.TempDir()+"/myjira-test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE projects(key TEXT PRIMARY KEY,name TEXT); CREATE TABLE issues(id INTEGER PRIMARY KEY,key TEXT,project_key TEXT,summary TEXT,description TEXT,status TEXT,assignee TEXT,issue_type TEXT,priority TEXT,labels TEXT,due_date TEXT); INSERT INTO projects VALUES('DEMO','Demo'); INSERT INTO issues VALUES(1,'DEMO-1','DEMO','urgent task one','','In Progress','local-agent','Task','Medium','[]',''); INSERT INTO issues VALUES(2,'DEMO-2','DEMO','urgent task two','','In Progress','local-agent','Task','Medium','[]',''); INSERT INTO issues VALUES(3,'DEMO-3','DEMO','urgent task three','','Done','local-agent','Task','Medium','[]','');`)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db}
	got, total, err := a.searchIssues(`project = DEMO AND status = "In Progress" AND assignee = local-agent AND text ~ "urgent task"`, 1, 1)
	if err != nil {
		t.Fatal(err)
	}
	if total != 2 || len(got) != 1 || got[0].Key != "DEMO-1" {
		t.Fatalf("got total=%d rows=%v, want 2 and DEMO-1", total, got)
	}
	_, _, err = a.searchIssues(`project = DEMO AND unknown = yes`, 0, 10)
	if err == nil || !strings.Contains(err.Error(), "unsupported JQL field") {
		t.Fatalf("unexpected unsupported field error: %v", err)
	}
}

func TestUpdateIssuePreservesOmittedAssigneeAndSavesType(t *testing.T) {
	db, err := sql.Open("sqlite", t.TempDir()+"/update-test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE issues(id INTEGER PRIMARY KEY,key TEXT,project_key TEXT,summary TEXT,description TEXT,status TEXT,assignee TEXT,issue_type TEXT,priority TEXT,labels TEXT,due_date TEXT); INSERT INTO issues VALUES(1,'DEMO-1','DEMO','before','','To Do','user-1','Task','Medium','[]','');`)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{db: db}
	if err = a.updateIssue("DEMO-1", map[string]any{"summary": "after", "issuetype": map[string]string{"name": "Bug"}}); err != nil {
		t.Fatal(err)
	}
	got, err := a.get("DEMO-1")
	if err != nil {
		t.Fatal(err)
	}
	if got.Fields["summary"] != "after" || got.Fields["assignee"].(map[string]string)["accountId"] != "user-1" || got.Fields["issuetype"].(map[string]string)["name"] != "Bug" {
		t.Fatalf("unexpected updated issue: %#v", got.Fields)
	}
}

func TestAddCommentRequiresExistingIssue(t *testing.T) {
	db, err := sql.Open("sqlite", t.TempDir()+"/comment-test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE issues(id INTEGER PRIMARY KEY,key TEXT,project_key TEXT,summary TEXT,description TEXT,status TEXT,assignee TEXT,issue_type TEXT,priority TEXT,labels TEXT,due_date TEXT); CREATE TABLE comments(id INTEGER PRIMARY KEY,issue_key TEXT,body TEXT,author TEXT,created TEXT);`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = (&app{db: db}).addComment("DEMO-404", "orphan"); err == nil {
		t.Fatal("addComment succeeded for missing issue")
	}
	var count int
	if err = db.QueryRow("SELECT COUNT(*) FROM comments").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("inserted %d orphan comments", count)
	}
}
