import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { type ReactNode, useEffect } from 'react'
import { BrowserRouter, MemoryRouter, useLocation, useNavigate, useParams } from 'react-router-dom'
import App from './App'
import { api } from './api/client'

vi.mock('./api/client', () => ({
  api: {
    getMeta: vi.fn(),
    getProjectGitStatus: vi.fn(),
    getCodexThreadHistory: vi.fn(),
    listFileExecutions: vi.fn().mockResolvedValue([]),
    startFileExecution: vi.fn(),
    stopFileExecution: vi.fn(),
    dismissFileExecution: vi.fn(),
    executeFileStream: vi.fn().mockReturnValue(vi.fn()),
  },
}))

vi.mock('./components/AppDialogs', () => ({
  DialogsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useDialogs: () => ({ prompt: vi.fn() }),
}))

const terminalPanelLifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }))

vi.mock('./components/Sidebar', () => ({
  AppSidebar: ({
    gitStatus,
    myboxFocusedPaneId,
  }: {
    gitStatus: Record<string, { dirty: boolean }>
    myboxFocusedPaneId?: string | null
  }) => (
    <>
      <div data-testid="app-sidebar-git-status">{gitStatus.demo?.dirty ? 'dirty' : 'clean'}</div>
      <div data-testid="app-sidebar-focus">{myboxFocusedPaneId ?? 'none'}</div>
    </>
  ),
}))

vi.mock('./components/TerminalPanel', () => ({
  TerminalPanel: () => {
    useEffect(() => {
      terminalPanelLifecycle.mounts += 1
      return () => {
        terminalPanelLifecycle.unmounts += 1
      }
    }, [])
    return <div data-testid="terminal-panel-mock" />
  },
}))

vi.mock('./components/AgentSidebar', () => ({
  AGENT_SIDEBAR_COLLAPSED_WIDTH: 56,
  AGENT_SIDEBAR_MAX_WIDTH: 960,
  agentSidebarWidthStyle: (width: number) => `min(${width}px, calc(100vw - 48px))`,
  AGENT_SIDEBAR_MIN_WIDTH: 280,
  AGENT_SIDEBAR_WIDTH_STORAGE_KEY: 'mybox_agent_sidebar_width',
  DEFAULT_AGENT_SIDEBAR_WIDTH: 400,
  AgentSidebar: ({
    onFocusChange,
    open,
    openAgentPaneId,
    codexThreadId,
    mode,
  }: {
    onFocusChange?: (paneId: string | null) => void
    open?: boolean
    openAgentPaneId?: string | null
    codexThreadId?: string | null
    mode?: string
  }) => (
    <>
      <button data-testid="agent-sidebar-focus" onClick={() => onFocusChange?.('w1:p2')}>sidebar focus</button>
      <button data-testid="agent-sidebar-blur" onClick={() => onFocusChange?.(null)}>sidebar blur</button>
      <div data-testid="agent-sidebar-open-state">{open ? 'open' : 'closed'}</div>
      <div data-testid="agent-sidebar-selected-pane">{openAgentPaneId ?? 'none'}</div>
      <div data-testid="agent-sidebar-mode">{mode ?? 'herdr'}</div>
      <div data-testid="agent-sidebar-codex-thread">{codexThreadId ?? 'none'}</div>
    </>
  ),
}))

vi.mock('./hooks/use-agent-favicon', () => ({
  useAgentFavicon: () => undefined,
}))

vi.mock('./hooks/use-herdr', () => ({
  useHerdrOverview: () => ({
    overview: null,
    error: null,
    loading: false,
    refresh: vi.fn(),
  }),
}))

vi.mock('./pages/Dashboard', () => ({
  Dashboard: ({ onOpenCodexSession }: {
    onOpenCodexSession?: (project: string, threadId: string) => void
  }) => {
    const { project = 'demo' } = useParams()
    return (
      <button data-testid="open-codex-from-viewer" onClick={() => onOpenCodexSession?.(project, 'thread-from-metadata')}>
        open Codex from viewer
      </button>
    )
  },
}))
vi.mock('./pages/GitPage', () => ({ GitPage: () => null }))
vi.mock('./pages/HerdrPage', () => ({
  HerdrPage: () => <div data-testid="herdr-page" />,
}))
vi.mock('./pages/KanbanBoard', () => ({ KanbanBoard: () => null }))
vi.mock('./pages/ProjectsPage', () => ({ ProjectsPage: () => null }))
vi.mock('./pages/StatsPage', () => ({ StatsPage: () => null }))

const meta = {
  project: 'demo',
  projects: ['demo'],
  default_project: 'demo',
  tags: [],
  favorites: [],
  recent_files: [],
}

function ProjectSwitcher() {
  const navigate = useNavigate()
  return (
    <button type="button" data-testid="switch-project" onClick={() => navigate('/projects/other/dashboard')}>
      switch project
    </button>
  )
}

function RouteSearch() {
  const { search } = useLocation()
  return <output data-testid="route-search">{search}</output>
}

describe('App project status refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    terminalPanelLifecycle.mounts = 0
    terminalPanelLifecycle.unmounts = 0
    window.history.pushState({}, '', '/projects/demo/dashboard')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
    vi.mocked(api.getMeta).mockResolvedValue(meta)
    vi.mocked(api.getProjectGitStatus).mockResolvedValueOnce({
      demo: { dirty: false, modified: 0, staged: 0, untracked: 0 },
    })
    vi.mocked(api.getProjectGitStatus).mockResolvedValueOnce({
      demo: { dirty: true, modified: 1, staged: 0, untracked: 0 },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.clearAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('migrates a legacy Codex thread query after persisting it', async () => {
    localStorage.clear()

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard?tab=agent&codex_thread=legacy-thread#conversation']}>
        <RouteSearch />
        <App />
      </MemoryRouter>,
    )

    const savedStates = JSON.parse(localStorage.getItem('mybox:agent-sidebar-state') ?? '{}')
    expect(savedStates.demo).toMatchObject({ codexThreadId: 'legacy-thread', mode: 'codex' })
    expect(screen.getByTestId('route-search')).toHaveTextContent('?tab=agent')
  })

  it('keeps a legacy Codex thread query when local storage persistence fails', async () => {
    localStorage.clear()
    const originalSetItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'mybox:agent-sidebar-state') throw new Error('storage unavailable')
      return originalSetItem.call(this, key, value)
    })

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard?codex_thread=legacy-thread']}>
        <RouteSearch />
        <App />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('route-search')).toHaveTextContent('codex_thread=legacy-thread')
  })

  it('refreshes project git status automatically', async () => {
    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    expect(api.getProjectGitStatus).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('app-sidebar-git-status')).toHaveTextContent('clean')

    await act(async () => {
      vi.advanceTimersByTime(5000)
    })

    expect(api.getProjectGitStatus).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('app-sidebar-git-status')).toHaveTextContent('dirty')
  })

  it('removes the standalone Graph project section', () => {
    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    expect(screen.getByRole('link', { name: 'Files' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Graph' })).not.toBeInTheDocument()
  })

  it('uses the selected agent sidebar pane as the mybox focus', () => {
    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('agent-sidebar-focus'))
    expect(screen.getByTestId('app-sidebar-focus')).toHaveTextContent('w1:p2')

    fireEvent.click(screen.getByTestId('agent-sidebar-blur'))
    expect(screen.getByTestId('app-sidebar-focus')).toHaveTextContent('none')
  })

  it('finds and opens a metadata-linked Codex session from another registered project', async () => {
    vi.mocked(api.getMeta).mockResolvedValue({ ...meta, projects: ['demo', 'other'] })
    vi.mocked(api.getCodexThreadHistory)
      .mockRejectedValueOnce(new Error('conversation not found in this project'))
      .mockResolvedValueOnce({
        thread: { thread_id: 'thread-from-metadata', title: 'Task chat', preview: '', created_at: 1, updated_at: 2, status: 'idle', model: 'test' },
        turns: [],
        next_cursor: null,
      })
    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    await act(async () => {
      for (let index = 0; index < 10; index += 1) await Promise.resolve()
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-codex-from-viewer'))
      for (let index = 0; index < 10; index += 1) await Promise.resolve()
    })

    expect(api.getCodexThreadHistory).toHaveBeenNthCalledWith(1, 'thread-from-metadata', { limit: 1 }, 'demo')
    expect(api.getCodexThreadHistory).toHaveBeenNthCalledWith(2, 'thread-from-metadata', { limit: 1 }, 'other')
    const sidebarState = JSON.parse(localStorage.getItem('mybox:agent-sidebar-state') ?? '{}') as Record<string, {
      mode?: string
      open?: boolean
      codexThreadId?: string | null
    }>
    expect(sidebarState.other).toMatchObject({
      mode: 'codex',
      open: true,
      codexThreadId: 'thread-from-metadata',
    })
  })

  it('uses the current parent project when the conversation is under a registered child project', async () => {
    window.history.pushState({}, '', '/projects/workspaces/dashboard')
    vi.mocked(api.getMeta).mockResolvedValue({ ...meta, project: 'workspaces', projects: ['workspaces', 'child-project'] })
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: { thread_id: 'thread-from-metadata', title: 'Task chat', preview: '', created_at: 1, updated_at: 2, status: 'idle', model: 'test' },
      turns: [],
      next_cursor: null,
    })
    render(
      <MemoryRouter initialEntries={['/projects/workspaces/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    await act(async () => {
      for (let index = 0; index < 10; index += 1) await Promise.resolve()
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-codex-from-viewer'))
      for (let index = 0; index < 10; index += 1) await Promise.resolve()
    })

    expect(api.getCodexThreadHistory).toHaveBeenCalledTimes(1)
    expect(api.getCodexThreadHistory).toHaveBeenCalledWith('thread-from-metadata', { limit: 1 }, 'workspaces')
    const sidebarState = JSON.parse(localStorage.getItem('mybox:agent-sidebar-state') ?? '{}') as Record<string, {
      mode?: string
      open?: boolean
      codexThreadId?: string | null
    }>
    expect(sidebarState.workspaces).toMatchObject({
      mode: 'codex',
      open: true,
      codexThreadId: 'thread-from-metadata',
    })
  })

  it('uses the saved agent sidebar width before the first layout render', () => {
    localStorage.removeItem('mybox_sidebar_width')
    localStorage.setItem('mybox_agent_sidebar_width', '560')

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    const wrapper = document.querySelector('[data-slot="sidebar-wrapper"]')
    expect(wrapper).not.toBeNull()
    expect((wrapper as HTMLElement).style.getPropertyValue('--sidebar-right-width')).toBe(
      'min(560px, calc(100vw - 48px))',
    )
    expect((wrapper as HTMLElement).style.getPropertyValue('--sidebar-width')).toBe(
      'min(320px, calc(100% - var(--sidebar-right-width, 0px)))',
    )
  })

  it('does not reserve sidebar width when a closed agent sidebar uses the mobile layout', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
    localStorage.setItem('mybox:agent-sidebar-state', JSON.stringify({ demo: { open: false } }))

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    const wrapper = document.querySelector('[data-slot="sidebar-wrapper"]') as HTMLElement
    await act(async () => undefined)
    expect(wrapper.style.getPropertyValue('--sidebar-right-width')).toBe('0px')
  })

  it('does not reserve sidebar width while the mobile agent sheet is open', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })

    render(
      <MemoryRouter initialEntries={['/projects/demo/dashboard']}>
        <App />
      </MemoryRouter>,
    )

    const wrapper = document.querySelector('[data-slot="sidebar-wrapper"]') as HTMLElement
    await act(async () => undefined)
    expect(wrapper.style.getPropertyValue('--sidebar-right-width')).toBe('0px')
  })

  it('remounts the terminal panel when the project changes', async () => {
    render(
      <BrowserRouter>
        <App />
        <ProjectSwitcher />
      </BrowserRouter>,
    )

    expect(terminalPanelLifecycle.mounts).toBe(1)

    await act(async () => {
      fireEvent.click(screen.getByTestId('switch-project'))
    })

    expect(terminalPanelLifecycle.mounts).toBe(2)
    expect(terminalPanelLifecycle.unmounts).toBe(1)
  })
})
