package entrypoint

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/agentcron"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/config"
)

const agentTurnStopTimeout = 45 * time.Second

type agentSessionSummary struct {
	SessionID string `json:"session_id"`
	Title     string `json:"title"`
	Status    string `json:"status"`
	UpdatedAt int64  `json:"updated_at"`
}

type agentPendingRequest struct {
	RequestID        string          `json:"request_id"`
	Type             string          `json:"type"`
	Method           string          `json:"method"`
	Params           json.RawMessage `json:"params"`
	AllowedDecisions []string        `json:"allowed_decisions,omitempty"`
	Questions        json.RawMessage `json:"questions,omitempty"`
	Resolving        bool            `json:"resolving"`
}

type agentCronSummary struct {
	Name       string     `json:"name"`
	Expression string     `json:"cron"`
	Timezone   string     `json:"timezone"`
	NextRunAt  time.Time  `json:"next_run_at"`
	LastRunAt  *time.Time `json:"last_run_at"`
	LastStatus *string    `json:"last_status"`
}

func (s *Server) registerAgentRoutes(e *echo.Echo) {
	prefix := s.basePath
	e.POST(prefix+"/api/agent/start", s.agentStart)
	e.GET(prefix+"/api/agent/sessions", s.agentList)
	e.GET(prefix+"/api/agent/sessions/:id", s.agentRead)
	e.POST(prefix+"/api/agent/sessions/:id/send", s.agentSend)
	e.POST(prefix+"/api/agent/sessions/:id/respond", s.agentRespond)
	e.POST(prefix+"/api/agent/sessions/:id/stop", s.agentStop)
	e.DELETE(prefix+"/api/agent/sessions/:id", s.agentDelete)
	e.GET(prefix+"/api/agent/crons", s.agentCronList)
	e.GET(prefix+"/api/agent/crons/all", s.agentCronListAll)
	e.GET(prefix+"/api/agent/crons/detail", s.agentCronDetailAll)
	e.POST(prefix+"/api/agent/crons", s.agentCronCreate)
	e.GET(prefix+"/api/agent/crons/runs", s.agentCronRuns)
	e.DELETE(prefix+"/api/agent/crons/:name", s.agentCronDelete)
}

type projectAgentCronSummary struct {
	Project string `json:"project"`
	agentCronSummary
}

type projectAgentCronDetail struct {
	Project string          `json:"project"`
	Prompt  string          `json:"prompt"`
	Runs    []agentcron.Run `json:"runs"`
}

func (s *Server) agentCronDetailAll(c echo.Context) error {
	projectName := c.QueryParam("project")
	name := c.QueryParam("name")
	if projectName == "" || name == "" {
		writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("project and name are required")})
		return nil
	}
	projects, err := s.projects.List(c.Request().Context())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	for _, project := range projects {
		if project.Name != projectName {
			continue
		}
		store := agentcron.NewStore(project.Path, project.Name)
		definitions, err := store.List(c.Request().Context())
		if err != nil {
			writeError(c.Response(), err)
			return nil
		}
		for _, def := range definitions {
			if def.Name != name {
				continue
			}
			runs, err := store.ListRuns(c.Request().Context(), name, 20)
			if err != nil {
				writeError(c.Response(), err)
				return nil
			}
			if runs == nil {
				runs = []agentcron.Run{}
			}
			writeJSONResponse(c.Response(), http.StatusOK, projectAgentCronDetail{Project: project.Name, Prompt: def.Prompt, Runs: runs})
			return nil
		}
		writeError(c.Response(), &httpError{status: http.StatusNotFound, err: agentcron.ErrNotFound})
		return nil
	}
	writeError(c.Response(), &httpError{status: http.StatusNotFound, err: errors.New("project not found")})
	return nil
}

func (s *Server) agentCronListAll(c echo.Context) error {
	projects, err := s.projects.List(c.Request().Context())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	cfg, err := config.NewStore().Load(c.Request().Context())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	items := make([]projectAgentCronSummary, 0)
	errorsByProject := make(map[string]string)
	for _, project := range projects {
		store := agentcron.NewStore(project.Path, project.Name)
		definitions, listErr := store.List(c.Request().Context())
		if listErr != nil {
			errorsByProject[project.Name] = listErr.Error()
			continue
		}
		for _, def := range definitions {
			next, nextErr := agentcron.NextRunAt(def, time.Now())
			if nextErr != nil {
				errorsByProject[project.Name] = nextErr.Error()
				continue
			}
			runs, runsErr := store.ListRuns(c.Request().Context(), def.Name, 1)
			if runsErr != nil {
				errorsByProject[project.Name] = runsErr.Error()
				continue
			}
			item := projectAgentCronSummary{Project: project.Name, agentCronSummary: agentCronSummary{Name: def.Name, Expression: def.Expression, Timezone: def.Timezone, NextRunAt: next}}
			if len(runs) > 0 {
				last := runs[0].FinishedAt
				if last == nil {
					last = &runs[0].StartedAt
				}
				status := runs[0].Status
				item.LastRunAt, item.LastStatus = last, &status
			}
			items = append(items, item)
		}
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]any{"enabled": cfg.AgentCronEnabled, "crons": items, "project_errors": errorsByProject, "fetched_at": time.Now().UTC()})
	return nil
}

func (s *Server) agentStart(c echo.Context) error {
	var request struct {
		Prompt string `json:"prompt"`
	}
	if !decodeBody(c.Response(), c.Request(), &request) {
		return nil
	}
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if strings.TrimSpace(request.Prompt) == "" || len([]byte(request.Prompt)) > codexAppServerMaxPlanPromptBytes {
		writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("prompt must not be empty and must not exceed 10 MiB")})
		return nil
	}
	session, err := s.startAgentSession(c.Request().Context(), app.Project.Name, app.Project.Path, request.Prompt, false)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusCreated, session)
	return nil
}

func (s *Server) startAgentSession(ctx context.Context, projectName, projectPath, prompt string, trackTokenUsage bool) (agentSessionSummary, error) {
	ctx, cancel := context.WithTimeout(ctx, codexAppServerRequestTimeout)
	defer cancel()
	p, err := s.codexAppServer.ensure(ctx, projectPath)
	if err != nil {
		return agentSessionSummary{}, err
	}
	result, err := p.request(ctx, "thread/start", map[string]any{
		"cwd": projectPath, "approvalsReviewer": codexDefaultApprovalsReviewer,
	})
	if err != nil {
		return agentSessionSummary{}, err
	}
	var response struct {
		Thread            codexThreadRecord `json:"thread"`
		Model             string            `json:"model"`
		ReasoningEffort   *string           `json:"reasoningEffort"`
		ApprovalsReviewer string            `json:"approvalsReviewer"`
	}
	if err := json.Unmarshal(result, &response); err != nil || response.Thread.ID == "" {
		return agentSessionSummary{}, errors.New("codex app-server returned an invalid thread")
	}
	if response.Thread.CWD == "" {
		response.Thread.CWD = projectPath
	}
	key := codexThreadKey{project: projectName, thread: response.Thread.ID}
	var mode json.RawMessage
	model := response.Model
	if model == "" && response.Thread.Model != nil {
		model = *response.Thread.Model
	}
	if model != "" {
		mode, _ = json.Marshal(map[string]any{"mode": "default", "settings": map[string]any{
			"model": model, "reasoning_effort": response.ReasoningEffort,
		}})
	}
	s.codexAppServer.retainStartedThread(p, key, response.Thread, mode, response.ApprovalsReviewer)
	if trackTokenUsage {
		s.codexAppServer.trackTokenUsage(response.Thread.ID)
	}
	input := []map[string]string{{"type": "text", "text": prompt}}
	if _, err := p.request(ctx, "turn/start", map[string]any{"threadId": response.Thread.ID, "input": input}); err != nil {
		if trackTokenUsage {
			s.codexAppServer.forgetTokenUsage(response.Thread.ID)
		}
		_, _ = p.request(ctx, "thread/delete", map[string]string{"threadId": response.Thread.ID})
		s.codexAppServer.removeThreadState(p, key)
		return agentSessionSummary{}, err
	}
	s.codexAppServer.markThreadMaterialized(p, key)
	return agentSessionSummary{SessionID: response.Thread.ID, Title: threadTitle(response.Thread), Status: "running", UpdatedAt: response.Thread.UpdatedAt}, nil
}

func threadTitle(thread codexThreadRecord) string {
	if thread.Name != nil && strings.TrimSpace(*thread.Name) != "" {
		return *thread.Name
	}
	if strings.TrimSpace(thread.Preview) != "" {
		return thread.Preview
	}
	return "New Codex conversation"
}

func (s *Server) agentList(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	p, err := s.codexAppServer.ensure(c.Request().Context(), app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	threads, truncated, err := listCodexProjectThreads(c.Request().Context(), p, app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	threads = mergeStartedCodexThreads(threads, s.codexAppServer.unmaterializedThreads(p, app.Project.Name))
	statuses := s.codexAppServer.pendingStatuses(app.Project.Name)
	for index := range threads {
		threads[index].Status = agentStatus(threads[index].Status, statuses[threads[index].ThreadId])
	}
	if id := strings.TrimSpace(c.QueryParam("session")); id != "" {
		for _, thread := range threads {
			if thread.ThreadId == id {
				writeJSONResponse(c.Response(), http.StatusOK, agentSessionSummary{SessionID: id, Title: thread.Title, Status: thread.Status, UpdatedAt: thread.UpdatedAt})
				return nil
			}
		}
		writeError(c.Response(), &httpError{status: http.StatusNotFound, err: errCodexConversationNotInProject})
		return nil
	}
	limit := 100
	if raw := c.QueryParam("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 100 {
			writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("limit must be between 1 and 100")})
			return nil
		}
		limit = value
	}
	if len(threads) > limit {
		threads = threads[:limit]
		truncated = true
	}
	sessions := make([]agentSessionSummary, 0, len(threads))
	for _, thread := range threads {
		sessions = append(sessions, agentSessionSummary{SessionID: thread.ThreadId, Title: thread.Title, Status: thread.Status, UpdatedAt: thread.UpdatedAt})
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]any{"sessions": sessions, "truncated": truncated})
	return nil
}

func agentStatus(threadStatus, pendingStatus string) string {
	switch pendingStatus {
	case "input":
		return "waiting_input"
	case "blocked":
		return "waiting_approval"
	}
	switch strings.ToLower(strings.TrimSpace(threadStatus)) {
	case "inprogress", "running", "active":
		return "running"
	case "interrupted", "canceled", "cancelled":
		return "interrupted"
	case "failed", "error", "errored":
		return "failed"
	case "", "idle", "completed", "succeeded", "success":
		return "completed"
	default:
		return strings.ToLower(threadStatus)
	}
}

func (s *Server) agentRead(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	p, err := s.codexAppServer.ensure(c.Request().Context(), app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	id := c.Param("id")
	thread, err := readCodexThread(c.Request().Context(), p, id, app.Project.Path)
	if err != nil {
		if started, ok := s.codexAppServer.startedThread(p, codexThreadKey{project: app.Project.Name, thread: id}); ok && started.ParentThreadID == nil && codexPathWithinProject(app.Project.Path, started.CWD) {
			thread = started
		} else {
			writeError(c.Response(), err)
			return nil
		}
	}
	limit := 50
	if raw := c.QueryParam("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > codexTurnPageSize {
			writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("limit must be between 1 and 50")})
			return nil
		}
		limit = value
	}
	params := map[string]any{"threadId": id, "limit": limit, "sortDirection": "desc", "itemsView": "full"}
	if cursor := c.QueryParam("cursor"); cursor != "" {
		params["cursor"] = cursor
	}
	page, err := p.request(c.Request().Context(), "thread/turns/list", params)
	if err != nil && !isCodexThreadNotMaterialized(err) {
		writeError(c.Response(), err)
		return nil
	}
	turns := struct {
		Data       []map[string]any `json:"data"`
		NextCursor *string          `json:"nextCursor"`
	}{}
	if len(page) > 0 {
		if err := json.Unmarshal(page, &turns); err != nil {
			writeError(c.Response(), errors.New("codex app-server returned invalid conversation history"))
			return nil
		}
	}
	for left, right := 0, len(turns.Data)-1; left < right; left, right = left+1, right-1 {
		turns.Data[left], turns.Data[right] = turns.Data[right], turns.Data[left]
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]any{
		"session": agentSessionSummary{SessionID: id, Title: threadTitle(thread), Status: agentStatus(summarizeCodexThread(thread).Status, s.codexAppServer.pendingStatus(app.Project.Name, id)), UpdatedAt: thread.UpdatedAt},
		"turns":   turns.Data, "next_cursor": turns.NextCursor,
		"pending_requests": s.codexAppServer.pendingRequestDetails(app.Project.Name, id),
	})
	return nil
}

func (s *Server) agentSend(c echo.Context) error {
	var request struct {
		Text string `json:"text"`
	}
	if !decodeBody(c.Response(), c.Request(), &request) {
		return nil
	}
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if strings.TrimSpace(request.Text) == "" || len([]byte(request.Text)) > codexAppServerMaxPlanPromptBytes {
		writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("text must not be empty and must not exceed 10 MiB")})
		return nil
	}
	id := c.Param("id")
	p, err := s.codexAppServer.ensure(c.Request().Context(), app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if _, err := readCodexThread(c.Request().Context(), p, id, app.Project.Path); err != nil {
		writeError(c.Response(), err)
		return nil
	}
	key := codexThreadKey{project: app.Project.Name, thread: id}
	if s.codexAppServer.pendingStatus(key.project, id) != "" {
		writeError(c.Response(), &httpError{status: http.StatusConflict, err: errors.New("session has a pending request; use respond")})
		return nil
	}
	ctx, cancel := context.WithTimeout(c.Request().Context(), codexAppServerRequestTimeout)
	defer cancel()
	latest, err := latestCodexTurn(ctx, p, id)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	input := []map[string]string{{"type": "text", "text": request.Text}}
	method := "turn/start"
	params := map[string]any{"threadId": id, "input": input}
	if latest.Status == "inProgress" {
		method = "turn/steer"
		params["expectedTurnId"] = latest.ID
	}
	if _, err := p.request(ctx, method, params); err != nil {
		writeError(c.Response(), err)
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]string{"session_id": id, "status": "running"})
	return nil
}

func (s *Server) agentRespond(c echo.Context) error {
	var request struct {
		RequestID string          `json:"request_id"`
		Decision  string          `json:"decision"`
		Answers   json.RawMessage `json:"answers"`
	}
	if !decodeBody(c.Response(), c.Request(), &request) {
		return nil
	}
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if strings.TrimSpace(request.RequestID) == "" {
		writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("request_id is required")})
		return nil
	}
	if err := s.codexAppServer.resolveServerRequest(app.Project.Name, c.Param("id"), request.RequestID, request.Decision, request.Answers); err != nil {
		writeError(c.Response(), &httpError{status: http.StatusConflict, err: err})
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]bool{"ok": true})
	return nil
}

func (s *Server) agentStop(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	id := c.Param("id")
	p, err := s.codexAppServer.ensure(c.Request().Context(), app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if _, err := readCodexThread(c.Request().Context(), p, id, app.Project.Path); err != nil {
		writeError(c.Response(), err)
		return nil
	}
	ctx, cancel := context.WithTimeout(c.Request().Context(), agentTurnStopTimeout)
	defer cancel()
	latest, err := latestCodexTurn(ctx, p, id)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if latest.ID == "" || latest.Status != "inProgress" {
		pending := s.codexAppServer.pendingStatus(app.Project.Name, id)
		if pending == "" {
			writeError(c.Response(), &httpError{status: http.StatusConflict, err: errors.New("session has no active or pending turn")})
			return nil
		}
	}
	if latest.ID != "" && latest.Status == "inProgress" {
		if _, err := p.request(ctx, "turn/interrupt", map[string]string{"threadId": id, "turnId": latest.ID}); err != nil {
			writeError(c.Response(), err)
			return nil
		}
		for {
			latest, err = latestCodexTurn(ctx, p, id)
			if err != nil {
				writeError(c.Response(), err)
				return nil
			}
			if latest.Status != "inProgress" {
				break
			}
			select {
			case <-ctx.Done():
				writeError(c.Response(), &httpError{status: http.StatusGatewayTimeout, err: fmt.Errorf("stop confirmation timed out; last status: %s", agentStatus(latest.Status, s.codexAppServer.pendingStatus(app.Project.Name, id)))})
				return nil
			case <-time.After(150 * time.Millisecond):
			}
		}
	}
	if err := s.codexAppServer.cancelPendingRequests(app.Project.Name, id); err != nil {
		writeError(c.Response(), err)
		return nil
	}
	status := agentStatus(latest.Status, "")
	if latest.ID == "" {
		status = "interrupted"
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]string{"session_id": id, "status": status})
	return nil
}

func (s *Server) agentDelete(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	id := c.Param("id")
	p, err := s.codexAppServer.ensure(c.Request().Context(), app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if _, err := readCodexThread(c.Request().Context(), p, id, app.Project.Path); err != nil {
		writeError(c.Response(), err)
		return nil
	}
	ctx, cancel := context.WithTimeout(c.Request().Context(), codexAppServerRequestTimeout)
	defer cancel()
	records, err := listCodexProjectThreadRecords(ctx, p, app.Project.Path)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	descendants := descendantThreadIDs(id, records)
	for _, threadID := range descendants {
		turn, err := latestCodexTurn(ctx, p, threadID)
		if err != nil {
			writeError(c.Response(), err)
			return nil
		}
		status := agentStatus(turn.Status, s.codexAppServer.pendingStatus(app.Project.Name, threadID))
		if status == "running" || status == "waiting_approval" || status == "waiting_input" {
			writeError(c.Response(), &httpError{status: http.StatusConflict, err: fmt.Errorf("session %s is %s; stop it before deleting", threadID, status)})
			return nil
		}
	}
	if _, err := p.request(ctx, "thread/delete", map[string]string{"threadId": id}); err != nil {
		writeError(c.Response(), err)
		return nil
	}
	for _, threadID := range descendants {
		s.codexAppServer.removeThreadState(p, codexThreadKey{project: app.Project.Name, thread: threadID})
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]any{"ok": true, "deleted_session_ids": descendants})
	return nil
}

func listCodexProjectThreadRecords(ctx context.Context, p *codexAppServerProcess, projectDir string) ([]codexThreadRecord, error) {
	seen := make(map[string]struct{})
	records := make([]codexThreadRecord, 0)
	for _, archived := range []bool{false, true} {
		cursor := ""
		for pageCount := 0; pageCount < 100; pageCount++ {
			params := map[string]any{"limit": codexThreadPageSize, "sortKey": "updated_at", "sortDirection": "desc", "archived": archived,
				"sourceKinds": []string{"cli", "vscode", "exec", "appServer", "subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown"}}
			if cursor != "" {
				params["cursor"] = cursor
			}
			result, err := p.request(ctx, "thread/list", params)
			if err != nil {
				return nil, err
			}
			var page struct {
				Data       []codexThreadRecord `json:"data"`
				NextCursor *string             `json:"nextCursor"`
			}
			if err := json.Unmarshal(result, &page); err != nil {
				return nil, errors.New("codex app-server returned invalid thread list")
			}
			for _, thread := range page.Data {
				if thread.ID == "" || !codexPathWithinProject(projectDir, thread.CWD) {
					continue
				}
				if _, ok := seen[thread.ID]; ok {
					continue
				}
				seen[thread.ID] = struct{}{}
				records = append(records, thread)
			}
			if page.NextCursor == nil || *page.NextCursor == "" {
				cursor = ""
				break
			}
			if *page.NextCursor == cursor {
				return nil, errors.New("codex app-server returned a repeated thread list cursor")
			}
			cursor = *page.NextCursor
		}
		if cursor != "" {
			return nil, errors.New("codex app-server thread list exceeds the 100-page safety limit")
		}
	}
	return records, nil
}

func descendantThreadIDs(root string, records []codexThreadRecord) []string {
	children := make(map[string][]string)
	for _, record := range records {
		if record.ParentThreadID != nil && *record.ParentThreadID != "" {
			children[*record.ParentThreadID] = append(children[*record.ParentThreadID], record.ID)
		}
	}
	result := []string{root}
	seen := map[string]struct{}{root: {}}
	for index := 0; index < len(result); index++ {
		for _, child := range children[result[index]] {
			if _, ok := seen[child]; ok {
				continue
			}
			seen[child] = struct{}{}
			result = append(result, child)
		}
	}
	return result
}

func (s *Server) agentCronList(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	store := agentcron.NewStore(app.Project.Path, app.Project.Name)
	definitions, err := store.List(c.Request().Context())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	items := make([]agentCronSummary, 0, len(definitions))
	for _, def := range definitions {
		next, err := agentcron.NextRunAt(def, time.Now())
		if err != nil {
			writeError(c.Response(), err)
			return nil
		}
		runs, err := store.ListRuns(c.Request().Context(), def.Name, 1)
		if err != nil {
			writeError(c.Response(), err)
			return nil
		}
		item := agentCronSummary{Name: def.Name, Expression: def.Expression, Timezone: def.Timezone, NextRunAt: next}
		if len(runs) > 0 {
			last := runs[0].FinishedAt
			if last == nil {
				last = &runs[0].StartedAt
			}
			status := runs[0].Status
			item.LastRunAt = last
			item.LastStatus = &status
		}
		items = append(items, item)
	}
	cfg, err := config.NewStore().Load(c.Request().Context())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]any{"enabled": cfg.AgentCronEnabled, "crons": items})
	return nil
}

func (s *Server) agentCronCreate(c echo.Context) error {
	var request struct {
		Name       string `json:"name"`
		Expression string `json:"cron"`
		Timezone   string `json:"timezone"`
		Prompt     string `json:"prompt"`
	}
	if !decodeBody(c.Response(), c.Request(), &request) {
		return nil
	}
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	if strings.TrimSpace(request.Timezone) == "" {
		request.Timezone, err = systemTimezoneName()
		if err != nil {
			writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("cannot resolve system timezone; specify --timezone")})
			return nil
		}
	}
	def := agentcron.Definition{Name: request.Name, Expression: request.Expression, Timezone: request.Timezone, Prompt: request.Prompt, CreatedAt: time.Now().UTC()}
	store := agentcron.NewStore(app.Project.Path, app.Project.Name)
	if err := agentcron.ValidateDefinition(def); err != nil {
		writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: err})
		return nil
	}
	if err := store.Create(c.Request().Context(), def); err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, agentcron.ErrAlreadyExists) {
			status = http.StatusConflict
		}
		writeError(c.Response(), &httpError{status: status, err: err})
		return nil
	}
	next, err := agentcron.NextRunAt(def, time.Now())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusCreated, map[string]any{"name": def.Name, "cron": def.Expression, "timezone": def.Timezone, "next_run_at": next})
	return nil
}

func (s *Server) agentCronRuns(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	limit := 100
	if raw := c.QueryParam("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 1000 {
			writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: errors.New("limit must be between 1 and 1000")})
			return nil
		}
		limit = value
	}
	store := agentcron.NewStore(app.Project.Path, app.Project.Name)
	name := c.QueryParam("name")
	if name != "" {
		if err := agentcron.ValidateName(name); err != nil {
			writeError(c.Response(), &httpError{status: http.StatusBadRequest, err: err})
			return nil
		}
	}
	runs, err := store.ListRuns(c.Request().Context(), name, limit)
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusOK, runs)
	return nil
}

func (s *Server) agentCronDelete(c echo.Context) error {
	app, err := s.getApp(c.Request())
	if err != nil {
		writeError(c.Response(), err)
		return nil
	}
	store := agentcron.NewStore(app.Project.Path, app.Project.Name)
	if err := store.Delete(c.Request().Context(), c.Param("name")); err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, agentcron.ErrNotFound) {
			status = http.StatusNotFound
		}
		writeError(c.Response(), &httpError{status: status, err: err})
		return nil
	}
	writeJSONResponse(c.Response(), http.StatusOK, map[string]bool{"ok": true})
	return nil
}

func systemTimezoneName() (string, error) {
	if value := strings.TrimSpace(os.Getenv("TZ")); value != "" && value != "UTC" && value != "GMT" {
		value = strings.TrimPrefix(value, ":")
		if filepath.IsAbs(value) {
			if index := strings.Index(value, string(filepath.Separator)+"zoneinfo"+string(filepath.Separator)); index >= 0 {
				value = value[index+len(string(filepath.Separator)+"zoneinfo"+string(filepath.Separator)):]
			}
		}
		if _, err := time.LoadLocation(value); err == nil {
			return value, nil
		}
	}
	if target, err := os.Readlink("/etc/localtime"); err == nil {
		normalized := filepath.Clean(target)
		marker := string(filepath.Separator) + "zoneinfo" + string(filepath.Separator)
		if index := strings.Index(normalized, marker); index >= 0 {
			name := normalized[index+len(marker):]
			if _, err := time.LoadLocation(name); err == nil {
				return name, nil
			}
		}
	}
	if data, err := os.ReadFile("/etc/timezone"); err == nil {
		name := strings.TrimSpace(string(data))
		if name != "" {
			if _, err := time.LoadLocation(name); err == nil {
				return name, nil
			}
		}
	}
	name := time.Local.String()
	if name != "" && name != "Local" {
		if _, err := time.LoadLocation(name); err == nil {
			return name, nil
		}
	}
	return "", errors.New("system timezone is not an IANA timezone name")
}

func (m *codexAppServerManager) pendingRequestDetails(project, thread string) []agentPendingRequest {
	m.clientsMu.Lock()
	requests := make([]agentPendingRequest, 0)
	for id, request := range m.pendingRequests {
		if request.project != project || request.thread != thread {
			continue
		}
		kind := "approval"
		item := agentPendingRequest{RequestID: id, Type: kind, Method: request.method, Params: append(json.RawMessage(nil), request.params...), Resolving: request.resolving}
		switch request.method {
		case "item/commandExecution/requestApproval", "item/fileChange/requestApproval":
			var params struct {
				AvailableDecisions []string `json:"availableDecisions"`
			}
			_ = json.Unmarshal(request.params, &params)
			item.AllowedDecisions = params.AvailableDecisions
			if len(item.AllowedDecisions) == 0 {
				item.AllowedDecisions = []string{"accept", "decline", "cancel"}
			}
		case "item/permissions/requestApproval":
			item.AllowedDecisions = []string{"accept", "decline"}
		case "item/tool/requestUserInput":
			item.Type = "input"
			var params struct {
				Questions json.RawMessage `json:"questions"`
			}
			_ = json.Unmarshal(request.params, &params)
			item.Questions = params.Questions
		}
		requests = append(requests, item)
	}
	m.clientsMu.Unlock()
	sort.Slice(requests, func(i, j int) bool { return requests[i].RequestID < requests[j].RequestID })
	return requests
}

func (m *codexAppServerManager) discardPendingRequests(project, thread string) {
	m.clientsMu.Lock()
	defer m.clientsMu.Unlock()
	for id, request := range m.pendingRequests {
		if request.project == project && request.thread == thread {
			delete(m.pendingRequests, id)
		}
	}
}

// cancelPendingRequests rejects requests that are still waiting on user input
// after a turn has been interrupted. Removing these entries without answering
// the app-server would leave those requests unresolved in the Codex process.
func (m *codexAppServerManager) cancelPendingRequests(project, thread string) error {
	m.clientsMu.Lock()
	requestIDs := make([]string, 0)
	for id, request := range m.pendingRequests {
		if request.project == project && request.thread == thread {
			requestIDs = append(requestIDs, id)
		}
	}
	m.clientsMu.Unlock()
	sort.Strings(requestIDs)

	for _, id := range requestIDs {
		m.clientsMu.Lock()
		request, exists := m.pendingRequests[id]
		if !exists {
			m.clientsMu.Unlock()
			continue
		}
		if request.resolving {
			m.clientsMu.Unlock()
			return &httpError{status: http.StatusConflict, err: errors.New("a pending request is currently being answered")}
		}
		request.resolving = true
		m.pendingRequests[id] = request
		m.clientsMu.Unlock()

		if request.process == nil {
			m.clientsMu.Lock()
			if current, ok := m.pendingRequests[id]; ok {
				current.resolving = false
				m.pendingRequests[id] = current
			}
			m.clientsMu.Unlock()
			return errors.New("codex app-server is not running while cancelling a pending request")
		}
		if err := request.process.writeServerResponse(request.id, nil, &codexRPCError{Code: -32800, Message: "turn interrupted"}); err != nil {
			m.clientsMu.Lock()
			if current, ok := m.pendingRequests[id]; ok && current.process == request.process {
				current.resolving = false
				m.pendingRequests[id] = current
			}
			m.clientsMu.Unlock()
			return err
		}
		m.clientsMu.Lock()
		if current, ok := m.pendingRequests[id]; ok && current.process == request.process {
			delete(m.pendingRequests, id)
		}
		m.clientsMu.Unlock()
	}
	return nil
}

func (m *codexAppServerManager) removeThreadState(p *codexAppServerProcess, key codexThreadKey) {
	m.discardPendingRequests(key.project, key.thread)
	m.threadSubMu.Lock()
	if state := m.threadSubs[codexThreadSubscriptionKey{thread: key, process: p}]; state != nil {
		state.mu.Lock()
		if state.idleTimer != nil {
			state.idleTimer.Stop()
		}
		if state.retryTimer != nil {
			state.retryTimer.Stop()
		}
		state.mu.Unlock()
		delete(m.threadSubs, codexThreadSubscriptionKey{thread: key, process: p})
	}
	m.threadSubMu.Unlock()
}
