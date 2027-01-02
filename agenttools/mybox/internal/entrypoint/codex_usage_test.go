package entrypoint

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const testCodexLimitsJSON = `{
	"ordinaryUsageAllowed": false,
	"rateLimits": {
		"limitId": "codex",
		"limitName": null,
		"normalModelSlug": null,
		"primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": 1798307875},
		"secondary": {"usedPercent": 32, "windowDurationMins": 10080, "resetsAt": 1798854410},
		"credits": {"hasCredits": false, "unlimited": false, "balance": "0"},
		"individualLimit": null,
		"spendControlReached": false,
		"planType": "plus",
		"rateLimitReachedType": "rate_limit_reached"
	},
	"rateLimitsByLimitId": {
		"codex": {
			"limitId": "codex",
			"primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": 1798307875},
			"secondary": {"usedPercent": 32, "windowDurationMins": 10080, "resetsAt": 1798854410},
			"credits": {"hasCredits": false, "unlimited": false, "balance": "0"},
			"planType": "plus",
			"rateLimitReachedType": "rate_limit_reached"
		}
	}
}`

const testCodexUsageJSON = `{
	"summary": {
		"lifetimeTokens": 6260787406,
		"peakDailyTokens": 543952347,
		"longestRunningTurnSec": 81288,
		"currentStreakDays": 21,
		"longestStreakDays": 32
	},
	"dailyUsageBuckets": [
		{"startDate": "2026-12-25", "tokens": 62395743},
		{"startDate": "2026-12-26", "tokens": 52292521}
	],
	"threadUsage": null
}`

func TestParseCodexUsage(t *testing.T) {
	usage, err := parseCodexUsage(json.RawMessage(testCodexLimitsJSON), json.RawMessage(testCodexUsageJSON))
	require.NoError(t, err)
	assert.True(t, usage.Available)
	assert.Empty(t, usage.Error)
	assert.Equal(t, "plus", usage.PlanType)
	require.NotNil(t, usage.OrdinaryUsageAllowed)
	assert.False(t, *usage.OrdinaryUsageAllowed)
	assert.Equal(t, "rate_limit_reached", usage.RateLimitReachedType)
	assert.Equal(t, statsCodexCredits{HasCredits: false, Unlimited: false, Balance: "0"}, usage.Credits)
	require.Len(t, usage.Limits, 1)
	assert.Equal(t, "codex", usage.Limits[0].ID)
	require.NotNil(t, usage.Limits[0].Primary)
	assert.Equal(t, float64(100), usage.Limits[0].Primary.UsedPercent)
	assert.Equal(t, 300, usage.Limits[0].Primary.WindowMinutes)
	require.NotNil(t, usage.Limits[0].Primary.ResetsAt)
	assert.Equal(t, int64(1798307875), *usage.Limits[0].Primary.ResetsAt)
	require.NotNil(t, usage.Limits[0].Secondary)
	assert.Equal(t, float64(32), usage.Limits[0].Secondary.UsedPercent)
	assert.Equal(t, 10080, usage.Limits[0].Secondary.WindowMinutes)
	require.NotNil(t, usage.Summary)
	require.NotNil(t, usage.Summary.LifetimeTokens)
	assert.Equal(t, int64(6260787406), *usage.Summary.LifetimeTokens)
	require.NotNil(t, usage.Summary.PeakDailyTokens)
	assert.Equal(t, int64(543952347), *usage.Summary.PeakDailyTokens)
	require.NotNil(t, usage.Summary.LongestRunningTurnSec)
	assert.Equal(t, int64(81288), *usage.Summary.LongestRunningTurnSec)
	require.NotNil(t, usage.Summary.CurrentStreakDays)
	assert.Equal(t, 21, *usage.Summary.CurrentStreakDays)
	require.NotNil(t, usage.Summary.LongestStreakDays)
	assert.Equal(t, 32, *usage.Summary.LongestStreakDays)
	assert.Equal(t, []statsCodexDailyUsage{
		{StartDate: "2026-12-25", Tokens: 62395743},
		{StartDate: "2026-12-26", Tokens: 52292521},
	}, usage.DailyUsage)
}

func TestParseCodexUsagePreservesUnknownAndZeroSummaryValues(t *testing.T) {
	limitsJSON := `{"ordinaryUsageAllowed":null,"rateLimits":{"limitId":"codex"}}`
	usageJSON := `{
		"summary": {
			"lifetimeTokens": null,
			"peakDailyTokens": 0,
			"longestRunningTurnSec": null,
			"currentStreakDays": 0,
			"longestStreakDays": null
		},
		"dailyUsageBuckets": []
	}`

	usage, err := parseCodexUsage(json.RawMessage(limitsJSON), json.RawMessage(usageJSON))
	require.NoError(t, err)
	assert.Nil(t, usage.OrdinaryUsageAllowed)
	require.NotNil(t, usage.Summary)
	assert.Nil(t, usage.Summary.LifetimeTokens)
	require.NotNil(t, usage.Summary.PeakDailyTokens)
	assert.Zero(t, *usage.Summary.PeakDailyTokens)
	assert.Nil(t, usage.Summary.LongestRunningTurnSec)
	require.NotNil(t, usage.Summary.CurrentStreakDays)
	assert.Zero(t, *usage.Summary.CurrentStreakDays)
	assert.Nil(t, usage.Summary.LongestStreakDays)
}

func TestParseCodexUsagePreservesAllZeroSummary(t *testing.T) {
	usageJSON := `{"summary":{"lifetimeTokens":0,"peakDailyTokens":0,"longestRunningTurnSec":0,"currentStreakDays":0,"longestStreakDays":0},"dailyUsageBuckets":[]}`
	usage, err := parseCodexUsage(json.RawMessage(testCodexLimitsJSON), json.RawMessage(usageJSON))
	require.NoError(t, err)
	require.NotNil(t, usage.Summary)
	require.NotNil(t, usage.Summary.LifetimeTokens)
	assert.Zero(t, *usage.Summary.LifetimeTokens)
}

func TestParseCodexUsageWithoutHistory(t *testing.T) {
	usage, err := parseCodexUsage(json.RawMessage(testCodexLimitsJSON), nil)
	require.NoError(t, err)
	assert.True(t, usage.Available)
	assert.Nil(t, usage.Summary)
	assert.Empty(t, usage.DailyUsage)
	require.Len(t, usage.Limits, 1)
}

func TestCodexUsageSnapshotCachesSuccess(t *testing.T) {
	s, _ := newTestServer(t)
	calls := 0
	want := &statsCodexUsage{Available: true, PlanType: "plus"}
	s.codexUsageFetch = func(context.Context) (*statsCodexUsage, error) {
		calls++
		return want, nil
	}

	first := s.codexUsageSnapshot(context.Background())
	second := s.codexUsageSnapshot(context.Background())
	assert.Same(t, want, first)
	assert.Same(t, want, second)
	assert.Equal(t, 1, calls)

	s.codexUsageAt = time.Now().UTC().Add(-codexUsageCacheTTL - time.Second)
	third := s.codexUsageSnapshot(context.Background())
	assert.Same(t, want, third)
	assert.Equal(t, 2, calls)
}

func TestCodexUsageSnapshotCachesFailureAndKeepsStaleSuccess(t *testing.T) {
	s, _ := newTestServer(t)
	fail := true
	calls := 0
	s.codexUsageFetch = func(context.Context) (*statsCodexUsage, error) {
		calls++
		if fail {
			return nil, errors.New("codex command not found on the mybox server PATH")
		}
		return &statsCodexUsage{Available: true, PlanType: "plus"}, nil
	}

	first := s.codexUsageSnapshot(context.Background())
	assert.False(t, first.Available)
	assert.Equal(t, "codex command not found on the mybox server PATH", first.Error)
	assert.Equal(t, 1, calls)
	assert.Same(t, first, s.codexUsageSnapshot(context.Background()))
	assert.Equal(t, 1, calls)

	s.codexUsageAt = time.Now().UTC().Add(-codexUsageErrorCacheTTL - time.Second)
	fail = false
	second := s.codexUsageSnapshot(context.Background())
	assert.True(t, second.Available)
	assert.Equal(t, 2, calls)

	fail = true
	s.codexUsageAt = time.Now().UTC().Add(-codexUsageCacheTTL - time.Second)
	assert.Same(t, second, s.codexUsageSnapshot(context.Background()))
	assert.Equal(t, 3, calls)
	assert.WithinDuration(t, time.Now(), s.codexUsageAt, time.Second)
	assert.Same(t, second, s.codexUsageSnapshot(context.Background()))
	assert.Equal(t, 3, calls)
}

func TestStatsAPIIncludesCodexUsage(t *testing.T) {
	s, _ := newTestServer(t)
	s.codexAppServer = nil
	s.codexUsageFetch = func(context.Context) (*statsCodexUsage, error) {
		return parseCodexUsage(json.RawMessage(testCodexLimitsJSON), json.RawMessage(testCodexUsageJSON))
	}

	rec := do(t, s, http.MethodGet, "/api/stats", nil)
	require.Equal(t, http.StatusOK, rec.Code)
	var resp statsResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.NotNil(t, resp.CodexUsage)
	assert.True(t, resp.CodexUsage.Available)
	assert.Equal(t, "plus", resp.CodexUsage.PlanType)
	require.Len(t, resp.CodexUsage.Limits, 1)
	require.NotNil(t, resp.CodexUsage.Summary)
	require.NotNil(t, resp.CodexUsage.Summary.LifetimeTokens)
	assert.Equal(t, int64(6260787406), *resp.CodexUsage.Summary.LifetimeTokens)
	assert.Len(t, resp.CodexUsage.DailyUsage, 2)
}
