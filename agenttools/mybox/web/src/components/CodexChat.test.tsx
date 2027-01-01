import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../api/client'
import { DialogsProvider } from './AppDialogs'
import { CodexChat } from './CodexChat'

vi.mock('../api/client', () => ({
  api: {
    createProject: vi.fn(),
    listProjects: vi.fn(),
    getGitWorktrees: vi.fn(),
    listCodexThreads: vi.fn(),
    deleteAllCodexThreads: vi.fn(),
    createCodexThread: vi.fn(),
    forkCodexThread: vi.fn(),
    getCodexThreadHistory: vi.fn(),
    deleteCodexThread: vi.fn(),
    getCodexDiagnostics: vi.fn(),
    listFiles: vi.fn(),
  },
}))

const threads = [{
  thread_id: 'thread-1',
  title: 'Refactor sidebar',
  preview: 'Improve the agent panel',
  created_at: 1_800_000_000,
  updated_at: 1_800_000_100,
  status: 'idle',
  model: 'gpt-5-codex',
  cwd: '/workspace/demo/task-dir',
}]

function renderCodexChat(
  onThreadSelected?: (threadId: string | null) => void,
  onSessionStatusChange?: (status: string | null) => void,
  onFilePathClick?: (path: string, line?: number, project?: string) => void,
) {
  return render(<DialogsProvider><CodexChat project="demo" onThreadSelected={onThreadSelected} onSessionStatusChange={onSessionStatusChange} onFilePathClick={onFilePathClick} /></DialogsProvider>)
}

async function selectThread(threadId = 'thread-1') {
  const title = await screen.findByText(threadId === 'thread-1' ? 'Refactor sidebar' : 'New conversation')
  const button = title.closest('button')
  if (!button) throw new Error(`Conversation ${threadId} has no selectable button`)
  fireEvent.click(button)
}

async function openCommandPalette() {
  fireEvent.click(screen.getByRole('button', { name: 'Codexコマンド' }))
  return screen.findByTestId('codex-command-palette')
}

class MockWebSocket {
  static OPEN = 1
  static latest: MockWebSocket | undefined
  url: string
  readyState = 0
  onopen: (() => void) | null = null
  onclose: ((event?: CloseEvent) => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  sent: string[] = []

  constructor(url: string) {
    this.url = url
    MockWebSocket.latest = this
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN
      this.onopen?.()
    })
  }

  send(value: string) {
    this.sent.push(value)
  }

  close(code = 1000, reason = '') {
    this.readyState = 3
    this.onclose?.({ code, reason } as CloseEvent)
  }

  fail() {
    this.onerror?.()
    this.close()
  }

  emit(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent)
  }
}

type SentPrompt = { type?: unknown; text?: unknown; request_id?: unknown; cwd?: unknown }

function findSentPrompt(socket: MockWebSocket | undefined, text: string): SentPrompt | undefined {
  return socket?.sent
    .map((message) => JSON.parse(message) as SentPrompt)
    .find((message) => message.type === 'prompt' && message.text === text)
}

describe('CodexChat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.removeItem('mybox.codex.notifications.enabled.v1')
    localStorage.removeItem('mybox.codex.working-directory.v1:demo:thread-1')
    MockWebSocket.latest = undefined
    vi.mocked(api.listProjects).mockResolvedValue([{ name: 'demo', path: '/workspace/demo' }])
    vi.mocked(api.getGitWorktrees).mockResolvedValue([
      { path: '/workspace/demo', head: 'abc123', branch: 'main', detached: false, bare: false, current: true, main: true, exists: true, dirty: false, locked: false, prunable: false, project_name: 'demo' },
    ])
    vi.mocked(api.createProject).mockImplementation(async (path) => ({ name: 'demo-agent', path }))
    vi.mocked(api.listCodexThreads).mockResolvedValue({ threads, truncated: false })
    vi.mocked(api.createCodexThread).mockResolvedValue(threads[0])
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: threads[0],
      turns: [{
        id: 'turn-1',
        status: 'inProgress',
        items: [
          { id: 'user-1', type: 'userMessage', content: [{ type: 'text', text: 'Update the sidebar' }] },
          { id: 'assistant-1', type: 'agentMessage', text: 'I will update the **sidebar**.' },
        ],
      }],
      next_cursor: null,
    })
    vi.mocked(api.getCodexDiagnostics).mockResolvedValue({ skills: [] } as never)
    vi.mocked(api.listFiles).mockImplementation(async (options) => options?.path === 'web'
      ? [
          { path: 'web/src', name: 'src', kind: 'dir' },
          { path: 'web/package.json', name: 'package.json', kind: 'file' },
        ]
      : options?.path === ''
        ? [
            { path: 'web', name: 'web', kind: 'dir' },
            { path: 'task-dir', name: 'task-dir', kind: 'dir' },
            { path: '.codex', name: '.codex', kind: 'dir' },
            { path: 'README.md', name: 'README.md', kind: 'file' },
          ]
        : [
          { path: 'web', name: 'web', kind: 'dir' },
          { path: 'web/src', name: 'src', kind: 'dir' },
          { path: 'web/src/components', name: 'components', kind: 'dir' },
          { path: 'task-dir', name: 'task-dir', kind: 'dir' },
          { path: '.codex', name: '.codex', kind: 'dir' },
          { path: 'README.md', name: 'README.md', kind: 'file' },
        ])
    vi.mocked(api.deleteCodexThread).mockResolvedValue({ ok: true })
    vi.mocked(api.deleteAllCodexThreads).mockResolvedValue({ ok: true, deleted_thread_ids: [] })
    vi.stubGlobal('WebSocket', MockWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  })

  it('lists project conversations and renders readable Codex history', async () => {
    renderCodexChat()

    await selectThread()

    expect(await screen.findByText('Update the sidebar')).toBeInTheDocument()
    expect(screen.getByText('作業ディレクトリ: task-dir')).toHaveAttribute('title', '/workspace/demo/task-dir')
    expect(screen.getByTestId('codex-chat-conversation').querySelector('.markdown-body')).toHaveTextContent('I will update the sidebar.')
    expect(await screen.findByRole('button', { name: 'Codexを停止' })).toBeInTheDocument()
    expect(api.getCodexThreadHistory).toHaveBeenCalledWith('thread-1', { limit: 50 }, 'demo')
  })

  it('keeps a count of unanswered async questions above the composer and jumps to the first one', async () => {
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: threads[0],
      turns: [{
        id: 'turn-questions',
        status: 'completed',
        items: [{
          id: 'question-item',
          type: 'agentMessage',
          delivery: 'async',
          questions: [
            { title: '初回の実装範囲はどちらにしますか？', options: ['HTTPSのみ', 'HTTPSとSSH'] },
            { title: '認証情報を保存しますか？', options: ['保存しない', '保存する'] },
          ],
        }],
      }],
      next_cursor: null,
    })
    renderCodexChat()

    await selectThread()
    await act(async () => MockWebSocket.latest?.emit({ type: 'ready' }))

    expect(await screen.findByText('2件の未回答の質問があります')).toBeInTheDocument()
    const firstQuestion = document.querySelector<HTMLElement>('[data-async-question-id]')
    const scrollIntoView = vi.fn()
    if (!firstQuestion) throw new Error('First async question field was not rendered')
    firstQuestion.scrollIntoView = scrollIntoView

    fireEvent.click(screen.getByRole('button', { name: '質問を見る' }))

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
    expect(document.activeElement).toBe(firstQuestion.querySelector('input[type="radio"]'))
  })

  it('updates the unanswered count after an accepted answer and jumps to the next question', async () => {
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: threads[0],
      turns: [{
        id: 'turn-questions',
        status: 'completed',
        items: [{
          id: 'question-item',
          type: 'agentMessage',
          delivery: 'async',
          questions: [
            { title: '初回の実装範囲はどちらにしますか？', options: ['HTTPSのみ', 'HTTPSとSSH'] },
            { title: '認証情報を保存しますか？', options: ['保存しない', '保存する'] },
          ],
        }],
      }],
      next_cursor: null,
    })
    renderCodexChat()

    await selectThread()
    await act(async () => MockWebSocket.latest?.emit({ type: 'ready' }))
    expect(await screen.findByText('2件の未回答の質問があります')).toBeInTheDocument()

    const questionFields = Array.from(document.querySelectorAll<HTMLElement>('[data-async-question-id]'))
    const firstQuestion = questionFields[0]
    const nextQuestion = questionFields[1]
    if (!firstQuestion || !nextQuestion) throw new Error('Async question fields were not rendered')
    const scrollIntoView = vi.fn()
    nextQuestion.scrollIntoView = scrollIntoView
    const firstOption = within(firstQuestion).getByRole('radio', { name: 'HTTPSのみ' })
    fireEvent.click(firstOption)
    fireEvent.click(screen.getByRole('button', { name: '回答を送信' }))

    const socket = MockWebSocket.latest
    const answerRequest = socket?.sent
      .map((message) => JSON.parse(message) as { type?: string; request_id?: string })
      .find((message) => message.type === 'prompt' && message.request_id?.startsWith('async-question-'))
    expect(answerRequest?.request_id).toBeTruthy()
    await act(async () => socket?.emit({ type: 'prompt_started', request_id: answerRequest?.request_id }))

    expect(await screen.findByText('1件の未回答の質問があります')).toBeInTheDocument()
    await waitFor(() => expect(nextQuestion.querySelector('input[type="radio"]')).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: '質問を見る' }))

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
    expect(document.activeElement).toBe(nextQuestion.querySelector('input[type="radio"]'))
  })

  it('answers app-server questions with large radio choices and sends the selected answer', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    socket?.emit({
      type: 'server_request',
      request_id: 'question-1',
      method: 'item/tool/requestUserInput',
      params: {
        questions: [{
          id: 'scope',
          header: '対象',
          question: 'どの方式に対応しますか？',
          options: [
            { label: 'HTTPSのみ', description: '暗号化された接続' },
            { label: 'HTTPSとSSH', description: 'SSH接続も含める' },
          ],
        }],
      },
    })

    const option = await screen.findByRole('radio', { name: /HTTPSのみ/ })
    expect(option.closest('label')).toHaveClass('min-h-11')
    fireEvent.click(option)
    expect(option).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '回答する' }))

    await waitFor(() => expect(socket?.sent).toContain(JSON.stringify({
      type: 'respond',
      request_id: 'question-1',
      decision: 'respond',
      answers: { scope: { answers: ['HTTPSのみ'] } },
    })))
  })

  it('opens absolute file links in a registered worktree project', async () => {
    vi.mocked(api.listProjects).mockResolvedValue([
      { name: 'demo', path: '/workspace/demo' },
      { name: 'demo-agent', path: '/workspace/demo-agent' },
    ])
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: threads[0],
      turns: [{
        id: 'turn-1',
        status: 'completed',
        items: [{ id: 'assistant-1', type: 'agentMessage', text: 'Edited [changed.ts](/workspace/demo-agent/src/changed.ts:23).' }],
      }],
      next_cursor: null,
    })
    const onFilePathClick = vi.fn()
    renderCodexChat(undefined, undefined, onFilePathClick)

    await selectThread()
    fireEvent.click(await screen.findByRole('link', { name: 'changed.ts' }))

    expect(onFilePathClick).toHaveBeenCalledWith('src/changed.ts', 23, 'demo-agent')
  })

  it('registers an agent-created worktree when opening one of its files', async () => {
    vi.mocked(api.getGitWorktrees).mockResolvedValue([
      { path: '/workspace/demo', head: 'abc123', branch: 'main', detached: false, bare: false, current: true, main: true, exists: true, dirty: false, locked: false, prunable: false, project_name: 'demo' },
      { path: '/workspace/demo-agent', head: 'def456', branch: 'agent/task', detached: false, bare: false, current: false, main: false, exists: true, dirty: true, locked: false, prunable: false, project_name: '' },
    ])
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: threads[0],
      turns: [{
        id: 'turn-1',
        status: 'completed',
        items: [{ id: 'assistant-1', type: 'agentMessage', text: 'Edited [changed.ts](/workspace/demo-agent/src/changed.ts:23).' }],
      }],
      next_cursor: null,
    })
    const onFilePathClick = vi.fn()
    renderCodexChat(undefined, undefined, onFilePathClick)

    await selectThread()
    await act(async () => {
      fireEvent.click(await screen.findByRole('link', { name: 'changed.ts' }))
      await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('/workspace/demo-agent'))
    })
    expect(onFilePathClick).toHaveBeenCalledWith('src/changed.ts', 23, 'demo-agent')
  })

  it('does not register files outside the current repository worktrees', async () => {
    vi.mocked(api.getCodexThreadHistory).mockResolvedValue({
      thread: threads[0],
      turns: [{
        id: 'turn-1',
        status: 'completed',
        items: [{ id: 'assistant-1', type: 'agentMessage', text: 'See [secret](/tmp/private.md).' }],
      }],
      next_cursor: null,
    })
    const onFilePathClick = vi.fn()
    renderCodexChat(undefined, undefined, onFilePathClick)

    await selectThread()
    await act(async () => {
      fireEvent.click(await screen.findByRole('link', { name: 'secret' }))
      await waitFor(() => expect(api.getGitWorktrees).toHaveBeenCalled())
    })

    expect(api.createProject).not.toHaveBeenCalled()
    expect(onFilePathClick).not.toHaveBeenCalled()
  })

  it('offers project-wide deletion when the visible list is empty and includes archived sessions', async () => {
    vi.mocked(api.listCodexThreads)
      .mockResolvedValueOnce({ threads: [], truncated: true })
      .mockResolvedValueOnce({ threads: [], truncated: true })
    vi.mocked(api.deleteAllCodexThreads).mockResolvedValue({
      ok: true,
      deleted_thread_ids: ['older-thread', 'archived-thread'],
    })
    localStorage.setItem('mybox.codex.delegated-session.v1:demo:older-thread', 'true')
    localStorage.setItem('mybox.codex.dismissed-plan-prompt.v1:demo:older-thread', 'turn-1')
    renderCodexChat()

    fireEvent.click(await screen.findByRole('button', { name: 'プロジェクトのCodex会話をすべて削除' }))
    expect(await screen.findByTestId('app-dialog')).toHaveTextContent('このプロジェクトのCodex会話をすべて完全に削除しますか？')
    expect(screen.getByTestId('app-dialog')).toHaveTextContent('アーカイブ済みと派生会話も対象です')
    fireEvent.click(screen.getByTestId('app-dialog-ok'))

    await waitFor(() => expect(api.deleteAllCodexThreads).toHaveBeenCalledWith('demo'))
    expect(localStorage.getItem('mybox.codex.delegated-session.v1:demo:older-thread')).toBeNull()
    expect(localStorage.getItem('mybox.codex.dismissed-plan-prompt.v1:demo:older-thread')).toBeNull()
    await waitFor(() => expect(screen.getByText('Codexの会話履歴はありません。新しい会話を始められます。')).toBeInTheDocument())
  })

  it('reports a partial server-side deletion and clears state for deleted sessions', async () => {
    vi.mocked(api.listCodexThreads)
      .mockResolvedValueOnce({ threads, truncated: false })
      .mockResolvedValueOnce({ threads: [], truncated: false })
    vi.mocked(api.deleteAllCodexThreads).mockResolvedValue({
      ok: false,
      deleted_thread_ids: ['thread-1'],
      error: 'delete failed',
    })
    localStorage.setItem('mybox.codex.delegated-session.v1:demo:thread-1', 'true')
    renderCodexChat()

    fireEvent.click(await screen.findByRole('button', { name: 'プロジェクトのCodex会話をすべて削除' }))
    fireEvent.click(await screen.findByTestId('app-dialog-ok'))

    expect(await screen.findByRole('alert')).toHaveTextContent('1件を削除した後、一括削除に失敗しました: delete failed')
    expect(localStorage.getItem('mybox.codex.delegated-session.v1:demo:thread-1')).toBeNull()
    expect(api.deleteAllCodexThreads).toHaveBeenCalledWith('demo')
  })

  it('reports the selected conversation status ahead of completed conversations', async () => {
    const onSessionStatusChange = vi.fn()
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [
        { ...threads[0], thread_id: 'older-completed', title: 'Older completed', status: 'completed' },
        threads[0],
      ],
      truncated: false,
    })
    renderCodexChat(undefined, onSessionStatusChange)

    await selectThread()

    await waitFor(() => expect(onSessionStatusChange).toHaveBeenLastCalledWith('active'))
  })

  it('keeps another conversation attention state above selected active work', async () => {
    const onSessionStatusChange = vi.fn()
    vi.mocked(api.listCodexThreads).mockResolvedValue({
      threads: [
        { ...threads[0], thread_id: 'needs-approval', title: 'Needs approval', status: 'waiting_on_approval' },
        threads[0],
      ],
      truncated: false,
    })
    renderCodexChat(undefined, onSessionStatusChange)

    await selectThread()

    await waitFor(() => expect(onSessionStatusChange).toHaveBeenLastCalledWith('waiting_on_approval'))
  })

  it('shows connection progress and explains a WebSocket failure', async () => {
    renderCodexChat()
    await selectThread()

    expect(await screen.findByText('接続中…')).toBeInTheDocument()
    await act(async () => {
      MockWebSocket.latest?.fail()
    })

    expect(await screen.findByRole('alert')).toHaveTextContent(/Codexとの接続が(失敗しました|切れました)/)
  })

  it('releases the thread for another Codex app and only reconnects on request', async () => {
    renderCodexChat()
    await selectThread()
    expect(await screen.findByText('接続中…')).toBeInTheDocument()

    const firstSocket = MockWebSocket.latest
    await act(async () => firstSocket?.emit({ type: 'ready' }))
    fireEvent.click(screen.getByRole('button', { name: '別のCodexへ委譲' }))
    await waitFor(() => expect(firstSocket?.sent.some((message) => JSON.parse(message).type === 'handoff')).toBe(true))
    expect(await screen.findByText('mybox接続を解除中…')).toBeInTheDocument()

    await act(async () => firstSocket?.close(4001, 'external_handoff'))
    expect(await screen.findByRole('status')).toHaveTextContent('この会話を別のCodexアプリから開けます')
    const reconnectButton = screen.getByRole('button', { name: 'myboxで再接続' })
    fireEvent.click(reconnectButton)

    await waitFor(() => expect(MockWebSocket.latest).not.toBe(firstSocket))
    expect(new URL(MockWebSocket.latest?.url ?? '').searchParams.get('take_back')).toBe('1')
    await act(async () => MockWebSocket.latest?.emit({ type: 'ready' }))
    expect(await screen.findByText(/接続中 ·/)).toBeInTheDocument()
    expect(localStorage.getItem('mybox.codex.delegated-session.v1:demo:thread-1')).toBeNull()
  })

  it('explains that a handoff is still pending without marking the conversation delegated', async () => {
    renderCodexChat()
    await selectThread()
    const socket = MockWebSocket.latest
    await act(async () => socket?.emit({ type: 'handoff_pending', error: 'mybox has not released the Codex conversation yet' }))
    await act(async () => socket?.close())

    expect(await screen.findByRole('alert')).toHaveTextContent('mybox has not released the Codex conversation yet')
    expect(screen.getByRole('button', { name: 'Codexに再接続' })).toBeInTheDocument()
    expect(screen.queryByText('この会話を別のCodexアプリから開けます')).not.toBeInTheDocument()
    expect(localStorage.getItem('mybox.codex.delegated-session.v1:demo:thread-1')).toBeNull()
  })

  it('notifies once for completed and interrupted turns when notifications are enabled and the tab is hidden', async () => {
    const notificationInstances: Array<{ title: string; options?: NotificationOptions; onclick: (() => void) | null }> = []
    class MockNotification {
      static permission: NotificationPermission = 'granted'
      onclick: (() => void) | null = null
      constructor(public title: string, public options?: NotificationOptions) { notificationInstances.push(this) }
      close() {}
    }
    vi.stubGlobal('Notification', MockNotification)
    Object.defineProperty(window, 'Notification', { configurable: true, value: MockNotification })
    localStorage.setItem('mybox.codex.notifications.enabled.v1', 'true')
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    const secondThread = { ...threads[0], thread_id: 'thread-2', title: 'Another task' }
    vi.mocked(api.listCodexThreads).mockResolvedValue({ threads: [...threads, secondThread], truncated: false })
    renderCodexChat()
    await selectThread()
    await waitFor(() => expect(MockWebSocket.latest).toBeDefined())

    await act(async () => {
      MockWebSocket.latest?.emit({ type: 'notification', method: 'turn/completed', params: { turn: { id: 'turn-done', status: 'completed' } } })
      MockWebSocket.latest?.emit({ type: 'notification', method: 'turn/completed', params: { turn: { id: 'turn-done', status: 'completed' } } })
      MockWebSocket.latest?.emit({ type: 'notification', method: 'turn/completed', params: { turn: { id: 'turn-stop', status: 'interrupted' } } })
    })

    expect(notificationInstances).toHaveLength(2)
    expect(notificationInstances.map(({ title }) => title)).toEqual(['Codexの作業が完了しました', 'Codexの作業が中断されました'])
    expect(notificationInstances[0].options?.body).toContain('Refactor sidebar')
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {})
    notificationInstances[0].onclick?.()
    expect(focus).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByTestId('codex-session-thread-2'))
    await waitFor(() => expect(screen.getByTestId('codex-session-thread-2')).toHaveAttribute('aria-current', 'true'))
    notificationInstances[0].onclick?.()
    await waitFor(() => expect(screen.getByTestId('codex-session-thread-1')).toHaveAttribute('aria-current', 'true'))
  })

  it('requests notification permission from the enable button', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted')
    class MockNotification {
      static permission: NotificationPermission = 'default'
      static requestPermission = requestPermission
    }
    vi.stubGlobal('Notification', MockNotification)
    Object.defineProperty(window, 'Notification', { configurable: true, value: MockNotification })
    renderCodexChat()
    const button = await screen.findByLabelText('デスクトップ通知を有効化')
    fireEvent.click(button)
    await waitFor(() => expect(requestPermission).toHaveBeenCalledOnce())
    await waitFor(() => expect(localStorage.getItem('mybox.codex.notifications.enabled.v1')).toBe('true'))
  })

  it('requires an explicit action to create a replacement for an unavailable empty conversation', async () => {
    const newThread = {
      ...threads[0],
      thread_id: 'thread-2',
      title: 'New conversation',
      preview: '',
      created_at: 1_800_000_200,
      updated_at: 1_800_000_200,
    }
    vi.mocked(api.createCodexThread).mockResolvedValue(newThread)
    vi.mocked(api.getCodexThreadHistory).mockImplementation(async (threadId) => ({
      thread: threadId === newThread.thread_id ? newThread : threads[0],
      turns: [],
      next_cursor: null,
    }))
    renderCodexChat()
    await selectThread()
    expect(await screen.findByText('接続中…')).toBeInTheDocument()

    const socket = MockWebSocket.latest
    await act(async () => {
      socket?.emit({ type: 'empty_thread_unavailable' })
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('この空の会話は再開できません')
    expect(api.createCodexThread).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '新しい会話を作成' }))

    await waitFor(() => expect(api.createCodexThread).toHaveBeenCalledWith('demo'))
    expect(await screen.findByTestId('codex-session-thread-2')).toHaveAttribute('aria-current', 'true')
    expect(api.createCodexThread).toHaveBeenCalledTimes(1)
  })

  it('refreshes the open conversation history when the tab becomes visible', async () => {
    const latestTurn = {
      id: 'turn-2',
      status: 'completed',
      items: [{ id: 'assistant-2', type: 'agentMessage', text: 'The latest response' }],
    }
    vi.mocked(api.getCodexThreadHistory)
      .mockResolvedValueOnce({
        thread: threads[0],
        turns: [{
          id: 'turn-1',
          status: 'completed',
          items: [{ id: 'assistant-1', type: 'agentMessage', text: 'An earlier response' }],
        }],
        next_cursor: 'older-page-cursor',
      })
      .mockResolvedValueOnce({
        thread: threads[0],
        turns: [
          { id: 'turn-1', status: 'completed', items: [{ id: 'assistant-1', type: 'agentMessage', text: 'An earlier response' }] },
          latestTurn,
        ],
        next_cursor: 'updated-first-page-cursor',
      })
    renderCodexChat()
    await selectThread()
    expect(await screen.findByText('An earlier response')).toBeInTheDocument()

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(await screen.findByText('The latest response')).toBeInTheDocument()
    expect(api.getCodexThreadHistory).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: '以前の会話を読み込む' }))
    await waitFor(() => expect(api.getCodexThreadHistory).toHaveBeenNthCalledWith(
      3,
      'thread-1',
      { cursor: 'older-page-cursor', limit: 50 },
      'demo',
    ))
  })

  it('keeps history readable and offers refresh when another Codex owns the thread', async () => {
    renderCodexChat()
    await selectThread()
    expect(await screen.findByText('Update the sidebar')).toBeInTheDocument()

    await act(async () => {
      MockWebSocket.latest?.emit({ type: 'writer_conflict' })
    })

    expect(await screen.findByRole('status')).toHaveTextContent('別のCodexが操作中')
    expect(screen.getByRole('textbox', { name: 'Codexへのメッセージ' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Codexを停止' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '履歴を更新' }))
    await waitFor(() => expect(api.getCodexThreadHistory).toHaveBeenCalledTimes(2))
  })

  it('keeps Enter for newlines and submits the composer with Ctrl+Enter', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => {
      socket?.emit({ type: 'ready' })
    })

    const composer = screen.getByRole('textbox', { name: 'Codexへのメッセージ' })
    fireEvent.change(composer, { target: { value: 'draft message' } })

    expect(fireEvent.keyDown(composer, { key: 'Enter' })).toBe(true)
    expect(findSentPrompt(socket, 'draft message')).toBeUndefined()
    expect(composer).toHaveValue('draft message')

    expect(fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })).toBe(false)
    let promptRequestId: string | undefined
    await waitFor(() => {
      promptRequestId = findSentPrompt(socket, 'draft message')?.request_id as string | undefined
      expect(promptRequestId).toEqual(expect.any(String))
    })
    expect(composer).toHaveValue('')
    fireEvent.change(composer, { target: { value: 'second draft' } })
    expect(screen.getByRole('button', { name: 'Codexに追加指示を送信' })).toBeDisabled()
    await act(async () => socket?.emit({ type: 'prompt_started', request_id: promptRequestId }))
    expect(screen.getByRole('button', { name: 'Codexに追加指示を送信' })).toBeEnabled()
  })

  it('changes the working directory for the selected Codex conversation', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => socket?.emit({ type: 'ready' }))

    fireEvent.click(screen.getByRole('button', { name: 'Codexの作業ディレクトリを変更' }))
    const pathInput = await screen.findByTestId('app-dialog-input')
    fireEvent.change(pathInput, { target: { value: '/workspace/demo/web' } })
    fireEvent.click(screen.getByTestId('app-dialog-ok'))

    expect(await screen.findByText('作業ディレクトリ: web')).toHaveAttribute('title', '/workspace/demo/web')
    const composer = screen.getByRole('textbox', { name: 'Codexへのメッセージ' })
    fireEvent.change(composer, { target: { value: 'Run the web checks' } })
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(findSentPrompt(socket, 'Run the web checks')).toMatchObject({
      type: 'prompt',
      text: 'Run the web checks',
      cwd: '/workspace/demo/web',
      request_id: expect.any(String),
    }))
  })

  it('shows one working-directory level at a time and follows an exact directory path', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    fireEvent.click(screen.getByRole('button', { name: 'Codexの作業ディレクトリを変更' }))

    const input = await screen.findByTestId('app-dialog-input')
    const suggestions = await screen.findByTestId('app-dialog-suggestions')
    fireEvent.change(input, { target: { value: '/workspace/demo/' } })
    await waitFor(() => expect(suggestions.querySelector('option[value="/workspace/demo/web"]')).toBeInTheDocument())
    expect(api.listFiles).toHaveBeenCalledWith({ path: '', project: 'demo', showHidden: true })
    expect(suggestions.querySelector('option[value="/workspace/demo/web/src"]')).not.toBeInTheDocument()
    expect(suggestions.querySelector('option[value="/workspace/demo/.codex"]')).toBeInTheDocument()
    expect(suggestions.querySelector('option[value="/workspace/demo/README.md"]')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '/workspace/demo/web' } })
    await waitFor(() => expect(api.listFiles).toHaveBeenCalledWith({ path: 'web', project: 'demo', showHidden: true }))
    await waitFor(() => expect(suggestions.querySelector('option[value="/workspace/demo/web/src"]')).toBeInTheDocument())
    expect(suggestions.querySelector('option[value="/workspace/demo/web"]')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '/workspace/demo/web/src' } })
    fireEvent.click(screen.getByTestId('app-dialog-ok'))

    expect(await screen.findByText('作業ディレクトリ: src')).toHaveAttribute('title', '/workspace/demo/web/src')
  })

  it('sends a selected quick prompt from the Codex command palette', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => {
      socket?.emit({ type: 'ready' })
    })

    const composer = screen.getByRole('textbox', { name: 'Codexへのメッセージ' })
    fireEvent.change(composer, { target: { value: 'existing draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Codexコマンド' }))

    const palette = await screen.findByTestId('codex-command-palette')
    expect(within(palette).getByRole('button', { name: '進めて' })).toBeInTheDocument()
    fireEvent.click(within(palette).getByRole('button', { name: '進めて' }))

    await waitFor(() => expect(findSentPrompt(socket, '進めて')).toMatchObject({
      type: 'prompt',
      text: '進めて',
      request_id: expect.any(String),
    }))
    expect(composer).toHaveValue('existing draft')
    await waitFor(() => expect(screen.queryByTestId('codex-command-palette')).not.toBeInTheDocument())
  })

  it('compacts the open thread through the Codex app-server command', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => {
      socket?.emit({ type: 'ready' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Codexコマンド' }))
    const palette = await screen.findByTestId('codex-command-palette')
    fireEvent.click(within(palette).getByRole('button', { name: '/compact' }))

    await waitFor(() => expect(socket?.sent).toContain(JSON.stringify({ type: 'compact' })))
  })

  it('starts a new conversation from the Codex command palette', async () => {
    const newThread = {
      ...threads[0],
      thread_id: 'thread-2',
      title: 'New conversation',
      preview: '',
      created_at: 1_800_000_200,
      updated_at: 1_800_000_200,
    }
    const onThreadSelected = vi.fn()
    vi.mocked(api.createCodexThread).mockResolvedValue(newThread)
    vi.mocked(api.getCodexThreadHistory).mockImplementation(async (threadId) => ({
      thread: threadId === newThread.thread_id ? newThread : threads[0],
      turns: threadId === newThread.thread_id ? [] : [{
        id: 'turn-1',
        status: 'inProgress',
        items: [
          { id: 'user-1', type: 'userMessage', content: [{ type: 'text', text: 'Update the sidebar' }] },
          { id: 'assistant-1', type: 'agentMessage', text: 'I will update the **sidebar**.' },
        ],
      }],
      next_cursor: null,
    }))
    renderCodexChat(onThreadSelected)
    await selectThread()
    await screen.findByText(/I will update the/)
    fireEvent.click(screen.getByRole('button', { name: 'Codexコマンド' }))
    const palette = await screen.findByTestId('codex-command-palette')
    fireEvent.click(within(palette).getByRole('button', { name: '新しい会話' }))

    await waitFor(() => expect(api.createCodexThread).toHaveBeenCalledWith('demo'))
    expect(await screen.findByText('New conversation')).toBeInTheDocument()
    expect(screen.getByTestId('codex-session-thread-2')).toHaveAttribute('aria-current', 'true')
    expect(api.getCodexThreadHistory).toHaveBeenLastCalledWith('thread-2', { limit: 50 }, 'demo')
    await waitFor(() => expect(onThreadSelected).toHaveBeenLastCalledWith('thread-1'))
    expect(onThreadSelected).not.toHaveBeenCalledWith('thread-2')

    const socket = MockWebSocket.latest
    await act(async () => socket?.emit({ type: 'ready' }))
    const composer = screen.getByRole('textbox', { name: 'Codexへのメッセージ' })
    fireEvent.change(composer, { target: { value: 'Start the new conversation' } })
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })
    let newThreadPromptRequestId: string | undefined
    await waitFor(() => {
      newThreadPromptRequestId = findSentPrompt(socket, 'Start the new conversation')?.request_id as string | undefined
      expect(newThreadPromptRequestId).toEqual(expect.any(String))
    })
    await act(async () => socket?.emit({ type: 'prompt_started', request_id: newThreadPromptRequestId }))
    await waitFor(() => expect(onThreadSelected).toHaveBeenLastCalledWith('thread-2'))
    await waitFor(() => expect(screen.queryByTestId('codex-command-palette')).not.toBeInTheDocument())
  })

  it('forks the selected conversation and opens the fork with its working directory', async () => {
    const forkedThread = {
      ...threads[0],
      thread_id: 'thread-forked',
      title: 'Forked conversation',
      preview: 'Improve the agent panel',
    }
    vi.mocked(api.forkCodexThread).mockResolvedValue(forkedThread)
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    vi.mocked(api.getCodexThreadHistory).mockImplementation(async (threadId) => ({
      thread: threadId === forkedThread.thread_id ? forkedThread : threads[0],
      turns: [{
        id: 'turn-forked',
        status: 'completed',
        items: [{ id: 'forked-message', type: 'agentMessage', text: 'Continue from the fork.' }],
      }],
      next_cursor: null,
    }))

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '会話をフォーク' }))
    })

    await waitFor(() => expect(api.forkCodexThread).toHaveBeenCalledWith(
      'thread-1',
      '/workspace/demo/task-dir',
      'demo',
    ))
    expect(await screen.findByText('Continue from the fork.')).toBeInTheDocument()
    expect(screen.getByTestId('codex-session-thread-forked')).toHaveAttribute('aria-current', 'true')
    expect(api.getCodexThreadHistory).toHaveBeenLastCalledWith('thread-forked', { limit: 50 }, 'demo')
  })

  it('sends approval responses through the app-server socket', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    expect(socket).toBeDefined()
    socket?.emit({
      type: 'server_request',
      request_id: 'approval-1',
      method: 'item/commandExecution/requestApproval',
      params: { command: 'npm test', cwd: '/workspace/demo', reason: 'Run the test suite', availableDecisions: ['accept', 'decline'] },
    })
    fireEvent.click(await screen.findByRole('button', { name: '今回許可' }))
    await waitFor(() => expect(socket?.sent).toContain(JSON.stringify({ type: 'respond', request_id: 'approval-1', decision: 'accept', answers: undefined })))
    socket?.emit({ type: 'response', request_id: 'approval-1' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Codex approval request' })).not.toBeInTheDocument())
  })

  it('updates the conversation to use Codex automatic approval review when selected', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => socket?.emit({ type: 'ready', approvals_reviewer: 'user' }))
    const palette = await openCommandPalette()
    const approvalMode = within(palette).getByRole('combobox', { name: '承認モード' })
    fireEvent.change(approvalMode, { target: { value: 'auto_review' } })
    await waitFor(() => expect(socket?.sent.some((message) => message.includes('"type":"set_approvals_reviewer"') && message.includes('"approvals_reviewer":"auto_review"'))).toBe(true))
    const control = JSON.parse(socket?.sent.at(-1) ?? '{}') as { request_id: string }
    await act(async () => socket?.emit({ type: 'control_response', control: 'set_approvals_reviewer', request_id: control.request_id, result: { approvals_reviewer: 'auto_review' } }))
    expect(approvalMode).toHaveValue('auto_review')
  })

  it('changes the reasoning effort for the current conversation and follows mode presets', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)
    const socket = MockWebSocket.latest
    await act(async () => socket?.emit({ type: 'ready', collaboration_mode: { mode: 'default', settings: { model: 'gpt-5-codex', reasoning_effort: 'minimal' } }, approvals_reviewer: 'user' }))
    const palette = await openCommandPalette()
    const commandStrip = screen.getByTestId('codex-command-strip')
    expect(commandStrip.querySelector('#codex-model-selector')).toBeNull()
    expect(commandStrip.querySelector('#codex-reasoning-effort')).toBeNull()
    expect(commandStrip.querySelector('#codex-approval-reviewer')).toBeNull()

    const modelRequest = socket?.sent.map((message) => JSON.parse(message) as { type?: string; request_id?: string }).find((message) => message.type === 'list_models')
    expect(modelRequest?.request_id).toBeTruthy()
    await act(async () => socket?.emit({ type: 'control_response', control: 'list_models', request_id: modelRequest?.request_id, result: { data: [{ model: 'gpt-5-codex', displayName: 'GPT-5 Codex' }, { model: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex' }] } }))
    const model = within(palette).getByRole('combobox', { name: 'Codexモデル' })
    fireEvent.change(model, { target: { value: 'gpt-5.2-codex' } })
    await waitFor(() => expect(socket?.sent.some((message) => message.includes('"type":"set_model"') && message.includes('"model":"gpt-5.2-codex"'))).toBe(true))
    const modelControl = JSON.parse(socket?.sent.at(-1) ?? '{}') as { request_id: string }
    await act(async () => socket?.emit({ type: 'control_response', control: 'set_model', request_id: modelControl.request_id, result: { model: 'gpt-5.2-codex' } }))
    expect(model).toHaveValue('gpt-5.2-codex')

    const effort = within(palette).getByRole('combobox', { name: 'Reasoning effort' })
    expect(effort).toHaveValue('minimal')
    expect(effort).toBeEnabled()
    expect(within(effort).getByRole('option', { name: '現在値: minimal' })).toBeInTheDocument()
    fireEvent.change(effort, { target: { value: 'high' } })
    await waitFor(() => expect(socket?.sent.some((message) => message.includes('"type":"set_reasoning_effort"') && message.includes('"reasoning_effort":"high"'))).toBe(true))
    const control = JSON.parse(socket?.sent.at(-1) ?? '{}') as { request_id: string }
    await act(async () => socket?.emit({ type: 'control_response', control: 'set_reasoning_effort', request_id: control.request_id, result: { reasoning_effort: 'high' } }))
    expect(effort).toHaveValue('high')
    await act(async () => socket?.emit({ type: 'control_response', control: 'set_mode', request_id: 'mode-1', result: { mode: 'plan', collaboration_mode: { mode: 'plan', settings: { model: 'gpt-5-codex', reasoning_effort: 'xhigh' } } } }))
    expect(effort).toHaveValue('xhigh')
  })

  it('preserves and displays the Guardian approval reviewer for an existing conversation', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => socket?.emit({ type: 'ready', approvals_reviewer: 'guardian_subagent' }))

    const palette = await openCommandPalette()
    const reviewer = within(palette).getByRole('combobox', { name: '承認モード' })
    expect(reviewer).toHaveValue('guardian_subagent')
    expect(within(reviewer).getByRole('option', { name: 'Guardian' })).toBeInTheDocument()
  })

  it('updates the displayed approval reviewer from a thread settings notification', async () => {
    renderCodexChat()
    await selectThread()
    await screen.findByText(/I will update the/)

    const socket = MockWebSocket.latest
    await act(async () => {
      socket?.emit({ type: 'ready', approvals_reviewer: 'user' })
      socket?.emit({
        type: 'notification',
        method: 'thread/settings/updated',
        params: { threadId: 'thread-1', threadSettings: { approvalsReviewer: 'guardian_subagent' } },
      })
    })

    const palette = await openCommandPalette()
    expect(within(palette).getByRole('combobox', { name: '承認モード' })).toHaveValue('guardian_subagent')
  })
})
