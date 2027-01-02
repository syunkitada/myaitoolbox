import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Activity, Bot, Box, Boxes, CalendarClock, Check, ChevronDown, Cpu, GitBranch, HardDrive, MemoryStick, MessageSquareText, Sparkles, SquareKanban, X } from 'lucide-react'
import { api, CodexActiveSession, Meta, Project, ProjectStatsMetric, Stats, StatsCodexLimitWindow, StatsCodexUsage } from '../api/client'
import { clearProject, dirName, encodePath, getProject, projectUrlFor, setProject } from '../utils/routes'
import type { HerdrAgent, HerdrOverview, ProjectGitStatus } from '../api/client'
import { CODEX_SESSIONS_DELETED_EVENT, type CodexSessionsDeletedDetail } from '../lib/codex-session-events'
import { hasTaskFile, taskDirectoryForFilePath, taskFilePathForAgent } from '../utils/herdr-file-agent'
import { statusDotClass } from './herdr-status'
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar'
import { Separator } from '@/components/ui/separator'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible'
import { highestPriorityAgentStatus, normalizeAgentStatus, projectAgentsFor, summarizeAgentStatuses } from '../utils/agent-sidebar-status'
import { CodexThreadStatus } from './CodexChat'

interface SidebarProps {
  meta: Meta | null
  project: string
  herdr: HerdrOverview | null
  gitStatus: Record<string, ProjectGitStatus>
  codexSessionStatus?: { project: string; status: string } | null
  myboxFocusedPaneId?: string | null
  agentSidebarOpen?: boolean
  onOpenCodexSession?: (project: string, threadId: string) => void
  onCodexAttentionStatusChange?: (status: string | null) => void
}

const STATS_REFRESH_INTERVAL_MS = 5000
const PROJECT_STATS_REFRESH_INTERVAL_MS = 30000
const CODEX_SESSIONS_REFRESH_INTERVAL_MS = 15000
const CODEX_SIDEBAR_STATE_KEY = 'mybox.codex.sidebar-sessions.v1'

interface CodexSidebarState {
  active: CodexActiveSession[]
  pending: CodexActiveSession[]
  acknowledged: CodexActiveSession[]
  deletedSessionKeys: string[]
  lastPolledAt: number
}

const CODEX_DELETED_SESSION_KEY_LIMIT = 2048

interface CodexSidebarSession extends CodexActiveSession {
  unconfirmed: boolean
  stale: boolean
}

function codexSessionKey(session: CodexActiveSession): string {
  return `${session.project}\0${session.thread.thread_id}`
}

function parseCodexSidebarSessions(value: unknown): CodexActiveSession[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is CodexActiveSession => {
    if (entry === null || typeof entry !== 'object') return false
    const session = entry as Partial<CodexActiveSession>
    const thread = session.thread as Partial<CodexActiveSession['thread']> | null | undefined
    return typeof session.project === 'string'
      && thread !== null
      && typeof thread === 'object'
      && typeof thread.thread_id === 'string'
      && typeof thread.status === 'string'
      && typeof thread.updated_at === 'number'
  })
}

function parseCodexSidebarState(value: unknown): CodexSidebarState {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const deletedSessionKeys = Array.isArray(record.deletedSessionKeys)
    ? record.deletedSessionKeys.filter((key): key is string => typeof key === 'string')
    : []
  return {
    active: parseCodexSidebarSessions(record.active),
    pending: parseCodexSidebarSessions(record.pending),
    acknowledged: parseCodexSidebarSessions(record.acknowledged),
    deletedSessionKeys: [...new Set(deletedSessionKeys)].slice(-CODEX_DELETED_SESSION_KEY_LIMIT),
    lastPolledAt: typeof record.lastPolledAt === 'number' ? record.lastPolledAt : 0,
  }
}

function readCodexSidebarState(): CodexSidebarState | null {
  try {
    const raw = window.localStorage.getItem(CODEX_SIDEBAR_STATE_KEY)
    if (!raw) return null
    return parseCodexSidebarState(JSON.parse(raw) as unknown)
  } catch {
    return null
  }
}

function loadCodexSidebarState(): CodexSidebarState {
  return readCodexSidebarState() ?? {
    active: [],
    pending: [],
    acknowledged: [],
    deletedSessionKeys: [],
    lastPolledAt: 0,
  }
}

function persistCodexSidebarState(state: CodexSidebarState): void {
  try {
    window.localStorage.setItem(CODEX_SIDEBAR_STATE_KEY, JSON.stringify(state))
  } catch {
    // Sidebar statuses still work for this page when browser storage is unavailable.
  }
}

function isActiveCodexSession(status: string): boolean {
  const normalized = status.trim().toLowerCase().replace(/[\s_-]/g, '')
  return [
    'active',
    'inprogress',
    'running',
    'input',
    'waitingonuserinput',
    'needsinput',
    'blocked',
    'waitingonapproval',
    'needsapproval',
    'approvalrequired',
  ].includes(normalized)
}

function isProjectPathWithin(parentPath: string, candidatePath: string): boolean {
  const normalize = (path: string) => {
    const isWindowsPath = /^[a-z]:[\\/]|^\\\\/i.test(path)
    const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
    return isWindowsPath ? normalized.toLowerCase() : normalized
  }
  const parent = normalize(parentPath)
  const candidate = normalize(candidatePath)
  return candidate === parent || candidate.startsWith(parent.endsWith('/') ? parent : `${parent}/`)
}

function projectNamesWithin(projectName: string, projects: Project[]): Set<string> {
  const parent = projects.find((candidate) => candidate.name === projectName)
  if (!parent) return new Set([projectName])
  return new Set(
    projects
      .filter((candidate) => isProjectPathWithin(parent.path, candidate.path))
      .map((candidate) => candidate.name),
  )
}

function useActiveCodexSessions(projects: string[]): {
  sessions: CodexSidebarSession[]
  acknowledge: (project: string, threadId: string) => void
} {
  const [sidebarState, setSidebarState] = useState<CodexSidebarState>(loadCodexSidebarState)
  const [staleSessionKeys, setStaleSessionKeys] = useState<string[]>(() => {
    const stale = sidebarState.active.length > 0
      && (sidebarState.lastPolledAt === 0
        || Date.now() / 1000 - sidebarState.lastPolledAt > CODEX_SESSIONS_REFRESH_INTERVAL_MS / 1000)
    return stale ? sidebarState.active.map(codexSessionKey) : []
  })
  const sidebarStateRef = useRef(sidebarState)
  const deletedSessionKeysRef = useRef(new Set(sidebarState.deletedSessionKeys))
  const projectKey = projects.join('\0')

  const updateSidebarState = useCallback((update: (current: CodexSidebarState) => CodexSidebarState) => {
    const current = readCodexSidebarState() ?? sidebarStateRef.current
    const next = update(current)
    sidebarStateRef.current = next
    deletedSessionKeysRef.current = new Set(next.deletedSessionKeys)
    setSidebarState(next)
    persistCodexSidebarState(next)
  }, [])

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== CODEX_SIDEBAR_STATE_KEY && event.key !== null) return
      const next = loadCodexSidebarState()
      sidebarStateRef.current = next
      deletedSessionKeysRef.current = new Set(next.deletedSessionKeys)
      setSidebarState(next)
      const isStale = next.active.length > 0
        && (next.lastPolledAt === 0
          || Date.now() / 1000 - next.lastPolledAt > CODEX_SESSIONS_REFRESH_INTERVAL_MS / 1000)
      setStaleSessionKeys(isStale ? next.active.map(codexSessionKey) : [])
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [])

  const acknowledge = useCallback((project: string, threadId: string) => {
    const key = `${project}\0${threadId}`
    updateSidebarState((current) => {
      const confirmed = current.pending.find((session) => codexSessionKey(session) === key)
      if (!confirmed) return current
      const acknowledged = new Map(current.acknowledged.map((session) => [codexSessionKey(session), session]))
      acknowledged.set(key, confirmed)
      return {
        ...current,
        pending: current.pending.filter((session) => codexSessionKey(session) !== key),
        acknowledged: [...acknowledged.values()],
      }
    })
  }, [updateSidebarState])

  useEffect(() => {
    const handleDeleted = (event: Event) => {
      const { project, threadIds } = (event as CustomEvent<CodexSessionsDeletedDetail>).detail ?? {}
      if (!project || !Array.isArray(threadIds)) return
      const deletedKeys = new Set(threadIds.map((threadId) => `${project}\0${threadId}`))
      deletedKeys.forEach((key) => deletedSessionKeysRef.current.add(key))
      setStaleSessionKeys((current) => current.filter((key) => !deletedKeys.has(key)))
      updateSidebarState((current) => ({
        ...current,
        deletedSessionKeys: [...new Set([...current.deletedSessionKeys, ...deletedKeys])].slice(-CODEX_DELETED_SESSION_KEY_LIMIT),
        active: current.active.filter((session) => !deletedKeys.has(codexSessionKey(session))),
        pending: current.pending.filter((session) => !deletedKeys.has(codexSessionKey(session))),
        acknowledged: current.acknowledged.filter((session) => !deletedKeys.has(codexSessionKey(session))),
      }))
    }
    window.addEventListener(CODEX_SESSIONS_DELETED_EVENT, handleDeleted)
    return () => window.removeEventListener(CODEX_SESSIONS_DELETED_EVENT, handleDeleted)
  }, [updateSidebarState])

  useEffect(() => {
    const projectNames = projectKey ? projectKey.split('\0') : []
    let cancelled = false
    let loading = false

    if (projectNames.length === 0) return

    const refresh = async () => {
      if (loading) return
      loading = true
      try {
        const requestStartedAt = Math.floor(Date.now() / 1000)
        const current = sidebarStateRef.current
        const since = Math.max(0, (current.lastPolledAt || requestStartedAt) - 2)
        const result = await api.listActiveCodexSessions(since)
        if (cancelled) return
        const archivedKeys = new Set((result.archived_sessions ?? []).map((session) => `${session.project}\0${session.session_id}`))
        const returnedKeys = new Set(result.sessions.map(codexSessionKey))
        const staleKeys = result.truncated
          ? sidebarStateRef.current.active
            .map(codexSessionKey)
            .filter((key) => !deletedSessionKeysRef.current.has(key) && !archivedKeys.has(key) && !returnedKeys.has(key))
          : []
        setStaleSessionKeys(staleKeys)
        updateSidebarState((current) => {
          const deletedKeys = new Set(current.deletedSessionKeys)
          const sessions = result.sessions.filter((session) => !deletedKeys.has(codexSessionKey(session)) && !archivedKeys.has(codexSessionKey(session)))
          const active = sessions.filter(({ thread }) => isActiveCodexSession(thread.status))
          const activeKeys = new Set(active.map(codexSessionKey))
          const terminal = sessions.filter(({ thread }) => !isActiveCodexSession(thread.status))
          const terminalKeys = new Set(terminal.map(codexSessionKey))
          const previousActive = current.active.filter((session) => !deletedKeys.has(codexSessionKey(session)) && !archivedKeys.has(codexSessionKey(session)))
          const previousActiveByKey = new Map(previousActive.map((session) => [codexSessionKey(session), session]))
          const pendingByKey = new Map(current.pending
            .filter((session) => !deletedKeys.has(codexSessionKey(session)) && !archivedKeys.has(codexSessionKey(session)))
            .map((session) => [codexSessionKey(session), session]))
          const acknowledgedByKey = new Map(current.acknowledged
            .filter((session) => !deletedKeys.has(codexSessionKey(session)) && !archivedKeys.has(codexSessionKey(session)))
            .map((session) => [codexSessionKey(session), session]))

          active.forEach((session) => {
            const key = codexSessionKey(session)
            pendingByKey.delete(key)
            acknowledgedByKey.delete(key)
          })
          terminal.forEach((session) => {
            const key = codexSessionKey(session)
            if (acknowledgedByKey.has(key)) {
              acknowledgedByKey.set(key, session)
            } else {
              pendingByKey.set(key, session)
            }
          })
          if (!result.truncated) {
            previousActive.forEach((session) => {
              const key = codexSessionKey(session)
              if (!activeKeys.has(key) && !terminalKeys.has(key) && !acknowledgedByKey.has(key)) {
                pendingByKey.set(key, {
                  ...session,
                  thread: { ...session.thread, status: 'completed' },
                })
              }
            })
          }

          const nextActive = result.truncated
            ? [...previousActiveByKey.values(), ...active]
            : active
          const uniqueActive = [...new Map(nextActive.map((session) => [codexSessionKey(session), session])).values()]
          const recentAcknowledgements = [...acknowledgedByKey.values()]
            .filter((session) => session.thread.updated_at >= since)
          return {
            active: uniqueActive,
            pending: [...pendingByKey.values()],
            acknowledged: recentAcknowledgements,
            deletedSessionKeys: current.deletedSessionKeys,
            lastPolledAt: requestStartedAt,
          }
        })
      } catch {
        // Keep the latest known statuses when app-server polling is temporarily unavailable.
        if (!cancelled) setStaleSessionKeys(sidebarStateRef.current.active.map(codexSessionKey))
      } finally {
        loading = false
      }
    }

    void refresh()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, CODEX_SESSIONS_REFRESH_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [projectKey, updateSidebarState])

  const sessions: CodexSidebarSession[] = [
    ...sidebarState.active.map((session) => ({
      ...session,
      unconfirmed: false,
      stale: staleSessionKeys.includes(codexSessionKey(session)),
    })),
    ...sidebarState.pending.map((session) => ({ ...session, unconfirmed: true, stale: false })),
  ]
  return { sessions, acknowledge }
}

function clampUsage(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

function usageBarColor(value: number): string {
  if (value >= 90) return 'bg-red-500'
  if (value >= 70) return 'bg-amber-500'
  return 'bg-emerald-500'
}

function formatSidebarBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unit = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** unit
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`
}

function useSidebarStats() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const requestSeq = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    try {
      const next = await api.getStats()
      if (seq !== requestSeq.current) return
      setStats(next)
      setError(false)
    } catch {
      if (seq !== requestSeq.current) return
      setError(true)
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, STATS_REFRESH_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      requestSeq.current += 1
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  return { stats, loading, error }
}

function useProjectSidebarStats(projectKey: string): Record<string, ProjectStatsMetric[]> {
  const [statsByProject, setStatsByProject] = useState<Record<string, ProjectStatsMetric[]>>({})

  useEffect(() => {
    let active = true
    let requestSeq = 0
    const projects = projectKey ? projectKey.split('\0') : []
    setStatsByProject({})
    if (projects.length === 0) return

    const refresh = async () => {
      const seq = ++requestSeq
      if (typeof api.getProjectStats !== 'function') return
      const results = await Promise.all(projects.map(async (project) => {
        try {
          const result = await api.getProjectStats(project)
          return [project, result.metrics.filter((metric) => metric.show_in_sidebar)] as const
        } catch {
          return [project, []] as const
        }
      }))
      if (!active || seq !== requestSeq) return
      setStatsByProject(Object.fromEntries(results))
    }
    void refresh()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, PROJECT_STATS_REFRESH_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      requestSeq += 1
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [projectKey])

  return statsByProject
}

function ProjectSidebarStats({ metrics, project }: { metrics: ProjectStatsMetric[]; project: string }) {
  if (metrics.length === 0) return null
  const colorClass = (color?: ProjectStatsMetric['color']) => {
    if (color === 'green') return 'text-emerald-500'
    if (color === 'orange') return 'text-orange-500'
    if (color === 'red') return 'text-red-500'
    return 'text-sidebar-foreground/75'
  }
  return (
    <div className="flex flex-col gap-1 px-3 pb-2 pl-9" data-testid={`sidebar-project-stats-${project}`}>
      {metrics.map((metric) => {
        const value = metric.type === 'number' ? `${metric.value}${metric.unit ?? ''}` : String(metric.value)
        const text = metric.label ? `${metric.label}: ${value}` : value
        return (
          <div key={metric.id} className={`truncate text-[11px] ${colorClass(metric.color)}`} title={text}>
            {text}
          </div>
        )
      })}
    </div>
  )
}

function SidebarMetric({
  icon,
  label,
  percent,
  detail,
}: {
  icon: ReactNode
  label: string
  percent: number | null
  detail?: string
}) {
  const available = percent !== null && Number.isFinite(percent)
  const safePercent = available ? clampUsage(percent) : 0
  const value = available ? `${safePercent.toFixed(0)}%` : '—'
  const description = `${label}: ${value}${detail ? ` (${detail})` : ''}`

  return (
    <div
      className="flex min-w-0 items-center gap-1 text-[11px]"
      data-testid={`sidebar-stat-${label.toLowerCase().replaceAll(' ', '-')}`}
      title={description}
      aria-label={description}
    >
      <span className="shrink-0 text-sidebar-foreground/75">{icon}</span>
      <span className="truncate text-sidebar-foreground/75">{label}</span>
      <span
        className={`size-1.5 shrink-0 rounded-full ${usageBarColor(safePercent)}`}
        aria-hidden="true"
      />
      <span className="shrink-0 font-medium tabular-nums">{value}</span>
    </div>
  )
}

function codexWindowLabel(minutes?: number): string {
  switch (minutes) {
    case 60:
      return '1h'
    case 300:
      return '5h'
    case 1440:
      return '1d'
    case 10080:
      return '1w'
    case 43200:
      return '1mo'
    case 525600:
      return '1y'
    default:
      return minutes ? `${minutes}m` : 'quota'
  }
}

function formatResetIn(resetsAt?: number | null): string | undefined {
  if (!resetsAt || !Number.isFinite(resetsAt)) return undefined
  const ms = Math.max(0, resetsAt * 1000 - Date.now())
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor((ms % 3600000) / 60000)
  if (hours >= 24) return `resets in ${Math.floor(hours / 24)}d ${hours % 24}h`
  if (hours > 0) return `resets in ${hours}h ${minutes}m`
  return `resets in ${minutes}m`
}

function codexQuotaMetrics(usage?: StatsCodexUsage | null): { label: string; percent: number | null; detail?: string }[] {
  if (!usage?.available) return []
  const limit = usage.limits.find((item) => item.primary || item.secondary)
  if (!limit) return []
  const windows: StatsCodexLimitWindow[] = []
  if (limit.primary) windows.push(limit.primary)
  if (limit.secondary) windows.push(limit.secondary)
  return windows.map((window) => ({
    label: `Codex ${codexWindowLabel(window.window_minutes)}`,
    percent: window.used_percent,
    detail: formatResetIn(window.resets_at),
  }))
}

function SidebarStatsSummary({ stats, loading, error }: ReturnType<typeof useSidebarStats>) {
  if (!stats && loading) {
    return (
      <div className="sidebar-stats-summary flex gap-3 px-2 pt-1 pb-2" data-testid="sidebar-stats-summary">
        {[0, 1, 2].map((item) => (
          <div key={item} className="h-3 min-w-0 flex-1 animate-pulse rounded bg-sidebar-border/70" aria-hidden="true" />
        ))}
      </div>
    )
  }

  if (!stats) {
    return (
      <div className="sidebar-stats-summary px-2 pt-1 pb-2 text-[11px] text-sidebar-foreground/55" data-testid="sidebar-stats-summary">
        System stats unavailable.
      </div>
    )
  }

  const cpu = stats.cpu.length
    ? stats.cpu.reduce((sum, core) => sum + core.usage_percent, 0) / stats.cpu.length
    : null
  const disk = stats.disks.find((item) => item.mount_point === '/') ?? stats.disks[0]
  const codexMetrics = codexQuotaMetrics(stats.codex_usage)

  return (
    <div
      className="sidebar-stats-summary flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pt-1 pb-2"
      data-testid="sidebar-stats-summary"
      title="Updates every 5 seconds"
    >
      <SidebarMetric icon={<Cpu className="size-3 shrink-0" />} label="CPU" percent={cpu} />
      <SidebarMetric
        icon={<MemoryStick className="size-3 shrink-0" />}
        label="RAM"
        percent={stats.memory.usage_percent}
        detail={`${formatSidebarBytes(stats.memory.used)} / ${formatSidebarBytes(stats.memory.total)}`}
      />
      <SidebarMetric
        icon={<HardDrive className="size-3 shrink-0" />}
        label="Disk"
        percent={disk?.usage_percent ?? null}
        detail={
          disk
            ? `${disk.mount_point}: ${formatSidebarBytes(disk.used)} / ${formatSidebarBytes(disk.total)}`
            : 'No disk data'
        }
      />
      {codexMetrics.map((metric, i) => (
        <SidebarMetric
          key={metric.label}
          icon={i === 0 ? <Sparkles className="size-3 shrink-0" /> : <span className="w-3 shrink-0" />}
          label={metric.label}
          percent={metric.percent}
          detail={metric.detail}
        />
      ))}
      {error && (
        <span className="shrink-0 text-[10px] text-sidebar-foreground/50" title="Last update failed">
          !
        </span>
      )}
    </div>
  )
}

function focusAgentLabel(agent: HerdrAgent | undefined, fallback: string | null): string {
  if (agent) return `${agent.name} (${agent.pane_id})`
  return fallback ?? 'None'
}

function SidebarFocusDebug({
  project,
  herdr,
  myboxFocusedPaneId,
  agentSidebarOpen,
}: {
  project: string
  herdr: HerdrOverview | null
  myboxFocusedPaneId: string | null
  agentSidebarOpen: boolean
}) {
  const available = herdr?.available === true
  const agents = available ? projectAgentsFor(herdr, project) : []
  const myboxAgent = agents.find((agent) => agent.pane_id === myboxFocusedPaneId)
  const herdrFocusedAgents = agents.filter((agent) => agent.focused)
  const syncState = !available
    ? 'Unavailable'
    : !myboxFocusedPaneId
      ? herdrFocusedAgents.length > 0 ? 'Herdr focus only' : 'No focus'
      : myboxAgent?.focused
        ? 'Synchronized'
        : myboxAgent
          ? 'Mismatch'
          : 'Selected agent unavailable'

  return (
    <li className="px-1" data-testid="sidebar-focus-debug">
      <Collapsible defaultOpen={false} className="w-full">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="group flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] text-sidebar-foreground/75 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            data-testid="sidebar-focus-debug-toggle"
          >
            <ChevronDown className="size-3.5 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-180" />
            <span className="truncate font-medium">Focus debug</span>
            <span className="ml-auto truncate text-[10px] opacity-70">{syncState}</span>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div
            className="mt-1 grid gap-1 rounded-md border border-sidebar-border/60 bg-sidebar-accent/30 px-2 py-1.5 text-[10px]"
            data-testid="sidebar-focus-debug-content"
          >
            <div className="flex min-w-0 justify-between gap-2">
              <span className="text-sidebar-foreground/60">Mybox selected</span>
              <span className="truncate font-mono text-right">{focusAgentLabel(myboxAgent, myboxFocusedPaneId)}</span>
            </div>
            <div className="flex min-w-0 justify-between gap-2">
              <span className="text-sidebar-foreground/60">Herdr focused</span>
              <span className="truncate font-mono text-right">
                {herdrFocusedAgents.length > 0
                  ? herdrFocusedAgents.map((agent) => focusAgentLabel(agent, null)).join(', ')
                  : 'None'}
              </span>
            </div>
            <div className="flex min-w-0 justify-between gap-2">
              <span className="text-sidebar-foreground/60">Focus sync</span>
              <span>{syncState}</span>
            </div>
            <div className="flex min-w-0 justify-between gap-2">
              <span className="text-sidebar-foreground/60">Agent sidebar</span>
              <span>{agentSidebarOpen ? 'Open' : 'Closed'}</span>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

export function AppSidebar({ meta, project, herdr, gitStatus, codexSessionStatus = null, myboxFocusedPaneId = null, agentSidebarOpen = false, onOpenCodexSession, onCodexAttentionStatusChange }: SidebarProps) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { setOpenMobile, state } = useSidebar()
  const collapsed = state === 'collapsed'
  const sidebarStats = useSidebarStats()
  const projectKey = meta?.projects?.join('\0') ?? ''
  const projectSidebarStats = useProjectSidebarStats(projectKey)
  const [registeredProjects, setRegisteredProjects] = useState<Project[]>([])
  useEffect(() => {
    let cancelled = false
    let loading = false
    const projectNames = new Set(projectKey ? projectKey.split('\0') : [])
    if (projectNames.size === 0 || typeof api.listProjects !== 'function') {
      setRegisteredProjects([])
      return
    }
    setRegisteredProjects([])
    const refresh = async () => {
      if (loading) return
      loading = true
      try {
        const projects = await api.listProjects()
        if (!cancelled) setRegisteredProjects(projects.filter(({ name }) => projectNames.has(name)))
      } catch {
        // Keep the last successful mapping and retry on the next refresh.
      } finally {
        loading = false
      }
    }
    void refresh()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, CODEX_SESSIONS_REFRESH_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [projectKey])
  const codexSidebarSessions = useActiveCodexSessions(meta?.projects ?? [])
  useEffect(() => {
    const statuses = codexSidebarSessions.sessions.map(({ thread }) => thread.status)
    const attentionStatuses = statuses.filter((status) => ['blocked', 'input'].includes(normalizeAgentStatus(status)))
    const highestAttentionStatus = highestPriorityAgentStatus(attentionStatuses)
    const attentionStatus = attentionStatuses.length > 0 ? highestAttentionStatus : null
    onCodexAttentionStatusChange?.(attentionStatus)
  }, [codexSidebarSessions.sessions, onCodexAttentionStatusChange])
  const agentNavigationRequestRef = useRef(0)

  const handleNav = () => {
    setOpenMobile(false)
  }

  const workspaceStatus = (name: string): string | null =>
    herdr?.workspaces.find((w) => w.label === name)?.agent_status ?? null
  const herdrAgents = herdr?.panes_available === false ? [] : (herdr?.agents ?? [])

  // workspaceProject maps a herdr workspace to a known project label, so an
  // agent can be opened in the Herdr tab of the project its workspace belongs
  // to rather than always the currently-active project.
  const workspaceProject = (workspaceId?: string): string | null => {
    if (!workspaceId) return null
    const ws = herdr?.workspaces.find((w) => w.workspace_id === workspaceId)
    const label = ws?.label
    return label && meta?.projects?.includes(label) ? label : null
  }

  // openAgent opens the agent's linked task file in the Files tab when the
  // agent belongs to a task directory (_tasks/<dir>/...); otherwise it opens
  // the Herdr tab of the agent's own workspace project (when it maps to a
  // known project) or falls back to the current/default project, with the
  // agent's operation panel pre-opened.
  const openAgent = async (agent: HerdrAgent, fallbackProject?: string) => {
    const requestId = ++agentNavigationRequestRef.current
    const agentProject =
      workspaceProject(agent.workspace_id) ||
      (fallbackProject && meta?.projects?.includes(fallbackProject) ? fallbackProject : null) ||
      project ||
      meta?.default_project ||
      meta?.projects?.[0] ||
      ''
    if (!agentProject) return
    handleNav()
    // Resolve task agents from the stable task metadata in the herdr overview;
    // legacy responses fall back to the tab label inside the helper.
    if (agent.task_id || agent.custom_name) {
      const filePath = taskFilePathForAgent(agent, herdr?.panes ?? [], herdr?.tabs ?? [])
      if (filePath) {
        try {
          const entries = await api.listFiles({
            path: taskDirectoryForFilePath(filePath),
            showHidden: true,
            project: agentProject,
          })
          if (requestId !== agentNavigationRequestRef.current) return
          if (hasTaskFile(entries, filePath)) {
            navigate(projectUrlFor(agentProject, `/dashboard/files/${encodePath(filePath)}`))
            return
          }
        } catch {
          if (requestId !== agentNavigationRequestRef.current) return
          // Fall back to the Herdr tab when the linked task file is unavailable.
        }
      }
    }
    if (requestId !== agentNavigationRequestRef.current) return
    navigate(`${projectUrlFor(agentProject, '/herdr')}?agent=${encodeURIComponent(agent.pane_id)}`)
  }

  return (
    <Sidebar collapsible="icon" className="border-r">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              onClick={() => clearProject(navigate)}
              aria-label="Go to top"
              tooltip="mybox"
              className="cursor-pointer"
            >
              <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <Box className="size-4" />
              </div>
              <span className="truncate text-base font-semibold">mybox</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent className="gap-1">
        <SidebarMenu className="sidebar-nav mt-1">
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="Projects" isActive={pathname === '/projects'}>
              <NavLink to="/projects" end onClick={handleNav}>
                <Boxes />
                <span>Projects</span>
              </NavLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="Board" isActive={pathname === '/board'}>
              <NavLink to="/board" end onClick={handleNav}>
                <SquareKanban />
                <span>Board</span>
              </NavLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="Stats" isActive={pathname === '/stats'}>
              <NavLink to="/stats" end onClick={handleNav}>
                <Activity />
                <span>Stats</span>
              </NavLink>
            </SidebarMenuButton>
            {!collapsed && <SidebarStatsSummary {...sidebarStats} />}
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="Agent cron" isActive={pathname === '/agent-crons'}>
              <NavLink to="/agent-crons" end onClick={handleNav}>
                <CalendarClock />
                <span>Agent cron</span>
              </NavLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        <Separator className="mx-2 my-1 group-data-[collapsible=icon]:mx-3" />

        <SidebarMenu className="sidebar-projects mt-1 pb-2">
          {(meta?.projects ?? []).map((p) => {
            const gs = gitStatus[p]
            const projectsInBranch = projectNamesWithin(p, registeredProjects)
            const codexSessions = codexSidebarSessions.sessions.filter((session) => projectsInBranch.has(session.project))
            const projectAgents = projectAgentsFor(herdr, p)
            const herdrWorkspaceStatus = workspaceStatus(p)
            const liveCodexStatus = codexSessionStatus && projectsInBranch.has(codexSessionStatus.project)
              ? codexSessionStatus.status
              : null
            const externalStatuses = [
              ...(herdrWorkspaceStatus ? [herdrWorkspaceStatus] : []),
              ...codexSessions.map(({ thread }) => thread.status),
              ...(liveCodexStatus ? [liveCodexStatus] : []),
            ]
            const combinedExternalStatus = highestPriorityAgentStatus(externalStatuses)
            const summarizedStatus = summarizeAgentStatuses(
              projectAgents,
              combinedExternalStatus === 'unknown' ? null : combinedExternalStatus,
            ).status
            const hasWorkingStatus = [
              ...projectAgents.map((agent) => agent.status),
              ...externalStatuses,
            ].some((agentStatus) => normalizeAgentStatus(agentStatus) === 'working')
            // Show ongoing work on the project dot even while a previous completion awaits acknowledgement.
            const status = summarizedStatus === 'done' && hasWorkingStatus ? 'working' : summarizedStatus
            return (
              <SidebarMenuItem key={p}>
                <SidebarMenuButton
                  onClick={() => {
                    handleNav()
                    if (p !== getProject()) setProject(p, navigate)
                  }}
                  isActive={project === p}
                  tooltip={status ? `${p} (${status})` : p}
                  className="cursor-pointer"
                >
                  <Box />
                  <span className="truncate">{p}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    {gs?.dirty && (
                      <span
                        className="git-status flex items-center text-amber-500"
                        role="img"
                        aria-label={`git: ${gs.staged} staged, ${gs.modified} modified, ${gs.untracked} untracked`}
                        title={`git: ${gs.staged} staged, ${gs.modified} modified, ${gs.untracked} untracked`}
                      >
                        <GitBranch className="size-3.5" />
                      </span>
                    )}
                    <span
                      className={`project-ai-status inline-block size-2 shrink-0 rounded-full ${statusDotClass(status)} ${status === 'working' ? 'animate-pulse' : ''}`}
                      role="img"
                      aria-label={`Project AI status ${status}`}
                      title={`Project AI status ${status}`}
                    />
                  </span>
                </SidebarMenuButton>
                <SidebarMenuAction
                  aria-label={`Close project ${p}`}
                  title="Close project"
                  className="opacity-60 hover:opacity-100"
                  onClick={async (event) => {
                    event.stopPropagation()
                    if (!window.confirm(`Remove project registration for "${p}"?`)) return
                    try {
                      await api.deleteProject(p)
                      window.dispatchEvent(new Event('mybox:projects-changed'))
                      if (p === getProject()) clearProject(navigate)
                    } catch (error) {
                      window.alert(error instanceof Error ? error.message : String(error))
                    }
                  }}
                >
                  <X />
                </SidebarMenuAction>
                {!collapsed && <ProjectSidebarStats metrics={projectSidebarStats[p] ?? []} project={p} />}
              </SidebarMenuItem>
            )
          })}
          {!meta || meta.projects.length === 0 ? (
            <p className="px-2 text-xs text-sidebar-foreground/60 group-data-[collapsible=icon]:hidden">
              No projects yet.
            </p>
          ) : null}
        </SidebarMenu>

        <Separator className="mx-2 my-1 group-data-[collapsible=icon]:mx-3" />

        <SidebarMenu className="sidebar-agents mt-1 pb-2">
          {!collapsed && (
            <li
              className="sidebar-agents-label flex items-center gap-1.5 px-2 text-[11px] font-semibold tracking-wider text-sidebar-foreground/60 uppercase"
              data-testid="sidebar-agents-label"
            >
              <Bot className="size-3.5" />
              Agents
              {herdr?.available === false && (
                <span className="ml-auto text-[10px] normal-case opacity-60">offline</span>
              )}
              {herdr?.available && herdr.panes_available === false && (
                <span className="ml-auto text-[10px] normal-case opacity-60">unverified</span>
              )}
            </li>
          )}
          {herdrAgents.map((a) => {
            const dir = dirName(a.cwd)
            return (
              <SidebarMenuItem key={a.pane_id}>
                <SidebarMenuButton
                  onClick={() => void openAgent(a)}
                  tooltip={[a.status, a.cwd, a.title].filter(Boolean).join(' · ')}
                  className="sidebar-agent-row cursor-pointer"
                  data-testid={`sidebar-agent-${a.pane_id}`}
                >
                  <Bot />
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium">{dir}: {a.title || a.name}</span>
                    <span
                      className={`ml-auto inline-block size-2 shrink-0 rounded-full ${statusDotClass(a.status)} ${a.status === 'working' ? 'animate-pulse' : ''}`}
                      role="img"
                      aria-label={`agent status ${a.status}`}
                    />
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )
          })}
          {codexSidebarSessions.sessions.map(({ project: sessionProject, thread, unconfirmed, stale }) => (
            <SidebarMenuItem key={`${sessionProject}:${thread.thread_id}`}>
              <SidebarMenuButton
                onClick={(event) => {
                  if (unconfirmed && event.target instanceof Element && event.target.closest('[data-codex-session-ack]')) {
                    codexSidebarSessions.acknowledge(sessionProject, thread.thread_id)
                    return
                  }
                  if (unconfirmed) codexSidebarSessions.acknowledge(sessionProject, thread.thread_id)
                  handleNav()
                  onOpenCodexSession?.(sessionProject, thread.thread_id)
                }}
                tooltip={`${sessionProject} · ${thread.title || 'Codex conversation'} · ${unconfirmed ? '完了' : thread.status}${stale ? ' · 状態の更新に失敗（表示は古い可能性があります）' : ''}`}
                className={`sidebar-agent-row cursor-pointer ${collapsed ? 'group-data-[collapsible=icon]:p-0!' : ''}`}
                data-testid={`sidebar-codex-agent-${sessionProject}-${thread.thread_id}`}
              >
                {collapsed ? (
                  unconfirmed ? (
                    <span data-codex-session-ack title="確認済みにする" className="cursor-pointer rounded">
                      <CodexThreadStatus status={thread.status} compact />
                    </span>
                  ) : <CodexThreadStatus status={thread.status} compact />
                ) : (
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <MessageSquareText className="size-4 shrink-0" />
                    <span className="truncate text-[13px] font-medium">{sessionProject}: {thread.title || 'Codex conversation'}</span>
                    {unconfirmed ? (
                      <span data-codex-session-ack title="確認済みにする" className="flex shrink-0 cursor-pointer items-center gap-1 rounded">
                        <CodexThreadStatus status={thread.status} />
                      </span>
                    ) : <CodexThreadStatus status={thread.status} />}
                    {stale && (
                      <span className="shrink-0 text-[10px] font-medium text-amber-600 dark:text-amber-400">更新失敗</span>
                    )}
                  </span>
                )}
              </SidebarMenuButton>
              {unconfirmed && (
                <SidebarMenuAction
                  onClick={() => codexSidebarSessions.acknowledge(sessionProject, thread.thread_id)}
                  aria-label={`${sessionProject}: ${thread.title || 'Codex conversation'}を確認済みにする`}
                  title="確認済みにする"
                >
                  <Check />
                </SidebarMenuAction>
              )}
            </SidebarMenuItem>
          ))}
          {herdr?.available && herdr.panes_available === false && codexSidebarSessions.sessions.length === 0 && !collapsed ? (
            <p className="px-2 text-xs text-sidebar-foreground/60">Could not verify Herdr sessions. Retrying…</p>
          ) : null}
          {herdr && herdr.available && herdr.panes_available !== false && herdrAgents.length === 0 && codexSidebarSessions.sessions.length === 0 && !collapsed ? (
            <p className="px-2 text-xs text-sidebar-foreground/60">No agents running.</p>
          ) : null}
          {!collapsed && (
            <SidebarFocusDebug
              project={project}
              herdr={herdr}
              myboxFocusedPaneId={myboxFocusedPaneId}
              agentSidebarOpen={agentSidebarOpen}
            />
          )}
        </SidebarMenu>
      </SidebarContent>

      <SidebarRail />
    </Sidebar>
  )
}
