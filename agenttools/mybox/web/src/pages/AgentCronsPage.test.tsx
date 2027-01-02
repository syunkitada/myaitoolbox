import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { api, setProject } from '../api/client'
import { AgentCronsPage } from './AgentCronsPage'

vi.mock('../api/client', () => ({
  api: {
    getAllAgentCrons: vi.fn(),
    getStats: vi.fn(),
    getAgentCronDetail: vi.fn(),
    getCodexThreadHistory: vi.fn(),
  },
  setProject: vi.fn(),
}))

describe('AgentCronsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.getAllAgentCrons).mockResolvedValue({
      enabled: true,
      crons: [{ project: 'workspaces', name: 'status', cron: '*/5 * * * *', timezone: 'Asia/Tokyo', next_run_at: '2027-01-02T01:05:00Z' }],
      project_errors: {},
      fetched_at: '2027-01-02T01:00:00Z',
    })
    vi.mocked(api.getStats).mockResolvedValue({ codex_usage: null } as never)
    vi.mocked(api.getAgentCronDetail).mockResolvedValue({
      project: 'workspaces',
      prompt: 'update status',
      runs: [{
        run_id: 'run-1', name: 'status', scheduled_at: '2027-01-02T00:55:00Z', status: 'completed',
        started_at: '2027-01-02T00:55:01Z', finished_at: '2027-01-02T00:55:10Z', session_id: 'thread-1',
        archived_at: '2027-01-02T00:55:11Z',
      }],
    })
  })

  it('shows a loading state before the first cross-project response arrives', async () => {
    vi.mocked(api.getAllAgentCrons).mockImplementationOnce(() => new Promise(() => {}))
    render(<MemoryRouter><AgentCronsPage /></MemoryRouter>)
    expect(screen.getByText('cron設定を読み込み中…')).toBeTruthy()
  })

  it('opens an archived cron session from its run history', async () => {
    const onOpenCodexSession = vi.fn()
    render(<MemoryRouter><AgentCronsPage onOpenCodexSession={onOpenCodexSession} /></MemoryRouter>)
    await screen.findAllByText('status')
    fireEvent.click(screen.getAllByRole('button', { name: 'cron詳細を開く: status' })[0])
    await screen.findByText('archive済み')
    expect(screen.getAllByRole('button', { name: 'cron詳細を閉じる: status' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText('完了').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '会話を開く' }))
    await waitFor(() => expect(onOpenCodexSession).toHaveBeenCalledWith('workspaces', 'thread-1', true))
  })

  it('makes project navigation visibly and accessibly actionable', async () => {
    render(<MemoryRouter><AgentCronsPage /></MemoryRouter>)
    await screen.findAllByText('status')
    const projectLinks = screen.getAllByRole('button', { name: 'プロジェクトを開く: workspaces' })
    expect(projectLinks.length).toBeGreaterThan(0)
    expect(projectLinks.every((button) => button.className.includes('cursor-pointer'))).toBe(true)
    const cronDetails = screen.getAllByRole('button', { name: 'cron詳細を開く: status' })
    expect(cronDetails.every((button) => button.className.includes('cursor-pointer'))).toBe(true)
    fireEvent.click(projectLinks[0])
    expect(setProject).toHaveBeenCalledWith('workspaces', expect.any(Function))
  })

  it('reads an archived session without opening or unarchiving it', async () => {
    const onOpenCodexSession = vi.fn()
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: { thread_id: 'thread-1', project: 'workspaces' } as never,
      turns: [{ id: 'turn-1', items: [
        { id: 'user-1', type: 'userMessage', content: [{ type: 'text', text: 'update status' }] },
        { id: 'assistant-1', type: 'agentMessage', text: 'Updated the review count.' },
        { id: 'command-1', type: 'commandExecution', command: 'cat _project/stats.json', aggregatedOutput: '{"reviews_pending":3}', cwd: '/tmp/project', status: 'completed' },
        { id: 'change-1', type: 'fileChange', status: 'applied', changes: [{ path: '_project/stats.json', diff: '+"reviews_pending": 3' }] },
        { id: 'tool-1', type: 'mcpToolCall', tool: 'search_tasks', result: { count: 3 } },
      ] }],
    })
    render(<MemoryRouter><AgentCronsPage onOpenCodexSession={onOpenCodexSession} /></MemoryRouter>)
    await screen.findAllByText('status')
    fireEvent.click(screen.getAllByRole('button', { name: 'cron詳細を開く: status' })[0])
    await screen.findByText('archive済み')
    fireEvent.click(screen.getByRole('button', { name: 'ログを読む' }))
    expect(await screen.findByText('Updated the review count.')).toBeTruthy()
    expect(screen.getByText('cat _project/stats.json')).toBeTruthy()
    expect(screen.getByText('{"reviews_pending":3}')).toBeTruthy()
    expect(screen.getByText('_project/stats.json')).toBeTruthy()
    expect(screen.getByText('+"reviews_pending": 3')).toBeTruthy()
    expect(screen.getByText('search_tasks')).toBeTruthy()
    expect(screen.getByText(/"count": 3/)).toBeTruthy()
    expect(screen.getAllByText('update status')).toHaveLength(2)
    expect(screen.getByText(/読み取り専用/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: '実行ログ · status' })).toBeTruthy()
    expect(screen.getByText(/workspaces ·/)).toBeTruthy()
    expect(screen.getAllByText(/2027/).length).toBeGreaterThan(0)
    expect(api.getCodexThreadHistory).toHaveBeenCalledWith('thread-1', { limit: 50 }, 'workspaces')
    expect(onOpenCodexSession).not.toHaveBeenCalled()
  })
})
