package entrypoint

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

const recordedTokenUsageTitleTimeout = 3 * time.Second

func (s *Server) resolveRecordedTokenUsageTitles(ctx context.Context, sessions []statsRecordedTokenUsageSession) {
	if len(sessions) == 0 || s.codexAppServer == nil {
		return
	}
	s.mu.RLock()
	defaultProject := s.defaultProject
	s.mu.RUnlock()
	projectDir := s.projectPath(defaultProject)
	if projectDir == "" && s.config != nil && len(s.config.Projects) > 0 {
		projectDir = s.config.Projects[0].Path
	}
	if projectDir == "" {
		return
	}
	ids := make(map[string]struct{}, len(sessions))
	for _, session := range sessions {
		ids[session.SessionID] = struct{}{}
	}
	lookupCtx, cancel := context.WithTimeout(ctx, recordedTokenUsageTitleTimeout)
	defer cancel()
	p, err := s.codexAppServer.ensure(lookupCtx, projectDir)
	if err != nil {
		return
	}
	applyRecordedTokenUsageTitles(sessions, listCodexThreadTitles(lookupCtx, p, ids))
}

func listCodexThreadTitles(ctx context.Context, p *codexAppServerProcess, wanted map[string]struct{}) map[string]string {
	titles := make(map[string]string, len(wanted))
	remaining := make(map[string]struct{}, len(wanted))
	for id := range wanted {
		remaining[id] = struct{}{}
	}
	for _, archived := range []bool{false, true} {
		cursor := ""
		scanned := 0
		for scanned < codexThreadScanLimit {
			params := map[string]any{"limit": codexThreadPageSize, "sortKey": "updated_at", "sortDirection": "desc", "archived": archived}
			if cursor != "" {
				params["cursor"] = cursor
			}
			result, err := p.request(ctx, "thread/list", params)
			if err != nil {
				return titles
			}
			var page struct {
				Data       []codexThreadRecord `json:"data"`
				NextCursor *string             `json:"nextCursor"`
			}
			if json.Unmarshal(result, &page) != nil {
				return titles
			}
			scanned += len(page.Data)
			for _, thread := range page.Data {
				if _, ok := remaining[thread.ID]; !ok {
					continue
				}
				if (thread.Name == nil || strings.TrimSpace(*thread.Name) == "") && strings.TrimSpace(thread.Preview) == "" {
					delete(remaining, thread.ID)
					continue
				}
				titles[thread.ID] = codexThreadTitle(thread)
				delete(remaining, thread.ID)
			}
			if len(remaining) == 0 || page.NextCursor == nil || *page.NextCursor == "" || *page.NextCursor == cursor {
				break
			}
			cursor = *page.NextCursor
		}
		if len(remaining) == 0 {
			break
		}
	}
	return titles
}
