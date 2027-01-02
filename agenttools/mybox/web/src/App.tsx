import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Routes, Route, useLocation, useNavigate, Navigate, NavLink, matchPath } from 'react-router-dom'
import { api, Meta, ProjectGitStatus } from './api/client'
import { encodePath, getProject, projectUrl, projectUrlFor, rememberCurrentTab, rememberedFilesUrl, setProject } from './utils/routes'
import { AppSidebar } from './components/Sidebar'
import { useHerdrOverview } from './hooks/use-herdr'
import { useAgentFavicon } from './hooks/use-agent-favicon'
import { Button } from './components/ui/button'

import { Separator } from './components/ui/separator'
import { SidebarInset, SidebarProvider, SidebarTrigger } from './components/ui/sidebar'
import { TerminalPanel } from './components/TerminalPanel'
import {
  AgentSidebar,
  AGENT_SIDEBAR_COLLAPSED_WIDTH,
  AGENT_SIDEBAR_MAX_WIDTH,
  AGENT_SIDEBAR_MIN_WIDTH,
  AGENT_SIDEBAR_WIDTH_STORAGE_KEY,
  DEFAULT_AGENT_SIDEBAR_WIDTH,
  agentSidebarWidthStyle,
} from './components/AgentSidebar'
import { StatusDot } from './components/herdr-status'
import { DialogsProvider } from './components/AppDialogs'
import { FileExecutionProvider } from './state/fileExecution'
import { HerdrPage } from './pages/HerdrPage'
import { Folder, FolderGit2, GitBranch, Globe, PanelsTopLeft, SquareKanban, TerminalSquare } from 'lucide-react'

import { dispatchNavAction } from './lib/nav-actions'
import { cn } from '@/lib/utils'
import { hasPersistedCodexThreadId, useAgentSidebarState } from './hooks/use-agent-sidebar'
import { readResizableWidth } from './hooks/use-resizable-width'
import { useIsMobile } from './hooks/use-mobile'
import { projectAgentsFor, summarizeAgentStatuses } from './utils/agent-sidebar-status'

const Dashboard = lazy(() => import('./pages/Dashboard').then((m) => ({ default: m.Dashboard })))
const KanbanBoard = lazy(() => import('./pages/KanbanBoard').then((m) => ({ default: m.KanbanBoard })))
const StatsPage = lazy(() => import('./pages/StatsPage').then((m) => ({ default: m.StatsPage })))
const ProjectsPage = lazy(() => import('./pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })))
const AgentCronsPage = lazy(() => import('./pages/AgentCronsPage').then((m) => ({ default: m.AgentCronsPage })))
const GitPage = lazy(() => import('./pages/GitPage').then((m) => ({ default: m.GitPage })))
const CodexDiagnosticsPage = lazy(() => import('./pages/CodexDiagnosticsPage').then((m) => ({ default: m.CodexDiagnosticsPage })))
const WebBrowserPage = lazy(() => import('./pages/WebBrowserPage').then((m) => ({ default: m.WebBrowserPage })))

// Canonical project tab sections; position in this list is the tab index.
const TAB_SECTIONS = ['dashboard', 'browser', 'board', 'git', 'herdr', 'project']
const GIT_STATUS_REFRESH_INTERVAL_MS = 5000

export default function App() {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [gitStatus, setGitStatus] = useState<Record<string, ProjectGitStatus>>({})
  const [error, setError] = useState<string | null>(null)
  const gitStatusRequestSeq = useRef(0)
  const { pathname, search, hash } = useLocation()
  const isBoardRoute =
    matchPath('/board', pathname) !== null || matchPath('/projects/:project/board', pathname) !== null
  const navigate = useNavigate()
  const project = getProject()
  const isMobile = useIsMobile()
  const [agentSidebarFocusedPaneId, setAgentSidebarFocusedPaneId] = useState<string | null>(null)
  const [agentSidebarWidth, setAgentSidebarWidth] = useState(() => readResizableWidth({
    storageKey: AGENT_SIDEBAR_WIDTH_STORAGE_KEY,
    defaultWidth: DEFAULT_AGENT_SIDEBAR_WIDTH,
    minWidth: AGENT_SIDEBAR_MIN_WIDTH,
    maxWidth: AGENT_SIDEBAR_MAX_WIDTH,
  }))
  const agentSidebar = useAgentSidebarState(project, isMobile)
  const legacyCodexThreadId = new URLSearchParams(search).get('codex_thread')
  const myboxFocusedPaneId = agentSidebar.open ? agentSidebarFocusedPaneId : null
  const herdr = useHerdrOverview(5000, myboxFocusedPaneId)
  const [pendingOpenAgentPaneId, setPendingOpenAgentPaneId] = useState<string | null>(null)
  const [codexFaviconSession, setCodexFaviconSession] = useState<{ project: string; status: string } | null>(null)
  const [codexAttentionStatus, setCodexAttentionStatus] = useState<string | null>(null)
  const codexFaviconStatus = codexAttentionStatus ?? (agentSidebar.mode === 'codex' && codexFaviconSession?.project === project
    ? codexFaviconSession.status
    : null)
  const agentStatus = summarizeAgentStatuses(projectAgentsFor(herdr.overview, project), codexFaviconStatus)
  useAgentFavicon(herdr.overview, codexFaviconStatus)

  useEffect(() => {
    if (legacyCodexThreadId === null) return
    if (legacyCodexThreadId && project) {
      if (agentSidebar.codexThreadId !== legacyCodexThreadId || agentSidebar.mode !== 'codex') {
        agentSidebar.setCodexThreadId(legacyCodexThreadId)
        agentSidebar.setMode('codex')
        return
      }
      if (!hasPersistedCodexThreadId(project, legacyCodexThreadId)) return
    }
    const params = new URLSearchParams(search)
    params.delete('codex_thread')
    const nextSearch = params.toString()
    navigate({ pathname, search: nextSearch ? `?${nextSearch}` : '', hash }, { replace: true })
  }, [
    agentSidebar.setCodexThreadId,
    agentSidebar.setMode,
    agentSidebar.codexThreadId,
    agentSidebar.mode,
    hash,
    legacyCodexThreadId,
    navigate,
    pathname,
    project,
    search,
  ])


  const handleAgentSidebarFocusChange = useCallback((paneId: string | null) => {
    setAgentSidebarFocusedPaneId(paneId)
  }, [])

  const handleOpenAgentPane = useCallback((paneId: string) => {
    setPendingOpenAgentPaneId(paneId)
    agentSidebar.setMode('herdr')
    agentSidebar.setPaneId(paneId)
    agentSidebar.setOpen(true)
  }, [agentSidebar.setMode, agentSidebar.setOpen, agentSidebar.setPaneId])

  const handleOpenCodexSession = useCallback(async (preferredProject: string, threadId: string, unarchive = false) => {
    setError(null)
    let sessionProject: string | null = null
    let lookupError: unknown = null
    let registeredProjects = meta?.projects ?? []
    if (registeredProjects.length === 0) {
      try {
        registeredProjects = (await api.listProjects()).map((candidate) => candidate.name)
      } catch (error) {
        lookupError = error
      }
    }
    const candidateProjects = [...new Set([preferredProject, project, ...registeredProjects].filter(Boolean))]
    for (const candidate of candidateProjects) {
      if (unarchive) {
        try { await api.unarchiveCodexThread(threadId, candidate) } catch (error) { lookupError = error }
      }
      try {
        const result = await api.getCodexThreadHistory(threadId, { limit: 1 }, candidate)
        if (result.thread.thread_id === threadId) {
          sessionProject = candidate
          break
        }
      } catch (error) {
        try {
          if (!unarchive) await api.unarchiveCodexThread(threadId, candidate)
          const result = await api.getCodexThreadHistory(threadId, { limit: 1 }, candidate)
          if (result.thread.thread_id === threadId) {
            sessionProject = candidate
            break
          }
        } catch (unarchiveError) {
          lookupError = unarchiveError ?? error
        }
      }
    }
    if (!sessionProject) {
      setError(lookupError
        ? `Could not find the Codex conversation in registered projects: ${lookupError instanceof Error ? lookupError.message : String(lookupError)}`
        : 'Could not find the Codex conversation in registered projects.')
      return
    }
    agentSidebar.setMode('codex', sessionProject)
    agentSidebar.setOpen(true, sessionProject)
    agentSidebar.setCodexThreadId(threadId, sessionProject)
    let targetUrl = ''
    setProject(sessionProject, (url) => { targetUrl = url })
    if (!targetUrl) targetUrl = projectUrlFor(sessionProject, '/dashboard')
    navigate(targetUrl)
  }, [agentSidebar.setCodexThreadId, agentSidebar.setMode, agentSidebar.setOpen, meta?.projects, navigate, project])

  const handleAgentPaneChange = useCallback((paneId: string | null) => {
    if (!paneId) setPendingOpenAgentPaneId(null)
    if (paneId) agentSidebar.setMode('herdr')
    agentSidebar.setPaneId(paneId)
  }, [agentSidebar.setMode, agentSidebar.setPaneId])

  const handleAgentDraftChange = useCallback((paneId: string, draft: string) => {
    agentSidebar.setDraft(paneId, draft)
  }, [agentSidebar.setDraft])

  useEffect(() => {
    if (!pendingOpenAgentPaneId) return
    if (projectAgentsFor(herdr.overview, project).some((agent) => agent.pane_id === pendingOpenAgentPaneId)) {
      setPendingOpenAgentPaneId(null)
    }
  }, [herdr.overview, pendingOpenAgentPaneId, project])

  const refreshGitStatus = useCallback(async () => {
    const seq = ++gitStatusRequestSeq.current
    const next = await api.getProjectGitStatus()
    if (seq === gitStatusRequestSeq.current) setGitStatus(next)
  }, [])

  const refreshMeta = useCallback(async () => {
    try {
      const [m] = await Promise.all([api.getMeta(), refreshGitStatus()])
      setMeta(m)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [refreshGitStatus])

  const handleRecentChanged = useCallback((path: string) => {
    setMeta((current) => {
      if (!current) return current
      return {
        ...current,
        recent_files: [path, ...(current.recent_files ?? []).filter((item) => item !== path)].slice(0, 50),
      }
    })
  }, [])

  useEffect(() => {
    void refreshMeta()
  }, [refreshMeta, project])

  useEffect(() => {
    const refreshProjects = () => void refreshMeta()
    window.addEventListener('mybox:projects-changed', refreshProjects)
    return () => window.removeEventListener('mybox:projects-changed', refreshProjects)
  }, [refreshMeta])

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!document.hidden) void refreshGitStatus().catch(() => undefined)
    }, GIT_STATUS_REFRESH_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void refreshGitStatus().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshGitStatus])

  // Save the current tab path whenever the user navigates within a project
  useEffect(() => {
    if (project) rememberCurrentTab()
  }, [project, pathname])

  // Agent sidebar focus remains active while navigating between sections of a
  // project, but neither focus source leaks into another project.
  useLayoutEffect(() => {
    setAgentSidebarFocusedPaneId(null)
  }, [project])

  // Show <projectIndex>:<tabIndex> as the title; 0 outside a project
  useEffect(() => {
    if (!project || !meta) {
      document.title = '0'
      return
    }
    const index = meta.projects.indexOf(project)
    if (index < 0) {
      document.title = '0'
      return
    }
    const section = pathname.split('/')[3] || ''
    const tab = TAB_SECTIONS.indexOf(section)
    document.title = `${index + 1}:${tab < 0 ? 0 : tab}`
  }, [project, meta, pathname])

  const projectTabs = [
    {
      to: rememberedFilesUrl(),
      label: 'Files',
      icon: Folder,
      active: pathname.includes('/dashboard'),
    },
    { to: projectUrl('/browser'), label: 'Browser', icon: Globe, active: pathname === projectUrl('/browser') },
    { to: projectUrl('/board'), label: 'Board', icon: SquareKanban, active: pathname === projectUrl('/board') },
    { to: projectUrl('/git'), label: 'Git', icon: GitBranch, active: pathname === projectUrl('/git') },
    { to: projectUrl('/herdr'), label: 'Herdr', icon: PanelsTopLeft, active: pathname === projectUrl('/herdr') },
    { to: projectUrl('/project'), label: 'Project', icon: FolderGit2, active: pathname === projectUrl('/project') },
  ]

  return (
    <DialogsProvider>
      <FileExecutionProvider project={project}>
        <SidebarProvider
          style={{
            '--sidebar-width': '20rem',
            '--sidebar-right-width': isMobile
              ? '0px'
              : agentSidebar.open ? agentSidebarWidthStyle(agentSidebarWidth) : `${AGENT_SIDEBAR_COLLAPSED_WIDTH}px`,
          } as React.CSSProperties}
        >
      <AppSidebar
        meta={meta}
        project={project}
        herdr={herdr.overview}
        gitStatus={gitStatus}
        codexSessionStatus={codexFaviconSession}
        myboxFocusedPaneId={myboxFocusedPaneId}
        agentSidebarOpen={agentSidebar.open}
        onOpenCodexSession={handleOpenCodexSession}
        onCodexAttentionStatusChange={setCodexAttentionStatus}
      />
      <SidebarInset>
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SidebarTrigger />
            <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
            {project && (
              <nav aria-label="Project sections" className="project-tabs flex min-w-0 items-center gap-1 overflow-x-auto">
                {projectTabs.map((t) => (
                  <NavLink
                    key={t.label}
                    to={t.to}
                    aria-label={t.label}
                    title={t.label}
                    aria-current={t.active ? 'page' : undefined}
                    className={cn(
                      'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sm font-medium whitespace-nowrap transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
                      t.active ? 'bg-accent text-primary' : 'text-muted-foreground',
                    )}
                  >
                    <t.icon className="size-4" />
                  </NavLink>
                ))}
              </nav>
            )}
            {project && (
              <Button
                variant="ghost"
                size="sm"
                className="cursor-pointer"
                onClick={() => dispatchNavAction('open-terminal')}
                aria-label="Open terminal"
                title="Open terminal"
              >
                <TerminalSquare />
              </Button>
            )}
            {project && (
              <Button
                variant={agentSidebar.open ? 'secondary' : 'ghost'}
                size="sm"
                className="cursor-pointer"
                onClick={() => agentSidebar.setOpen(!agentSidebar.open)}
                aria-label={`${agentStatus.label}; ${agentSidebar.open ? 'Close' : 'Open'} agent sidebar`}
                title={`${agentStatus.label}; ${agentSidebar.open ? 'Close' : 'Open'} agent sidebar`}
                data-testid="agent-sidebar-toggle"
              >
                <StatusDot status={agentStatus.status} className="size-3.5 ring-2 ring-background" />
              </Button>
            )}
          </div>
        </header>
        <div className="flex min-h-0 flex-col" style={{ height: 'calc(100svh - 3.5rem)' }}>
          {error && (
            <div className="error-banner m-2 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void refreshMeta()}
                className={cn('text-red-700 hover:bg-red-100 hover:text-red-800')}
              >
                retry
              </Button>
            </div>
          )}
          <div className={cn('min-h-0 flex-1', isBoardRoute && 'overflow-y-auto')}>
            <Suspense fallback={<div className="page p-4 text-muted-foreground md:p-6">Loading…</div>}>
              <Routes>
              <Route path="/projects" element={<ProjectsPage onChanged={refreshMeta} />} />
              <Route path="/stats" element={<StatsPage />} />
              <Route path="/agent-crons" element={<AgentCronsPage onOpenCodexSession={handleOpenCodexSession} />} />
              {project ? (
                <>
                  <Route
                    path="/projects/:project/dashboard"
                    element={
                      <Dashboard
                        key={project}
                        refreshMeta={refreshMeta}
                        onRecentChanged={handleRecentChanged}
                        favorites={meta?.favorites ?? []}
                        recentFiles={meta?.recent_files ?? []}
                        herdrOverview={herdr.overview}
                        refreshHerdr={herdr.refresh}
                        agentSidebarOpen={agentSidebar.open}
                        onOpenCodexSession={handleOpenCodexSession}
                      />
                    }
                  />
                  <Route
                    path="/projects/:project/dashboard/files/*"
                    element={
                      <Dashboard
                        key={project}
                        refreshMeta={refreshMeta}
                        onRecentChanged={handleRecentChanged}
                        favorites={meta?.favorites ?? []}
                        recentFiles={meta?.recent_files ?? []}
                        herdrOverview={herdr.overview}
                        refreshHerdr={herdr.refresh}
                        agentSidebarOpen={agentSidebar.open}
                        onOpenCodexSession={handleOpenCodexSession}
                      />
                    }
                  />
                  <Route path="/projects/:project/browser" element={<WebBrowserPage key={project} />} />
                  <Route
                    path="/projects/:project/board"
                    element={<KanbanBoard key={project} herdrOverview={herdr.overview} onOpenCodexSession={handleOpenCodexSession} />}
                  />
                  <Route
                    path="/projects/:project/git"
                    element={<GitPage key={project} refreshMeta={refreshMeta} />}
                  />
                  <Route
                    path="/projects/:project/herdr"
                    element={
                      <HerdrPage
                        key={project}
                        overview={herdr.overview}
                        error={herdr.error}
                        loading={herdr.loading}
                        refresh={herdr.refresh}
                        refreshMeta={refreshMeta}
                      />
                    }
                  />
                  <Route path="/projects/:project/project" element={<CodexDiagnosticsPage key={project} />} />
                  <Route path="/projects/:project/agent" element={<Navigate to={projectUrl('/project')} replace />} />
                  <Route
                    path="/projects/:project"
                    element={<Navigate to={projectUrl('/dashboard')} replace />}
                  />
                  <Route path="*" element={<Navigate to={projectUrl('/dashboard')} replace />} />
                </>
              ) : (
                <>
                  <Route path="/board" element={<KanbanBoard onOpenCodexSession={handleOpenCodexSession} />} />
                  <Route path="*" element={<Navigate to="/projects" replace />} />
                </>
              )}
              </Routes>
            </Suspense>
          </div>
          {project && <TerminalPanel key={project} />}
        </div>
      </SidebarInset>
      {project && (
        <AgentSidebar
          project={project}
          overview={herdr.overview}
          error={herdr.error}
          loading={herdr.loading}
          open={agentSidebar.open}
          onOpenChange={agentSidebar.setOpen}
          displayMode={agentSidebar.displayMode}
          onDisplayModeChange={agentSidebar.setDisplayMode}
          mode={agentSidebar.mode}
          onModeChange={agentSidebar.setMode}
          codexThreadId={legacyCodexThreadId || agentSidebar.codexThreadId}
          onCodexThreadIdChange={agentSidebar.setCodexThreadId}
          onCodexSessionStatusChange={setCodexFaviconSession}
          onWidthChange={setAgentSidebarWidth}
          openAgentPaneId={agentSidebar.paneId}
          drafts={agentSidebar.drafts}
          onDraftChange={handleAgentDraftChange}
          pendingOpenAgentPaneId={pendingOpenAgentPaneId}
          onOpenAgentChange={handleAgentPaneChange}
          onOpenAgentPane={handleOpenAgentPane}
          refresh={herdr.refresh}
          onFocusChange={handleAgentSidebarFocusChange}
          onFilePathClick={(filePath, line, targetProject) => navigate(`${projectUrlFor(targetProject ?? project, `/dashboard/files/${encodePath(filePath)}`)}${line ? `?line=${line}` : ''}`)}
        />
      )}
        </SidebarProvider>
      </FileExecutionProvider>
    </DialogsProvider>
  )
}
