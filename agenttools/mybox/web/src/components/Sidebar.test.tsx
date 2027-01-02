import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter, MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchCodexSessionsDeleted } from '../lib/codex-session-events'
import { AppSidebar } from './Sidebar'
import { SidebarProvider } from './ui/sidebar'

const mocks = vi.hoisted(() => ({
  getStats: vi.fn(),
  getProjectStats: vi.fn(),
  listFiles: vi.fn(),
  listActiveCodexSessions: vi.fn(),
}))

vi.mock('../api/client', () => ({ api: mocks }))

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname}{location.search}</output>
}

const meta = {
  project: 'demo',
  projects: ['demo'],
  default_project: 'demo',
  tags: [],
  favorites: [],
  recent_files: [],
}

const multiProjectMeta = {
  ...meta,
  projects: ['demo', 'other'],
}

const herdr = {
  available: true,
  workspaces: [{ workspace_id: 'w1', label: 'demo', agent_status: 'working' }],
  agents: [
    {
      name: 'f20260919_foo',
      custom_name: 'f20260919_foo',
      status: 'working',
      workspace_id: 'w1',
      cwd: '/proj',
      pane_id: 'w1:p1',
    },
    {
      name: 'generic',
      status: 'working',
      workspace_id: 'w1',
      cwd: '/proj',
      pane_id: 'w1:p2',
    },
  ],
  tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', label: '20260919_foo' }],
  panes: [{ pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', cwd: '/proj' }],
}

describe('AppSidebar agent navigation', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })
    mocks.getStats.mockResolvedValue({
      cpu: [],
      memory: { usage_percent: 0, used: 0, total: 0 },
      disks: [],
    })
    mocks.getProjectStats.mockResolvedValue({ metrics: [] })
    mocks.listActiveCodexSessions.mockResolvedValue({ sessions: [], truncated: false })
  })

  afterEach(() => {
    vi.clearAllMocks()
    window.localStorage.removeItem('mybox.codex.sidebar-sessions.v1')
    window.history.replaceState({}, '', '/')
  })

  it('marks only carried-over sessions as potentially stale when results are truncated', async () => {
    const thread = (threadId: string, status: string) => ({
      thread_id: threadId,
      title: threadId,
      preview: '',
      created_at: 1,
      updated_at: 1,
      status,
      model: '',
    })
    window.localStorage.setItem('mybox.codex.sidebar-sessions.v1', JSON.stringify({
      active: [{ project: 'demo', thread: thread('carried-over', 'running') }],
      pending: [],
      acknowledged: [],
      lastPolledAt: Math.floor(Date.now() / 1000),
    }))
    mocks.listActiveCodexSessions.mockResolvedValue({
      sessions: [{ project: 'demo', thread: thread('returned', 'waiting_on_approval') }],
      truncated: true,
    })

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdr} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    const carriedOver = await screen.findByTestId('sidebar-codex-agent-demo-carried-over')
    const returned = await screen.findByTestId('sidebar-codex-agent-demo-returned')
    expect(within(carriedOver).getByText('更新失敗')).toBeInTheDocument()
    expect(within(returned).queryByText('更新失敗')).not.toBeInTheDocument()
  })

  it('acknowledges a completed Codex session when its conversation is opened', async () => {
    mocks.listActiveCodexSessions.mockResolvedValue({
      sessions: [{
        project: 'demo',
        thread: {
          thread_id: 'finished',
          title: 'Finished work',
          preview: '',
          created_at: 1,
          updated_at: 1,
          status: 'completed',
          model: '',
        },
      }],
      truncated: false,
    })
    const onOpenCodexSession = vi.fn()

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdr} gitStatus={{}} onOpenCodexSession={onOpenCodexSession} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    const row = await screen.findByTestId('sidebar-codex-agent-demo-finished')
    expect(within(row).queryByText('未確認')).not.toBeInTheDocument()
    expect(JSON.parse(window.localStorage.getItem('mybox.codex.sidebar-sessions.v1') ?? '{}').pending).toHaveLength(1)
    fireEvent.click(within(row).getByText('demo: Finished work'))

    await waitFor(() => {
      expect(JSON.parse(window.localStorage.getItem('mybox.codex.sidebar-sessions.v1') ?? '{}').pending).toHaveLength(0)
    })
    expect(onOpenCodexSession).toHaveBeenCalledWith('demo', 'finished')
  })

  it('includes the Herdr workspace status when aggregating a project with Codex sessions', async () => {
    mocks.listActiveCodexSessions.mockResolvedValue({
      sessions: [{
        project: 'demo',
        thread: {
          thread_id: 'codex-running',
          title: 'Codex',
          preview: '',
          created_at: 1,
          updated_at: 1,
          status: 'running',
          model: '',
        },
      }],
      truncated: false,
    })
    const herdrWithBlockedWorkspace = {
      ...herdr,
      workspaces: [{ ...herdr.workspaces[0], agent_status: 'blocked' }],
    }

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdrWithBlockedWorkspace} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('img', { name: 'Project AI status blocked' })).toBeInTheDocument()
  })

  it('removes deleted Codex sessions from the persisted sidebar state', async () => {
    mocks.listActiveCodexSessions.mockResolvedValue({
      sessions: [{
        project: 'demo',
        thread: {
          thread_id: 'to-delete',
          title: 'Deleted conversation',
          preview: '',
          created_at: 1,
          updated_at: 1,
          status: 'waiting_on_approval',
          model: '',
        },
      }],
      truncated: false,
    })
    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdr} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('sidebar-codex-agent-demo-to-delete')).toBeInTheDocument()
    dispatchCodexSessionsDeleted('demo', ['to-delete'])

    await waitFor(() => {
      expect(screen.queryByTestId('sidebar-codex-agent-demo-to-delete')).not.toBeInTheDocument()
      const state = JSON.parse(window.localStorage.getItem('mybox.codex.sidebar-sessions.v1') ?? '{}')
      expect(state.active).toHaveLength(0)
      expect(state.pending).toHaveLength(0)
      expect(state.acknowledged).toHaveLength(0)
    })
  })

  it('does not turn an archived cron session into a completed sidebar item', async () => {
    const archivedThread = {
      thread_id: 'cron-finished',
      title: 'Cron run',
      preview: '',
      created_at: 1,
      updated_at: 1,
      status: 'running',
      model: '',
    }
    window.localStorage.setItem('mybox.codex.sidebar-sessions.v1', JSON.stringify({
      active: [{ project: 'demo', thread: archivedThread }],
      pending: [],
      acknowledged: [],
      deletedSessionKeys: [],
      lastPolledAt: Math.floor(Date.now() / 1000),
    }))
    mocks.listActiveCodexSessions.mockResolvedValue({
      sessions: [],
      truncated: false,
      archived_sessions: [{ project: 'demo', session_id: 'cron-finished' }],
    })

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdr} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.queryByTestId('sidebar-codex-agent-demo-cron-finished')).not.toBeInTheDocument()
      const state = JSON.parse(window.localStorage.getItem('mybox.codex.sidebar-sessions.v1') ?? '{}')
      expect(state.active).toHaveLength(0)
      expect(state.pending).toHaveLength(0)
    })
  })

  it('uses the live Codex panel status before the session list refreshes', async () => {
    const idleHerdr = {
      ...herdr,
      workspaces: [{ ...herdr.workspaces[0], agent_status: 'idle' }],
      agents: herdr.agents.map((agent) => ({ ...agent, status: 'idle' })),
    }

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar
            meta={meta}
            project="demo"
            herdr={idleHerdr}
            gitStatus={{}}
            codexSessionStatus={{ project: 'demo', status: 'working' }}
          />
        </SidebarProvider>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('img', { name: 'Project AI status working' })).toBeInTheDocument()
  })

  it('does not let a slower file-agent lookup override a later agent click', async () => {
    let resolveList: ((entries: Array<{ path: string; name: string; kind: 'file' | 'dir' }>) => void) | undefined
    mocks.listFiles.mockImplementation(
      () => new Promise((resolve) => {
        resolveList = resolve
      }),
    )

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdr} gitStatus={{}} />
          <LocationProbe />
        </SidebarProvider>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('sidebar-agent-w1:p1'))
    await waitFor(() => expect(mocks.listFiles).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId('sidebar-agent-w1:p2'))
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/demo/herdr?agent=w1%3Ap2')

    await act(async () => {
      resolveList?.([{ path: '_tasks/20260919_foo/task.md', name: 'task.md', kind: 'file' }])
    })

    expect(screen.getByTestId('location')).toHaveTextContent('/projects/demo/herdr?agent=w1%3Ap2')
  })

  it('switches back when a project button is clicked immediately after another switch', () => {
    window.history.replaceState({}, '', '/projects/demo/dashboard')
    render(
      <BrowserRouter>
        <SidebarProvider>
          <AppSidebar meta={multiProjectMeta} project="demo" herdr={herdr} gitStatus={{}} />
          <LocationProbe />
        </SidebarProvider>
      </BrowserRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: /^other/ }))
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/other/dashboard')

    // The second click uses the first render's handler, matching the rapid
    // project-switch sequence in the E2E test.
    fireEvent.click(screen.getByRole('button', { name: /^demo/ }))
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/demo/dashboard')
  })

  it('shows Mybox focus state in a collapsed debug section', () => {
    const focusedHerdr = {
      ...herdr,
      agents: herdr.agents.map((agent) => agent.pane_id === 'w1:p1' ? { ...agent, focused: true } : agent),
    }

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar
            meta={meta}
            project="demo"
            herdr={focusedHerdr}
            gitStatus={{}}
            myboxFocusedPaneId="w1:p1"
            agentSidebarOpen
          />
        </SidebarProvider>
      </MemoryRouter>,
    )

    expect(screen.queryByTestId('sidebar-focus-debug-content')).not.toBeInTheDocument()
    act(() => fireEvent.click(screen.getByTestId('sidebar-focus-debug-toggle')))

    expect(screen.getByTestId('sidebar-focus-debug-content')).toHaveTextContent('f20260919_foo')
    expect(screen.getByTestId('sidebar-focus-debug-content')).toHaveTextContent('Synchronized')
  })

  it('shows Codex quota usage alongside system stats', async () => {
    const future = Math.floor(Date.now() / 1000) + 7260
    mocks.getStats.mockResolvedValueOnce({
      cpu: [{ id: 0, model: 'test', usage_percent: 12.5 }],
      memory: { usage_percent: 40, used: 4, total: 10, available: 6 },
      disks: [{ device: '/dev/sda1', mount_point: '/', fs_type: 'ext4', total: 100, used: 30, available: 70, usage_percent: 30 }],
      codex_usage: {
        available: true,
        ordinary_usage_allowed: false,
        limits: [{
          id: 'codex',
          credits: { has_credits: false, unlimited: false, balance: '0' },
          primary: { used_percent: 100, window_minutes: 300, resets_at: future },
          secondary: { used_percent: 32, window_minutes: 10080, resets_at: future + 86400 },
        }],
        credits: { has_credits: false, unlimited: false, balance: '0' },
        daily_usage: [],
      },
    })

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={meta} project="demo" herdr={herdr} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByTestId('sidebar-stat-codex-5h')).toHaveTextContent('100%'))
    expect(screen.getByTestId('sidebar-stat-codex-5h')).toHaveAttribute('title', expect.stringContaining('resets in 2h'))
    expect(screen.getByTestId('sidebar-stat-codex-1w')).toHaveTextContent('32%')
    expect(screen.getByTestId('sidebar-stat-cpu')).toHaveTextContent('13%')
    expect(screen.getByTestId('sidebar-stat-ram')).toHaveTextContent('40%')
  })

  it('shows each project metrics under its project row regardless of the selected project', async () => {
    mocks.getProjectStats.mockResolvedValueOnce({
      metrics: [
        { id: 'build', type: 'message', value: 'Build passed', color: 'green', show_in_sidebar: true },
        { id: 'hidden', type: 'number', label: 'Hidden', value: 4, show_in_sidebar: false },
      ],
    })

    const { rerender } = render(
      <MemoryRouter initialEntries={['/projects/other/dashboard']}>
        <SidebarProvider>
          <AppSidebar meta={multiProjectMeta} project="other" herdr={herdr} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )

    const projectStats = await screen.findByTestId('sidebar-project-stats-demo')
    expect(projectStats).toHaveTextContent('Build passed')
    expect(projectStats).not.toHaveTextContent('Hidden')
    expect(projectStats.closest('[data-slot="sidebar-menu-item"]')).toHaveTextContent('demo')
    expect(mocks.getProjectStats).toHaveBeenCalledWith('demo')
    expect(mocks.getProjectStats).toHaveBeenCalledWith('other')

    rerender(
      <MemoryRouter initialEntries={['/stats']}>
        <SidebarProvider>
          <AppSidebar meta={multiProjectMeta} project="" herdr={herdr} gitStatus={{}} />
        </SidebarProvider>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('sidebar-project-stats-demo')).toHaveTextContent('Build passed')
    expect(mocks.getProjectStats).toHaveBeenCalledTimes(2)
  })
})
