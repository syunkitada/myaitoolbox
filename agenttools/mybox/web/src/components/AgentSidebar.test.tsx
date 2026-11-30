import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { AgentSidebar } from './AgentSidebar'
import { DialogsProvider } from './AppDialogs'
import { api } from '../api/client'
import type { HerdrOverview } from '../api/client'
import { FileExecutionProvider, useFileExecution } from '../state/fileExecution'

vi.mock('../api/client', () => ({
  api: {
    listProjects: vi.fn().mockResolvedValue([{ name: 'demo', path: '/workspace/demo' }]),
    getHerdrLayouts: vi.fn().mockResolvedValue({ layouts: [] }),
    listCodexThreads: vi.fn().mockResolvedValue({ threads: [], truncated: false }),
    createCodexThread: vi.fn().mockResolvedValue({ thread_id: 'new-codex-thread', title: 'New Codex conversation', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: '' }),
    getCodexThreadHistory: vi.fn().mockResolvedValue({ thread: {}, turns: [], next_cursor: null }),
    getCodexDiagnostics: vi.fn().mockResolvedValue({ skills: [] }),
    getHerdrAgentKinds: vi.fn().mockResolvedValue({ kinds: ['claude', 'codex', 'opencode'] }),
    focusHerdrAgent: vi.fn().mockResolvedValue({ ok: true }),
    readHerdrAgent: vi.fn().mockResolvedValue({ output: 'hello' }),
    promptHerdrAgent: vi.fn().mockResolvedValue({ ok: true }),
    sendKeysHerdrAgent: vi.fn().mockResolvedValue({ ok: true }),
    listHerdrScheduledPrompts: vi.fn().mockResolvedValue([]),
    createHerdrScheduledPrompt: vi.fn().mockImplementation((target: string, text: string, scheduled_at: string) =>
      Promise.resolve({ id: 'scheduled-1', target, text, scheduled_at })),
    deleteHerdrScheduledPrompt: vi.fn().mockResolvedValue(undefined),
    renameHerdrAgent: vi.fn().mockResolvedValue({ ok: true }),
    listFiles: vi.fn().mockResolvedValue([]),
    startHerdrFileAgent: vi.fn().mockResolvedValue({ ok: true }),
    startHerdrAgent: vi.fn().mockResolvedValue({
      ok: true,
      agent: { name: 'mybox-review', status: 'working', workspace_id: 'w1', pane_id: 'w1:p3' },
    }),
    closeHerdrPane: vi.fn().mockResolvedValue({ ok: true }),
    closeHerdrTab: vi.fn().mockResolvedValue({ ok: true }),
    listFileExecutions: vi.fn().mockResolvedValue([]),
    startFileExecution: vi.fn().mockResolvedValue({
      id: 'server-run',
      path: 'scripts/long.sh',
      status: 'running',
      output: '',
      started_at: new Date().toISOString(),
    }),
    stopFileExecution: vi.fn().mockResolvedValue({
      id: 'server-run',
      path: 'scripts/long.sh',
      status: 'stopped',
      output: '',
      started_at: new Date().toISOString(),
    }),
    dismissFileExecution: vi.fn().mockResolvedValue(undefined),
    executeFileStream: vi.fn().mockReturnValue(vi.fn()),
  },
}))

const overview: HerdrOverview = {
  available: true,
  workspaces: [
    { workspace_id: 'w1', label: 'demo', agent_status: 'working' },
    { workspace_id: 'w2', label: 'other', agent_status: 'working' },
  ],
  agents: [
    { name: 'demo-agent', status: 'working', workspace_id: 'w1', pane_id: 'w1:p1' },
    { name: 'other-agent', status: 'working', workspace_id: 'w2', pane_id: 'w2:p1' },
  ],
  tabs: [],
  panes: [],
}

function mockMatchMedia(matches = false) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  })
}

function AgentSidebarHarness({
  options,
  initialEntries,
}: {
  options: Partial<ComponentProps<typeof AgentSidebar>>
  initialEntries: string[]
}) {
  const [drafts, setDrafts] = useState(options.drafts ?? {})
  const [mode, setMode] = useState(options.mode ?? 'herdr')
  const onDraftChange = options.onDraftChange ?? ((paneId: string, draft: string) => {
    setDrafts((current) => {
      if (draft === '') {
        const next = { ...current }
        delete next[paneId]
        return next
      }
      return { ...current, [paneId]: draft }
    })
  })

  return (
    <MemoryRouter initialEntries={initialEntries}>
      <RouteSearch />
      <DialogsProvider>
        <AgentSidebar
          project="demo"
          overview={overview}
          error={null}
          loading={false}
          open={true}
          onOpenChange={vi.fn()}
          displayMode="auto"
          onDisplayModeChange={vi.fn()}
          openAgentPaneId={null}
          onOpenAgentChange={vi.fn()}
          refresh={() => Promise.resolve()}
          {...options}
          mode={mode}
          onModeChange={(nextMode) => {
            setMode(nextMode)
            options.onModeChange?.(nextMode)
          }}
          drafts={drafts}
          onDraftChange={onDraftChange}
        />
      </DialogsProvider>
    </MemoryRouter>
  )
}

function RouteSearch() {
  const location = useLocation()
  return <output data-testid="route-search">{location.search}</output>
}

function renderSidebar(
  options: Partial<ComponentProps<typeof AgentSidebar>> = {},
  initialEntries = ['/projects/demo/dashboard'],
) {
  return render(<AgentSidebarHarness options={options} initialEntries={initialEntries} />)
}

function ExecutionStarter() {
  const { start } = useFileExecution()
  return <button onClick={() => start('scripts/long.sh')}>start execution</button>
}

function renderExecutionSidebar(
  options: Partial<ComponentProps<typeof AgentSidebar>> = {},
) {
  return render(
    <FileExecutionProvider project="demo">
      <ExecutionStarter />
      <AgentSidebarHarness options={options} initialEntries={['/projects/demo/dashboard']} />
    </FileExecutionProvider>,
  )
}

describe('AgentSidebar', () => {
  beforeEach(() => {
    mockMatchMedia()
    localStorage.clear()
    vi.clearAllMocks()
  })

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
    window.history.replaceState({}, '', '/')
  })

  it('switches between Herdr and Codex modes', async () => {
    const onModeChange = vi.fn()
    renderSidebar({ onModeChange })

    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    expect(onModeChange).toHaveBeenCalledWith('codex')
    expect(await screen.findByTestId('codex-chat-history')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start agent' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Herdr' }))
    expect(screen.queryByTestId('codex-chat-history')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start agent' })).toBeInTheDocument()
  })

  it('keeps a newly created conversation selected when the URL restores an older thread', async () => {
    const oldThread = {
      thread_id: 'old-thread',
      title: 'Previous conversation',
      preview: 'old',
      created_at: 1,
      updated_at: 1,
      status: 'idle',
      model: 'gpt-5-codex',
    }
    const newThread = {
      ...oldThread,
      thread_id: 'new-thread',
      title: 'New conversation',
      preview: '',
      created_at: 2,
      updated_at: 2,
    }
    const onCodexThreadIdChange = vi.fn()
    vi.mocked(api.listCodexThreads).mockResolvedValue({ threads: [oldThread], truncated: false })
    vi.mocked(api.createCodexThread).mockResolvedValue(newThread)
    vi.mocked(api.getCodexThreadHistory).mockImplementation(async (threadId) => ({
      thread: threadId === newThread.thread_id ? newThread : oldThread,
      turns: [],
      next_cursor: null,
    }))

    renderSidebar(
      { mode: 'codex', onCodexThreadIdChange },
      ['/projects/demo/dashboard?codex_thread=old-thread'],
    )

    expect(await screen.findByTestId('codex-session-old-thread')).toHaveAttribute('aria-current', 'true')
    fireEvent.click(screen.getByRole('button', { name: '新しいCodex会話' }))

    await waitFor(() => expect(api.createCodexThread).toHaveBeenCalledWith('demo'))
    await waitFor(() => expect(onCodexThreadIdChange).toHaveBeenLastCalledWith('new-thread'))
    await waitFor(() => expect(screen.getByTestId('route-search')).toHaveTextContent('codex_thread=new-thread'))
    expect(await screen.findByTestId('codex-session-new-thread')).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(onCodexThreadIdChange).toHaveBeenLastCalledWith('new-thread'))
    expect(api.getCodexThreadHistory).toHaveBeenCalledTimes(2)
  })

  it('requires an explicit action to replace an unavailable restored conversation', async () => {
    const oldThread = {
      thread_id: 'old-thread',
      title: 'Previous conversation',
      preview: 'old',
      created_at: 1,
      updated_at: 1,
      status: 'idle',
      model: 'gpt-5-codex',
    }
    const newThread = {
      ...oldThread,
      thread_id: 'new-thread',
      title: 'New conversation',
      preview: '',
      created_at: 2,
      updated_at: 2,
    }
    vi.mocked(api.listCodexThreads).mockResolvedValue({ threads: [oldThread], truncated: false })
    vi.mocked(api.createCodexThread).mockResolvedValue(newThread)
    vi.mocked(api.getCodexThreadHistory).mockImplementation(async (threadId) => {
      if (threadId === oldThread.thread_id) throw Object.assign(new Error('Codex conversation not found'), { status: 404 })
      if (threadId === newThread.thread_id) return { thread: newThread, turns: [], next_cursor: null }
      throw new Error(`Unexpected conversation ${threadId}`)
    })

    renderSidebar(
      { mode: 'codex', codexThreadId: oldThread.thread_id },
      ['/projects/demo/dashboard?codex_thread=old-thread'],
    )

    expect(await screen.findByRole('alert')).toHaveTextContent('このCodex会話を開けません')
    const createButton = await screen.findByRole('button', { name: '新しい会話を作成' })
    expect(api.createCodexThread).not.toHaveBeenCalled()
    fireEvent.click(createButton)

    await waitFor(() => expect(api.createCodexThread).toHaveBeenCalledWith('demo'))
    expect(await screen.findByText('New conversation')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('route-search')).toHaveTextContent('codex_thread=new-thread'))
    expect(api.createCodexThread).toHaveBeenCalledTimes(1)
  })

  it('shows only agents belonging to the current project', () => {
    renderSidebar()

    expect(screen.getByTestId('agent-sidebar-agent-w1:p1')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-sidebar-agent-w2:p1')).not.toBeInTheDocument()
  })

  it('shows the Japanese task title for a linked task agent', () => {
    renderSidebar({
      overview: {
        ...overview,
        agents: [{ ...overview.agents[0], task_title: '日本語のタスク' }],
      },
    })

    expect(screen.getByText('日本語のタスク')).toBeInTheDocument()
  })

  it('starts a general agent from the sidebar with a selected kind and tab', async () => {
    const onOpenAgentPane = vi.fn()
    const refresh = vi.fn().mockResolvedValue(undefined)
    const projectOverview: HerdrOverview = {
      ...overview,
      tabs: [
        { tab_id: 'w1:t1', workspace_id: 'w1', label: 'main', number: 1 },
        { tab_id: 'w1:t2', workspace_id: 'w1', label: 'review', number: 2 },
      ],
    }

    renderSidebar({ overview: projectOverview, onOpenAgentPane, refresh })

    fireEvent.click(screen.getByRole('button', { name: 'Start agent' }))
    const dialog = await screen.findByRole('dialog', { name: 'Start agent' })
    expect(within(dialog).getByLabelText('Agent tab')).toHaveValue('main')
    expect(dialog.querySelector('option[value="review"]')).toBeInTheDocument()

    await waitFor(() => expect(within(dialog).getByLabelText('Agent kind')).toHaveValue('codex'))
    fireEvent.change(within(dialog).getByLabelText('Agent kind'), { target: { value: 'claude' } })
    fireEvent.change(within(dialog).getByLabelText('Agent tab'), { target: { value: 'review' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start agent' }))

    await waitFor(() => {
      expect(api.startHerdrAgent).toHaveBeenCalledWith('claude', 'review')
      expect(onOpenAgentPane).toHaveBeenCalledWith('w1:p3')
      expect(refresh).toHaveBeenCalled()
    })
    expect(screen.queryByRole('dialog', { name: 'Start agent' })).not.toBeInTheDocument()
  })

  it('does not render an internal close button', () => {
    renderSidebar()

    expect(screen.queryByRole('button', { name: 'Close agent sidebar' })).not.toBeInTheDocument()
  })

  it('fills the open sidebar when no agent pane is expanded', () => {
    renderSidebar({ openAgentPaneId: null })

    expect(screen.getByTestId('agent-sidebar-content')).toHaveClass('w-full')
  })

  it('allows the sidebar to be resized up to 960 pixels', () => {
    localStorage.setItem('mybox_agent_sidebar_width', '960')
    renderSidebar()

    const resizeHandle = screen.getByRole('separator', { name: 'Resize agent sidebar' })
    expect(resizeHandle).toHaveAttribute('aria-valuemax', '960')
    expect(resizeHandle).toHaveAttribute('aria-valuenow', '960')
  })

  it('reports and resizes the width that is visible in a narrow desktop viewport', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 768 })
    localStorage.setItem('mybox_agent_sidebar_width', '960')
    renderSidebar()

    const resizeHandle = screen.getByRole('separator', { name: 'Resize agent sidebar' })
    expect(resizeHandle).toHaveAttribute('aria-valuenow', '720')

    fireEvent.keyDown(resizeHandle, { key: 'ArrowRight' })
    expect(resizeHandle).toHaveAttribute('aria-valuenow', '710')
  })

  it('does not render the Sheet close button on mobile', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    mockMatchMedia(true)
    renderSidebar()

    expect(await screen.findByTestId('agent-sidebar-sheet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Close$/ })).not.toBeInTheDocument()
  })

  it('renders the start agent dialog above the mobile sidebar sheet', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    mockMatchMedia(true)
    renderSidebar()

    fireEvent.click(screen.getByRole('button', { name: 'Start agent' }))

    const backdrop = await screen.findByTestId('agent-launch-dialog-backdrop')
    expect(backdrop).toHaveClass('z-[60]')
  })

  it('closes the start agent dialog from the mobile close button', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    mockMatchMedia(true)
    renderSidebar()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Start agent' }))
    const dialog = await screen.findByRole('dialog', { name: 'Start agent' })
    expect(screen.queryByTestId('agent-sidebar-sheet')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))

    expect(screen.queryByRole('dialog', { name: 'Start agent' })).not.toBeInTheDocument()
    expect(await screen.findByTestId('agent-sidebar-sheet')).toBeInTheDocument()
  })

  it('keeps agent statuses visible when the sidebar is closed', () => {
    const onOpenChange = vi.fn()
    const onOpenAgentChange = vi.fn()
    renderSidebar({ open: false, onOpenChange, onOpenAgentChange })

    expect(screen.getByTestId('agent-sidebar-collapsed')).toBeInTheDocument()
    expect(screen.getByTestId('agent-sidebar-status-w1:p1')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-sidebar-content')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('agent-sidebar-status-w1:p1'))
    expect(onOpenAgentChange).toHaveBeenCalledWith('w1:p1')
    expect(onOpenChange).toHaveBeenCalledWith(true)
  })

  it('shows script executions and reopens their modal from the open sidebar', () => {
    renderExecutionSidebar()

    fireEvent.click(screen.getByRole('button', { name: 'start execution' }))
    expect(screen.getByTestId('agent-sidebar-executions')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Open execution scripts\/long\.sh/ }))

    expect(screen.getByRole('dialog', { name: 'Execute scripts/long.sh' })).toHaveTextContent('Running…')
    fireEvent.click(screen.getByRole('button', { name: 'Close execution result' }))
    expect(screen.queryByRole('dialog', { name: 'Execute scripts/long.sh' })).not.toBeInTheDocument()
  })

  it('opens a script execution modal directly from the collapsed desktop strip', () => {
    renderExecutionSidebar({ open: false })

    fireEvent.click(screen.getByRole('button', { name: 'start execution' }))
    const executionStatus = screen.getByTestId(/agent-sidebar-execution-status-/)
    fireEvent.click(executionStatus)

    expect(screen.getByRole('dialog', { name: 'Execute scripts/long.sh' })).toBeInTheDocument()
  })

  it('does not offer task-agent startup controls', async () => {
    const taskOverview: HerdrOverview = {
      ...overview,
      agents: [],
    }

    renderSidebar(
      { overview: taskOverview },
      ['/projects/demo/dashboard/files/_tasks/20260919_foo/task.md'],
    )

    expect(screen.queryByTestId('task-agent-launcher')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Task agent kind')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start agent' })).toBeInTheDocument()
    expect(api.startHerdrFileAgent).not.toHaveBeenCalled()
  })

  it('keeps a pending pane selected until the refreshed overview contains it', () => {
    const onOpenAgentChange = vi.fn()
    renderSidebar({
      overview: { ...overview, agents: [] },
      openAgentPaneId: 'w1:p2',
      pendingOpenAgentPaneId: 'w1:p2',
      onOpenAgentChange,
    })

    expect(onOpenAgentChange).not.toHaveBeenCalled()
  })

  it('stops an agent, lets herdr close its empty tab, and clears the selection', async () => {
    const taskAgentOverview: HerdrOverview = {
      ...overview,
      agents: [{ ...overview.agents[0], name: 'f20260919_foo' }],
      tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', label: '20260919_foo', pane_count: 1 }],
      panes: [{ pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', agent_status: 'working' }],
    }
    const refresh = vi.fn().mockResolvedValue(undefined)
    const onOpenAgentChange = vi.fn()

    renderSidebar({ overview: taskAgentOverview, refresh, openAgentPaneId: 'w1:p1', onOpenAgentChange })

    fireEvent.click(await screen.findByRole('button', { name: 'Stop agent f20260919_foo' }))

    await waitFor(() => {
      expect(api.sendKeysHerdrAgent).toHaveBeenCalledWith('w1:p1', ['C-c', 'C-c'])
      expect(api.closeHerdrPane).toHaveBeenCalledWith('w1:p1')
      expect(api.closeHerdrTab).not.toHaveBeenCalled()
      expect(refresh).toHaveBeenCalled()
      expect(onOpenAgentChange).toHaveBeenCalledWith(null)
    })
  })

  it('keeps a tab open when stopping one of its multiple panes', async () => {
    const taskAgentOverview: HerdrOverview = {
      ...overview,
      agents: [{ ...overview.agents[0], name: 'f20260919_foo' }],
      tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', label: '20260919_foo', pane_count: 2 }],
      panes: [
        { pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', agent_status: 'working' },
        { pane_id: 'w1:p2', tab_id: 'w1:t1', workspace_id: 'w1', agent_status: 'unknown' },
      ],
    }

    renderSidebar({ overview: taskAgentOverview, refresh: vi.fn().mockResolvedValue(undefined) })
    fireEvent.click(await screen.findByRole('button', { name: 'Stop agent f20260919_foo' }))

    await waitFor(() => expect(api.closeHerdrPane).toHaveBeenCalledWith('w1:p1'))
    expect(api.closeHerdrTab).not.toHaveBeenCalled()
  })

  it('does not render a closed sidebar strip on mobile', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    mockMatchMedia(true)
    renderSidebar({ open: false })

    await waitFor(() => {
      expect(screen.queryByTestId('agent-sidebar-collapsed')).not.toBeInTheDocument()
    })
    expect(screen.queryByTestId('agent-sidebar-content')).not.toBeInTheDocument()
  })

  it('opens the selected agent and exposes the Herdr agent controls', async () => {
    const onOpenAgentChange = vi.fn()
    const first = renderSidebar({ onOpenAgentChange })

    fireEvent.click(screen.getByTestId('agent-sidebar-row-w1:p1'))
    expect(onOpenAgentChange).toHaveBeenCalledWith('w1:p1')

    first.unmount()
    renderSidebar({ openAgentPaneId: 'w1:p1' })
    expect(await screen.findByTestId('herdr-agent-output-w1:p1')).toBeInTheDocument()
    expect(screen.getByTestId('agent-detail-w1:p1')).toHaveClass('-mx-2', 'px-1')
    expect(screen.getByTestId('herdr-agent-output-w1:p1')).toHaveClass('px-1')
    expect(screen.getByRole('combobox', { name: 'Agent output display mode' })).toHaveValue('auto')
    expect(screen.getByTestId('herdr-prompt-actions')).toHaveClass('w-full', 'flex-col')
    expect(screen.getByTestId('herdr-prompt-input')).toHaveClass('w-full', 'min-w-0', 'min-h-6', 'py-0', 'leading-5')
    expect(screen.getByTestId('herdr-prompt-input')).toHaveStyle({ height: '24px' })
    expect(screen.getByRole('button', { name: 'Send' })).toHaveClass('min-w-0', 'flex-1')
    expect(screen.getByRole('button', { name: '/status' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '/status' }))
    await waitFor(() => expect(api.promptHerdrAgent).toHaveBeenCalledWith('w1:p1', '/status'))
  })

  it('keeps the mobile prompt readable and blurs it after sending', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    mockMatchMedia(true)
    const user = userEvent.setup()
    renderSidebar({ openAgentPaneId: 'w1:p1' })

    const promptInput = await screen.findByTestId('herdr-prompt-input')
    expect(promptInput).toHaveClass('text-base', 'md:text-sm')

    await user.click(promptInput)
    await user.type(promptInput, 'send this prompt')
    await user.click(screen.getByRole('button', { name: /^Send$/ }))

    await waitFor(() => expect(api.promptHerdrAgent).toHaveBeenCalledWith('w1:p1', 'send this prompt'))
    expect(promptInput).not.toHaveFocus()
    expect(promptInput).toHaveValue('')
  })

  it('restores the saved draft for the selected agent', async () => {
    renderSidebar({
      openAgentPaneId: 'w1:p1',
      drafts: { 'w1:p1': 'resume this prompt' },
    })

    expect(await screen.findByTestId('herdr-prompt-input')).toHaveValue('resume this prompt')
  })

  it('keeps the draft when sending fails', async () => {
    vi.mocked(api.promptHerdrAgent).mockRejectedValueOnce(new Error('send failed'))
    renderSidebar({ openAgentPaneId: 'w1:p1' })

    const promptInput = await screen.findByTestId('herdr-prompt-input')
    fireEvent.change(promptInput, { target: { value: 'keep this prompt' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(screen.getByTestId('agent-detail-w1:p1')).toHaveTextContent('send failed'))
    expect(promptInput).toHaveValue('keep this prompt')
  })

  it('keeps focus diagnostics out of the agent list', async () => {
    const focusedOverview: HerdrOverview = {
      ...overview,
      agents: overview.agents.map((agent) => agent.pane_id === 'w1:p1' ? { ...agent, focused: true } : agent),
    }
    renderSidebar({ overview: focusedOverview, openAgentPaneId: 'w1:p1' })

    expect(await screen.findByTestId('herdr-agent-output-w1:p1')).toBeInTheDocument()
    expect(screen.queryByText('· focused')).not.toBeInTheDocument()
    expect(screen.queryByText('· mybox focused')).not.toBeInTheDocument()
  })

  it('keeps one rename action for the selected agent', async () => {
    renderSidebar({ openAgentPaneId: 'w1:p1' })

    expect(await screen.findByTestId('herdr-agent-output-w1:p1')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Rename agent demo-agent' })).toHaveLength(1)
  })

  it('uses the header refresh to reload both agents and the selected output', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    renderSidebar({ openAgentPaneId: 'w1:p1', refresh })

    expect(await screen.findByTestId('herdr-agent-output-w1:p1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reload output' })).not.toBeInTheDocument()
    vi.mocked(api.readHerdrAgent).mockClear()
    refresh.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Refresh agents' }))

    await waitFor(() => expect(refresh).toHaveBeenCalled())
    await waitFor(() => expect(api.readHerdrAgent).toHaveBeenCalledWith('w1:p1', 200))
  })

  it('auto-grows the prompt input on mobile as its content needs more lines', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    mockMatchMedia(true)
    renderSidebar({ openAgentPaneId: 'w1:p1' })

    const promptInput = await screen.findByTestId('herdr-prompt-input')
    expect(promptInput).toHaveStyle({ height: '48px' })

    Object.defineProperty(promptInput, 'scrollHeight', { configurable: true, value: 96 })
    fireEvent.change(promptInput, { target: { value: 'a prompt that wraps on a phone' } })
    await waitFor(() => expect(promptInput).toHaveStyle({ height: '96px' }))

    Object.defineProperty(promptInput, 'scrollHeight', { configurable: true, value: 48 })
    fireEvent.change(promptInput, { target: { value: '' } })
    await waitFor(() => expect(promptInput).toHaveStyle({ height: '48px' }))
  })

  it('reveals scheduling controls from the send action menu', async () => {
    const user = userEvent.setup()
    renderSidebar({ openAgentPaneId: 'w1:p1' })

    expect(await screen.findByTestId('herdr-prompt-input')).toBeInTheDocument()
    expect(screen.queryByLabelText('Schedule send time')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Schedule send$/ })).not.toBeInTheDocument()

    fireEvent.change(screen.getByTestId('herdr-prompt-input'), { target: { value: 'send this later' } })
    await user.click(screen.getByRole('button', { name: 'More send actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Schedule send' }))

    expect(screen.getByLabelText('Schedule send time')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Schedule send$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel scheduling' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel scheduling' }))
    expect(screen.queryByLabelText('Schedule send time')).not.toBeInTheDocument()
  })

  it('condenses mobile agent controls into Enter and a command palette', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    mockMatchMedia(true)
    renderSidebar({ openAgentPaneId: 'w1:p1' })

    expect(await screen.findByRole('button', { name: 'Press Enter on demo-agent' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Press ↑ on demo-agent' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Press ↓ on demo-agent' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Press Esc on demo-agent' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '/status' })).not.toBeInTheDocument()

    const commandPaletteToggle = screen.getByRole('button', { name: 'Keys & commands' })
    expect(commandPaletteToggle).not.toHaveTextContent('Keys & commands')
    expect(commandPaletteToggle).toHaveAttribute('data-size', 'icon-sm')
    fireEvent.click(commandPaletteToggle)
    const palette = await screen.findByTestId('agent-command-palette')
    expect(palette).toBeInTheDocument()
    expect(screen.queryByRole('searchbox', { name: 'Filter keys and commands' })).not.toBeInTheDocument()
    const paletteKeys = screen.getByTestId('agent-command-palette-keys')
    expect(paletteKeys).toHaveClass('grid-cols-3', 'gap-1')
    const escapeButton = screen.getByRole('button', { name: 'Press Esc on demo-agent' })
    expect(escapeButton).toBeInTheDocument()
    expect(escapeButton).toHaveAttribute('data-size', 'xs')
    expect(escapeButton).toHaveClass('min-h-8', 'justify-center', 'px-2')
    expect(within(palette).queryByRole('button', { name: 'Press ↑ on demo-agent' })).not.toBeInTheDocument()
    expect(within(palette).queryByRole('button', { name: 'Press ↓ on demo-agent' })).not.toBeInTheDocument()
    const paletteCommands = screen.getByTestId('agent-command-palette-commands')
    expect(paletteCommands).toHaveClass('grid-cols-2', 'gap-1')
    const statusButton = screen.getByRole('button', { name: '/status' })
    expect(statusButton).toBeInTheDocument()
    expect(statusButton).toHaveAttribute('data-size', 'xs')
    expect(statusButton).toHaveClass('min-h-8', 'min-w-0', 'justify-start', 'px-2', 'truncate')

    fireEvent.click(screen.getByRole('button', { name: 'Press Esc on demo-agent' }))
    await waitFor(() => expect(api.sendKeysHerdrAgent).toHaveBeenCalledWith('w1:p1', ['esc']))
    await waitFor(() => expect(screen.queryByTestId('agent-command-palette')).not.toBeInTheDocument())
  })

  it('switches the selected agent output to Herdr formatting', async () => {
    const onDisplayModeChange = vi.fn()
    const first = renderSidebar({ openAgentPaneId: 'w1:p1', onDisplayModeChange })

    const select = await screen.findByRole('combobox', { name: 'Agent output display mode' })
    fireEvent.change(select, { target: { value: 'herdr' } })

    expect(onDisplayModeChange).toHaveBeenCalledWith('herdr')

    first.unmount()
    const herdrView = renderSidebar({ openAgentPaneId: 'w1:p1', displayMode: 'herdr' })
    expect(await screen.findByRole('combobox', { name: 'Agent output display mode' })).toHaveValue('herdr')
    expect(herdrView.container.querySelector('select')).toHaveValue('herdr')
    expect(screen.getByTestId('herdr-agent-output-w1:p1')).toHaveClass('max-w-full', 'overflow-x-hidden')
    expect(herdrView.container.querySelector('pre')).toHaveClass('whitespace-pre')
  })

  it('uses the agent URL deep link to open the sidebar selection', async () => {
    const onOpenChange = vi.fn()
    const onOpenAgentChange = vi.fn()
    render(
      <MemoryRouter initialEntries={['/projects/demo/herdr?agent=w1%3Ap1']}>
        <DialogsProvider>
          <AgentSidebar
            project="demo"
            overview={overview}
            error={null}
            loading={false}
            open={false}
            onOpenChange={onOpenChange}
            displayMode="auto"
            onDisplayModeChange={vi.fn()}
            mode="herdr"
            onModeChange={vi.fn()}
            openAgentPaneId={null}
            drafts={{}}
            onDraftChange={vi.fn()}
            onOpenAgentChange={onOpenAgentChange}
            refresh={() => Promise.resolve()}
          />
        </DialogsProvider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(onOpenAgentChange).toHaveBeenCalledWith('w1:p1')
      expect(onOpenChange).toHaveBeenCalledWith(true)
    })
  })
})
