import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { KanbanBoard } from './KanbanBoard'
import { DialogsProvider } from '../components/AppDialogs'
import { api, ApiError, FileContent, HerdrOverview, Task } from '../api/client'

vi.mock('../api/client', () => ({
  ApiError: class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status } },
  api: {
    listProjects: vi.fn(),
    listTasks: vi.fn(),
    getHerdrOverview: vi.fn(),
    startTaskAgent: vi.fn(),
    getFileContent: vi.fn(),
    listCodexThreads: vi.fn(),
    getCodexThreadHistory: vi.fn(),
    createCodexThread: vi.fn(),
    createFile: vi.fn(),
    saveFileContent: vi.fn(),
    updateTask: vi.fn(),
    listFiles: vi.fn(),
    archiveTask: vi.fn(),
    deleteTask: vi.fn(),
  },
}))

function renderBoard(herdrOverview?: HerdrOverview | null, path = '/projects/test', onOpenCodexSession?: (project: string, threadId: string) => void) {
  window.history.replaceState({}, '', path)
  function CurrentPath() {
    return <span data-testid="current-path">{useLocation().pathname}</span>
  }
  return render(
    <MemoryRouter>
      <DialogsProvider>
        <KanbanBoard herdrOverview={herdrOverview} onOpenCodexSession={onOpenCodexSession} />
        <CurrentPath />
      </DialogsProvider>
    </MemoryRouter>,
  )
}

const tasks: Task[] = [
  { id: 't1', title: 'Todo item', status: 'todo' },
  { id: 't2', title: 'Doing item', status: 'doing' },
  { id: 't3', title: 'Done item', status: 'done' },
  { id: 't4', title: 'Archived item', status: 'done', archived: true },
]

describe('KanbanBoard', () => {
  beforeEach(() => {
    vi.mocked(api.listProjects).mockResolvedValue([{ name: 'test', path: '/workspace/test' }])
    vi.mocked(api.listTasks).mockResolvedValue(tasks)
    vi.mocked(api.getHerdrOverview).mockResolvedValue({
      available: false,
      workspaces: [],
      agents: [],
      tabs: [],
      panes: [],
    })
    vi.mocked(api.getFileContent).mockRejectedValue(new ApiError(404, 'not found'))
    vi.mocked(api.listCodexThreads).mockResolvedValue({ threads: [], truncated: false })
  })

  afterEach(() => {
    vi.useRealTimers()
    localStorage.removeItem('mybox.board.displayMode')
    localStorage.removeItem('mybox.codex.working-directory.v1:test:thread-1')
  })

  it('switches between task titles and directory names and persists the choice', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 'folder-name', title: 'Frontmatter title', status: 'todo', body: '# Markdown heading\n\nTask body' }])
    renderBoard()
    expect(await screen.findByText('Markdown heading')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Directory name' }))
    expect(await screen.findByText('folder-name')).toBeInTheDocument()
    expect(localStorage.getItem('mybox.board.displayMode')).toBe('directory')
  })

  it('shows which task card display name is selected', async () => {
    renderBoard()
    await screen.findByText('Todo item')
    expect(screen.getByRole('button', { name: 'Markdown heading' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Directory name' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('falls back to the task title when task.md has no first-level heading', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 'folder-name', title: 'Fallback title', status: 'todo', body: '## A second-level heading' }])
    renderBoard()
    expect(await screen.findByText('Fallback title')).toBeInTheDocument()
  })

  it('shows a Jira link that opens in another tab', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 'folder-name', title: 'Readable title', status: 'todo', jira_url: 'https://jira.example/browse/ABC-1' }])
    renderBoard()
    const link = await screen.findByRole('link', { name: 'Open Jira issue' })
    expect(link).toHaveAttribute('href', 'https://jira.example/browse/ABC-1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('shows a Slack link that opens in another tab', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 'folder-name', title: 'Readable title', status: 'todo', slack_url: 'https://slack.example/archives/C1/p1' }])
    renderBoard()
    const link = await screen.findByRole('link', { name: 'Open Slack thread' })
    expect(link).toHaveAttribute('href', 'https://slack.example/archives/C1/p1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('does not render external link buttons for unsafe URL schemes', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{
      id: 'unsafe-links',
      title: 'Unsafe links',
      status: 'todo',
      jira_url: 'javascript:alert(1)',
      slack_url: 'data:text/html,<script>alert(1)</script>',
    }])
    renderBoard()
    await screen.findByText('Unsafe links')
    expect(screen.queryByRole('link', { name: 'Open Jira issue' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Open Slack thread' })).not.toBeInTheDocument()
  })

  it('starts a task chat from the card', async () => {
    vi.mocked(api.getFileContent).mockResolvedValue({ path: '_tasks/t1/metadata.json', content: '{"agent_kind":"codex","session_id":"thread-1"}' })
    const onOpenCodexSession = vi.fn()
    renderBoard(undefined, '/projects/test/board', onOpenCodexSession)
    await screen.findByText('Todo item')
    fireEvent.click(screen.getAllByRole('button', { name: /Chat/ })[0])
    await waitFor(() => expect(onOpenCodexSession).toHaveBeenCalledWith('test', 'thread-1'))
  })

  it('shows the status of a task-linked Codex chat on its card', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/t1/metadata.json',
      content: '{"agent_kind":"codex","session_id":"thread-1"}',
    })
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'inProgress', model: 'test' }],
      truncated: false,
    })

    renderBoard()

    expect(await screen.findByRole('img', { name: 'セッション状態: 作業中' })).toBeInTheDocument()
    expect(api.listCodexThreads).toHaveBeenCalledWith('test')
  })

  it('does not show a chat status when the task has no linked Codex chat', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])

    renderBoard()

    await screen.findByText('Todo item')
    expect(screen.queryByRole('img', { name: /^セッション状態:/ })).not.toBeInTheDocument()
    expect(api.listCodexThreads).not.toHaveBeenCalled()
  })

  it('shows linked chat statuses for the matching project on the cross-project board', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([
      { id: 't1', title: 'Project one task', status: 'todo', project: 'project-one' },
      { id: 't2', title: 'Project two task', status: 'todo', project: 'project-two' },
    ])
    vi.mocked(api.getFileContent).mockImplementation(async (path, project) => ({
      path,
      content: JSON.stringify({ agent_kind: 'codex', session_id: project === 'project-one' ? 'thread-one' : 'thread-two' }),
    }))
    vi.mocked(api.listCodexThreads).mockImplementation(async (project) => ({
      threads: [{
        thread_id: project === 'project-one' ? 'thread-one' : 'thread-two',
        title: 'Task chat', preview: '', created_at: 1, updated_at: 1,
        status: project === 'project-one' ? 'inProgress' : 'waitingOnUserInput', model: 'test',
      }],
      truncated: false,
    }))

    renderBoard(null, '/')

    expect(await screen.findByRole('img', { name: 'セッション状態: 作業中' })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'セッション状態: 入力待ち' })).toBeInTheDocument()
    expect(api.listCodexThreads).toHaveBeenCalledWith('project-one')
    expect(api.listCodexThreads).toHaveBeenCalledWith('project-two')
  })

  it('refreshes linked chat statuses while the board is open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/t1/metadata.json',
      content: '{"agent_kind":"codex","session_id":"thread-1"}',
    })
    vi.mocked(api.listCodexThreads)
      .mockResolvedValueOnce({
        threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'inProgress', model: 'test' }],
        truncated: false,
      })
      .mockResolvedValue({
        threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test' }],
        truncated: false,
      })

    renderBoard()

    expect(await screen.findByRole('img', { name: 'セッション状態: 作業中' })).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(await screen.findByRole('img', { name: 'セッション状態: 待機中' })).toBeInTheDocument()
  })

  it('retries task metadata after a transient read failure', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent)
      .mockRejectedValueOnce(new Error('temporary file read failure'))
      .mockResolvedValue({
        path: '_tasks/t1/metadata.json',
        content: '{"agent_kind":"codex","session_id":"thread-1"}',
      })
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'inProgress', model: 'test' }],
      truncated: false,
    })

    renderBoard()

    await screen.findByText('Todo item')
    expect(api.getFileContent).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(await screen.findByRole('img', { name: 'セッション状態: 作業中' })).toBeInTheDocument()
    expect(api.getFileContent).toHaveBeenCalledTimes(2)
  })

  it('looks up a linked chat directly when the project thread list is truncated', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/t1/metadata.json',
      content: '{"agent_kind":"codex","session_id":"older-thread"}',
    })
    vi.mocked(api.listCodexThreads).mockResolvedValue({ threads: [], truncated: true })
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: { thread_id: 'older-thread', title: 'Older task chat', preview: '', created_at: 1, updated_at: 1, status: 'completed', model: 'test' },
      turns: [],
    })

    renderBoard()

    expect(await screen.findByRole('img', { name: 'セッション状態: 完了' })).toBeInTheDocument()
    expect(api.getCodexThreadHistory).toHaveBeenCalledWith('older-thread', { limit: 1 }, 'test')
  })

  it('creates and links a Codex conversation when task metadata has no session', async () => {
    vi.mocked(api.getFileContent).mockReset()
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent).mockRejectedValue(new ApiError(404, 'not found'))
    vi.mocked(api.createCodexThread).mockReset()
    vi.mocked(api.createCodexThread).mockResolvedValue({ thread_id: 'new-thread', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test' })
    const onOpenCodexSession = vi.fn()
    renderBoard(undefined, '/projects/test/board', onOpenCodexSession)
    await screen.findByText('Todo item')
    fireEvent.click(screen.getAllByRole('button', { name: /Chat/ })[0])
    await waitFor(() => expect(onOpenCodexSession).toHaveBeenCalledWith('test', 'new-thread'))
    expect(api.createCodexThread).toHaveBeenCalledWith('test')
    expect(api.saveFileContent).toHaveBeenCalledWith('_tasks/t1/metadata.json', expect.stringContaining('new-thread'), 'test')
  })

  it('opens a newly created conversation even when task metadata cannot be saved', async () => {
    vi.mocked(api.getFileContent).mockReset()
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent).mockRejectedValue(new ApiError(404, 'not found'))
    vi.mocked(api.createCodexThread).mockReset()
    vi.mocked(api.createCodexThread).mockResolvedValue({ thread_id: 'new-thread', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test' })
    vi.mocked(api.saveFileContent).mockRejectedValue(new Error('disk unavailable'))
    const onOpenCodexSession = vi.fn()
    renderBoard(undefined, '/projects/test/board', onOpenCodexSession)
    await screen.findByText('Todo item')
    fireEvent.click(screen.getAllByRole('button', { name: /Chat/ })[0])
    await waitFor(() => expect(onOpenCodexSession).toHaveBeenCalledWith('test', 'new-thread'))
    expect(await screen.findByText('disk unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: /Chat/ })[0])
    await waitFor(() => expect(onOpenCodexSession).toHaveBeenCalledTimes(2))
    expect(api.createCodexThread).toHaveBeenCalledTimes(1)
  })

  it('shares one in-flight conversation creation across rapid Chat clicks', async () => {
    vi.mocked(api.getFileContent).mockReset()
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    let finishMetadataLookup!: (value: FileContent) => void
    vi.mocked(api.getFileContent).mockReturnValue(new Promise((resolve) => { finishMetadataLookup = resolve }))
    vi.mocked(api.createCodexThread).mockReset()
    vi.mocked(api.createCodexThread).mockResolvedValue({ thread_id: 'shared-thread', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test' })
    const onOpenCodexSession = vi.fn()
    renderBoard(undefined, '/projects/test/board', onOpenCodexSession)
    await screen.findByText('Todo item')
    const chatButton = screen.getAllByRole('button', { name: /Chat/ })[0]
    fireEvent.click(chatButton)
    fireEvent.click(chatButton)
    await waitFor(() => expect(api.getFileContent).toHaveBeenCalledTimes(1))
    finishMetadataLookup({ path: '_tasks/t1/metadata.json', content: '{}' })
    await waitFor(() => expect(onOpenCodexSession).toHaveBeenCalledTimes(2))
    expect(api.createCodexThread).toHaveBeenCalledTimes(1)
    expect(onOpenCodexSession).toHaveBeenNthCalledWith(1, 'test', 'shared-thread')
    expect(onOpenCodexSession).toHaveBeenNthCalledWith(2, 'test', 'shared-thread')
  })

  it('opens task.md in a modal using the Markdown viewer', async () => {
    vi.mocked(api.getFileContent).mockResolvedValue({ path: '_tasks/t1/task.md', content: '---\ntitle: Todo item\n---\n\n# Task details\n\n**Rendered markdown**' })
    renderBoard()
    await screen.findByText('Todo item')
    fireEvent.click(screen.getAllByRole('button', { name: /task\.md/ })[0])
    expect(await screen.findByRole('dialog')).toHaveTextContent('Task details')
    expect(screen.getByRole('heading', { name: 'Task details' })).toBeInTheDocument()
    expect(screen.getByText('Rendered markdown')).toBeInTheDocument()
  })

  it('renders four board columns and preserves each waiting status section', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([
      ...tasks,
      { id: 'requester', title: 'Requester task', status: 'awaiting_requester' },
      { id: 'dependency', title: 'Dependency task', status: 'awaiting_dependency' },
      { id: 'review', title: 'Review task', status: 'awaiting_review' },
    ])

    renderBoard()
    expect(await screen.findByText('Todo item')).toBeInTheDocument()
    for (const column of ['todo', 'doing', 'waiting', 'done']) {
      expect(screen.getByTestId(`column-${column}`)).toBeInTheDocument()
    }
    expect(screen.getByText('To do')).toBeInTheDocument()
    expect(screen.getByText('In progress')).toBeInTheDocument()
    expect(screen.getByText('Waiting')).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()

    for (const status of ['awaiting_requester', 'awaiting_dependency', 'awaiting_review']) {
      expect(screen.getByTestId(`column-${status}`)).toBeInTheDocument()
    }
    expect(within(screen.getByTestId('column-awaiting_requester')).getByText('Requester task')).toBeInTheDocument()
    expect(within(screen.getByTestId('column-awaiting_dependency')).getByText('Dependency task')).toBeInTheDocument()
    expect(within(screen.getByTestId('column-awaiting_review')).getByText('Review task')).toBeInTheDocument()
  })

  it('places each task in its status column and hides archived', async () => {
    renderBoard()
    await screen.findByText('Todo item')
    const todoCol = screen.getByTestId('column-todo')
    expect(within(todoCol).getByText('Todo item')).toBeInTheDocument()
    expect(within(todoCol).queryByText('Doing item')).not.toBeInTheDocument()

    const doingCol = screen.getByTestId('column-doing')
    expect(within(doingCol).getByText('Doing item')).toBeInTheDocument()

    const doneCol = screen.getByTestId('column-done')
    expect(within(doneCol).getByText('Done item')).toBeInTheDocument()
    expect(within(doneCol).queryByText('Archived item')).not.toBeInTheDocument()
  })

  it('shows task checklist progress on each task card', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([
      {
        id: 'progress',
        title: 'Progress item',
        status: 'todo',
        body: '- [ ] first\n- [x] second\n- [X] third',
      },
    ])

    renderBoard()
    const card = (await screen.findByText('Progress item')).closest('.board-card') as HTMLElement

    expect(within(card).getByTestId('task-progress')).toHaveTextContent('2/3')
  })

  it('shows the linked agent status on a task card', async () => {
    const linkedTask: Task = {
      id: '20260929_linked-agent',
      title: 'Linked agent task',
      status: 'doing',
    }
    vi.mocked(api.listTasks).mockResolvedValue([linkedTask])

    renderBoard({
      available: true,
      workspaces: [],
      tabs: [],
      panes: [],
      agents: [
        {
          name: 'f20260929_linked-agent',
          status: 'working',
          workspace_id: 'w1',
          pane_id: 'w1:p1',
          cwd: '/workspace/project/task-dir',
        },
      ],
    })

    const card = (await screen.findByText('Linked agent task')).closest('.board-card') as HTMLElement
    expect(within(card).getByTestId('task-agent-status')).toHaveTextContent('working')
    expect(within(card).getByTestId('task-working-directory')).toHaveTextContent('task-dir')
    expect(within(card).getByTestId('task-working-directory')).toHaveAttribute('title', '/workspace/project/task-dir')
  })

  it('shows the linked Codex chat working directory instead of the agent directory', async () => {
    vi.mocked(api.listTasks).mockResolvedValue([{ id: '20260929_linked-agent', title: 'Linked agent task', status: 'doing', project: 'test' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/20260929_linked-agent/metadata.json',
      content: '{"agent_kind":"codex","session_id":"thread-1"}',
    })
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test', cwd: '/home/owner/workspaces/myaitoolbox' }],
      truncated: false,
    })

    renderBoard({
      available: true,
      workspaces: [],
      tabs: [],
      panes: [],
      agents: [{
        name: 'f20260929_linked-agent',
        status: 'working',
        workspace_id: 'w1',
        pane_id: 'w1:p1',
        cwd: '/home/owner/workspaces',
      }],
    }, '/projects/test/board')

    const card = (await screen.findByText('Linked agent task')).closest('.board-card') as HTMLElement
    await waitFor(() => expect(within(card).getByTestId('task-working-directory')).toHaveAttribute('title', '/home/owner/workspaces/myaitoolbox'))
    expect(within(card).getByTestId('task-working-directory')).toHaveTextContent('Chat: /home/owner/workspaces/myaitoolbox')
  })

  it('opens the linked chat in the longest matching project from its working directory', async () => {
    vi.mocked(api.listProjects).mockResolvedValue([
      { name: 'workspaces', path: '/home/owner/workspaces' },
      { name: 'myaitoolbox', path: '/home/owner/workspaces/myaitoolbox' },
      { name: 'myaitoolbox-old', path: '/home/owner/workspaces/myaitoolbox-old' },
    ])
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Parent project task', status: 'todo', project: 'workspaces' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/t1/metadata.json',
      content: '{"agent_kind":"codex","session_id":"thread-1"}',
    })
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test', cwd: '/home/owner/workspaces/myaitoolbox/.' }],
      truncated: false,
    })
    const onOpenCodexSession = vi.fn()
    renderBoard(undefined, '/projects/workspaces/board', onOpenCodexSession)

    fireEvent.click(await screen.findByRole('button', { name: 'Open chat in project myaitoolbox from working directory /home/owner/workspaces/myaitoolbox/.' }))

    expect(onOpenCodexSession).toHaveBeenCalledWith('myaitoolbox', 'thread-1')
  })

  it('keeps the chat working directory non-clickable when no registered project contains it', async () => {
    vi.mocked(api.listProjects).mockResolvedValue([{ name: 'unrelated', path: '/workspace/unrelated' }])
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Unmatched task', status: 'todo', project: 'workspaces' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/t1/metadata.json',
      content: '{"agent_kind":"codex","session_id":"thread-1"}',
    })
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test', cwd: '/home/owner/workspaces/myaitoolbox' }],
      truncated: false,
    })
    const onOpenCodexSession = vi.fn()
    renderBoard(undefined, '/projects/workspaces/board', onOpenCodexSession)

    const workingDirectory = await screen.findByTestId('task-working-directory')

    expect(workingDirectory.tagName).toBe('DIV')
    expect(onOpenCodexSession).not.toHaveBeenCalled()
  })

  it('shows a Codex chat working directory override saved by the chat view', async () => {
    localStorage.setItem('mybox.codex.working-directory.v1:test:thread-1', '/workspace/project/chat-override')
    vi.mocked(api.listTasks).mockResolvedValue([{ id: 't1', title: 'Todo item', status: 'todo', project: 'test' }])
    vi.mocked(api.getFileContent).mockResolvedValue({
      path: '_tasks/t1/metadata.json',
      content: '{"agent_kind":"codex","session_id":"thread-1"}',
    })
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [{ thread_id: 'thread-1', title: 'Task chat', preview: '', created_at: 1, updated_at: 1, status: 'idle', model: 'test', cwd: '/workspace/project/thread-cwd' }],
      truncated: false,
    })

    renderBoard(undefined, '/projects/test/board')

    const card = (await screen.findByText('Todo item')).closest('.board-card') as HTMLElement
    await waitFor(() => expect(within(card).getByTestId('task-working-directory')).toHaveAttribute('title', '/workspace/project/chat-override'))
    expect(within(card).getByTestId('task-working-directory')).toHaveTextContent('Chat: /workspace/project/chat-override')
  })

  it('does not show an agent status when no agent is linked to the task', async () => {
    const taskWithoutAgent: Task = {
      id: '20260929_unlinked-agent',
      title: 'Unlinked agent task',
      status: 'todo',
    }
    vi.mocked(api.listTasks).mockResolvedValue([taskWithoutAgent])

    renderBoard({
      available: true,
      workspaces: [],
      tabs: [],
      panes: [],
      agents: [
        {
          name: 'f20260929_different-task',
          status: 'working',
          workspace_id: 'w1',
          pane_id: 'w1:p1',
        },
      ],
    })

    const card = (await screen.findByText('Unlinked agent task')).closest('.board-card') as HTMLElement
    expect(within(card).queryByTestId('task-agent-status')).not.toBeInTheDocument()
  })

  it('shows linked agent status on the cross-project board', async () => {
    const linkedTask: Task = {
      id: '20260929_cross-project-agent',
      title: 'Cross-project agent task',
      status: 'doing',
      project: 'other-project',
    }
    vi.mocked(api.listTasks).mockResolvedValue([linkedTask])
    vi.mocked(api.getHerdrOverview).mockResolvedValue({
      available: true,
      workspaces: [],
      tabs: [],
      panes: [],
      agents: [
        {
          name: 'f20260929_cross-project-agent',
          status: 'blocked',
          workspace_id: 'w2',
          pane_id: 'w2:p1',
        },
      ],
    })

    renderBoard(null, '/')

    const card = (await screen.findByText('Cross-project agent task')).closest('.board-card') as HTMLElement
    await waitFor(() => expect(within(card).getByTestId('task-agent-status')).toHaveTextContent('blocked'))
    expect(api.getHerdrOverview).toHaveBeenCalledWith('other-project')
  })

  it('dims a task only until its pending date, while keeping expired metadata visible', async () => {
    vi.setSystemTime(new Date(2026, 8, 27, 12))
    vi.mocked(api.listTasks).mockResolvedValue([
      { id: 'future', title: 'Future pending item', status: 'todo', pending_until: '20260928' },
      { id: 'today', title: 'Today pending item', status: 'todo', pending_until: '20260927' },
      { id: 'expired', title: 'Expired pending item', status: 'todo', pending_until: '20260926' },
      {
        id: 'reason-only',
        title: 'Reason-only pending item',
        status: 'todo',
        pending_reason: 'Waiting for review',
      },
    ])

    renderBoard()
    await screen.findByText('Future pending item')

    expect(screen.getByText('Future pending item').closest('.board-card')).toHaveClass('pending')
    expect(screen.getByText('Today pending item').closest('.board-card')).toHaveClass('pending')
    expect(screen.getByText('Expired pending item').closest('.board-card')).not.toHaveClass('pending')
    expect(screen.getByText('Reason-only pending item').closest('.board-card')).toHaveClass('pending')
    expect(screen.getByText('20260926')).toBeInTheDocument()
  })

  it('archives a task after a simple confirmation when tmp has no files', async () => {
    window.history.replaceState({}, '', '/projects/test')
    vi.mocked(api.listFiles).mockResolvedValue([])
    const archive = vi.mocked(api.archiveTask).mockResolvedValue(undefined)
    renderBoard()
    await screen.findByText('Todo item')

    const card = screen.getByText('Todo item').closest('.board-card') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Actions for task t1' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Archive' }))

    const dialog = await screen.findByTestId('app-dialog')
    expect(within(dialog).queryByText(/tmp ディレクトリ/)).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByTestId('app-dialog-ok'))

    await waitFor(() => expect(archive).toHaveBeenCalledWith('t1'))
  })

  it('warns about tmp deletion before archiving when a task has a tmp dir', async () => {
    window.history.replaceState({}, '', '/projects/test')
    vi.mocked(api.listFiles).mockResolvedValue([
      { path: '_tasks/t1/tmp/agent.log', name: 'agent.log', kind: 'file' },
      { path: '_tasks/t1/tmp/out', name: 'out', kind: 'file' },
    ])
    const archive = vi.mocked(api.archiveTask).mockResolvedValue(undefined)
    renderBoard()
    await screen.findByText('Todo item')

    const card = screen.getByText('Todo item').closest('.board-card') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Actions for task t1' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Archive' }))

    const dialog = await screen.findByTestId('app-dialog')
    expect(within(dialog).getByText(/tmp ディレクトリ（2件: agent\.log, out）/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByTestId('app-dialog-ok'))

    await waitFor(() => expect(archive).toHaveBeenCalledWith('t1'))
  })

  it('does not archive when tmp deletion is declined', async () => {
    window.history.replaceState({}, '', '/projects/test')
    vi.mocked(api.listFiles).mockResolvedValue([
      { path: '_tasks/t1/tmp/agent.log', name: 'agent.log', kind: 'file' },
    ])
    const archive = vi.mocked(api.archiveTask).mockResolvedValue(undefined)
    renderBoard()
    await screen.findByText('Todo item')

    const card = screen.getByText('Todo item').closest('.board-card') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Actions for task t1' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Archive' }))

    const dialog = await screen.findByTestId('app-dialog')
    fireEvent.click(within(dialog).getByTestId('app-dialog-cancel'))

    expect(archive).not.toHaveBeenCalled()
  })

  it('deletes a task after confirmation', async () => {
    window.history.replaceState({}, '', '/projects/test')
    const del = vi.mocked(api.deleteTask).mockResolvedValue(undefined)
    renderBoard()
    await screen.findByText('Todo item')

    const card = screen.getByText('Todo item').closest('.board-card') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Actions for task t1' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByTestId('app-dialog')
    fireEvent.click(within(dialog).getByTestId('app-dialog-ok'))

    await waitFor(() => expect(del).toHaveBeenCalledWith('t1'))
  })
})
