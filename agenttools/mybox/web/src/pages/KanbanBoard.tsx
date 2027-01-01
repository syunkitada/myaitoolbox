import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  DndContext,
  DragEndEvent,
  PointerSensor,
  useDroppable,
  useDraggable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { ApiError, HerdrOverview, Project, Task, TaskStatus, api } from '../api/client'
import { appUrl, encodePath, getProject, projectUrl, projectUrlFor } from '../utils/routes'
import { Button } from '../components/ui/button'
import { NewTaskDialog } from '../components/NewTaskDialog'
import { useDialogs } from '../components/AppDialogs'
import { CodexThreadStatus, getCodexThreadWorkingDirectory } from '../components/CodexChat'
import { Archive, ListPlus, MoreVertical, ExternalLink, Trash2, Ticket, MessageSquareText, FileText, FolderOpen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DueBadge, PendingBadge, TagBadge } from '../components/badges'
import { StatusBadge } from '../components/herdr-status'
import { TaskProgress } from '../components/TaskProgress'
import { extractMarkdownTaskProgress } from '../utils/markdown'
import { taskAgentName } from '../utils/herdr-file-agent'
import { codexSessionIdFromTaskMetadata } from '../utils/task-codex-metadata'
import { splitFrontmatter } from '../utils/markdown'
import { RichMarkdown } from '../components/RichMarkdown'

const TASK_STATUSES: TaskStatus[] = [
  'todo',
  'doing',
  'awaiting_requester',
  'awaiting_dependency',
  'awaiting_review',
  'done',
]

const WAITING_STATUSES: TaskStatus[] = [
  'awaiting_requester',
  'awaiting_dependency',
  'awaiting_review',
]

type TaskChatThreadInfo = { status: string; workingDirectory: string }

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'To do',
  doing: 'In progress',
  awaiting_requester: 'Requester',
  awaiting_dependency: 'Dependency',
  awaiting_review: 'Review',
  done: 'Done',
}

function isPendingUntilActive(pendingUntil: string, now = new Date()): boolean {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(pendingUntil.trim())
  if (!match) return true

  const [, year, month, day] = match
  const until = new Date(Number(year), Number(month) - 1, Number(day))
  if (
    until.getFullYear() !== Number(year) ||
    until.getMonth() !== Number(month) - 1 ||
    until.getDate() !== Number(day)
  ) {
    return true
  }

  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  return until >= today
}

function dueClass(due: string): string {
  const d = new Date(due)
  if (Number.isNaN(d.getTime())) return ''
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const dueDay = new Date(d)
  dueDay.setHours(0, 0, 0, 0)
  const days = Math.round((dueDay.getTime() - today.getTime()) / 86400000)
  if (days < 0) return 'overdue'
  if (days <= 7) return 'soon'
  return 'far'
}

function taskMarkdownTitle(task: Task): string {
  const heading = task.body?.match(/^\s*#(?!#)\s+(.+?)\s*#*\s*$/m)?.[1]?.trim()
  return heading || task.title
}

function safeExternalUrl(value?: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

function isRetryableTaskMetadataError(error: unknown): boolean {
  if (error instanceof SyntaxError) return false
  if (!(error instanceof ApiError)) return true
  return error.status >= 500 || error.status === 408 || error.status === 429 || error.status < 400
}

function normalizeAbsoluteDirectory(path: string): string | null {
  const slashed = path.trim().replace(/\\/gu, '/')
  const drive = slashed.match(/^([A-Za-z]:)(?:\/|$)/u)
  if (!slashed.startsWith('/') && !drive) return null
  const prefix = drive ? `${drive[1]}/` : '/'
  const rest = drive ? slashed.slice(drive[0].length) : slashed.replace(/^\/+/, '')
  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return `${prefix}${segments.join('/')}`
}

function projectForWorkingDirectory(cwd: string, projects: readonly Project[]): Project | undefined {
  const target = normalizeAbsoluteDirectory(cwd)
  if (!target) return undefined
  return projects
    .filter((project) => {
      const root = normalizeAbsoluteDirectory(project.path)
      return root !== null && (target === root || target.startsWith(root.endsWith('/') ? root : `${root}/`))
    })
    .sort((a, b) => (normalizeAbsoluteDirectory(b.path)?.length ?? 0) - (normalizeAbsoluteDirectory(a.path)?.length ?? 0))[0]
}

interface TaskCardProps {
  task: Task
  chatStatus?: string
  chatWorkingDirectory?: string
  chatWorkingDirectoryProject?: string
  chatThreadId?: string
  displayMode: 'directory' | 'title'
  herdrOverview?: HerdrOverview | null
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  onStartChat: (task: Task) => void
  onOpenCodexSession?: (project: string, threadId: string) => void
  onPreview: (task: Task) => void
  readonly?: boolean
}

function TaskCard({ task, chatStatus, chatWorkingDirectory, chatWorkingDirectoryProject, chatThreadId, displayMode, herdrOverview, onOpen, onArchive, onDelete, onStartChat, onOpenCodexSession, onPreview, readonly }: TaskCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    data: { task },
    disabled: readonly,
  })
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const hasPendingMetadata = Boolean(task.pending_until || task.pending_reason)
  const isPending = task.pending_until
    ? isPendingUntilActive(task.pending_until)
    : Boolean(task.pending_reason)
  const agent = herdrOverview?.available
    ? herdrOverview.agents.find((candidate) => candidate.name === taskAgentName(`_tasks/${task.id}/task.md`))
    : undefined
  const workingDirectory = chatWorkingDirectory || agent?.cwd
  const taskProgress = extractMarkdownTaskProgress(task.body ?? '')
  const jiraUrl = safeExternalUrl(task.jira_url)
  const slackUrl = safeExternalUrl(task.slack_url)
  const style = transform
    ? {
        transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
      }
    : undefined

  useEffect(() => {
    if (!menuOpen) return
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [menuOpen])

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'board-card rounded-md border bg-card p-2.5 shadow-sm',
        isDragging && 'dragging opacity-60 shadow-lg',
        isPending && 'pending border-dashed opacity-55',
      )}
    >
      <div className="flex items-start justify-between gap-1">
        <div
          {...listeners}
          {...attributes}
          className="min-w-0 flex-1 cursor-grab"
        >
          <Button
            variant="link"
            size="xs"
            className="h-auto w-full min-w-0 max-w-full justify-start p-0 text-left whitespace-normal break-words"
            onClick={() => onOpen(task)}
          >
            {displayMode === 'directory' ? task.id : taskMarkdownTitle(task)}
          </Button>
        </div>
        {jiraUrl && (
          <a href={jiraUrl} target="_blank" rel="noopener noreferrer" aria-label="Open Jira issue" title={jiraUrl}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <Ticket className="h-4 w-4" />
          </a>
        )}
        {slackUrl && (
          <a href={slackUrl} target="_blank" rel="noopener noreferrer" aria-label="Open Slack thread" title={slackUrl}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <MessageSquareText className="h-4 w-4" />
          </a>
        )}
        {!readonly && (
          <div className="relative shrink-0">
            <Button
              variant="ghost"
              size="xs"
              className="h-5 w-5 p-0 opacity-50 hover:opacity-100"
              aria-label={`Actions for task ${task.id}`}
              aria-expanded={menuOpen}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                setMenuOpen((v) => !v)
              }}
            >
              <MoreVertical className="h-3.5 w-3.5" />
            </Button>
            {menuOpen && (
              <div
                ref={menuRef}
                className="absolute right-0 z-50 mt-1 min-w-[8rem] rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
              >
                <button
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                  onClick={(e) => {
                    e.stopPropagation()
                    setMenuOpen(false)
                    onOpen(task)
                  }}
                >
                  <ExternalLink className="h-4 w-4" />
                  Open
                </button>
                {onArchive && (
                  <button
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                    onClick={(e) => {
                      e.stopPropagation()
                      setMenuOpen(false)
                      onArchive(task)
                    }}
                  >
                    <Archive className="h-4 w-4" />
                    Archive
                  </button>
                )}
                {onDelete && (
                  <button
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={(e) => {
                      e.stopPropagation()
                      setMenuOpen(false)
                      onDelete(task)
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <TaskProgress {...taskProgress} className="mt-1.5" />
      <div className="mt-2 flex gap-1">
        <Button variant="outline" size="xs" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onStartChat(task) }}><MessageSquareText className="mr-1 h-3 w-3" />Chat</Button>
        <Button variant="outline" size="xs" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onPreview(task) }}><FileText className="mr-1 h-3 w-3" />task.md</Button>
      </div>
      <div className="board-card-meta mt-1.5 flex flex-wrap gap-1">
        {agent && (
          <span data-testid="task-agent-status" title={`Agent ${agent.name}`}>
            <StatusBadge status={agent.status} />
          </span>
        )}
        {chatStatus && <CodexThreadStatus status={chatStatus} />}
        {task.due && <DueBadge due={task.due} dueClass={dueClass(task.due)} />}
        {(task.tags ?? []).slice(0, 3).map((t) => (
          <TagBadge key={t}>{t}</TagBadge>
        ))}
      </div>
      {workingDirectory && chatWorkingDirectoryProject && chatThreadId && onOpenCodexSession ? (
        <button
          type="button"
          className="mt-1.5 flex min-w-0 items-center gap-1 text-left text-xs text-muted-foreground hover:text-foreground"
          title={workingDirectory}
          aria-label={`Open chat in project ${chatWorkingDirectoryProject} from working directory ${workingDirectory}`}
          data-testid="task-working-directory"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onOpenCodexSession(chatWorkingDirectoryProject, chatThreadId)
          }}
        >
          <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">Chat: {workingDirectory}</span>
        </button>
      ) : workingDirectory && (
        <div className="mt-1.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground" title={workingDirectory} aria-label={`${chatWorkingDirectory ? 'Chat' : 'Agent'} working directory: ${workingDirectory}`} data-testid="task-working-directory">
          <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{chatWorkingDirectory ? 'Chat' : 'Agent'}: {workingDirectory}</span>
        </div>
      )}
      {hasPendingMetadata && (
        <div className="board-card-pending mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
          {task.pending_until && <PendingBadge>{task.pending_until}</PendingBadge>}
          {task.pending_reason && <span className="muted text-muted-foreground">{task.pending_reason}</span>}
        </div>
      )}
    </div>
  )
}

interface ColumnProps {
  displayMode: 'directory' | 'title'
  currentProjectName: string
  projects: readonly Project[]
  status: TaskStatus
  label: string
  tasks: Task[]
  chatStatuses: Readonly<Record<string, string>>
  chatWorkingDirectories: Readonly<Record<string, string>>
  chatSessionIds: Readonly<Record<string, string>>
  herdrOverview?: HerdrOverview | null
  herdrOverviews?: Readonly<Record<string, HerdrOverview>>
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onArchiveAll?: () => void
  archivingAll?: boolean
  onDelete?: (task: Task) => void
  onStartChat: (task: Task) => void
  onOpenCodexSession?: (project: string, threadId: string) => void
  onPreview: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function Column({
  displayMode,
  currentProjectName,
  projects,
  status,
  label,
  tasks,
  chatStatuses,
  chatWorkingDirectories,
  chatSessionIds,
  herdrOverview,
  herdrOverviews,
  onOpen,
  onArchive,
  onArchiveAll,
  archivingAll,
  onDelete,
  onStartChat,
  onOpenCodexSession,
  onPreview,
  showProject,
  readonly,
}: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status })
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'board-column flex min-h-[60vh] min-w-0 flex-col rounded-lg border bg-card p-2',
        isOver && 'over border-primary bg-blue-50',
        'max-md:min-h-[40vh] max-md:min-w-[220px] max-md:shrink-0 max-sm:min-w-[180px]',
      )}
      data-status={status}
      data-testid={`column-${status}`}
    >
      <h2 className="board-column-title mb-2.5 flex items-center justify-between border-b pb-2 text-sm font-semibold tracking-wider uppercase">
        <span>{label}</span>
        <span className="flex items-center gap-2">
          {!readonly && onArchiveAll && tasks.length > 0 && (
            <Button
              variant="outline"
              size="xs"
              disabled={archivingAll}
              onClick={onArchiveAll}
            >
              <Archive />
              {archivingAll ? 'Archiving…' : 'Archive all'}
            </Button>
          )}
          <span className="muted text-muted-foreground">{tasks.length}</span>
        </span>
      </h2>
      <div className="board-column-body flex flex-col gap-2">
        {tasks.map((t) => (
          <TaskCard
            key={`${t.project ?? ''}/${t.id}`}
            task={t}
            chatStatus={chatStatuses[t.project ? `${t.project}/${t.id}` : t.id]}
            chatWorkingDirectory={chatWorkingDirectories[`${t.project || currentProjectName}/${t.id}`]}
            chatWorkingDirectoryProject={projectForWorkingDirectory(chatWorkingDirectories[`${t.project || currentProjectName}/${t.id}`] ?? '', projects)?.name}
            chatThreadId={chatSessionIds[`${t.project || currentProjectName}/${t.id}`]}
            displayMode={displayMode}
            herdrOverview={showProject ? herdrOverviews?.[t.project ?? ''] : herdrOverview}
            onOpen={onOpen}
            onArchive={onArchive}
            onDelete={onDelete}
            onStartChat={onStartChat}
            onOpenCodexSession={onOpenCodexSession}
            onPreview={onPreview}
            readonly={readonly}
          />
        ))}
        {tasks.length === 0 && (
          <div className="board-empty rounded-md border border-dashed py-4 text-center text-xs text-muted-foreground">
            {readonly ? 'no tasks' : 'drop here'}
          </div>
        )}
      </div>
    </div>
  )
}

interface WaitingSectionProps {
  displayMode: 'directory' | 'title'
  currentProjectName: string
  projects: readonly Project[]
  status: TaskStatus
  tasks: Task[]
  chatStatuses: Readonly<Record<string, string>>
  chatWorkingDirectories: Readonly<Record<string, string>>
  chatSessionIds: Readonly<Record<string, string>>
  herdrOverview?: HerdrOverview | null
  herdrOverviews?: Readonly<Record<string, HerdrOverview>>
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  onStartChat: (task: Task) => void
  onOpenCodexSession?: (project: string, threadId: string) => void
  onPreview: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function WaitingSection({
  displayMode,
  currentProjectName,
  projects,
  status,
  tasks,
  chatStatuses,
  chatWorkingDirectories,
  chatSessionIds,
  herdrOverview,
  herdrOverviews,
  onOpen,
  onArchive,
  onDelete,
  onStartChat,
  onOpenCodexSession,
  onPreview,
  showProject,
  readonly,
}: WaitingSectionProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status })

  return (
    <section
      ref={setNodeRef}
      className={cn(
        'board-waiting-section rounded-md border p-1.5',
        isOver && 'over border-primary bg-blue-50',
      )}
      data-status={status}
      data-testid={`column-${status}`}
    >
      <h3 className="mb-1.5 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {STATUS_LABELS[status]}
        <span>{tasks.length}</span>
      </h3>
      <div className="flex flex-col gap-2">
        {tasks.map((task) => (
          <TaskCard
            key={`${task.project ?? ''}/${task.id}`}
            task={task}
            chatStatus={chatStatuses[task.project ? `${task.project}/${task.id}` : task.id]}
            chatWorkingDirectory={chatWorkingDirectories[`${task.project || currentProjectName}/${task.id}`]}
            chatWorkingDirectoryProject={projectForWorkingDirectory(chatWorkingDirectories[`${task.project || currentProjectName}/${task.id}`] ?? '', projects)?.name}
            chatThreadId={chatSessionIds[`${task.project || currentProjectName}/${task.id}`]}
            displayMode={displayMode}
            herdrOverview={showProject ? herdrOverviews?.[task.project ?? ''] : herdrOverview}
            onOpen={onOpen}
            onArchive={onArchive}
            onDelete={onDelete}
            onStartChat={onStartChat}
            onOpenCodexSession={onOpenCodexSession}
            onPreview={onPreview}
            readonly={readonly}
          />
        ))}
        {tasks.length === 0 && (
          <div className="board-empty rounded-md border border-dashed py-2 text-center text-xs text-muted-foreground">
            {readonly ? 'no tasks' : 'drop here'}
          </div>
        )}
      </div>
    </section>
  )
}

interface WaitingColumnProps {
  displayMode: 'directory' | 'title'
  currentProjectName: string
  projects: readonly Project[]
  tasksByStatus: Readonly<Record<TaskStatus, Task[]>>
  chatStatuses: Readonly<Record<string, string>>
  chatWorkingDirectories: Readonly<Record<string, string>>
  chatSessionIds: Readonly<Record<string, string>>
  herdrOverview?: HerdrOverview | null
  herdrOverviews?: Readonly<Record<string, HerdrOverview>>
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  onStartChat: (task: Task) => void
  onOpenCodexSession?: (project: string, threadId: string) => void
  onPreview: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function WaitingColumn({
  displayMode,
  currentProjectName,
  projects,
  tasksByStatus,
  chatStatuses,
  chatWorkingDirectories,
  chatSessionIds,
  herdrOverview,
  herdrOverviews,
  onOpen,
  onArchive,
  onDelete,
  onStartChat,
  onOpenCodexSession,
  onPreview,
  showProject,
  readonly,
}: WaitingColumnProps) {
  const count = WAITING_STATUSES.reduce((total, status) => total + tasksByStatus[status].length, 0)

  return (
    <div
      className="board-column flex min-h-[60vh] min-w-0 flex-col rounded-lg border bg-card p-2 max-md:min-h-[40vh] max-md:min-w-[220px] max-md:shrink-0 max-sm:min-w-[180px]"
      data-status="waiting"
      data-testid="column-waiting"
    >
      <h2 className="board-column-title mb-2.5 flex items-center justify-between border-b pb-2 text-sm font-semibold tracking-wider uppercase">
        Waiting
        <span className="muted text-muted-foreground">{count}</span>
      </h2>
      <div className="flex flex-col gap-2">
        {WAITING_STATUSES.map((status) => (
          <WaitingSection
            key={status}
            status={status}
            tasks={tasksByStatus[status]}
            currentProjectName={currentProjectName}
            projects={projects}
            chatStatuses={chatStatuses}
            chatWorkingDirectories={chatWorkingDirectories}
            chatSessionIds={chatSessionIds}
            displayMode={displayMode}
            herdrOverview={herdrOverview}
            herdrOverviews={herdrOverviews}
            onOpen={onOpen}
            onArchive={onArchive}
            onDelete={onDelete}
            onStartChat={onStartChat}
            onOpenCodexSession={onOpenCodexSession}
            onPreview={onPreview}
            showProject={showProject}
            readonly={readonly}
          />
        ))}
      </div>
    </div>
  )
}

export function KanbanBoard({ herdrOverview, onOpenCodexSession }: { herdrOverview?: HerdrOverview | null; onOpenCodexSession?: (project: string, threadId: string) => void }) {
  const [displayMode, setDisplayMode] = useState<'directory' | 'title'>(() => {
    try {
      return localStorage.getItem('mybox.board.displayMode') === 'directory' ? 'directory' : 'title'
    } catch {
      return 'title'
    }
  })
  const [tasks, setTasks] = useState<Task[]>([])
  const [registeredProjects, setRegisteredProjects] = useState<Project[]>([])
  const taskLoadSequenceRef = useRef(0)
  const [globalHerdrOverviews, setGlobalHerdrOverviews] = useState<Record<string, HerdrOverview>>({})
  const [error, setError] = useState<string | null>(null)
  const [taskListError, setTaskListError] = useState<string | null>(null)
  const [archivingAllDone, setArchivingAllDone] = useState(false)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [taskMarkdown, setTaskMarkdown] = useState<{ task: Task; content: string } | null>(null)
  const [taskMarkdownLoading, setTaskMarkdownLoading] = useState(false)
  const [taskChatThreads, setTaskChatThreads] = useState<Record<string, string>>({})
  const [taskChatSessionIds, setTaskChatSessionIds] = useState<Record<string, string>>({})
  const [taskChatStatuses, setTaskChatStatuses] = useState<Record<string, string>>({})
  const [taskChatWorkingDirectories, setTaskChatWorkingDirectories] = useState<Record<string, string>>({})
  const taskChatThreadsRef = useRef<Record<string, string>>({})
  const taskChatRequestsRef = useRef<Map<string, Promise<string>>>(new Map())
  const taskMetadataRequestsRef = useRef<Map<string, Promise<Record<string, unknown>>>>(new Map())
  const navigate = useNavigate()
  const { confirm } = useDialogs()
  const currentProject = getProject()
  const isGlobal = !currentProject  // プロジェクト未選択 = 全プロジェクト横断モード
  useEffect(() => {
    let cancelled = false
    void api.listProjects().then((projects) => {
      if (!cancelled) setRegisteredProjects(projects)
    }).catch(() => {
      if (!cancelled) setRegisteredProjects([])
    })
    return () => {
      cancelled = true
    }
  }, [])
  const globalProjects = useMemo(
    () =>
      Array.from(
        new Set(
          tasks
            .map((task) => task.project)
            .filter((project): project is string => Boolean(project)),
        ),
      ).sort(),
    [tasks],
  )
  const globalProjectsRef = useRef(globalProjects)
  globalProjectsRef.current = globalProjects
  const globalProjectsKey = JSON.stringify(globalProjects)
  const taskChatMetadataEntries = tasks.flatMap((task) => {
    if (task.archived) return []
    const project = task.project || currentProject
    return project ? [{ task, project, taskKey: `${project}/${task.id}` }] : []
  })
  const taskChatMetadataEntriesRef = useRef(taskChatMetadataEntries)
  taskChatMetadataEntriesRef.current = taskChatMetadataEntries
  const taskChatMetadataKey = taskChatMetadataEntries.map(({ taskKey }) => taskKey).sort().join('\0')

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  const readTaskMetadata = useCallback((task: Task, project: string) => {
    const taskKey = `${project}/${task.id}`
    const cachedRequest = taskMetadataRequestsRef.current.get(taskKey)
    if (cachedRequest) return cachedRequest

    const request = (async () => {
      try {
        const { content } = await api.getFileContent(`_tasks/${encodePath(task.id)}/metadata.json`, project)
        const parsed: unknown = JSON.parse(content)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return {}
        throw error
      }
    })()
    taskMetadataRequestsRef.current.set(taskKey, request)
    void request.then(
      () => {
        if (taskMetadataRequestsRef.current.get(taskKey) === request) taskMetadataRequestsRef.current.delete(taskKey)
      },
      () => {
        if (taskMetadataRequestsRef.current.get(taskKey) === request) taskMetadataRequestsRef.current.delete(taskKey)
      },
    )
    return request
  }, [])

  const load = useCallback(async ({ silent = false }: { silent?: boolean } = {}): Promise<{ ok: true } | { ok: false; message: string }> => {
    const sequence = ++taskLoadSequenceRef.current
    try {
      const nextTasks = await api.listTasks({})
      if (sequence === taskLoadSequenceRef.current) {
        setTasks(nextTasks)
        setTaskListError(null)
      }
      return { ok: true }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (sequence !== taskLoadSequenceRef.current) return { ok: true }
      if (!silent) setTaskListError(message)
      return { ok: false, message }
    }
  }, [])

  // プロジェクトBoard ⇔ 全プロジェクト横断Board は同一コンポーネントの再利用になるため、
  // currentProject の変化を監視して再取得する（さもないと前のスコープのタスクが残る）
  useEffect(() => {
    setTasks([])
    setError(null)
    setTaskListError(null)
    load()
  }, [load, currentProject])

  useEffect(() => {
    let cancelled = false
    let refreshing = false
    const refreshTasks = async () => {
      if (cancelled || document.hidden || refreshing) return
      refreshing = true
      try {
        await load({ silent: true })
      } finally {
        refreshing = false
      }
    }
    const interval = window.setInterval(() => void refreshTasks(), 5000)
    const onVisible = () => {
      if (!document.hidden) void refreshTasks()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [currentProject, load])

  useEffect(() => {
    if (!isGlobal) {
      setGlobalHerdrOverviews({})
      return
    }

    let cancelled = false
    const refresh = async () => {
      const entries = await Promise.all(
        globalProjectsRef.current.map(async (project) => {
          try {
            return [project, await api.getHerdrOverview(project)] as const
          } catch {
            return null
          }
        }),
      )
      if (cancelled) return
      setGlobalHerdrOverviews(
        Object.fromEntries(entries.filter((entry): entry is readonly [string, HerdrOverview] => entry !== null)),
      )
    }

    void refresh()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 5000)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [globalProjectsKey, isGlobal])

  useEffect(() => {
    let cancelled = false
    let metadataRetrying = false
    let metadataRefreshing = false
    let metadataRetryInterval: number | undefined
    let pendingMetadata: Array<{ task: Task; project: string; taskKey: string }> = []
    const retryFailedMetadata = async () => {
      if (cancelled || document.hidden || metadataRetrying || metadataRefreshing || pendingMetadata.length === 0) return
      metadataRetrying = true
      try {
        const results = await Promise.all(pendingMetadata.map(async (entry) => {
          try {
            const metadata = await readTaskMetadata(entry.task, entry.project)
            const sessionId = codexSessionIdFromTaskMetadata(JSON.stringify(metadata))
            return { entry, sessionId, retry: false }
          } catch (error) {
            return { entry, sessionId: undefined, retry: isRetryableTaskMetadataError(error) }
          }
        }))
        if (cancelled) return
        pendingMetadata = results.filter((result) => result.retry).map((result) => result.entry)
        const resolvedEntries = results.filter((result) => !result.retry)
        setTaskChatSessionIds((current) => {
          const next = { ...current }
          for (const { entry, sessionId } of resolvedEntries) {
            if (sessionId) next[entry.taskKey] = sessionId
            else delete next[entry.taskKey]
          }
          const keys = Object.keys(next)
          return keys.length === Object.keys(current).length && keys.every((key) => current[key] === next[key]) ? current : next
        })
        if (pendingMetadata.length === 0) {
          if (metadataRetryInterval !== undefined) window.clearInterval(metadataRetryInterval)
          metadataRetryInterval = undefined
        }
      } finally {
        metadataRetrying = false
      }
    }
    const resolveTaskChatSessions = async () => {
      if (cancelled || metadataRefreshing || metadataRetrying) return
      metadataRefreshing = true
      const metadataEntries = taskChatMetadataEntriesRef.current
      try {
        const results = await Promise.all(metadataEntries.map(async (entry) => {
          try {
            const metadata = await readTaskMetadata(entry.task, entry.project)
            return { entry, sessionId: codexSessionIdFromTaskMetadata(JSON.stringify(metadata)), retry: false }
          } catch (error) {
            return { entry, sessionId: undefined, retry: isRetryableTaskMetadataError(error) }
          }
        }))
        if (cancelled) return
        pendingMetadata = results.filter((result) => result.retry).map((result) => result.entry)
        const activeTaskKeys = new Set(metadataEntries.map(({ taskKey }) => taskKey))
        setTaskChatSessionIds((current) => {
          const next = Object.fromEntries(Object.entries(current).filter(([taskKey]) => activeTaskKeys.has(taskKey)))
          for (const { entry, sessionId, retry } of results) {
            if (retry) continue
            if (sessionId) next[entry.taskKey] = sessionId
            else delete next[entry.taskKey]
          }
          const keys = Object.keys(next)
          return keys.length === Object.keys(current).length && keys.every((key) => current[key] === next[key]) ? current : next
        })
        if (pendingMetadata.length > 0) {
          if (metadataRetryInterval === undefined) {
            metadataRetryInterval = window.setInterval(() => void retryFailedMetadata(), 5000)
          }
        } else if (metadataRetryInterval !== undefined) {
          window.clearInterval(metadataRetryInterval)
          metadataRetryInterval = undefined
        }
      } finally {
        metadataRefreshing = false
      }
    }
    const onVisible = () => {
      if (!document.hidden) void resolveTaskChatSessions()
    }

    void resolveTaskChatSessions()
    const metadataRefreshInterval = window.setInterval(() => {
      if (!document.hidden) void resolveTaskChatSessions()
    }, 30000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(metadataRefreshInterval)
      if (metadataRetryInterval !== undefined) window.clearInterval(metadataRetryInterval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [currentProject, readTaskMetadata, taskChatMetadataKey])

  useEffect(() => {
    let cancelled = false
    let refreshing = false
    const refreshStatuses = async () => {
      if (refreshing || document.hidden) return
      refreshing = true
      const sessionsByProject = new Map<string, Array<readonly [string, string]>>()
      for (const [taskKey, sessionId] of Object.entries(taskChatSessionIds)) {
        const separatorIndex = taskKey.indexOf('/')
        const project = taskKey.slice(0, separatorIndex)
        const sessions = sessionsByProject.get(project) ?? []
        sessions.push([taskKey, sessionId])
        sessionsByProject.set(project, sessions)
      }

      try {
        const projectResults: Array<Array<readonly [string, TaskChatThreadInfo]>> = await Promise.all(Array.from(sessionsByProject, async ([project, sessions]) => {
          try {
            const result = await api.listCodexThreads(project)
            const threadById = new Map(result.threads.map((thread) => [thread.thread_id, thread]))
            const listedTasks: Array<readonly [string, TaskChatThreadInfo]> = sessions.flatMap(([taskKey, sessionId]) => {
              const thread = threadById.get(sessionId)
              if (!thread) return []
              return [[taskKey, {
                status: thread.status,
                workingDirectory: getCodexThreadWorkingDirectory(project, thread),
              }] as const]
            })
            if (!result.truncated) return listedTasks

            const listedTaskKeys = new Set(listedTasks.map(([taskKey]) => taskKey))
            const missingSessions = sessions.filter(([taskKey]) => !listedTaskKeys.has(taskKey))
            const fallbackThreads = await Promise.all(missingSessions.map(async ([taskKey, sessionId]) => {
              try {
                const history = await api.getCodexThreadHistory(sessionId, { limit: 1 }, project)
                return [taskKey, {
                  status: history.thread.status,
                  workingDirectory: getCodexThreadWorkingDirectory(project, history.thread),
                }] as const
              } catch {
                return null
              }
            }))
            return [...listedTasks, ...fallbackThreads.filter((entry): entry is readonly [string, TaskChatThreadInfo] => entry !== null)]
          } catch {
            return []
          }
        }))
        if (!cancelled) {
          const results = projectResults.flat()
          const statuses = Object.fromEntries(results.flatMap(([taskKey, result]) => result.status ? [[taskKey, result.status] as const] : []))
          const workingDirectories = Object.fromEntries(results.flatMap(([taskKey, result]) => result.workingDirectory ? [[taskKey, result.workingDirectory] as const] : []))
          for (const [taskKey, status] of Object.entries(statuses)) {
            const taskId = taskKey.slice(taskKey.indexOf('/') + 1)
            statuses[taskId] = status
          }
          setTaskChatStatuses(statuses)
          setTaskChatWorkingDirectories(workingDirectories)
        }
      } finally {
        refreshing = false
      }
    }

    void refreshStatuses()
    const interval = window.setInterval(() => void refreshStatuses(), 5000)
    const onVisible = () => {
      if (!document.hidden) void refreshStatuses()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [taskChatSessionIds])

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      if (isGlobal) return  // 横断モードはドラッグ無効
      const task = (event.active.data.current as { task?: Task } | undefined)?.task
      const status = event.over?.id as TaskStatus | undefined
      if (!task || !status || !TASK_STATUSES.includes(status) || status === task.status) return
      void api
        .updateTask(task.id, { status })
        .then(() => load())
        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
    },
    [load, isGlobal],
  )

  const handleOpen = useCallback(
    (task: Task) => {
      const target = task.project || currentProject
      if (!target) return
		const relPath = `_tasks/${encodePath(task.id)}/task.md`
      const filePath = `/dashboard/files/${relPath}`
      if (target === currentProject) {
        navigate(projectUrl(filePath))
      } else {
        navigate(`/projects/${encodeURIComponent(target)}${filePath}`)
      }
    },
    [navigate, currentProject],
  )

  const handleNewTask = () => {
    setNewTaskOpen(true)
  }

  const setBoardDisplayMode = (mode: 'directory' | 'title') => {
    setDisplayMode(mode)
    try { localStorage.setItem('mybox.board.displayMode', mode) } catch { /* storage may be unavailable */ }
  }

  const handleStartChat = useCallback(async (task: Task) => {
    const targetProject = task.project || currentProject
    if (!targetProject || !onOpenCodexSession) return
    const taskKey = `${targetProject}/${task.id}`
    const openTaskThread = (threadId: string) => onOpenCodexSession(targetProject, threadId)
    try {
      const cachedThreadId = taskChatThreadsRef.current[taskKey] ?? taskChatThreads[taskKey]
      if (cachedThreadId) {
        openTaskThread(cachedThreadId)
        return
      }
      let request = taskChatRequestsRef.current.get(taskKey)
      if (!request) {
        request = (async () => {
          const metadataPath = `_tasks/${encodePath(task.id)}/metadata.json`
          const metadata = await readTaskMetadata(task, targetProject)
          let threadId = codexSessionIdFromTaskMetadata(JSON.stringify(metadata))
          if (threadId) return threadId

          const thread = await api.createCodexThread(targetProject)
          threadId = thread.thread_id
          taskChatThreadsRef.current[taskKey] = threadId
          setTaskChatThreads((current) => ({ ...current, [taskKey]: threadId! }))
          setTaskChatSessionIds((current) => ({ ...current, [taskKey]: threadId! }))
          try {
            await api.createFile(metadataPath, targetProject)
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 409)) {
              setError(error instanceof Error ? error.message : String(error))
              return threadId
            }
          }
          try {
            await api.saveFileContent(metadataPath, JSON.stringify({ ...metadata, agent_kind: 'codex', session_id: threadId }, null, 2), targetProject)
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error))
          }
          return threadId
        })()
        taskChatRequestsRef.current.set(taskKey, request)
      }
      openTaskThread(await request)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      taskChatRequestsRef.current.delete(taskKey)
    }
  }, [currentProject, onOpenCodexSession, readTaskMetadata, taskChatThreads])

  const handlePreview = useCallback(async (task: Task) => {
    const project = task.project || currentProject
    setTaskMarkdownLoading(true)
    try {
      const { content } = await api.getFileContent(`_tasks/${encodePath(task.id)}/task.md`, project)
      const split = splitFrontmatter(content)
      setTaskMarkdown({ task, content: split.has ? split.body : content })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setTaskMarkdownLoading(false)
    }
  }, [currentProject])

  const handleArchive = useCallback(
    (task: Task) => {
      void (async () => {
        let message = `「${task.title}」をアーカイブしますか？`
        try {
			const tmpFiles = await api.listFiles({ path: `_tasks/${encodePath(task.id)}/tmp` })
          if (tmpFiles.length > 0) {
            const names = tmpFiles.slice(0, 5).map((f) => f.name).join(', ')
            const more = tmpFiles.length > 5 ? ` ほか${tmpFiles.length - 5}件` : ''
            message = `「${task.title}」をアーカイブしますか？\nタスク内の tmp ディレクトリ（${tmpFiles.length}件: ${names}${more}）も削除されます。元に戻せません。`
          }
        } catch {
          // tmp の確認に失敗してもアーカイブ確認自体は続行する
        }
        if (!(await confirm(message))) return
        void api
          .archiveTask(task.id)
          .then(() => load())
          .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      })()
    },
    [confirm, load],
  )

  const handleArchiveAllDone = useCallback(async () => {
    const project = currentProject
    const doneTasks = tasks.filter((task) => task.status === 'done' && !task.archived)
    if (!project || doneTasks.length === 0 || archivingAllDone) return

    setArchivingAllDone(true)
    try {
      const message = `Done の ${doneTasks.length} 件をまとめてアーカイブしますか？\n各タスク内の tmp ディレクトリも削除されます。元に戻せません。`
      if (!(await confirm(message))) return

      const failedTasks: { task: Task; message: string }[] = []
      for (const task of doneTasks) {
        try {
          await api.archiveTask(task.id, project)
        } catch (e) {
          failedTasks.push({
            task,
            message: e instanceof Error ? e.message : String(e),
          })
        }
      }

      const refreshResult = getProject() === project ? await load() : null
      if (failedTasks.length > 0) {
        const names = failedTasks
          .slice(0, 5)
          .map(({ task, message: failure }) => `${task.title}: ${failure}`)
          .join(', ')
        const more = failedTasks.length > 5 ? ` ほか${failedTasks.length - 5}件` : ''
        const refreshFailure = refreshResult?.ok === false
          ? ` 一覧の再読込にも失敗しました: ${refreshResult.message}`
          : ''
        setError(`${doneTasks.length - failedTasks.length}件をアーカイブしました。${failedTasks.length}件に失敗しました: ${names}${more}${refreshFailure}`)
      } else if (refreshResult?.ok) {
        setError(null)
      }
    } finally {
      setArchivingAllDone(false)
    }
  }, [archivingAllDone, confirm, currentProject, load, tasks])

  const handleDelete = useCallback(
    (task: Task) => {
      void (async () => {
        if (!(await confirm(`「${task.title}」を削除しますか？この操作は元に戻せません。`))) return
        void api
          .deleteTask(task.id)
          .then(() => load())
          .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      })()
    },
    [confirm, load],
  )

  const tasksByStatus = useMemo(
    () =>
      Object.fromEntries(
        TASK_STATUSES.map((status) => [status, tasks.filter((task) => task.status === status && !task.archived)]),
      ) as Record<TaskStatus, Task[]>,
    [tasks],
  )

  return (
    <div className="page p-4 md:p-6">
      <div className="page-header mb-3 flex items-center justify-between gap-3 max-md:flex-col max-md:items-start">
        <div>
          <h1 className="text-2xl font-bold">Board</h1>
          {isGlobal && (
            <p className="page-subtitle mt-0.5 text-sm text-muted-foreground">
              全プロジェクト横断ビュー（読み取り専用）
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 max-md:w-full max-md:flex-wrap">
          <div className="flex items-center gap-2 max-md:flex-wrap" role="group" aria-label="Task card display name">
            <span className="text-sm text-muted-foreground">Display:</span>
            <div className="flex items-center rounded-md border p-0.5">
              <Button variant={displayMode === 'title' ? 'secondary' : 'ghost'} size="sm" aria-pressed={displayMode === 'title'} onClick={() => setBoardDisplayMode('title')}>Markdown heading</Button>
              <Button variant={displayMode === 'directory' ? 'secondary' : 'ghost'} size="sm" aria-pressed={displayMode === 'directory'} onClick={() => setBoardDisplayMode('directory')}>Directory name</Button>
            </div>
          </div>
          {!isGlobal && (
            <Button variant="outline" size="sm" className="cursor-pointer" onClick={handleNewTask}>
              <ListPlus />
              <span>New task</span>
            </Button>
          )}
        </div>
      </div>
      {(error ?? taskListError) && (
        <div className="error-banner my-2 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error ?? taskListError}
        </div>
      )}
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="board grid grid-cols-4 items-start gap-2.5 max-md:flex max-md:gap-3 max-md:overflow-x-auto max-md:pb-2">
          {(['todo', 'doing'] as const).map((status) => (
            <Column
              displayMode={displayMode}
              currentProjectName={currentProject}
              projects={registeredProjects}
              onOpenCodexSession={onOpenCodexSession}
              key={status}
              status={status}
              label={STATUS_LABELS[status]}
              tasks={tasksByStatus[status]}
              chatStatuses={taskChatStatuses}
              chatWorkingDirectories={taskChatWorkingDirectories}
              chatSessionIds={taskChatSessionIds}
              herdrOverview={herdrOverview}
              herdrOverviews={globalHerdrOverviews}
              onOpen={handleOpen}
              onArchive={handleArchive}
              onDelete={handleDelete}
              onStartChat={handleStartChat}
              onPreview={handlePreview}
              showProject={isGlobal}
              readonly={isGlobal}
            />
          ))}
          <WaitingColumn
            displayMode={displayMode}
            currentProjectName={currentProject}
            projects={registeredProjects}
            onOpenCodexSession={onOpenCodexSession}
            tasksByStatus={tasksByStatus}
            chatStatuses={taskChatStatuses}
            chatWorkingDirectories={taskChatWorkingDirectories}
            chatSessionIds={taskChatSessionIds}
            herdrOverview={herdrOverview}
            herdrOverviews={globalHerdrOverviews}
            onOpen={handleOpen}
            onArchive={handleArchive}
            onDelete={handleDelete}
            onStartChat={handleStartChat}
            onPreview={handlePreview}
            showProject={isGlobal}
            readonly={isGlobal}
          />
          <Column
            displayMode={displayMode}
            currentProjectName={currentProject}
            projects={registeredProjects}
            onOpenCodexSession={onOpenCodexSession}
            status="done"
            label={STATUS_LABELS.done}
            tasks={tasksByStatus.done}
            chatStatuses={taskChatStatuses}
            chatWorkingDirectories={taskChatWorkingDirectories}
            chatSessionIds={taskChatSessionIds}
            herdrOverview={herdrOverview}
            herdrOverviews={globalHerdrOverviews}
            onOpen={handleOpen}
            onArchive={handleArchive}
            onArchiveAll={handleArchiveAllDone}
            archivingAll={archivingAllDone}
            onDelete={handleDelete}
            onStartChat={handleStartChat}
            onPreview={handlePreview}
            showProject={isGlobal}
            readonly={isGlobal}
          />
        </div>
      </DndContext>
      <NewTaskDialog
        open={newTaskOpen}
        onOpenChange={setNewTaskOpen}
        onCreated={(t) => {
          void load()
          handleOpen(t)
        }}
        onError={(message) => setError(message)}
      />
      {taskMarkdownLoading && <div role="status" className="fixed inset-0 z-[100] grid place-items-center bg-black/40">Loading task.md…</div>}
      {taskMarkdown && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" onClick={() => setTaskMarkdown(null)}>
          <section role="dialog" aria-modal="true" aria-labelledby="task-markdown-title" className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-lg border bg-card p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <header className="mb-3 flex items-center justify-between gap-2">
              <h2 id="task-markdown-title" className="text-lg font-semibold">{taskMarkdown.task.title} — task.md</h2>
              <Button variant="ghost" size="sm" aria-label="Close task.md" onClick={() => setTaskMarkdown(null)}>Close</Button>
            </header>
            <div className="min-h-0 overflow-auto">
              <RichMarkdown
                text={taskMarkdown.content}
                relativeTo={`_tasks/${taskMarkdown.task.id}/task.md`}
                linkUrl={(resolved) => appUrl(projectUrlFor(taskMarkdown.task.project || currentProject, `/dashboard/files/${encodePath(resolved)}`))}
                imageUrl={(resolved) => {
                  const params = new URLSearchParams({ path: resolved })
                  const project = taskMarkdown.task.project || currentProject
                  if (project) params.set('project', project)
                  return appUrl(`/api/files/raw?${params.toString()}`)
                }}
                dataUrl={(resolved) => {
                  const params = new URLSearchParams({ path: resolved })
                  const project = taskMarkdown.task.project || currentProject
                  if (project) params.set('project', project)
                  return appUrl(`/api/files/raw?${params.toString()}`)
                }}
                preserveExtension
              />
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
