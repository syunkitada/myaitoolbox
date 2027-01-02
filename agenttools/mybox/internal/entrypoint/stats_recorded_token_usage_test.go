package entrypoint

import (
	"testing"
	"time"

	"github.com/syunkitada/myaitoolbox/mycodex-token-collector/codextokenusage"
)

func TestCollectRecordedTokenUsageAggregatesSevenDays(t *testing.T) {
	now := time.Date(2027, 1, 2, 15, 0, 0, 0, time.UTC)
	store := codextokenusage.NewStore(t.TempDir())
	input := int64(100)
	output := int64(20)
	cached := int64(40)
	total := int64(120)
	oldTotal := int64(999)
	for _, record := range []codextokenusage.Record{
		{Version: codextokenusage.Version, ObservedAt: now, SessionID: "sess-a", Model: "gpt-6", TokenUsage: &codextokenusage.TokenCounts{InputTokens: &input, OutputTokens: &output, CachedInputTokens: &cached, TotalTokens: &total}},
		{Version: codextokenusage.Version, ObservedAt: now.Add(-24 * time.Hour), SessionID: "sess-a", Model: "gpt-6", TokenUsage: nil},
		{Version: codextokenusage.Version, ObservedAt: now.AddDate(0, 0, -8), SessionID: "old", TokenUsage: &codextokenusage.TokenCounts{TotalTokens: &oldTotal}},
	} {
		if err := store.Append(record); err != nil {
			t.Fatal(err)
		}
	}
	usage := collectRecordedTokenUsage(store, now)
	if !usage.Available || usage.RecordCount != 2 || usage.UsageRecordCount != 1 || usage.MissingUsageCount != 1 {
		t.Fatalf("unexpected record counts: %+v", usage)
	}
	if usage.TotalTokens == nil || *usage.TotalTokens != total || usage.InputTokens == nil || *usage.InputTokens != input {
		t.Fatalf("unexpected token totals: %+v", usage)
	}
	if len(usage.Daily) != 7 || usage.Daily[6].Date != "2027-01-02" || usage.Daily[6].TotalTokens == nil || *usage.Daily[6].TotalTokens != total {
		t.Fatalf("unexpected daily buckets: %+v", usage.Daily)
	}
	if len(usage.Sessions) != 1 || usage.Sessions[0].SessionID != "sess-a" || usage.Sessions[0].RecordCount != 2 {
		t.Fatalf("unexpected session summaries: %+v", usage.Sessions)
	}
}

func TestCollectRecordedTokenUsageHandlesNoData(t *testing.T) {
	usage := collectRecordedTokenUsage(codextokenusage.NewStore(t.TempDir()), time.Now())
	if usage.Available || usage.RecordCount != 0 || len(usage.Daily) != 7 || len(usage.Sessions) != 0 {
		t.Fatalf("unexpected empty usage: %+v", usage)
	}
}

func TestApplyRecordedTokenUsageTitlesKeepsSessionIDs(t *testing.T) {
	sessions := []statsRecordedTokenUsageSession{
		{SessionID: "named-session"},
		{SessionID: "unresolved-session"},
	}
	applyRecordedTokenUsageTitles(sessions, map[string]string{"named-session": "Investigate token usage"})
	if sessions[0].Title != "Investigate token usage" {
		t.Fatalf("resolved title = %q, want Codex session title", sessions[0].Title)
	}
	if sessions[1].Title != "" || sessions[1].SessionID != "unresolved-session" {
		t.Fatalf("unresolved session = %+v, want ID fallback without title", sessions[1])
	}
}
