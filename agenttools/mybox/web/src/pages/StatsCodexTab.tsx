import type { ReactNode } from 'react'
import { Clock, Coins, Flame, MessageSquare, Sparkles, Trophy } from 'lucide-react'
import type { StatsCodexDailyUsage, StatsCodexLimit, StatsCodexLimitWindow, StatsCodexUsage, StatsRecordedTokenUsage } from '../api/client'
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card'
import { cn } from '@/lib/utils'

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  const units = [
    { value: 1e12, suffix: 'T' },
    { value: 1e9, suffix: 'B' },
    { value: 1e6, suffix: 'M' },
    { value: 1e3, suffix: 'K' },
  ]
  for (const unit of units) {
    if (tokens >= unit.value) return `${(tokens / unit.value).toFixed(2)} ${unit.suffix}`
  }
  return tokens.toLocaleString()
}

function formatElapsed(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return '0s'
  const d = Math.floor(secs / 86400)
  const h = Math.floor((secs % 86400) / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = Math.floor(secs % 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function quotaColor(pct: number): string {
  if (pct >= 90) return 'bg-red-500'
  if (pct >= 70) return 'bg-amber-500'
  return 'bg-emerald-500'
}

function windowLabel(minutes?: number): string {
  switch (minutes) {
    case 60:
      return 'Hourly limit'
    case 300:
      return '5-hour limit'
    case 1440:
      return 'Daily limit'
    case 10080:
      return 'Weekly limit'
    case 43200:
      return 'Monthly limit'
    case 525600:
      return 'Annual limit'
    default:
      return minutes ? `${minutes}-minute limit` : 'Usage limit'
  }
}

function formatResetTime(resetsAt?: number | null): string | null {
  if (!resetsAt || !Number.isFinite(resetsAt)) return null
  return new Date(resetsAt * 1000).toLocaleString()
}

function formatResetCountdown(resetsAt?: number | null): string | null {
  if (!resetsAt || !Number.isFinite(resetsAt)) return null
  const ms = Math.max(0, resetsAt * 1000 - Date.now())
  if (ms === 0) return 'reset pending'
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor((ms % 3600000) / 60000)
  if (hours >= 24) return `in ${Math.floor(hours / 24)}d ${hours % 24}h`
  if (hours > 0) return `in ${hours}h ${minutes}m`
  return `in ${minutes}m`
}

function QuotaWindowRow({ label, window }: { label: string; window: StatsCodexLimitWindow }) {
  const pct = Number.isFinite(window.used_percent) ? window.used_percent : 0
  const resetTime = formatResetTime(window.resets_at)
  const countdown = formatResetCountdown(window.resets_at)

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted-foreground">{pct.toFixed(0)}% used</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full transition-all', quotaColor(pct))} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </div>
      {resetTime && (
        <div className="text-xs text-muted-foreground">
          Resets {resetTime}
          {countdown ? ` (${countdown})` : ''}
        </div>
      )}
    </div>
  )
}

function InsightCard({ title, icon, value, sub }: { title: string; icon: ReactNode; value: string; sub?: string }) {
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="flex flex-row items-center gap-2 py-3">
        <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          {icon}
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="py-4">
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  )
}

function TokenActivityChart({ buckets }: { buckets: StatsCodexDailyUsage[] }) {
  if (buckets.length === 0) {
    return <div className="py-6 text-sm text-muted-foreground">Token activity history unavailable.</div>
  }
  const peak = Math.max(...buckets.map((b) => b.tokens), 1)
  const total = buckets.reduce((sum, b) => sum + b.tokens, 0)
  const last30 = buckets.slice(-30).reduce((sum, b) => sum + b.tokens, 0)
  const activeDays = buckets.filter((b) => b.tokens > 0).length

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>Total in range: <strong className="font-medium text-foreground">{formatCompactTokens(total)}</strong></span>
        <span>Last 30 days: <strong className="font-medium text-foreground">{formatCompactTokens(last30)}</strong></span>
        <span>Peak day: <strong className="font-medium text-foreground">{formatCompactTokens(peak)}</strong></span>
        <span>Active days: <strong className="font-medium text-foreground">{activeDays}</strong></span>
      </div>
      <div className="flex h-32 items-end gap-px" data-testid="codex-token-activity">
        {buckets.map((bucket) => (
          <div
            key={bucket.start_date}
            className="flex h-full min-w-[2px] flex-1 items-end"
            title={`${bucket.start_date}: ${bucket.tokens.toLocaleString()} tokens`}
          >
            <div
              className={cn(
                'w-full rounded-t-sm bg-emerald-500/80 transition-colors hover:bg-emerald-500',
                bucket.tokens === peak && 'bg-emerald-500',
              )}
              style={{ height: `${Math.max(2, (bucket.tokens / peak) * 100)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{buckets[0].start_date}</span>
        <span>Approximate · may be delayed</span>
        <span>{buckets[buckets.length - 1].start_date}</span>
      </div>
    </div>
  )
}

function LimitCard({ limit }: { limit: StatsCodexLimit }) {
  const windows: [string, StatsCodexLimitWindow][] = []
  if (limit.primary) windows.push([windowLabel(limit.primary.window_minutes), limit.primary])
  if (limit.secondary) windows.push([windowLabel(limit.secondary.window_minutes), limit.secondary])
  if (windows.length === 0) return null

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="py-3">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Sparkles className="size-4 text-muted-foreground" />
          {limit.name || limit.id || 'Usage limits'}
          {limit.plan_type && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal capitalize text-muted-foreground">
              {limit.plan_type}
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 py-3">
        {windows.map(([label, window]) => (
          <QuotaWindowRow key={label} label={label} window={window} />
        ))}
      </CardContent>
    </Card>
  )
}

export function StatsCodexTab({ usage }: { usage?: StatsCodexUsage | null }) {
  if (!usage?.available) {
    return (
      <Card className="gap-0 py-0">
        <CardHeader className="py-3">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <Sparkles className="size-4 text-muted-foreground" />
            Codex usage
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 py-4 text-sm text-muted-foreground">
          <div>{usage?.error || 'Codex usage is unavailable.'}</div>
          <div>Sign in with <code className="font-mono">codex login</code> to view account quota and usage.</div>
        </CardContent>
      </Card>
    )
  }

  const limited = usage.ordinary_usage_allowed === false || Boolean(usage.rate_limit_reached_type)
  const summary = usage.summary

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Sparkles className="size-4" />
          Codex usage
        </span>
        {usage.plan_type && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs capitalize">{usage.plan_type} plan</span>
        )}
        {usage.collected_at && (
          <span>Usage as of {new Date(usage.collected_at).toLocaleString()}</span>
        )}
        {limited && (
          <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
            Rate limit reached
          </span>
        )}
      </div>

      {usage.limits.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
          {usage.limits.map((limit, i) => (
            <LimitCard key={limit.id || i} limit={limit} />
          ))}
        </div>
      ) : (
        <Card className="gap-0 py-0">
          <CardContent className="py-4 text-sm text-muted-foreground">No rate limit windows reported.</CardContent>
        </Card>
      )}

      {(usage.credits.has_credits || usage.credits.unlimited || Number(usage.credits.balance) > 0) && (
        <Card className="gap-0 py-0">
          <CardHeader className="py-3">
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Coins className="size-4 text-muted-foreground" />
              Credits
            </CardTitle>
          </CardHeader>
          <CardContent className="py-3 text-sm">
            {usage.credits.unlimited ? (
              'Unlimited credits'
            ) : (
              <span className="tabular-nums">Balance: {usage.credits.balance}</span>
            )}
          </CardContent>
        </Card>
      )}

      {usage.error && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
          {usage.error}
        </div>
      )}

      <div>
        <h2 className="mb-3 text-base font-semibold">Activity insights</h2>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          <InsightCard
            title="Lifetime tokens"
            icon={<MessageSquare className="size-4" />}
            value={summary?.lifetime_tokens != null ? formatCompactTokens(summary.lifetime_tokens) : '—'}
            sub={summary?.lifetime_tokens != null ? summary.lifetime_tokens.toLocaleString() : undefined}
          />
          <InsightCard
            title="Peak tokens"
            icon={<Trophy className="size-4" />}
            value={summary?.peak_daily_tokens != null ? formatCompactTokens(summary.peak_daily_tokens) : '—'}
            sub="Peak daily usage"
          />
          <InsightCard
            title="Longest turn"
            icon={<Clock className="size-4" />}
            value={summary?.longest_running_turn_sec != null ? formatElapsed(summary.longest_running_turn_sec) : '—'}
          />
          <InsightCard
            title="Current streak"
            icon={<Flame className="size-4" />}
            value={summary?.current_streak_days != null ? `${summary.current_streak_days}d` : '—'}
          />
          <InsightCard
            title="Longest streak"
            icon={<Flame className="size-4" />}
            value={summary?.longest_streak_days != null ? `${summary.longest_streak_days}d` : '—'}
          />
        </div>
      </div>

      <Card className="gap-0 py-0">
        <CardHeader className="py-3">
          <CardTitle className="text-sm font-medium">Token activity</CardTitle>
        </CardHeader>
        <CardContent className="py-3">
          <TokenActivityChart buckets={usage.daily_usage} />
        </CardContent>
      </Card>
    </div>
  )
}

function formatRecordedTokens(tokens: number | null): string {
  return tokens === null ? '—' : tokens.toLocaleString()
}

export function RecordedTokenUsageCard({ usage }: { usage?: StatsRecordedTokenUsage }) {
  return (
    <Card className="gap-0 overflow-hidden py-0" data-testid="recorded-token-usage">
      <CardHeader className="py-3">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Sparkles className="size-4 text-muted-foreground" />
          Locally recorded token usage
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 py-3">
        <p className="text-xs text-muted-foreground">
          PostModelRequest hook · {usage ? `${usage.window_start} – ${usage.window_end} UTC` : 'last 7 UTC days'} · separate from account quota
        </p>
        {!usage?.available ? (
          <p className="text-sm text-muted-foreground">{usage?.error || 'No local hook records have been collected yet.'}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <RecordedMetric label="Recorded tokens" value={formatRecordedTokens(usage.total_tokens)} />
              <RecordedMetric label="Requests" value={usage.record_count.toLocaleString()} />
              <RecordedMetric label="With token usage" value={usage.usage_record_count.toLocaleString()} />
              <RecordedMetric label="Usage unavailable" value={usage.missing_usage_count.toLocaleString()} />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">Daily totals (UTC)</h3>
                <div className="space-y-1">
                  {usage.daily.map((day) => (
                    <div key={day.date} className="flex items-center justify-between gap-3 border-b py-1 text-xs last:border-0">
                      <span className="text-muted-foreground">{day.date}</span>
                      <span className="tabular-nums">{formatRecordedTokens(day.total_tokens)} tokens · {day.record_count} requests</span>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">Sessions and agents</h3>
                {usage.sessions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No sessions in this period.</p>
                ) : (
                  <div className="max-h-64 space-y-1 overflow-auto">
                    {usage.sessions.map((session) => (
                      <div key={`${session.session_id}:${session.agent_id || ''}:${session.model || ''}`} className="flex items-start justify-between gap-3 border-b py-1 text-xs last:border-0">
                        <div className="min-w-0">
                          <div className="truncate font-medium" title={session.title || session.session_id}>{session.title || session.session_id}</div>
                          {session.title && <div className="truncate font-mono text-muted-foreground" title={session.session_id}>{session.session_id}</div>}
                          <div className="text-muted-foreground">{[session.agent_type, session.model].filter(Boolean).join(' · ') || 'main agent'}</div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div>{formatRecordedTokens(session.total_tokens)}</div>
                          <div className="text-muted-foreground">{session.record_count} requests</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {usage.sessions_truncated && <p className="mt-2 text-xs text-muted-foreground">Showing the 100 sessions with the highest recorded token counts ({usage.session_count} total groups).</p>}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function RecordedMetric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-sm tabular-nums">{value}</div>
    </div>
  )
}
