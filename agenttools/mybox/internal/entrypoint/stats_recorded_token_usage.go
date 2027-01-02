package entrypoint

import (
	"context"
	"os"
	"sort"
	"time"

	"github.com/syunkitada/myaitoolbox/mycodex-token-collector/codextokenusage"
)

const recordedTokenUsageWindowDays = 7
const recordedTokenUsageMaxSessions = 100
const recordedTokenUsageCacheTTL = 15 * time.Second

type statsRecordedTokenUsage struct {
	Available         bool                             `json:"available"`
	Error             string                           `json:"error,omitempty"`
	WindowStart       string                           `json:"window_start"`
	WindowEnd         string                           `json:"window_end"`
	RecordCount       int                              `json:"record_count"`
	UsageRecordCount  int                              `json:"usage_record_count"`
	MissingUsageCount int                              `json:"missing_usage_count"`
	TotalTokens       *int64                           `json:"total_tokens"`
	InputTokens       *int64                           `json:"input_tokens"`
	OutputTokens      *int64                           `json:"output_tokens"`
	CachedInputTokens *int64                           `json:"cached_input_tokens"`
	CacheWriteTokens  *int64                           `json:"cache_write_input_tokens"`
	ReasoningTokens   *int64                           `json:"reasoning_output_tokens"`
	Daily             []statsRecordedTokenUsageDaily   `json:"daily"`
	Sessions          []statsRecordedTokenUsageSession `json:"sessions"`
	SessionCount      int                              `json:"session_count"`
	SessionsTruncated bool                             `json:"sessions_truncated"`
}

type statsRecordedTokenUsageDaily struct {
	Date             string `json:"date"`
	RecordCount      int    `json:"record_count"`
	UsageRecordCount int    `json:"usage_record_count"`
	TotalTokens      *int64 `json:"total_tokens"`
	InputTokens      *int64 `json:"input_tokens"`
	OutputTokens     *int64 `json:"output_tokens"`
}

type statsRecordedTokenUsageSession struct {
	SessionID        string    `json:"session_id"`
	Title            string    `json:"title,omitempty"`
	AgentID          string    `json:"agent_id,omitempty"`
	AgentType        string    `json:"agent_type,omitempty"`
	Model            string    `json:"model,omitempty"`
	RecordCount      int       `json:"record_count"`
	UsageRecordCount int       `json:"usage_record_count"`
	TotalTokens      *int64    `json:"total_tokens"`
	InputTokens      *int64    `json:"input_tokens"`
	OutputTokens     *int64    `json:"output_tokens"`
	LastObservedAt   time.Time `json:"last_observed_at"`
}

type recordedTokenUsageSessionKey struct {
	sessionID string
	agentID   string
	model     string
}

func (s *Server) recordedTokenUsageSnapshot(ctx context.Context) statsRecordedTokenUsage {
	s.recordedTokenUsageMu.Lock()
	defer s.recordedTokenUsageMu.Unlock()
	if s.recordedTokenUsageCached != nil && time.Since(s.recordedTokenUsageAt) < recordedTokenUsageCacheTTL {
		return *s.recordedTokenUsageCached
	}
	root, err := codextokenusage.DefaultRoot()
	if err != nil {
		return statsRecordedTokenUsage{Error: "Local token records are unavailable", Daily: []statsRecordedTokenUsageDaily{}, Sessions: []statsRecordedTokenUsageSession{}}
	}
	result := collectRecordedTokenUsage(codextokenusage.NewStore(root), time.Now())
	s.resolveRecordedTokenUsageTitles(ctx, result.Sessions)
	if _, err := os.Stat(root); os.IsNotExist(err) {
		result.Error = "No local hook records have been collected yet"
	}
	s.recordedTokenUsageCached = &result
	s.recordedTokenUsageAt = time.Now()
	return result
}

func applyRecordedTokenUsageTitles(sessions []statsRecordedTokenUsageSession, titles map[string]string) {
	for index := range sessions {
		sessions[index].Title = titles[sessions[index].SessionID]
	}
}

func collectRecordedTokenUsage(store *codextokenusage.Store, now time.Time) statsRecordedTokenUsage {
	start := now.UTC().AddDate(0, 0, -(recordedTokenUsageWindowDays - 1))
	result := statsRecordedTokenUsage{
		WindowStart: start.Format("2006-01-02"),
		WindowEnd:   now.UTC().Format("2006-01-02"),
		Daily:       make([]statsRecordedTokenUsageDaily, 0, recordedTokenUsageWindowDays),
		Sessions:    []statsRecordedTokenUsageSession{},
	}
	records, err := store.ReadLastDays(now, recordedTokenUsageWindowDays)
	if err != nil {
		result.Error = "Local token records could not be read"
		return result
	}
	result.Available = len(records) > 0
	dailyByDate := make(map[string]*statsRecordedTokenUsageDaily, recordedTokenUsageWindowDays)
	for offset := recordedTokenUsageWindowDays - 1; offset >= 0; offset-- {
		date := now.UTC().AddDate(0, 0, -offset).Format("2006-01-02")
		bucket := &statsRecordedTokenUsageDaily{Date: date}
		dailyByDate[date] = bucket
		result.Daily = append(result.Daily, *bucket)
	}
	// Pointers are updated through the map after the result slice is rebuilt below.
	sessions := make(map[recordedTokenUsageSessionKey]*statsRecordedTokenUsageSession)
	for _, record := range records {
		date := record.ObservedAt.UTC().Format("2006-01-02")
		bucket := dailyByDate[date]
		if bucket == nil {
			continue
		}
		result.RecordCount++
		bucket.RecordCount++
		key := recordedTokenUsageSessionKey{sessionID: record.SessionID, agentID: record.AgentID, model: record.Model}
		session := sessions[key]
		if session == nil {
			session = &statsRecordedTokenUsageSession{
				SessionID: record.SessionID,
				AgentID:   record.AgentID,
				AgentType: record.AgentType,
				Model:     record.Model,
			}
			sessions[key] = session
		}
		session.RecordCount++
		if session.LastObservedAt.Before(record.ObservedAt) {
			session.LastObservedAt = record.ObservedAt
		}
		counts := record.TokenUsage
		if counts == nil {
			result.MissingUsageCount++
			continue
		}
		result.UsageRecordCount++
		bucket.UsageRecordCount++
		session.UsageRecordCount++
		addRecordedCount(&result.InputTokens, counts.InputTokens)
		addRecordedCount(&result.OutputTokens, counts.OutputTokens)
		addRecordedCount(&result.CachedInputTokens, counts.CachedInputTokens)
		addRecordedCount(&result.CacheWriteTokens, counts.CacheWriteInputTokens)
		addRecordedCount(&result.ReasoningTokens, counts.ReasoningOutputTokens)
		addRecordedCount(&bucket.InputTokens, counts.InputTokens)
		addRecordedCount(&bucket.OutputTokens, counts.OutputTokens)
		addRecordedCount(&session.InputTokens, counts.InputTokens)
		addRecordedCount(&session.OutputTokens, counts.OutputTokens)
		total := counts.TotalTokens
		if total == nil && counts.InputTokens != nil && counts.OutputTokens != nil {
			derived := *counts.InputTokens + *counts.OutputTokens
			total = &derived
		}
		addRecordedCount(&result.TotalTokens, total)
		addRecordedCount(&bucket.TotalTokens, total)
		addRecordedCount(&session.TotalTokens, total)
	}
	for i := range result.Daily {
		if bucket := dailyByDate[result.Daily[i].Date]; bucket != nil {
			result.Daily[i] = *bucket
		}
	}
	for _, session := range sessions {
		result.Sessions = append(result.Sessions, *session)
	}
	sort.Slice(result.Sessions, func(i, j int) bool {
		left, right := result.Sessions[i], result.Sessions[j]
		if valueOf(left.TotalTokens) != valueOf(right.TotalTokens) {
			return valueOf(left.TotalTokens) > valueOf(right.TotalTokens)
		}
		return left.LastObservedAt.After(right.LastObservedAt)
	})
	result.SessionCount = len(result.Sessions)
	if len(result.Sessions) > recordedTokenUsageMaxSessions {
		result.Sessions = result.Sessions[:recordedTokenUsageMaxSessions]
		result.SessionsTruncated = true
	}
	return result
}

func addRecordedCount(target **int64, value *int64) {
	if value == nil {
		return
	}
	if *target == nil {
		*target = new(int64)
	}
	**target += *value
}

func valueOf(value *int64) int64 {
	if value == nil {
		return -1
	}
	return *value
}
