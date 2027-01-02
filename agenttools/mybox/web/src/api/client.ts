import { fileExecuteWsUrl, getBasePath, getProject } from '../utils/routes'
export { getBasePath, getProject, setProject, clearProject } from '../utils/routes'

export type TaskStatus = 'todo' | 'doing' | 'awaiting_requester' | 'awaiting_dependency' | 'awaiting_review' | 'done'
export const TASK_STATUS_OPTIONS: TaskStatus[] = [
  'todo',
  'doing',
  'awaiting_requester',
  'awaiting_dependency',
  'awaiting_review',
  'done',
]

export function normalizeTaskStatus(value: unknown): TaskStatus | null {
  if (typeof value !== 'string') return null
  if (TASK_STATUS_OPTIONS.includes(value as TaskStatus)) return value as TaskStatus
  if (value === 'blocked') return 'awaiting_dependency'
  if (value === 'review') return 'awaiting_review'
  return null
}

export interface Task {
  id: string
  title: string
  jira_url?: string | null
  slack_url?: string | null
  status: TaskStatus
  due?: string | null
  pending_until?: string | null
  pending_reason?: string | null
  tags?: string[] | null
  project?: string | null
  created?: string | null
  body?: string | null
  archived?: boolean | null
}

export interface CreateTaskRequest {
  name: string
  content?: string
  status?: TaskStatus
  due?: string
  tags?: string[]
}

export type UpdateTaskRequest = Partial<Omit<CreateTaskRequest, 'content'>>

export type FileKind = 'file' | 'dir'

export interface FileEntry {
  path: string
  name: string
  kind: FileKind
  status?: string
  executable?: boolean
}

export interface FileContent {
  path: string
  content: string
}

export interface TaskTemplate {
  content: string
}

export interface FileSearchResult {
  path: string
  line: number
  snippet: string
  match_count: number
}

export interface FileSearchResponse {
  query: string
  results: FileSearchResult[]
  total: number
  truncated: boolean
}

export interface FileExecuteResult {
  path: string
  exit_code: number
  output: string
  timed_out?: boolean
}

export type FileExecutionStatus = 'running' | 'completed' | 'failed' | 'stopped'

export interface FileExecutionSnapshot {
  id: string
  path: string
  status: FileExecutionStatus
  output: string
  exit_code?: number
  timed_out?: boolean
  error?: string
  started_at: string
}

export interface FileExecuteStreamHandlers {
  onOutput: (chunk: string) => void
  onSnapshot: (snapshot: FileExecutionSnapshot) => void
  onError: (error: Error) => void
}

export interface Favorite {
  project: string
  path: string
}

export interface Meta {
  project: string
  projects: string[]
  default_project: string
  tags: string[]
  favorites: Favorite[]
  recent_files: string[]
}

export interface Project {
  name: string
  path: string
}

export interface ProjectGitStatus {
  dirty: boolean
  modified: number
  staged: number
  untracked: number
}

export interface BrowserSession {
  id: string
  project: string
  state: string
  owner: 'user' | 'agent' | string
  approval_mode: 'manual' | 'auto_safe'
  url: string
  title: string
  pending_approval?: BrowserApproval | null
  error?: string | null
}

export interface BrowserApproval {
  approval_id: string
  action: string
  target: string
}

export interface BrowserObservationRef {
  ref: string
  tag: string
  type: string
  text: string
  role: string
  requires_approval: boolean
  auto_approvable: boolean
}

export interface BrowserObservation {
  observation_id: string
  revision: number
  url: string
  title: string
  aria_snapshot: string
  text: string
  refs: BrowserObservationRef[]
}

export interface BrowserAuditEvent {
  timestamp: string
  event: string
  project: string
  session_id?: string
  actor?: string
  command?: string
  result: string
  reason?: string
}

export interface BrowserAuditResponse {
  events: BrowserAuditEvent[]
  total: number
  offset: number
  limit: number
  has_more: boolean
}

export interface BrowserAuditFilters {
  sessionId?: string
  event?: string
  actor?: string
  command?: string
  result?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export type GitFileStatus = 'staged' | 'unstaged' | 'untracked'

export interface GitFile {
  path: string
  status: GitFileStatus
  code: string
  diff: string
}

export interface GitDetail {
  is_repo: boolean
  branch: string
  remote: string
  upstream: string
  sync_status: 'no-upstream' | 'up-to-date' | 'push' | 'pull' | 'diverged' | string
  ahead: number
  behind: number
  last_commit_message: string
  staged: GitFile[]
  unstaged: GitFile[]
  untracked: GitFile[]
}

export interface GitResult {
  ok: boolean
  output?: string
  auth_required?: boolean
  credential_destination_mismatch?: boolean
}

export interface GitLogEntry {
  hash: string
  short_hash: string
  author: string
  date: string
  subject: string
}

export interface GitLogResult {
  commits: GitLogEntry[]
}

export interface GitCommitDiff {
  diff: string
}

export interface GitBranch {
  name: string
  current: boolean
  upstream?: string
}

export interface GitBranchesResult {
  branches: GitBranch[]
}

export interface GitWorktree {
  path: string
  head: string
  branch: string
  detached: boolean
  bare: boolean
  current: boolean
  main: boolean
  exists: boolean
  dirty: boolean
  locked: boolean
  prunable: boolean
  project_name: string
}

export interface CreateGitWorktreeRequest {
  path: string
  branch: string
  start_point?: string
}

export interface HerdrWorkspace {
  workspace_id: string
  label: string
  number?: number | null
  agent_status: string
  focused?: boolean | null
  tab_count?: number | null
  pane_count?: number | null
}

export interface HerdrAgent {
  name: string
  task_id?: string | null
  task_title?: string | null
  custom_name?: string | null
  status: string
  workspace_id: string
  cwd?: string | null
  title?: string | null
  focused?: boolean | null
  pane_id: string
}

export interface ScheduledPrompt {
  id: string
  target: string
  text: string
  scheduled_at: string
}

export interface HerdrTab {
  tab_id: string
  workspace_id: string
  label: string
  number?: number | null
  agent_status?: string | null
  focused?: boolean | null
  pane_count?: number | null
}

export interface HerdrPane {
  pane_id: string
  tab_id: string
  workspace_id: string
  cwd?: string | null
  agent_status?: string | null
  title?: string | null
  focused?: boolean | null
}

export interface HerdrPaneRect {
  height: number
  width: number
  x: number
  y: number
}

export interface HerdrLayoutPane {
  pane_id: string
  focused: boolean
  rect: HerdrPaneRect
}

export interface HerdrSplit {
  id: string
  direction: string
  ratio: number
  rect: HerdrPaneRect
}

export interface HerdrLayout {
  tab_id: string
  workspace_id: string
  focused_pane_id?: string
  zoomed: boolean
  area: HerdrPaneRect
  panes: HerdrLayoutPane[]
  splits: HerdrSplit[]
}

export interface HerdrOverview {
  available: boolean
  panes_available?: boolean
  workspaces: HerdrWorkspace[]
  agents: HerdrAgent[]
  tabs: HerdrTab[]
  panes: HerdrPane[]
}

export interface CodexRuntime {
  status: string
  available: boolean
  executable_path?: string | null
  version?: string | null
  app_server_version?: string | null
  app_server_status?: string | null
  auth_mode?: string | null
  authenticated?: boolean | null
  model?: string | null
  model_provider?: string | null
  reasoning_effort?: string | null
  sandbox_mode?: string | null
  approval_policy?: string | null
  feature_flags: string[]
  status_reasons: string[]
}

export interface CodexConfigFile {
  scope: string
  path: string
  exists: boolean
  readable: boolean
  status: string
  is_symlink: boolean
}

export interface CodexInstructionFile {
  scope: string
  path: string
  exists: boolean
  status: string
  is_symlink: boolean
}

export interface CodexSkill {
  name: string
  description: string
  scope: string
  path: string
  status: string
  is_symlink: boolean
}

export interface CodexMCPServer {
  name: string
  scope: string
  source: string
  transport: string
  command: string
  status: string
  auth_status: string
  health_status: string
}

export interface CodexDiagnosticError {
  section: string
  message: string
}

export interface CodexDiagnostics {
  project: string
  working_directory: string
  git_root: string
  fetched_at: string
  codex: CodexRuntime
  config_files: CodexConfigFile[]
  instructions: CodexInstructionFile[]
  skills: CodexSkill[]
  skills_truncated: boolean
  mcp_servers: CodexMCPServer[]
  errors: CodexDiagnosticError[]
}

export interface CodexThread {
  thread_id: string
  title: string
  preview: string
  created_at: number
  updated_at: number
  status: string
  model: string
  cwd?: string
}

export interface CodexThreadList {
  threads: CodexThread[]
  truncated: boolean
}

export interface DeleteAllCodexThreadsResponse {
  ok: boolean
  deleted_thread_ids: string[]
  error?: string
}

export interface CodexActiveSession {
  project: string
  thread: CodexThread
}

export interface CodexActiveSessionList {
  sessions: CodexActiveSession[]
  truncated: boolean
  archived_sessions?: Array<{ project: string; session_id: string }>
}

export interface CodexThreadHistory {
  thread: CodexThread
  turns: Array<Record<string, unknown>>
  next_cursor?: string | null
}

export interface CodexStreamEvent {
  type: 'ready' | 'notification' | 'server_request' | 'error' | 'writer_conflict' | 'response' | 'empty_thread_unavailable' | 'prompt_started'
  method?: string
  params?: Record<string, unknown>
  request_id?: string
  error?: string
}

export type CodexDiagnosticContentKind = 'config' | 'instruction' | 'skill'

export interface CodexDiagnosticContent {
  kind: CodexDiagnosticContentKind
  scope: string
  path: string
  content: string
  is_symlink: boolean
  redacted: boolean
  truncated: boolean
  size_bytes: number
  fetched_at: string
}

export interface CodexSkillFile {
  name: string
  path: string
  kind: string
  size_bytes: number
  is_symlink: boolean
  target: string
}

export interface CodexSkillFileList {
  path: string
  entries: CodexSkillFile[]
  truncated: boolean
  fetched_at: string
}

export interface StatsCPU {
  id: number
  model: string
  usage_percent: number
}

export interface StatsMemory {
  total: number
  used: number
  available: number
  usage_percent: number
}

export interface StatsDisk {
  device: string
  mount_point: string
  fs_type: string
  total: number
  used: number
  available: number
  usage_percent: number
}

export interface StatsNet {
  name: string
  rx_bytes: number
  tx_bytes: number
  rx_packets: number
  tx_packets: number
  state: string
}

export interface StatsProcess {
  pid: number
  user: string
  cpu_percent: number
  mem_percent: number
  rss_bytes: number
  vms_bytes: number
  command: string
}

export interface StatsProcessDetail {
  pid: number
  ppid: number
  user: string
  state: string
  cpu_percent: number
  mem_percent: number
  rss_bytes: number
  vms_bytes: number
  threads: number
  elapsed_seconds: number
  command: string
}

export interface StatsCodexCredits {
  has_credits: boolean
  unlimited: boolean
  balance: string
}

export interface StatsCodexLimitWindow {
  used_percent: number
  window_minutes?: number
  resets_at?: number | null
}

export interface StatsCodexLimit {
  id?: string
  name?: string
  plan_type?: string
  primary?: StatsCodexLimitWindow | null
  secondary?: StatsCodexLimitWindow | null
  credits: StatsCodexCredits
  rate_limit_reached_type?: string
}

export interface StatsCodexSummary {
  lifetime_tokens: number | null
  peak_daily_tokens: number | null
  longest_running_turn_sec: number | null
  current_streak_days: number | null
  longest_streak_days: number | null
}

export interface StatsCodexDailyUsage {
  start_date: string
  tokens: number
}

export interface StatsCodexUsage {
  available: boolean
  error?: string
  plan_type?: string
  ordinary_usage_allowed: boolean | null
  rate_limit_reached_type?: string
  limits: StatsCodexLimit[]
  credits: StatsCodexCredits
  summary?: StatsCodexSummary | null
  daily_usage: StatsCodexDailyUsage[]
  collected_at?: string
}

export interface StatsRecordedTokenUsageDaily {
  date: string
  record_count: number
  usage_record_count: number
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
}

export interface StatsRecordedTokenUsageSession {
  session_id: string
  title?: string
  agent_id?: string
  agent_type?: string
  model?: string
  record_count: number
  usage_record_count: number
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  last_observed_at: string
}

export interface StatsRecordedTokenUsage {
  available: boolean
  error?: string
  window_start: string
  window_end: string
  record_count: number
  usage_record_count: number
  missing_usage_count: number
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  cached_input_tokens: number | null
  cache_write_input_tokens: number | null
  reasoning_output_tokens: number | null
  daily: StatsRecordedTokenUsageDaily[]
  sessions: StatsRecordedTokenUsageSession[]
  session_count: number
  sessions_truncated: boolean
}

export interface Stats {
  hostname: string
  os: string
  uptime_seconds: number
  load_avg: [number, number, number]
  cpu_cores: number
  cpu: StatsCPU[]
  memory: StatsMemory
  swap: StatsMemory
  disks: StatsDisk[]
  network: StatsNet[]
  processes: StatsProcess[]
  processes_by_cpu: StatsProcess[]
  self_process: StatsProcessDetail | null
  focused_processes: StatsProcessDetail[]
  codex_usage?: StatsCodexUsage | null
  recorded_token_usage?: StatsRecordedTokenUsage
  collected_at: string
}

interface ProjectStatsMetricBase {
  id: string
  label?: string
  show_in_sidebar: boolean
}

export type ProjectStatsMetric =
  | (ProjectStatsMetricBase & { type: 'number'; value: number; unit?: string; color?: never })
  | (ProjectStatsMetricBase & { type: 'message'; value: string; color?: 'green' | 'orange' | 'red'; unit?: never })

export interface ProjectStats {
  version: number
  updated_at: string
  metrics: ProjectStatsMetric[]
  markdown: string
}

export interface AgentCronSummary {
  name: string
  cron: string
  timezone: string
  next_run_at: string
  last_run_at?: string | null
  last_status?: string | null
}

export interface ProjectAgentCron extends AgentCronSummary {
  project: string
}

export interface AgentCronDetail {
  project: string
  prompt: string
  runs: AgentCronRun[]
}

export interface AgentCronCrossProjectList {
  enabled: boolean
  crons: ProjectAgentCron[]
  project_errors: Record<string, string>
  fetched_at: string
}

export interface AgentCronRun {
  run_id: string
  name: string
  scheduled_at: string
  status: string
  started_at: string
  finished_at?: string | null
  session_id?: string | null
  archived_at?: string | null
  archive_attempted_at?: string | null
  archive_error?: string | null
  failure_reason?: string | null
  token_usage?: {
    total_tokens: number
    input_tokens: number
    cached_input_tokens: number
    cache_write_input_tokens: number
    output_tokens: number
    reasoning_output_tokens: number
  } | null
}

export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(
  method: string,
  url: string,
  body?: unknown,
  projectOverride?: string,
  browserActor?: 'user' | 'agent',
): Promise<T> {
  const init: RequestInit = { method, headers: {}, cache: 'no-store' }
  const currentProject = projectOverride ?? getProject()
  if (currentProject) {
    (init.headers as Record<string, string>)['X-Project'] = currentProject
  }
  if (browserActor) {
    (init.headers as Record<string, string>)['X-Browser-Actor'] = browserActor
  }
  if (body !== undefined) {
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      init.body = body
    } else {
      (init.headers as Record<string, string>)['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
  }
  const res = await fetch(getBasePath() + url, init)
  if (!res.ok) {
    let message = res.statusText
    try {
      const data = (await res.json()) as { error?: string }
      if (data.error) message = data.error
    } catch {
      /* ignore non-json errors */
    }
    throw new ApiError(res.status, message)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== null && v !== '',
  )
  if (entries.length === 0) return ''
  return '?' + new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()
}

export const api = {
  getAllAgentCrons: () => request<AgentCronCrossProjectList>('GET', '/api/agent/crons/all', undefined, ''),
  getAgentCronDetail: (project: string, name: string) => request<AgentCronDetail>('GET', `/api/agent/crons/detail?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`, undefined, ''),
  getMeta: () => request<Meta>('GET', '/api/meta'),

  listProjects: () => request<Project[]>('GET', '/api/projects'),

  listGitRepositories: () => request<Project[]>('GET', '/api/projects/git-repositories'),

  createProject: (path: string) => request<Project>('POST', '/api/projects', { path }),

  deleteProject: (name: string) =>
    request<void>('DELETE', `/api/projects/${encodeURIComponent(name)}`),

  reorderProjects: (names: string[]) =>
    request<void>('PUT', '/api/projects/reorder', { names }),

  getProjectPaths: (prefix: string) =>
    request<string[]>('GET', '/api/projects/paths' + qs({ prefix })),

  getProjectGitStatus: () =>
    request<Record<string, ProjectGitStatus>>('GET', '/api/projects/git-status'),

  getBrowserSession: () =>
    request<{ session: BrowserSession | null }>('GET', '/api/browser/sessions'),

  getBrowserAudit: (filters: BrowserAuditFilters = {}) =>
    request<BrowserAuditResponse>('GET', '/api/browser/audit' + qs({
      session_id: filters.sessionId,
      event: filters.event,
      actor: filters.actor,
      command: filters.command,
      result: filters.result,
      from: filters.from,
      to: filters.to,
      limit: filters.limit,
      offset: filters.offset,
    })),

  createBrowserSession: (url?: string) =>
    request<BrowserSession>('POST', '/api/browser/sessions', { url: url || undefined }),

  browserCommand: <T = unknown>(sessionId: string, command: string, payload?: unknown, actor?: 'user' | 'agent') =>
    request<T>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/commands`, { command, payload }, undefined, actor),

  setBrowserApprovalMode: (sessionId: string, mode: BrowserSession['approval_mode']) =>
    request<BrowserSession>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/approval-mode`, { mode }),

  takeoverBrowser: (sessionId: string) =>
    request<BrowserSession>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/control/takeover`),

  returnBrowserControl: (sessionId: string) =>
    request<BrowserSession>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/control/return`),

  approveBrowserAction: (sessionId: string, approvalId: string) =>
    request<unknown>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}/approve`),

  rejectBrowserAction: (sessionId: string, approvalId: string) =>
    request<unknown>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}/reject`),

  closeBrowserSession: (sessionId: string) =>
    request<void>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/close`),

  restartBrowserSession: (sessionId: string) =>
    request<BrowserSession>('POST', `/api/browser/sessions/${encodeURIComponent(sessionId)}/restart`),

  resetBrowserProfile: () => request<void>('POST', '/api/browser/profiles/reset', {}),

  setFavorite: (path: string, enabled: boolean, project = getProject()) =>
    request<void>('PUT', '/api/meta/favorites', { path, enabled, project }),

  recordRecent: (path: string) => request<void>('POST', '/api/meta/recent', { path }),

  deleteRecent: (path: string) => request<void>('POST', '/api/meta/recent/delete', { path }),

  listTasks: (params: { status?: TaskStatus; tag?: string } = {}) =>
    request<Task[]>('GET', '/api/tasks' + qs(params)),

  getTask: (id: string) => request<Task>('GET', `/api/tasks/${encodeURIComponent(id)}`),

  createTask: (req: CreateTaskRequest) =>
    request<Task>('POST', '/api/tasks', req),

  getTaskTemplate: (name = '') =>
    request<TaskTemplate>('GET', '/api/task-template' + qs({ name })),

  updateTask: (id: string, req: UpdateTaskRequest) =>
    request<Task>('PATCH', `/api/tasks/${encodeURIComponent(id)}`, req),

  archiveTask: (id: string, project?: string) =>
    request<void>('POST', `/api/tasks/${encodeURIComponent(id)}/archive`, undefined, project),

  deleteTask: (id: string) =>
    request<void>('DELETE', `/api/tasks/${encodeURIComponent(id)}`),

  listFiles: (opts?: { path?: string; showHidden?: boolean; project?: string }) => {
    const q: string[] = []
    if (opts?.path !== undefined && opts?.path !== null) q.push(`path=${encodeURIComponent(opts.path)}`)
    if (opts?.showHidden !== undefined) q.push(`show_hidden=${opts.showHidden}`)
    const query = q.length ? '?' + q.join('&') : ''
    return request<FileEntry[]>('GET', '/api/files' + query, undefined, opts?.project)
  },
  searchFiles: (opts: { q: string; showHidden?: boolean; project?: string }) =>
    request<FileSearchResponse>('GET', '/api/files/search' + qs({ q: opts.q, show_hidden: opts.showHidden }), undefined, opts.project),
  getFileGitStatus: () => request<Record<string, string>>('GET', '/api/files/git-status'),
  createFile: (path: string, project?: string) => request<void>('POST', '/api/files', { path }, project),
  createDir: (path: string) => request<void>('POST', '/api/files/dir', { path }),
  uploadFiles: (directory: string, files: File[]) => {
    const form = new FormData()
    form.append('directory', directory)
    for (const file of files) form.append('files', file, file.name)
    return request<void>('POST', '/api/files/upload', form)
  },
  getFileContent: (path: string, project?: string) =>
    request<FileContent>('GET', '/api/files/content' + qs({ path }), undefined, project),

  getHerdrOverview: (project?: string) =>
    request<HerdrOverview>('GET', '/api/herdr/overview', undefined, project),

  getCodexDiagnostics: (project?: string) =>
    request<CodexDiagnostics>('GET', '/api/codex/diagnostics', undefined, project),

  listCodexThreads: (project?: string) =>
    request<CodexThreadList>('GET', '/api/codex/threads', undefined, project),

  deleteAllCodexThreads: (project?: string) =>
    request<DeleteAllCodexThreadsResponse>('DELETE', '/api/codex/threads', undefined, project),

  listActiveCodexSessions: (since?: number) =>
    request<CodexActiveSessionList>('GET', '/api/codex/active-sessions' + qs({ since })),

  createCodexThread: (project?: string) =>
    request<CodexThread>('POST', '/api/codex/threads', {}, project),

  forkCodexThread: (threadId: string, cwd?: string, project?: string) =>
    request<CodexThread>(
      'POST',
      `/api/codex/threads/${encodeURIComponent(threadId)}/fork`,
      cwd ? { cwd } : {},
      project,
    ),

  getCodexThreadHistory: (threadId: string, options: { cursor?: string; limit?: number } = {}, project?: string) =>
    request<CodexThreadHistory>(
      'GET',
      `/api/codex/threads/${encodeURIComponent(threadId)}` + qs(options),
      undefined,
      project,
    ),

  deleteCodexThread: (threadId: string, project?: string) =>
    request<{ ok: boolean }>(
      'DELETE',
      `/api/codex/threads/${encodeURIComponent(threadId)}`,
      undefined,
      project,
    ),

  unarchiveCodexThread: (threadId: string, project?: string) =>
    request<{ ok: boolean }>(
      'POST',
      `/api/codex/threads/${encodeURIComponent(threadId)}/unarchive`,
      undefined,
      project,
    ),

  renameCodexThread: (threadId: string, name: string, project?: string) =>
    request<{ ok: boolean }>(
      'PATCH',
      `/api/codex/threads/${encodeURIComponent(threadId)}/name`,
      { name },
      project,
    ),

  getCodexDiagnosticContent: (kind: CodexDiagnosticContentKind, path: string, project?: string) =>
    request<CodexDiagnosticContent>(
      'GET',
      '/api/codex/diagnostics/content' + qs({ kind, path }),
      undefined,
      project,
    ),

  getCodexSkillFiles: (path: string, project?: string) =>
    request<CodexSkillFileList>(
      'GET',
      '/api/codex/diagnostics/skill-files' + qs({ path }),
      undefined,
      project,
    ),

  getHerdrLayouts: () => request<{ layouts: HerdrLayout[] }>('GET', '/api/herdr/layouts'),

  getHerdrAgentKinds: () => request<{ kinds: string[] }>('GET', '/api/herdr/agent-kinds'),

  startHerdrAgent: (kind: string, tab: string) =>
    request<{ ok: boolean; agent?: HerdrAgent }>('POST', '/api/herdr/agents/start', {
      kind,
      tab,
    }),

  startTaskAgent: (taskId: string, opts?: { kind?: string; prompt?: string }) =>
    request<{ ok: boolean; agent?: HerdrAgent; prompt?: string }>(
      'POST',
      '/api/herdr/agents/start-task',
      {
        task_id: taskId,
        agent_kind: opts?.kind || undefined,
        prompt: opts?.prompt || undefined,
      },
    ),

  readHerdrAgent: (target: string, lines?: number) =>
    request<{ output: string }>('POST', '/api/herdr/agents/read', { target, lines }),

  focusHerdrAgent: (target: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/agents/focus', { target }),

  promptHerdrAgent: (target: string, text: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/agents/prompt', { target, text }),

  listHerdrScheduledPrompts: () =>
    request<ScheduledPrompt[]>('GET', '/api/herdr/agents/scheduled-prompts'),

  createHerdrScheduledPrompt: (target: string, text: string, scheduledAt: string) =>
    request<ScheduledPrompt>('POST', '/api/herdr/agents/scheduled-prompts', {
      target,
      text,
      scheduled_at: scheduledAt,
    }),

  deleteHerdrScheduledPrompt: (id: string) =>
    request<void>('DELETE', `/api/herdr/agents/scheduled-prompts/${encodeURIComponent(id)}`),

  sendKeysHerdrAgent: (target: string, keys: string[]) =>
    request<{ ok: boolean }>('POST', '/api/herdr/agents/send-keys', { target, keys }),

  renameHerdrAgent: (target: string, name?: string, clear?: boolean) =>
    request<{ ok: boolean }>('POST', '/api/herdr/agents/rename', {
      target,
      name: name || undefined,
      clear: clear || undefined,
    }),

  createHerdrTab: (workspaceId?: string, label?: string, cwd?: string, project?: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/tabs/create', {
      workspace_id: workspaceId,
      label,
      cwd,
      project,
    }),

  renameHerdrTab: (tabId: string, label: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/tabs/rename', { tab_id: tabId, label }),

  closeHerdrTab: (tabId: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/tabs/close', { tab_id: tabId }),

  splitHerdrPane: (paneId: string, direction: 'right' | 'down') =>
    request<{ ok: boolean }>('POST', '/api/herdr/panes/split', {
      pane_id: paneId,
      direction,
    }),

  renameHerdrPane: (paneId: string, label: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/panes/rename', { pane_id: paneId, label }),

  readHerdrPane: (paneId: string, lines?: number) =>
    request<{ output: string }>('POST', '/api/herdr/panes/read', { target: paneId, lines }),

  closeHerdrPane: (paneId: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/panes/close', { pane_id: paneId }),

  resizeHerdrPane: (paneId: string, direction: 'left' | 'right' | 'up' | 'down', amount: number) =>
    request<{ ok: boolean }>('POST', '/api/herdr/panes/resize', {
      pane_id: paneId,
      direction,
      amount,
    }),

  sendTextHerdrPane: (paneId: string, text: string) =>
    request<{ ok: boolean }>('POST', '/api/herdr/panes/send-text', { pane_id: paneId, text }),

  sendKeysHerdrPane: (paneId: string, keys: string[]) =>
    request<{ ok: boolean }>('POST', '/api/herdr/panes/send-keys', { pane_id: paneId, keys }),

  saveFileContent: (path: string, content: string, project?: string) =>
    request<void>('PUT', '/api/files/content', { path, content }, project),

  moveFile: (oldPath: string, newPath: string) =>
    request<void>('POST', '/api/files/move', { old_path: oldPath, new_path: newPath }),

  copyFile: (oldPath: string, newPath: string) =>
    request<void>('POST', '/api/files/copy', { old_path: oldPath, new_path: newPath }),

  deleteFile: (path: string) => request<void>('POST', '/api/files/delete', { path }),
  executeFile: (path: string) => request<FileExecuteResult>('POST', '/api/files/execute', { path }),
  listFileExecutions: () => request<FileExecutionSnapshot[]>('GET', '/api/files/execute/runs'),
  startFileExecution: (path: string) =>
    request<FileExecutionSnapshot>('POST', '/api/files/execute/runs', { path }),
  stopFileExecution: (runId: string) =>
    request<FileExecutionSnapshot>('POST', `/api/files/execute/runs/${encodeURIComponent(runId)}/stop`),
  dismissFileExecution: (runId: string) =>
    request<void>('DELETE', `/api/files/execute/runs/${encodeURIComponent(runId)}`),
  executeFileStream: (runId: string, handlers: FileExecuteStreamHandlers) => {
    let settled = false
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      handlers.onError(error)
    }
    const ws = new WebSocket(fileExecuteWsUrl(runId))
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') {
        fail(new Error('Invalid file execution stream message'))
        ws.close()
        return
      }
      let message: {
        type?: string
        data?: string
        id?: string
        path?: string
        status?: FileExecutionStatus
        output?: string
        exit_code?: number
        timed_out?: boolean
        error?: string
        started_at?: string
      }
      try {
        message = JSON.parse(event.data) as typeof message
      } catch {
        fail(new Error('Invalid file execution stream message'))
        ws.close()
        return
      }
      if (message.type === 'output') {
        handlers.onOutput(message.data ?? '')
        return
      }
      if (message.type === 'state' && message.id && message.path && message.status && message.started_at) {
        handlers.onSnapshot({
          id: message.id,
          path: message.path,
          status: message.status,
          output: message.output ?? '',
          exit_code: message.exit_code,
          timed_out: message.timed_out,
          error: message.error,
          started_at: message.started_at,
        })
        if (message.status !== 'running') {
          settled = true
          ws.close()
        }
        return
      }
      if (message.type === 'error') {
        fail(new Error(message.error || 'File execution failed'))
        ws.close()
      }
    }
    ws.onerror = () => fail(new Error('File execution stream failed'))
    ws.onclose = () => {
      if (!settled) fail(new Error('File execution stream closed unexpectedly'))
    }
    return () => {
      if (settled) return
      settled = true
      ws.close()
    }
  },
  destroyTerminal: (session: string) =>
    request<void>('DELETE', '/api/terminal/destroy' + qs({ session })),

  getGitStatus: (scope?: string, includeDiff = true) =>
    request<GitDetail>('GET', '/api/git/status' + qs({ path: scope, include_diff: includeDiff })),
  getGitFileDiff: (scope: string | undefined, path: string, status: GitFileStatus) =>
    request<{ diff: string }>('GET', '/api/git/file-diff' + qs({ path: scope, file: path, status })),
  getGitLog: (scope?: string, offset?: number, count?: number) =>
    request<GitLogResult>('GET', '/api/git/log' + qs({ path: scope, offset, count })),
  getGitCommitDiff: (scope: string | undefined, ref: string) =>
    request<GitCommitDiff>('GET', '/api/git/diff' + qs({ path: scope, ref })),
  getGitMainDiff: (scope?: string, base?: string) =>
    request<GitCommitDiff>('GET', '/api/git/main-diff' + qs({ path: scope, base })),
  getGitBranches: (scope?: string) =>
    request<GitBranchesResult>('GET', '/api/git/branches' + qs({ path: scope })),
  getGitWorktrees: () => request<GitWorktree[]>('GET', '/api/git/worktrees'),
  createGitWorktree: (req: CreateGitWorktreeRequest) =>
    request<GitWorktree>('POST', '/api/git/worktrees', req),
  deleteGitWorktree: (path: string, force = false) =>
    request<void>('DELETE', '/api/git/worktrees', { path, force }),
  gitCheckout: (scope: string | undefined, branch: string, create?: boolean, startPoint?: string) =>
    request<GitResult>('POST', '/api/git/checkout' + qs({ path: scope }), {
      branch,
      create: create ?? false,
      start_point: startPoint || undefined,
    }),
  gitDeleteBranch: (scope: string | undefined, branch: string) =>
    request<GitResult>('POST', '/api/git/delete-branch' + qs({ path: scope }), { branch }),
  gitInit: (scope?: string) =>
    request<GitResult>('POST', '/api/git/init' + qs({ path: scope })),
  gitCommit: (scope: string | undefined, message: string, stagedOnly?: boolean, amend?: boolean) =>
    request<GitResult>('POST', '/api/git/commit' + qs({ path: scope }), {
      message,
      staged_only: stagedOnly ?? false,
      amend: amend ?? false,
    }),
  gitFetch: (scope?: string) =>
    request<GitResult>('POST', '/api/git/fetch' + qs({ path: scope })),
  gitPull: (scope?: string) =>
    request<GitResult>('POST', '/api/git/pull' + qs({ path: scope })),
  gitPush: (scope?: string, credentials?: { username: string; token: string }) =>
    request<GitResult>('POST', '/api/git/push' + qs({ path: scope }), credentials),
  gitStage: (scope: string | undefined, paths: string[]) =>
    request<GitResult>('POST', '/api/git/stage' + qs({ path: scope }), { paths }),
  gitUnstage: (scope: string | undefined, paths: string[]) =>
    request<GitResult>('POST', '/api/git/unstage' + qs({ path: scope }), { paths }),
  gitDiscard: (scope: string | undefined, paths: string[]) =>
    request<GitResult>('POST', '/api/git/discard' + qs({ path: scope }), { paths }),

  getStats: () => request<Stats>('GET', '/api/stats'),
  getProjectStats: (project?: string) => request<ProjectStats>('GET', '/api/project/stats', undefined, project),
}
