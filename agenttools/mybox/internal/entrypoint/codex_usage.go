package entrypoint

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

const (
	codexUsageCacheTTL       = 30 * time.Second
	codexUsageErrorCacheTTL  = 10 * time.Second
	codexUsageRPCTimeout     = 8 * time.Second
	codexUsageMaxDailyBucket = 400
	codexUsageErrorMaxLen    = 160
)

type statsCodexCredits struct {
	HasCredits bool   `json:"has_credits"`
	Unlimited  bool   `json:"unlimited"`
	Balance    string `json:"balance"`
}

type statsCodexLimitWindow struct {
	UsedPercent   float64 `json:"used_percent"`
	WindowMinutes int     `json:"window_minutes,omitempty"`
	ResetsAt      *int64  `json:"resets_at,omitempty"`
}

type statsCodexLimit struct {
	ID                   string                 `json:"id,omitempty"`
	Name                 string                 `json:"name,omitempty"`
	PlanType             string                 `json:"plan_type,omitempty"`
	Primary              *statsCodexLimitWindow `json:"primary,omitempty"`
	Secondary            *statsCodexLimitWindow `json:"secondary,omitempty"`
	Credits              statsCodexCredits      `json:"credits"`
	RateLimitReachedType string                 `json:"rate_limit_reached_type,omitempty"`
}

type statsCodexSummary struct {
	LifetimeTokens        *int64 `json:"lifetime_tokens"`
	PeakDailyTokens       *int64 `json:"peak_daily_tokens"`
	LongestRunningTurnSec *int64 `json:"longest_running_turn_sec"`
	CurrentStreakDays     *int   `json:"current_streak_days"`
	LongestStreakDays     *int   `json:"longest_streak_days"`
}

type statsCodexDailyUsage struct {
	StartDate string `json:"start_date"`
	Tokens    int64  `json:"tokens"`
}

type statsCodexUsage struct {
	Available            bool                   `json:"available"`
	Error                string                 `json:"error,omitempty"`
	PlanType             string                 `json:"plan_type,omitempty"`
	OrdinaryUsageAllowed *bool                  `json:"ordinary_usage_allowed"`
	RateLimitReachedType string                 `json:"rate_limit_reached_type,omitempty"`
	Limits               []statsCodexLimit      `json:"limits"`
	Credits              statsCodexCredits      `json:"credits"`
	Summary              *statsCodexSummary     `json:"summary,omitempty"`
	DailyUsage           []statsCodexDailyUsage `json:"daily_usage"`
	CollectedAt          time.Time              `json:"collected_at"`
}

type rawCodexRateLimitsResponse struct {
	OrdinaryUsageAllowed *bool                      `json:"ordinaryUsageAllowed"`
	RateLimits           rawCodexRateLimitSnapshot  `json:"rateLimits"`
	RateLimitsByLimitID  map[string]json.RawMessage `json:"rateLimitsByLimitId"`
}

type rawCodexRateLimitSnapshot struct {
	LimitID              string               `json:"limitId"`
	LimitName            string               `json:"limitName"`
	PlanType             string               `json:"planType"`
	Primary              *rawCodexLimitWindow `json:"primary"`
	Secondary            *rawCodexLimitWindow `json:"secondary"`
	Credits              rawCodexCredits      `json:"credits"`
	RateLimitReachedType string               `json:"rateLimitReachedType"`
}

type rawCodexLimitWindow struct {
	UsedPercent        float64 `json:"usedPercent"`
	WindowDurationMins int     `json:"windowDurationMins"`
	ResetsAt           *int64  `json:"resetsAt"`
}

type rawCodexCredits struct {
	HasCredits bool   `json:"hasCredits"`
	Unlimited  bool   `json:"unlimited"`
	Balance    string `json:"balance"`
}

type rawCodexUsageResponse struct {
	Summary           *rawCodexUsageSummary `json:"summary"`
	DailyUsageBuckets []rawCodexDailyBucket `json:"dailyUsageBuckets"`
}

type rawCodexUsageSummary struct {
	LifetimeTokens        *int64 `json:"lifetimeTokens"`
	PeakDailyTokens       *int64 `json:"peakDailyTokens"`
	LongestRunningTurnSec *int64 `json:"longestRunningTurnSec"`
	CurrentStreakDays     *int   `json:"currentStreakDays"`
	LongestStreakDays     *int   `json:"longestStreakDays"`
}

type rawCodexDailyBucket struct {
	StartDate string `json:"startDate"`
	Tokens    int64  `json:"tokens"`
}

func (s *Server) codexUsageSnapshot(ctx context.Context) *statsCodexUsage {
	s.codexUsageMu.Lock()
	defer s.codexUsageMu.Unlock()

	now := time.Now().UTC()
	ttl := codexUsageCacheTTL
	if s.codexUsageCached == nil || !s.codexUsageCached.Available {
		ttl = codexUsageErrorCacheTTL
	}
	if s.codexUsageCached != nil && now.Sub(s.codexUsageAt) < ttl {
		return s.codexUsageCached
	}

	usage, err := s.fetchCodexUsage(ctx)
	if err != nil {
		if s.codexUsageCached != nil && s.codexUsageCached.Available {
			s.codexUsageAt = now
			return s.codexUsageCached
		}
		s.codexUsageCached = &statsCodexUsage{
			Available:   false,
			Error:       codexUsageErrorMessage(err),
			Limits:      []statsCodexLimit{},
			DailyUsage:  []statsCodexDailyUsage{},
			CollectedAt: now,
		}
		s.codexUsageAt = now
		return s.codexUsageCached
	}
	usage.CollectedAt = now
	s.codexUsageCached = usage
	s.codexUsageAt = now
	return usage
}

func (s *Server) fetchCodexUsage(ctx context.Context) (*statsCodexUsage, error) {
	if s.codexUsageFetch == nil {
		return nil, errors.New("codex usage collector is not configured")
	}
	return s.codexUsageFetch(ctx)
}

func (s *Server) collectCodexUsage(ctx context.Context) (*statsCodexUsage, error) {
	ctx, cancel := context.WithTimeout(ctx, codexUsageRPCTimeout)
	defer cancel()

	projectDir := s.projectPath(s.defaultProject)
	if projectDir == "" {
		projectDir = s.projectPath(s.config.DefaultProject)
	}
	p, err := s.codexAppServer.ensure(ctx, projectDir)
	if err != nil {
		return nil, err
	}
	limitsRaw, err := p.request(ctx, "account/rateLimits/read", map[string]any{})
	if err != nil {
		return nil, fmt.Errorf("codex account/rateLimits/read failed: %w", err)
	}
	usageRaw, usageErr := p.request(ctx, "account/usage/read", map[string]any{})
	if usageErr != nil && ctx.Err() != nil {
		return nil, fmt.Errorf("codex account/usage/read failed: %w", usageErr)
	}
	usage, err := parseCodexUsage(limitsRaw, usageRaw)
	if err != nil {
		return nil, err
	}
	if usageErr != nil {
		usage.Error = "Codex account usage history is unavailable"
	}
	return usage, nil
}

func parseCodexUsage(limitsRaw, usageRaw json.RawMessage) (*statsCodexUsage, error) {
	var limits rawCodexRateLimitsResponse
	if err := json.Unmarshal(limitsRaw, &limits); err != nil {
		return nil, fmt.Errorf("decode codex rate limits: %w", err)
	}
	usage := &statsCodexUsage{
		Available:            true,
		OrdinaryUsageAllowed: limits.OrdinaryUsageAllowed,
		PlanType:             limits.RateLimits.PlanType,
		RateLimitReachedType: limits.RateLimits.RateLimitReachedType,
		Credits:              convertCodexCredits(limits.RateLimits.Credits),
		Limits:               []statsCodexLimit{},
		DailyUsage:           []statsCodexDailyUsage{},
	}
	if usage.PlanType == "" {
		usage.PlanType = codexPlanTypeFromLimits(limits.RateLimitsByLimitID)
	}
	if usage.RateLimitReachedType == "" {
		usage.RateLimitReachedType = codexReachedTypeFromLimits(limits.RateLimitsByLimitID)
	}
	if usage.Credits == (statsCodexCredits{}) {
		usage.Credits = codexCreditsFromLimits(limits.RateLimitsByLimitID)
	}

	primary := convertCodexLimit(limits.RateLimits)
	if hasCodexLimitWindow(primary) || primary.ID != "" || primary.PlanType != "" {
		usage.Limits = append(usage.Limits, primary)
	}

	keys := make([]string, 0, len(limits.RateLimitsByLimitID))
	for id := range limits.RateLimitsByLimitID {
		keys = append(keys, id)
	}
	sort.Strings(keys)
	for _, id := range keys {
		if id == limits.RateLimits.LimitID {
			continue
		}
		var snapshot rawCodexRateLimitSnapshot
		if err := json.Unmarshal(limits.RateLimitsByLimitID[id], &snapshot); err != nil {
			continue
		}
		limit := convertCodexLimit(snapshot)
		if limit.ID == "" {
			limit.ID = id
		}
		if hasCodexLimitWindow(limit) {
			usage.Limits = append(usage.Limits, limit)
		}
	}

	if len(usageRaw) > 0 && string(usageRaw) != "null" {
		var history rawCodexUsageResponse
		if err := json.Unmarshal(usageRaw, &history); err != nil {
			return nil, fmt.Errorf("decode codex usage history: %w", err)
		}
		if history.Summary != nil {
			usage.Summary = &statsCodexSummary{
				LifetimeTokens:        history.Summary.LifetimeTokens,
				PeakDailyTokens:       history.Summary.PeakDailyTokens,
				LongestRunningTurnSec: history.Summary.LongestRunningTurnSec,
				CurrentStreakDays:     history.Summary.CurrentStreakDays,
				LongestStreakDays:     history.Summary.LongestStreakDays,
			}
		}
		for _, bucket := range history.DailyUsageBuckets {
			if bucket.StartDate == "" {
				continue
			}
			usage.DailyUsage = append(usage.DailyUsage, statsCodexDailyUsage(bucket))
			if len(usage.DailyUsage) >= codexUsageMaxDailyBucket {
				break
			}
		}
	}
	return usage, nil
}

func convertCodexLimit(snapshot rawCodexRateLimitSnapshot) statsCodexLimit {
	limit := statsCodexLimit{
		ID:                   snapshot.LimitID,
		Name:                 snapshot.LimitName,
		PlanType:             snapshot.PlanType,
		Credits:              convertCodexCredits(snapshot.Credits),
		RateLimitReachedType: snapshot.RateLimitReachedType,
	}
	if snapshot.Primary != nil {
		limit.Primary = convertCodexLimitWindow(snapshot.Primary)
	}
	if snapshot.Secondary != nil {
		limit.Secondary = convertCodexLimitWindow(snapshot.Secondary)
	}
	return limit
}

func convertCodexLimitWindow(w *rawCodexLimitWindow) *statsCodexLimitWindow {
	return &statsCodexLimitWindow{
		UsedPercent:   w.UsedPercent,
		WindowMinutes: w.WindowDurationMins,
		ResetsAt:      w.ResetsAt,
	}
}

func convertCodexCredits(c rawCodexCredits) statsCodexCredits {
	return statsCodexCredits(c)
}

func hasCodexLimitWindow(limit statsCodexLimit) bool {
	return limit.Primary != nil || limit.Secondary != nil
}

func codexPlanTypeFromLimits(byID map[string]json.RawMessage) string {
	for _, raw := range byID {
		var snapshot rawCodexRateLimitSnapshot
		if json.Unmarshal(raw, &snapshot) == nil && snapshot.PlanType != "" {
			return snapshot.PlanType
		}
	}
	return ""
}

func codexReachedTypeFromLimits(byID map[string]json.RawMessage) string {
	for _, raw := range byID {
		var snapshot rawCodexRateLimitSnapshot
		if json.Unmarshal(raw, &snapshot) == nil && snapshot.RateLimitReachedType != "" {
			return snapshot.RateLimitReachedType
		}
	}
	return ""
}

func codexCreditsFromLimits(byID map[string]json.RawMessage) statsCodexCredits {
	for _, raw := range byID {
		var snapshot rawCodexRateLimitSnapshot
		if json.Unmarshal(raw, &snapshot) == nil {
			credits := convertCodexCredits(snapshot.Credits)
			if credits != (statsCodexCredits{}) {
				return credits
			}
		}
	}
	return statsCodexCredits{}
}

func codexUsageErrorMessage(err error) string {
	msg := strings.TrimSpace(err.Error())
	switch {
	case strings.Contains(msg, "codex command not found"):
		return "codex command not found on the mybox server PATH"
	case strings.Contains(msg, "auth") || strings.Contains(msg, "sign in") || strings.Contains(msg, "login"):
		return "Codex account is not signed in"
	case errors.Is(err, context.DeadlineExceeded) || strings.Contains(msg, "deadline exceeded"):
		return "Codex usage request timed out"
	default:
		if len(msg) > codexUsageErrorMaxLen {
			msg = msg[:codexUsageErrorMaxLen] + "…"
		}
		return "Codex usage unavailable: " + msg
	}
}
