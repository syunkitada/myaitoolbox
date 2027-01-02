import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { StatsPage } from './StatsPage'

vi.mock('../api/client', () => ({
  api: {
    getStats: vi.fn(),
    getProjectStats: vi.fn(),
  },
}))

const baseStats = {
  hostname: 'demo-host',
  os: 'Linux',
  uptime_seconds: 3600,
  load_avg: [0.1, 0.2, 0.3] as [number, number, number],
  cpu_cores: 2,
  cpu: [
    { id: 0, model: 'Test CPU', usage_percent: 10 },
    { id: 1, model: 'Test CPU', usage_percent: 30 },
  ],
  memory: { total: 1024, used: 512, available: 512, usage_percent: 50 },
  swap: { total: 0, used: 0, available: 0, usage_percent: 0 },
  disks: [],
  network: [],
  processes: [],
  processes_by_cpu: [],
  self_process: null,
  focused_processes: [],
  collected_at: '2026-12-27T00:00:00Z',
}

const codexUsage = {
  available: true,
  ordinary_usage_allowed: false,
  plan_type: 'plus',
  rate_limit_reached_type: 'rate_limit_reached',
  limits: [{
    id: 'codex',
    plan_type: 'plus',
    primary: { used_percent: 100, window_minutes: 300, resets_at: 1798307875 },
    secondary: { used_percent: 32, window_minutes: 10080, resets_at: 1798854410 },
    credits: { has_credits: false, unlimited: false, balance: '0' },
    rate_limit_reached_type: 'rate_limit_reached',
  }],
  credits: { has_credits: false, unlimited: false, balance: '0' },
  summary: {
    lifetime_tokens: 6260787406,
    peak_daily_tokens: 543952347,
    longest_running_turn_sec: 81288,
    current_streak_days: 21,
    longest_streak_days: 32,
  },
  daily_usage: [
    { start_date: '2026-12-25', tokens: 62395743 },
    { start_date: '2026-12-26', tokens: 52292521 },
  ],
  collected_at: '2026-12-27T00:00:00Z',
}

describe('StatsPage Codex usage', () => {
  beforeEach(() => {
    vi.mocked(api.getStats).mockResolvedValue({ ...baseStats, codex_usage: codexUsage })
  })

  it('renders quota limits, activity insights and token activity', async () => {
    vi.mocked(api.getStats).mockResolvedValue({
      ...baseStats,
      codex_usage: codexUsage,
      recorded_token_usage: {
        available: true,
        window_start: '2026-12-21',
        window_end: '2026-12-27',
        record_count: 3,
        usage_record_count: 2,
        missing_usage_count: 1,
        total_tokens: 120,
        input_tokens: 100,
        output_tokens: 20,
        cached_input_tokens: 30,
        cache_write_input_tokens: 0,
        reasoning_output_tokens: 8,
        daily: [{ date: '2026-12-27', record_count: 3, usage_record_count: 2, total_tokens: 120, input_tokens: 100, output_tokens: 20 }],
        sessions: [{ session_id: 'thread-abc', title: 'Investigate token usage', model: 'gpt-6', record_count: 3, usage_record_count: 2, total_tokens: 120, input_tokens: 100, output_tokens: 20, last_observed_at: '2026-12-27T00:00:00Z' }],
        session_count: 1,
        sessions_truncated: false,
      },
    })
    render(<StatsPage />)
    await waitFor(() => expect(screen.getByText('demo-host')).toBeInTheDocument())

    await userEvent.setup().click(screen.getByRole('tab', { name: /Codex usage/ }))

    expect(screen.getByText('5-hour limit')).toBeInTheDocument()
    expect(screen.getByText('Weekly limit')).toBeInTheDocument()
    expect(screen.getByText('100% used')).toBeInTheDocument()
    expect(screen.getByText('32% used')).toBeInTheDocument()
    expect(screen.getByText('Rate limit reached')).toBeInTheDocument()
    expect(screen.getByText('6.26 B')).toBeInTheDocument()
    expect(screen.getByText('543.95 M')).toBeInTheDocument()
    expect(screen.getByText('22h 34m')).toBeInTheDocument()
    expect(screen.getByText('21d')).toBeInTheDocument()
    expect(screen.getByText('32d')).toBeInTheDocument()
    expect(screen.getByTestId('codex-token-activity')).toBeInTheDocument()
    expect(screen.getByTitle('2026-12-26: 52,292,521 tokens')).toBeInTheDocument()
    expect(screen.getByTestId('recorded-token-usage')).toBeInTheDocument()
    expect(screen.getByText('Locally recorded token usage')).toBeInTheDocument()
    expect(screen.getByText('Investigate token usage')).toBeInTheDocument()
    expect(screen.getByText('thread-abc')).toBeInTheDocument()
    expect(screen.getByText(/separate from account quota/)).toBeInTheDocument()
  })

  it('keeps project stats out of the common host stats page', async () => {
    render(<StatsPage />)
    await waitFor(() => expect(screen.getByText('demo-host')).toBeInTheDocument())

    expect(screen.getByRole('tab', { name: 'System' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Project' })).not.toBeInTheDocument()
    expect(api.getProjectStats).not.toHaveBeenCalled()
  })

  it('shows an unavailable message when Codex usage cannot be collected', async () => {
    vi.mocked(api.getStats).mockResolvedValue({
      ...baseStats,
      codex_usage: {
        available: false,
        error: 'Codex account is not signed in',
        ordinary_usage_allowed: false,
        limits: [],
        credits: { has_credits: false, unlimited: false, balance: '0' },
        daily_usage: [],
      },
    })

    render(<StatsPage />)
    await waitFor(() => expect(screen.getByText('demo-host')).toBeInTheDocument())
    await userEvent.setup().click(screen.getByRole('tab', { name: /Codex usage/ }))

    expect(screen.getByText('Codex account is not signed in')).toBeInTheDocument()
    expect(screen.getByText(/codex login/)).toBeInTheDocument()
  })

  it('keeps unknown quota and summary values distinct from zero', async () => {
    vi.mocked(api.getStats).mockResolvedValue({
      ...baseStats,
      codex_usage: {
        available: true,
        ordinary_usage_allowed: null,
        limits: [],
        credits: { has_credits: false, unlimited: false, balance: '0' },
        summary: {
          lifetime_tokens: null,
          peak_daily_tokens: 0,
          longest_running_turn_sec: null,
          current_streak_days: 0,
          longest_streak_days: null,
        },
        daily_usage: [],
      },
    })

    render(<StatsPage />)
    await waitFor(() => expect(screen.getByText('demo-host')).toBeInTheDocument())
    await userEvent.setup().click(screen.getByRole('tab', { name: /Codex usage/ }))

    expect(screen.queryByText('Rate limit reached')).not.toBeInTheDocument()
    expect(screen.getAllByText('—')).toHaveLength(3)
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.getByText('0d')).toBeInTheDocument()
  })
})
