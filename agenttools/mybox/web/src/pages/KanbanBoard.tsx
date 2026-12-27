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
import { HerdrOverview, Task, TaskStatus, api } from '../api/client'
import { encodePath, getProject, projectUrl } from '../utils/routes'
import { Button } from '../components/ui/button'
import { NewTaskDialog } from '../components/NewTaskDialog'
import { useDialogs } from '../components/AppDialogs'
import { Archive, ListPlus, MoreVertical, ExternalLink, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DueBadge, PendingBadge, ProjectBadge, TagBadge } from '../components/badges'
import { StatusBadge } from '../components/herdr-status'
import { TaskProgress } from '../components/TaskProgress'
import { extractMarkdownTaskProgress } from '../utils/markdown'
import { taskAgentName } from '../utils/herdr-file-agent'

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

interface TaskCardProps {
  task: Task
  herdrOverview?: HerdrOverview | null
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function TaskCard({ task, herdrOverview, onOpen, onArchive, onDelete, showProject, readonly }: TaskCardProps) {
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
  const taskProgress = extractMarkdownTaskProgress(task.body ?? '')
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
            {task.title}
          </Button>
        </div>
        {!readonly && (
          <div className="relative shrink-0">
            <Button
              variant="ghost"
              size="xs"
              className="h-5 w-5 p-0 opacity-50 hover:opacity-100"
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
      <div className="board-card-meta mt-1.5 flex flex-wrap gap-1">
        {showProject && task.project && <ProjectBadge>{task.project}</ProjectBadge>}
        {agent && (
          <span data-testid="task-agent-status" title={`Agent ${agent.name}`}>
            <StatusBadge status={agent.status} />
          </span>
        )}
        {task.due && <DueBadge due={task.due} dueClass={dueClass(task.due)} />}
        {(task.tags ?? []).slice(0, 3).map((t) => (
          <TagBadge key={t}>{t}</TagBadge>
        ))}
      </div>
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
  status: TaskStatus
  label: string
  tasks: Task[]
  herdrOverview?: HerdrOverview | null
  herdrOverviews?: Readonly<Record<string, HerdrOverview>>
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function Column({
  status,
  label,
  tasks,
  herdrOverview,
  herdrOverviews,
  onOpen,
  onArchive,
  onDelete,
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
        {label}
        <span className="muted text-muted-foreground">{tasks.length}</span>
      </h2>
      <div className="board-column-body flex flex-col gap-2">
        {tasks.map((t) => (
          <TaskCard
            key={`${t.project ?? ''}/${t.id}`}
            task={t}
            herdrOverview={showProject ? herdrOverviews?.[t.project ?? ''] : herdrOverview}
            onOpen={onOpen}
            onArchive={onArchive}
            onDelete={onDelete}
            showProject={showProject}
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
  status: TaskStatus
  tasks: Task[]
  herdrOverview?: HerdrOverview | null
  herdrOverviews?: Readonly<Record<string, HerdrOverview>>
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function WaitingSection({
  status,
  tasks,
  herdrOverview,
  herdrOverviews,
  onOpen,
  onArchive,
  onDelete,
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
            herdrOverview={showProject ? herdrOverviews?.[task.project ?? ''] : herdrOverview}
            onOpen={onOpen}
            onArchive={onArchive}
            onDelete={onDelete}
            showProject={showProject}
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
  tasksByStatus: Readonly<Record<TaskStatus, Task[]>>
  herdrOverview?: HerdrOverview | null
  herdrOverviews?: Readonly<Record<string, HerdrOverview>>
  onOpen: (task: Task) => void
  onArchive?: (task: Task) => void
  onDelete?: (task: Task) => void
  showProject?: boolean
  readonly?: boolean
}

function WaitingColumn({
  tasksByStatus,
  herdrOverview,
  herdrOverviews,
  onOpen,
  onArchive,
  onDelete,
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
            herdrOverview={herdrOverview}
            herdrOverviews={herdrOverviews}
            onOpen={onOpen}
            onArchive={onArchive}
            onDelete={onDelete}
            showProject={showProject}
            readonly={readonly}
          />
        ))}
      </div>
    </div>
  )
}

export function KanbanBoard({ herdrOverview }: { herdrOverview?: HerdrOverview | null }) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [globalHerdrOverviews, setGlobalHerdrOverviews] = useState<Record<string, HerdrOverview>>({})
  const [error, setError] = useState<string | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const navigate = useNavigate()
  const { confirm } = useDialogs()
  const currentProject = getProject()
  const isGlobal = !currentProject  // プロジェクト未選択 = 全プロジェクト横断モード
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

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  const load = useCallback(() => {
    void api
      .listTasks({})
      .then(setTasks)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [])

  // プロジェクトBoard ⇔ 全プロジェクト横断Board は同一コンポーネントの再利用になるため、
  // currentProject の変化を監視して再取得する（さもないと前のスコープのタスクが残る）
  useEffect(() => {
    setTasks([])
    setError(null)
    load()
  }, [load, currentProject])

  useEffect(() => {
    if (!isGlobal) {
      setGlobalHerdrOverviews({})
      return
    }

    let cancelled = false
    const refresh = async () => {
      const entries = await Promise.all(
        globalProjects.map(async (project) => {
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
  }, [globalProjects, isGlobal])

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
      <div className="page-header mb-3 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Board</h1>
          {isGlobal && (
            <p className="page-subtitle mt-0.5 text-sm text-muted-foreground">
              全プロジェクト横断ビュー（読み取り専用）
            </p>
          )}
        </div>
        {!isGlobal && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="cursor-pointer" onClick={handleNewTask}>
              <ListPlus />
              <span>New task</span>
            </Button>
          </div>
        )}
      </div>
      {error && (
        <div className="error-banner my-2 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="board grid grid-cols-4 items-start gap-2.5 max-md:flex max-md:gap-3 max-md:overflow-x-auto max-md:pb-2">
          {(['todo', 'doing'] as const).map((status) => (
            <Column
              key={status}
              status={status}
              label={STATUS_LABELS[status]}
              tasks={tasksByStatus[status]}
              herdrOverview={herdrOverview}
              herdrOverviews={globalHerdrOverviews}
              onOpen={handleOpen}
              onArchive={handleArchive}
              onDelete={handleDelete}
              showProject={isGlobal}
              readonly={isGlobal}
            />
          ))}
          <WaitingColumn
            tasksByStatus={tasksByStatus}
            herdrOverview={herdrOverview}
            herdrOverviews={globalHerdrOverviews}
            onOpen={handleOpen}
            onArchive={handleArchive}
            onDelete={handleDelete}
            showProject={isGlobal}
            readonly={isGlobal}
          />
          <Column
            status="done"
            label={STATUS_LABELS.done}
            tasks={tasksByStatus.done}
            herdrOverview={herdrOverview}
            herdrOverviews={globalHerdrOverviews}
            onOpen={handleOpen}
            onArchive={handleArchive}
            onDelete={handleDelete}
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
    </div>
  )
}
