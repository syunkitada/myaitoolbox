import { ReactNode, MouseEvent as ReactMouseEvent, RefObject, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useBlocker, useLocation, useParams } from 'react-router-dom'
import { ApiError, Favorite, FileEntry, FileSearchResult, GitDetail, GitFile, HerdrOverview, Project, TaskStatus, TaskTriggerRun, api } from '../api/client'
import { SearchBar } from '../components/SearchBar'
import { FileTabs } from '../components/FileTabs'
import { GraphWorkspace } from '../components/GraphView/GraphWorkspace'
import { TASK_AGENT_KIND_STORAGE_KEY, TaskAgentLaunchDialog } from '../components/TaskAgentLaunchDialog'
import { RichMarkdown, extractOutline } from '../components/RichMarkdown'
import { TaskProgress } from '../components/TaskProgress'
import { FrontmatterForm, FrontmatterSummary } from '../components/FrontmatterForm'
import { Button, buttonVariants } from '../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Card, CardContent } from '../components/ui/card'
import { Separator } from '../components/ui/separator'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../components/ui/collapsible'
import MonacoEditor from '../components/MonacoEditor'
import { GitViewer } from '../components/GitViewer'
import { TagBadge, StatusBadge } from '../components/badges'
import { StatusDot } from '../components/herdr-status'
import { Badge } from '../components/ui/badge'
import { Archive, ArrowLeftRight, Bot, ChevronDown, Check, Copy, ExternalLink, Eye, EyeOff, FileDiff, FilePlus, FolderHeart, FolderPlus, GitBranch, ListPlus, ListTree, Loader2, MoreHorizontal, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, RefreshCw, Search, Star, Tag, Terminal, Text, Trash2, Upload, X } from 'lucide-react'
import { cn, hasCRLF, normalizeLineEndings } from '@/lib/utils'
import { dispatchNavAction } from '@/lib/nav-actions'
import { useIsMobile } from '@/hooks/use-mobile'
import { MAX_RESIZABLE_WIDTH, MIN_RESIZABLE_WIDTH, useResizableWidth } from '@/hooks/use-resizable-width'
import { linkedTaskAgentForPath, linkedTaskRenameForPathMove, taskAgentName, taskDirFromPath } from '../utils/herdr-file-agent'
import { projectAgentsFor } from '../utils/agent-sidebar-status'
import type { LinkPathItem } from '../utils/markdown-link-completions'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { useDialogs } from '../components/AppDialogs'
import { useEscapeKey } from '../hooks/use-escape-key'
import { useFileExecution } from '../state/fileExecution'
import { loadExplorerExpandedPaths, loadGraphMode, saveExplorerExpandedPaths, saveGraphMode } from '../state/graphViewState'
import { filesUrl, getProject, htmlPreviewUrl, rawFileUrl } from '../utils/routes'
import { copyToClipboard } from '../utils/clipboard'
import { SyntaxHighlighter } from '../components/SyntaxHighlighter'
import { DiffView } from '../components/DiffView'
import { languageFromPath } from '../utils/prism-langs'
import {
  buildDirListing,
  buildMarkdown,
  extractFrontmatterTags,
  normalizePath,
  parseFrontmatter,
  replaceMarkdownBody,
  extractMarkdownTaskProgress,
  setMarkdownTaskChecked,
  serializeFrontmatter,
  splitFrontmatter,
} from '../utils/markdown'

const OUTLINE_STORAGE_KEY = 'outline_open'
const EXPLORER_STORAGE_KEY = 'explorer_open'
const EXPLORER_WIDTH_STORAGE_KEY = 'mybox_files_explorer_width'
const DETAILS_WIDTH_STORAGE_KEY = 'mybox_files_details_width'
const REFERENCE_WIDTH_STORAGE_KEY = 'mybox_files_reference_width'
const SHOW_HIDDEN_STORAGE_KEY = 'files_show_hidden'
const DEFAULT_EXPLORER_WIDTH = 280
const DEFAULT_DETAILS_WIDTH = 384
const MAX_REFERENCE_WIDTH = 1200
const MAX_PREVIEW_CHARS = 200_000
const MAX_PREVIEW_LINES = 3_000
const LINKED_TASK_MOVE_ERROR = 'A file-agent task directory must remain under _tasks with a valid directory name.'

function requiresPlainTextPreview(text: string): boolean {
  if (text.length > MAX_PREVIEW_CHARS) return true

  let lines = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 && ++lines > MAX_PREVIEW_LINES) return true
  }
  return false
}

function splitFrontmatterForPreview(text: string) {
  if (requiresPlainTextPreview(text)) {
    return { frontmatter: '', body: text, has: false }
  }
  return splitFrontmatter(text)
}

interface LinkedMoveResult {
  success: boolean
  rolledBack: boolean
}

function computeViewStartLine(scroller: HTMLElement | null, viewText: string): number {
  const totalLines = viewText.split('\n').length
  if (!scroller || scroller.scrollHeight <= scroller.clientHeight || totalLines <= 1) return 1
  const maxScroll = scroller.scrollHeight - scroller.clientHeight
  const fraction = Math.min(1, Math.max(0, scroller.scrollTop / maxScroll))
  const line = Math.round(fraction * (totalLines - 1)) + 1
  return Math.max(1, line)
}

function handleAnchorClick(e: ReactMouseEvent<HTMLDivElement>) {
  const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]')
  if (!anchor) return
  const raw = anchor.getAttribute('href')!.slice(1)
  if (!raw) return
  let id: string
  try { id = decodeURIComponent(raw) } catch { id = raw }
  const target = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[id]')).find((element) => element.id === id)
  if (!target) return
  e.preventDefault()
  target.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function openFileInNewTab(path: string) {
  window.open(filesUrl(path), '_blank', 'noopener')
}

function handleAuxClick(e: ReactMouseEvent, path: string) {
  if (e.button !== 1) return
  e.preventDefault()
  openFileInNewTab(path)
}

function taskTriggerIDFromDirectory(path: string): string | null {
  const parts = path.split('/')
  if (parts.length !== 2 || parts[0] !== '_task_triggers' || !parts[1]) return null
  return parts[1]
}

function taskIDFromPath(path: string): string | null {
  const parts = path.split('/')
  if (parts.length !== 3 || parts[0] !== '_tasks' || parts[2] !== 'task.md' || !parts[1]) return null
  return parts[1]
}

function parseTaskFrontmatter(path: string, frontmatter: string): Record<string, unknown> {
  const parsed = parseFrontmatter(frontmatter)
  if (!parsed.ok || taskIDFromPath(path) === null || !Object.prototype.hasOwnProperty.call(parsed.data, 'title')) {
    return parsed.data
  }
  const data = { ...parsed.data }
  delete data.title
  return data
}

function removeTaskTitle(path: string, text: string): string {
  if (taskIDFromPath(path) === null) return text
  const split = splitFrontmatter(text)
  if (!split.has) return text
  const parsed = parseFrontmatter(split.frontmatter)
  if (!parsed.ok || !Object.prototype.hasOwnProperty.call(parsed.data, 'title')) return text
  const data = { ...parsed.data }
  delete data.title
  return buildMarkdown(serializeFrontmatter(data), split.body)
}

function pathAfterMove(path: string, oldPath: string, newPath: string): string {
  if (path === oldPath) return newPath
  if (path.startsWith(`${oldPath}/`)) return `${newPath}${path.slice(oldPath.length)}`
  return path
}

const TASK_STATUS_OPTIONS: TaskStatus[] = ['todo', 'doing', 'blocked', 'review', 'done']

export interface BrowserEntry {
  kind: 'file' | 'dir'
  name: string
  path: string
  status?: string
  markdown: boolean
  executable?: boolean
}

export interface FileSearchHit {
  path: string
  line: number
  query: string
}

interface BrowserPageProps {
  title: string
  selected: string
  onSelect: (path: string, project?: string, line?: number, plainMode?: boolean) => void
  onBack: () => void
  favorites: Favorite[]
  recentFiles: string[]
  refreshMeta: () => Promise<void>
  onRecentChanged?: (path: string) => void
  defaultSelect?: (entries: BrowserEntry[]) => string | undefined
  onClose?: () => void
  herdrOverview?: HerdrOverview | null
  refreshHerdr?: () => void | Promise<void>
  agentSidebarOpen?: boolean
  openAgentPaneId?: string | null
  onOpenAgentPane?: (paneId: string) => void
  revealPath?: string
  onRevealPathHandled?: (path: string) => void
}

interface TreeFile {
  kind: 'file'
  name: string
  path: string
  status?: string
  gitStatus?: string
  executable?: boolean
}

interface TreeDir {
  kind: 'dir'
  name: string
  dirPath: string
  children: TreeNode[]
  status?: string
  gitStatus?: string
}

type TreeNode = TreeFile | TreeDir

function FileStatusBadge({ status }: { status?: string }) {
  if (!status) return null
  return <StatusBadge status={status} className="file-status ml-auto" />
}

const gitStatusColors: Record<string, string> = {
  staged: 'text-green-500',
  modified: 'text-amber-500',
  untracked: 'text-blue-500',
  deleted: 'text-red-500',
}

function GitFileBadge({ status }: { status?: string }) {
  if (!status) return null
  const color = gitStatusColors[status] ?? 'text-muted-foreground'
  return (
    <span
      className={`git-file-status ml-auto flex shrink-0 items-center ${color}`}
      role="img"
      aria-label={`git: ${status}`}
      title={`git: ${status}`}
    >
      <GitBranch className="size-3.5" />
    </span>
  )
}

const gitDiffStatusLabels: Record<GitFile['status'], string> = {
  staged: 'Staged',
  unstaged: 'Unstaged',
  untracked: 'Untracked',
}

export function gitFilesForPath(detail: GitDetail, path: string): GitFile[] {
  return [...detail.staged, ...detail.unstaged, ...detail.untracked].filter(
    (file) => file.path === path,
  )
}

interface GitDiffPanelProps {
  files: GitFile[]
  loading?: boolean
  error?: string | null
}

export function GitDiffPanel({ files, loading = false, error = null }: GitDiffPanelProps) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground" data-testid="git-file-diff">
        <Loader2 className="size-4 animate-spin" />
        Loading Git diff…
      </div>
    )
  }

  if (error) {
    return (
      <div
        className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        role="alert"
        data-testid="git-file-diff"
      >
        {error}
      </div>
    )
  }

  if (files.length === 0) {
    return (
      <p className="py-8 text-sm text-muted-foreground" data-testid="git-file-diff">
        No Git diff available.
      </p>
    )
  }

  return (
    <div className="space-y-4" data-testid="git-file-diff">
      {files.map((file, index) => (
        <section key={`${file.status}:${file.path}:${index}`} className="min-w-0">
          <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            {gitDiffStatusLabels[file.status]}
            <span className="font-normal normal-case">({file.code})</span>
          </h2>
          <DiffView diff={file.diff} />
        </section>
      ))}
    </div>
  )
}

function ExecutableBadge() {
  return (
    <Badge
      variant="outline"
      className="exec-file-badge shrink-0 border-transparent bg-slate-100 px-1.5 py-px font-normal text-slate-600 select-none"
      title="Executable"
      aria-label="Executable"
    >
      <Terminal className="size-2.5" aria-hidden="true" />
    </Badge>
  )
}

function toEntries(list: FileEntry[]): BrowserEntry[] {
  return list.map((e) => ({
    kind: e.kind,
    name: e.name,
    path: e.path,
    status: e.status,
    markdown: /\.(md|markdown)$/i.test(e.path),
    executable: e.executable,
  }))
}

function applyDirStatus(nodes: TreeNode[]) {
  for (const node of nodes) {
    if (node.kind !== 'dir') continue
    const task = node.children.find(
      (c): c is TreeFile => c.kind === 'file' && c.name === 'task.md',
    )
    if (task?.status) node.status = task.status
    applyDirStatus(node.children)
  }
}

const gitStatusPriority = ['staged', 'modified', 'untracked', 'deleted']

function gitStatusRank(status: string): number {
  const rank = gitStatusPriority.indexOf(status)
  return rank === -1 ? gitStatusPriority.length : rank
}

function preferGitStatus(current: string | undefined, candidate: string): string {
  if (!current || gitStatusRank(candidate) < gitStatusRank(current)) return candidate
  return current
}

function buildDirectoryGitStatuses(gitStatus: Record<string, string>): Map<string, string> {
  const directoryStatuses = new Map<string, string>()
  for (const [path, status] of Object.entries(gitStatus)) {
    const parts = path.replace(/\/+$/, '').split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) {
      const dirPath = parts.slice(0, i).join('/')
      directoryStatuses.set(dirPath, preferGitStatus(directoryStatuses.get(dirPath), status))
    }
  }
  return directoryStatuses
}

function applyDirGitStatus(nodes: TreeNode[], directoryStatuses: Map<string, string>) {
  for (const node of nodes) {
    if (node.kind !== 'dir') continue
    node.gitStatus = directoryStatuses.get(node.dirPath)
    applyDirGitStatus(node.children, directoryStatuses)
  }
}

function buildTree(list: BrowserEntry[], gitStatus: Record<string, string>): TreeNode[] {
  const root: TreeNode[] = []
  const sorted = [...list].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
    return a.path.localeCompare(b.path)
  })
  const dirCache = new Map<string, TreeDir>()
  const getDir = (dirPath: string): TreeDir => {
    let dir = dirCache.get(dirPath)
    if (dir) return dir
    const name = dirPath.split('/').pop() ?? dirPath
    dir = { kind: 'dir', name, dirPath, children: [] }
    dirCache.set(dirPath, dir)
    const slash = dirPath.lastIndexOf('/')
    if (slash < 0) root.push(dir)
    else getDir(dirPath.slice(0, slash)).children.push(dir)
    return dir
  }
  for (const e of sorted) {
    if (e.kind === 'dir') {
      getDir(e.path).status = e.status
    } else {
      const slash = e.path.lastIndexOf('/')
      const file: TreeFile = {
        kind: 'file',
        name: e.name,
        path: e.path,
        status: e.status,
        gitStatus: gitStatus[e.path],
        executable: e.executable,
      }
      if (slash < 0) root.push(file)
      else getDir(e.path.slice(0, slash)).children.push(file)
    }
  }
  applyDirStatus(root)
  applyDirGitStatus(root, buildDirectoryGitStatuses(gitStatus))
  return root
}

interface ExplorerProps {
  entries: BrowserEntry[]
  selected: string
  onSelect: (path: string) => void
  onOpenProject?: (project: string) => void
  title: string
  gitStatus?: Record<string, string>
  onClose?: () => void
  onNewTask?: () => void
  onMoveFile?: (filePath: string, dirPath: string) => void | Promise<void>
  onChanged?: (revealPath?: string) => void | Promise<void>
  onError?: (message: string) => void
  showHidden?: boolean
  onToggleHidden?: () => void
  onOpenGit?: (path: string) => void
  onOpenReference?: (path: string) => void
  onLoadDir?: (dir: string, force?: boolean) => void | Promise<void>
  onClearSubtree?: (path: string) => void | Promise<void>
  onBeforePathMove?: (oldPath: string, newPath: string) => Promise<boolean>
  onPathMoved?: (oldPath: string, newPath: string) => boolean | Promise<boolean> | void
  onSearchHit?: (hit: FileSearchHit) => void
  expandedPaths?: Set<string>
  onExpandedPathsChange?: Dispatch<SetStateAction<Set<string>>>
}

export function Explorer({ entries, selected, onSelect, onOpenProject, title, gitStatus, onClose, onNewTask, onMoveFile, onChanged, onError, showHidden, onToggleHidden, onOpenGit, onOpenReference, onLoadDir, onClearSubtree, onBeforePathMove, onPathMoved, onSearchHit, expandedPaths: controlledExpandedPaths, onExpandedPathsChange }: ExplorerProps) {
  const { prompt, confirm, alert, showProgress, hideProgress } = useDialogs()
  const { start: startFileExecution } = useFileExecution()
  const [q, setQ] = useState('')
  const [searchMode, setSearchMode] = useState<'name' | 'text' | 'git'>('name')
  const [textResults, setTextResults] = useState<FileSearchResult[]>([])
  const [gitProjects, setGitProjects] = useState<Project[]>([])
  const [gitProjectRoot, setGitProjectRoot] = useState('')
  const [gitProjectsLoading, setGitProjectsLoading] = useState(false)
  const [gitProjectsError, setGitProjectsError] = useState<string | null>(null)
  const [textSearchQuery, setTextSearchQuery] = useState('')
  const [textSearchTotal, setTextSearchTotal] = useState(0)
  const [textSearchTruncated, setTextSearchTruncated] = useState(false)
  const [textSearchLoading, setTextSearchLoading] = useState(false)
  const [textSearchError, setTextSearchError] = useState<string | null>(null)
  const searchRequest = useRef(0)
  const [internalExpandedPaths, setInternalExpandedPaths] = useState<Set<string>>(new Set())
  const expanded = controlledExpandedPaths ?? internalExpandedPaths
  const updateExpandedPaths = onExpandedPathsChange ?? setInternalExpandedPaths
  const [dragOverDir, setDragOverDir] = useState<string | null>(null)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path: string; kind: 'file' | 'dir'; executable?: boolean } | null>(null)
  const [triggerRunState, setTriggerRunState] = useState<{ path: string; running: boolean; result?: TaskTriggerRun; error?: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const ctxRef = useRef<HTMLDivElement | null>(null)
  const uploadInputRef = useRef<HTMLInputElement | null>(null)
  const uploadDirRef = useRef('')
  const noticeTimer = useRef<number | null>(null)
  const showNotice = (text: string) => {
    setNotice(text)
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2000)
  }

  useEffect(() => {
    if (!notice) return
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    }
  }, [notice])

  useEffect(() => {
    if (!ctxMenu) return
    const onDocMouseDown = (e: MouseEvent) => {
      if (!ctxRef.current?.contains(e.target as Node)) setCtxMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null)
    }
    const onClose = () => setCtxMenu(null)
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    window.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [ctxMenu])

  const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

  const runError = (e: unknown) => {
    onError?.(errorMessage(e))
  }

  const newFileInDir = async () => {
    if (!ctxMenu) return
    const name = await prompt(`New file in "${ctxMenu.path}"`)
    if (!name || !name.trim()) return
    const target = ctxMenu.path ? `${ctxMenu.path}/${name.trim()}` : name.trim()
    setCtxMenu(null)
    void api
      .createFile(target)
      .then(async () => {
        await onChanged?.()
        const parentDir = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : ''
        if (parentDir) await onLoadDir?.(parentDir, true)
        onSelect(target)
      })
      .catch(runError)
  }

  const newFolderInDir = async () => {
    if (!ctxMenu) return
    const name = await prompt(`New folder in "${ctxMenu.path}"`)
    if (!name || !name.trim()) return
    const target = ctxMenu.path ? `${ctxMenu.path}/${name.trim()}` : name.trim()
    setCtxMenu(null)
    void api
      .createDir(target)
      .then(async () => {
        await onChanged?.()
        const parentDir = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : ''
        if (parentDir) await onLoadDir?.(parentDir, true)
        onSelect(target)
      })
      .catch(runError)
  }

  const openUpload = () => {
    if (!ctxMenu || ctxMenu.kind !== 'dir' || uploading) return
    uploadDirRef.current = ctxMenu.path
    setCtxMenu(null)
    if (uploadInputRef.current) {
      uploadInputRef.current.value = ''
      uploadInputRef.current.click()
    }
  }

  const handleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    const directory = uploadDirRef.current
    e.target.value = ''
    if (files.length === 0) return

    const count = files.length + ' file' + (files.length === 1 ? '' : 's')
    const destination = directory || 'project root'
    showProgress(`Uploading ${count} to ${destination}…`)
    setUploading(true)
    void (async () => {
      try {
        await api.uploadFiles(directory, files)
      } catch (error) {
        hideProgress()
        setUploading(false)
        await alert(`Upload failed.\n\n${errorMessage(error)}`)
        return
      }

      hideProgress()
      setUploading(false)
      let refreshError: string | null = null
      try {
        await onChanged?.()
        await onLoadDir?.(directory, true)
      } catch (error) {
        refreshError = errorMessage(error)
      }

      const refreshMessage = refreshError
        ? `\n\nThe upload succeeded, but the file list could not be refreshed.\n${refreshError}`
        : ''
      await alert(`Upload succeeded: ${count} uploaded to ${destination}.${refreshMessage}`)
    })()
      .catch((error) => {
        hideProgress()
        setUploading(false)
        void alert(`Upload failed.\n\n${errorMessage(error)}`)
      })
  }

  const copyRelativePath = () => {
    if (!ctxMenu) return
    const text = ctxMenu.path
    setCtxMenu(null)
    void copyToClipboard(text)
      .then(() => showNotice(`Copied "${text}"`))
      .catch(runError)
  }

  const openGit = () => {
    if (!ctxMenu) return
    onOpenGit?.(ctxMenu.path)
    setCtxMenu(null)
  }

  const openDirectoryAsProject = async () => {
    if (!ctxMenu || ctxMenu.kind !== 'dir') return
    const rel = ctxMenu.path
    setCtxMenu(null)
    try {
      const projects = await api.listProjects()
      const current = projects.find((entry) => entry.name === getProject())
      if (!current?.path) throw new Error('Could not resolve the current project path.')
      const path = rel ? `${current.path.replace(/\/+$/, '')}/${rel}` : current.path
      const existing = projects.find((entry) => entry.path === path)
      const created = existing ?? await api.createProject(path)
      window.dispatchEvent(new Event('mybox:projects-changed'))
      onOpenProject?.(created.name)
    } catch (error) {
      runError(error)
    }
  }

  const openReference = () => {
    if (!ctxMenu) return
    const path = ctxMenu.path
    setCtxMenu(null)
    onOpenReference?.(path)
  }

  const copyPath = () => {
    if (!ctxMenu) return
    const rel = ctxMenu.path
    const proj = getProject()
    setCtxMenu(null)
    void (proj
      ? (async () => {
          let abs = rel
          try {
            const projects = await api.listProjects()
            const current = projects.find((p) => p.name === proj)
            if (current?.path) abs = `${current.path.replace(/\/+$/, '')}/${rel}`
          } catch {
            /* fall back to relative path */
          }
          await copyToClipboard(abs)
          showNotice(`Copied "${abs}"`)
        })()
      : copyToClipboard(rel).then(() => showNotice(`Copied "${rel}"`))
    ).catch(runError)
  }

  const renameEntry = async () => {
    if (!ctxMenu) return
    const label = ctxMenu.kind === 'dir' ? 'folder' : 'file'
    const oldPath = ctxMenu.path
    const newPath = await prompt(
      `Rename ${label} — enter a path relative to the project root.`,
      oldPath,
    )
    if (!newPath || !newPath.trim() || newPath.trim() === oldPath) return
    const targetPath = newPath.trim()
    if (onBeforePathMove && !(await onBeforePathMove(oldPath, targetPath))) return
    setCtxMenu(null)
    void api
      .moveFile(oldPath, targetPath)
      .then(async () => {
        await onChanged?.()
        if (oldPath !== targetPath) await onClearSubtree?.(oldPath)
        const oldDir = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : ''
        const newDir = targetPath.includes('/') ? targetPath.slice(0, targetPath.lastIndexOf('/')) : ''
        for (const dir of new Set([oldDir, newDir])) if (dir) await onLoadDir?.(dir, true)
        const handled = await onPathMoved?.(oldPath, targetPath)
        if (handled !== false) onSelect(targetPath)
      })
      .catch(runError)
  }

  const removeEntry = async () => {
    if (!ctxMenu) return
    const path = ctxMenu.path
    const isDir = ctxMenu.kind === 'dir'
    setCtxMenu(null)
    const label = isDir ? `Directory "${path}" and all its contents` : `"${path}"`
    if (!(await confirm(`Delete ${label}?`))) return
    void api
      .deleteFile(path)
      .then(async () => {
        await onChanged?.()
        if (isDir) await onClearSubtree?.(path)
        const parentDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (parentDir) await onLoadDir?.(parentDir, true)
        if (selected === path) onSelect('')
      })
      .catch(runError)
  }

  const openCtxMenu = (e: React.MouseEvent, path: string, kind: 'file' | 'dir', executable?: boolean) => {
    e.preventDefault()
    e.stopPropagation()
    setCtxMenu({ x: e.clientX, y: e.clientY, path, kind, executable })
  }

  const executeEntry = () => {
    if (!ctxMenu) return
    const path = ctxMenu.path
    setCtxMenu(null)
    startFileExecution(path)
  }

  const runTriggerEntry = () => {
    if (!ctxMenu || ctxMenu.kind !== 'dir') return
    const triggerID = taskTriggerIDFromDirectory(ctxMenu.path)
    if (!triggerID) return
    const path = ctxMenu.path
    setCtxMenu(null)
    setTriggerRunState({ path, running: true })
    void api
      .runTaskTrigger(triggerID)
      .then((result) => {
        setTriggerRunState({ path, running: false, result })
        const taskPath = result.task_id?.trim() ? `_tasks/${result.task_id}/task.md` : undefined
        void Promise.resolve(onChanged?.(taskPath))
          .then(() => {
            if (taskPath) onSelect(taskPath)
          })
          .catch((e) => onError?.(errorMessage(e)))
      })
      .catch((e) => setTriggerRunState({ path, running: false, error: errorMessage(e) }))
  }

  const duplicateEntry = async () => {
    if (!ctxMenu) return
    const path = ctxMenu.path
    const isDir = ctxMenu.kind === 'dir'
    const base = path.split('/').pop() ?? path
    const dot = base.lastIndexOf('.')
    const copyName = dot > 0 ? base.slice(0, dot) + '-copy' + base.slice(dot) : base + '-copy'
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    const defaultPath = dir ? `${dir}/${copyName}` : copyName
    const newPath = await prompt(isDir ? 'New directory path' : 'New file path', defaultPath)
    if (!newPath || !newPath.trim() || newPath.trim() === path) return
    setCtxMenu(null)
    void api
      .copyFile(path, newPath.trim())
      .then(async () => {
        await onChanged?.()
        if (isDir) await onClearSubtree?.(path)
        const parentDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (parentDir) await onLoadDir?.(parentDir, true)
        onSelect(newPath.trim())
      })
      .catch(runError)
  }

  const filtering = q.trim() !== ''

  const runTextSearch = useCallback((value: string) => {
    const query = value.trim()
    const requestId = ++searchRequest.current
    if (!query) {
      setTextResults([])
      setTextSearchTotal(0)
      setTextSearchTruncated(false)
      setTextSearchLoading(false)
      setTextSearchError(null)
      return
    }
    setTextSearchLoading(true)
    setTextSearchError(null)
    setTextSearchQuery(query)
    void api
      .searchFiles({ q: query, showHidden: showHidden ?? true })
      .then((response) => {
        if (requestId !== searchRequest.current) return
        setTextResults(response.results)
        setTextSearchTotal(response.total)
        setTextSearchTruncated(response.truncated)
      })
      .catch((e) => {
        if (requestId !== searchRequest.current) return
        setTextResults([])
        setTextSearchTotal(0)
        setTextSearchTruncated(false)
        setTextSearchError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (requestId === searchRequest.current) setTextSearchLoading(false)
      })
  }, [showHidden])

  useEffect(() => {
    if (searchMode !== 'text') {
      ++searchRequest.current
      setTextSearchLoading(false)
      return
    }
    const query = q.trim()
    if (!query) {
      runTextSearch('')
      return
    }
    setTextSearchLoading(true)
    setTextSearchError(null)
    const timer = window.setTimeout(() => runTextSearch(query), 350)
    return () => window.clearTimeout(timer)
  }, [q, runTextSearch, searchMode])

  useEffect(() => {
    if (searchMode !== 'git') return
    let cancelled = false
    setGitProjectsLoading(true)
    setGitProjectsError(null)
    void Promise.all([api.listGitRepositories(), api.listProjects()])
      .then(([projects, registeredProjects]) => {
        if (cancelled) return
        setGitProjects(projects)
        setGitProjectRoot(registeredProjects.find((project) => project.name === getProject())?.path ?? '')
      })
      .catch((error) => {
        if (!cancelled) setGitProjectsError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!cancelled) setGitProjectsLoading(false)
      })
    return () => { cancelled = true }
  }, [searchMode])

  const openGitProject = async (project: Project) => {
    try {
      const projects = await api.listProjects()
      const existingPath = projects.find((entry) => entry.path === project.path)
      const conflictingName = projects.find((entry) => entry.name === project.name && entry.path !== project.path)
      if (!existingPath && conflictingName) {
        throw new Error(`A different project named "${project.name}" is already registered.`)
      }
      const opened = existingPath ?? await api.createProject(project.path)
      window.dispatchEvent(new Event('mybox:projects-changed'))
      onOpenProject?.(opened.name)
    } catch (error) {
      runError(error)
    }
  }

  const selectSearchMode = (mode: 'name' | 'text' | 'git') => {
    setSearchMode(mode)
    if (mode === 'name') {
      ++searchRequest.current
      setTextSearchLoading(false)
      setTextSearchError(null)
    }
  }

  const submitSearch = (value: string) => {
    if (searchMode === 'text') runTextSearch(value)
  }

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return entries.filter(
      (e) =>
        !needle || e.path.toLowerCase().includes(needle),
    )
  }, [entries, q])

  const filteredGitProjects = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const root = gitProjectRoot.replaceAll('\\', '/').replace(/\/+$/, '')
    return gitProjects.filter((project) => {
      const path = project.path.replaceAll('\\', '/')
      const relativePath = root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)
        ? path.slice(root.length + 1)
        : path
      return !needle || relativePath.toLowerCase().includes(needle)
    })
  }, [gitProjectRoot, gitProjects, q])

  const relativeGitProjectPath = (project: Project) => {
    const root = gitProjectRoot.replaceAll('\\', '/').replace(/\/+$/, '')
    const path = project.path.replaceAll('\\', '/')
    return root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)
      ? path.slice(root.length + 1)
      : path
  }

  const tree = useMemo(() => buildTree(entries, gitStatus ?? {}), [entries, gitStatus])

  const toggle = (dirPath: string) => {
    const open = expanded.has(dirPath)
    if (!open) onLoadDir?.(dirPath)
    updateExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  useEffect(() => {
    if (!selected) return
    const parts = selected.split('/')
    const dirs: string[] = []
    let prefix = ''
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
      dirs.push(prefix)
    }
    if (dirs.length === 0) return
    updateExpandedPaths((prev) => {
      const next = new Set(prev)
      for (const d of dirs) next.add(d)
      return next
    })
  }, [selected])

  const dropFile = (dirPath: string) => (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragOverDir(null)
    const file = e.dataTransfer.getData('text/plain')
    if (file) onMoveFile?.(file, dirPath)
  }

  const rootDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOverDir(null)
    const file = e.dataTransfer.getData('text/plain')
    if (file) onMoveFile?.(file, '')
  }

  const items: ReactNode[] = []
  const renderNodes = (nodes: TreeNode[], depth: number, parent?: TreeDir) => {
    for (const node of nodes) {
      const pad = depth * 14
      if (node.kind === 'dir') {
        const open = expanded.has(node.dirPath)
        const highlighted = dragOverDir === node.dirPath
        const draggable = !!onMoveFile
        items.push(
          <li
            key={`dir:${node.dirPath}`}
            className={cn(
              'knowledge-tree-row flex min-h-[26px] items-center gap-1 rounded-md px-1 leading-[1.4] hover:bg-muted',
              draggable && 'drop-target cursor-copy',
              highlighted && 'drag-over bg-primary text-white',
            )}
            style={{ paddingLeft: pad }}
            {...(draggable
              ? {
                  onDragOver: (e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    if (dragOverDir !== node.dirPath) setDragOverDir(node.dirPath)
                  },
                  onDragLeave: (e) => {
                    if (
                      dragOverDir === node.dirPath &&
                      !e.currentTarget.contains(e.relatedTarget as Node)
                    ) {
                      setDragOverDir(null)
                    }
                  },
                  onDrop: dropFile(node.dirPath),
                }
              : {})}
            onContextMenu={(e) => {
              openCtxMenu(e, node.dirPath, 'dir')
            }}
          >
            <button
              className={cn(
                'knowledge-caret flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded p-0 text-muted-foreground hover:bg-muted hover:text-primary',
                open && 'open',
              )}
              aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`}
              onClick={() => toggle(node.dirPath)}
            >
              <svg
                className={cn('caret-icon h-3 w-3 shrink-0 transition-transform', open && 'rotate-90')}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
            <button
              className={cn(
                'knowledge-dir flex min-w-0 flex-1 cursor-pointer items-center self-stretch bg-transparent p-0 text-left text-sm font-semibold whitespace-nowrap text-foreground overflow-hidden text-ellipsis hover:text-primary',
                node.dirPath === selected && 'active text-primary',
              )}
              onClick={() => {
                onSelect(node.dirPath)
                if (!open) toggle(node.dirPath)
              }}
              onAuxClick={(e) => handleAuxClick(e, node.dirPath)}
            >
              {node.name}
            </button>
            <GitFileBadge status={node.gitStatus} />
            <FileStatusBadge status={node.status} />
          </li>,
        )
        if (open) renderNodes(node.children, depth + 1, node)
      } else {
        items.push(
          <li
            key={`file:${node.path}`}
            className="knowledge-tree-row flex min-h-[26px] items-center gap-1 rounded-md px-1 leading-[1.4] hover:bg-muted"
            style={{ paddingLeft: pad + 20 }}
            {...{
              draggable: true,
              onDragStart: (e) => {
                e.dataTransfer.setData('text/plain', node.path)
                e.dataTransfer.effectAllowed = 'move'
              },
              onDragEnd: () => setDragOverDir(null),
              onDragOver: (e) => e.stopPropagation(),
            }}
            onContextMenu={(e) => {
              openCtxMenu(e, node.path, 'file', node.executable)
            }}
          >
            <button
              className={cn(
                'knowledge-file flex min-w-0 flex-1 cursor-pointer items-center self-stretch bg-transparent p-0 text-left text-sm whitespace-nowrap text-foreground overflow-hidden text-ellipsis hover:text-primary',
                node.path === selected && 'active text-primary font-semibold',
              )}
              onClick={() => onSelect(node.path)}
              onAuxClick={(e) => handleAuxClick(e, node.path)}
            >
              {node.name}
            </button>
            {node.executable && <ExecutableBadge />}
            <GitFileBadge status={gitStatus?.[node.path]} />
            <FileStatusBadge status={parent?.status && node.name === 'task.md' ? undefined : node.status} />
          </li>,
        )
      }
    }
  }
  renderNodes(tree, 0)

  const fileMatches = filtered.filter((e) => e.kind === 'file')

  const openTextResult = (result: FileSearchResult) => {
    if (onSearchHit) {
      onSearchHit({ path: result.path, line: result.line, query: textSearchQuery || q.trim() })
    } else {
      onSelect(result.path)
    }
  }

  const highlightedSnippet = (snippet: string, query: string) => {
    if (!query) return snippet
    const parts = snippet.split(new RegExp(`(${query.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')})`, 'ig'))
    return parts.map((part, index) =>
      part.toLowerCase() === query.toLowerCase() ? <mark key={index} className="rounded bg-yellow-200 px-0.5 text-inherit dark:bg-yellow-700">{part}</mark> : part,
    )
  }

  return (
    <div className="knowledge-explorer flex h-full min-h-0 w-full flex-col overflow-y-auto bg-card p-2.5">
      <div className="page-header mb-1 flex flex-wrap items-center gap-3">
        {onClose && (
          <Button
            variant="ghost"
            size="sm"
            className="mobile-close hidden max-lg:inline-flex"
            onClick={onClose}
            aria-label="Close explorer"
          >
            ← Back
          </Button>
        )}
        <h1 className="text-lg font-bold">{title}</h1>
        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'cursor-pointer')}
              aria-label="New file"
              title="New file or folder"
            >
              <FilePlus />
              <ChevronDown className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => dispatchNavAction('new-file')}>
                <FilePlus />
                New file
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => dispatchNavAction('new-folder')}>
                <FolderPlus />
                New folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="sm"
            className="cursor-pointer"
            onClick={() => {
              if (onNewTask) onNewTask()
              else dispatchNavAction('new-task')
            }}
            aria-label="New task"
            title="New task"
          >
            <ListPlus />
          </Button>
        </div>
        {showHidden !== undefined && onToggleHidden && (
          <Button
            variant="ghost"
            size="sm"
            className={cn('cursor-pointer', showHidden && 'text-primary')}
            aria-pressed={showHidden}
            aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
            title={
              showHidden
                ? 'Hidden files are shown — click to hide them'
                : 'Hidden files are hidden — click to show them'
            }
            onClick={onToggleHidden}
          >
            {showHidden ? <Eye /> : <EyeOff />}
          </Button>
        )}
      </div>
      <div className="toolbar my-3 flex flex-col gap-2">
        <div className="flex gap-1" role="group" aria-label="Search mode">
          <Button
            type="button"
            variant={searchMode === 'name' ? 'secondary' : 'ghost'}
            size="xs"
            className="cursor-pointer"
            aria-pressed={searchMode === 'name'}
            onClick={() => selectSearchMode('name')}
          >
            <Search />
            Name
          </Button>
          <Button
            type="button"
            variant={searchMode === 'text' ? 'secondary' : 'ghost'}
            size="xs"
            className="cursor-pointer"
            aria-pressed={searchMode === 'text'}
            onClick={() => selectSearchMode('text')}
          >
            <Search />
            Text
          </Button>
          <Button
            type="button"
            variant={searchMode === 'git' ? 'secondary' : 'ghost'}
            size="xs"
            className="cursor-pointer"
            aria-pressed={searchMode === 'git'}
            onClick={() => selectSearchMode('git')}
          >
            <GitBranch />
            Git
          </Button>
        </div>
        <SearchBar
          value={q}
          onChange={setQ}
          onSubmit={submitSearch}
          placeholder={searchMode === 'text' ? 'Search file contents…' : searchMode === 'git' ? 'Search Git projects…' : 'Search file names…'}
        />
      </div>
      {searchMode === 'git' ? (
        <div className="flex min-h-0 flex-col gap-2">
          {gitProjectsLoading && <p className="text-sm text-muted-foreground">Loading Git projects…</p>}
          {gitProjectsError && <p className="text-sm text-destructive">{gitProjectsError}</p>}
          {!gitProjectsLoading && !gitProjectsError && filteredGitProjects.length > 0 && (
            <ul className="file-list m-0 flex list-none flex-col gap-1 p-0">
              {filteredGitProjects.map((project) => {
                const relativePath = relativeGitProjectPath(project)
                return (
                <li key={project.path}>
                  <button
                    type="button"
                    className="flex min-w-0 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted"
                    onClick={() => void openGitProject(project)}
                    title={relativePath}
                  >
                    <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{relativePath}</span>
                  </button>
                </li>
                )
              })}
            </ul>
          )}
          {!gitProjectsLoading && !gitProjectsError && filteredGitProjects.length === 0 && (
            <p className="text-sm text-muted-foreground">No Git projects found.</p>
          )}
        </div>
      ) : entries.length === 0 ? (
        <p className="muted text-sm text-muted-foreground">No files yet.</p>
      ) : searchMode === 'text' && filtering ? (
        <div className="flex min-h-0 flex-col gap-2">
          {textSearchLoading && <p className="text-sm text-muted-foreground">Searching…</p>}
          {textSearchError && <p className="text-sm text-destructive">{textSearchError}</p>}
          {!textSearchLoading && !textSearchError && textResults.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">
                {textSearchTruncated ? `Showing first ${textResults.length} of ${textSearchTotal} files` : `${textSearchTotal} ${textSearchTotal === 1 ? 'file' : 'files'} found`}
              </p>
              <ul className="file-list m-0 flex list-none flex-col gap-2 p-0">
                {textResults.map((result) => (
                  <li key={result.path} className="min-w-0">
                    <button
                      type="button"
                      className="flex min-w-0 w-full cursor-pointer flex-col items-start rounded-md px-1 py-1 text-left hover:bg-muted"
                      onClick={() => openTextResult(result)}
                      title={`Open ${result.path} at line ${result.line}`}
                    >
                      <span className="w-full truncate text-sm font-medium text-foreground hover:text-primary">{result.path}</span>
                      <span className="w-full truncate text-xs text-muted-foreground">
                        line {result.line} · {result.match_count} {result.match_count === 1 ? 'match' : 'matches'} · {highlightedSnippet(result.snippet, q.trim())}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!textSearchLoading && !textSearchError && textResults.length === 0 && (
            <p className="text-sm text-muted-foreground">No matches.</p>
          )}
        </div>
      ) : filtering ? (
        <ul className="file-list m-0 flex list-none flex-col gap-2 p-0">
          {fileMatches.map((e) => (
            <li key={e.path} className="flex flex-wrap items-center gap-2">
              <Button variant="link" size="xs" onClick={() => onSelect(e.path)} onAuxClick={(ev) => handleAuxClick(ev, e.path)}>
                {e.path}
              </Button>
              {e.executable && <ExecutableBadge />}
              <FileStatusBadge status={e.status} />
            </li>
          ))}
          {fileMatches.length === 0 && <li className="text-muted-foreground">No matches.</li>}
        </ul>
      ) : onMoveFile ? (
        <ul className="knowledge-tree m-0 mt-2 list-none p-0" onDragOver={(e) => e.preventDefault()} onDrop={rootDrop}>
          {items}
        </ul>
      ) : (
        <ul className="knowledge-tree m-0 mt-2 list-none p-0">{items}</ul>
      )}
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleUpload}
        aria-label="Upload files"
      />
      {ctxMenu && (
        <div
          ref={ctxRef}
          role="menu"
          aria-label="Explorer actions"
          className="fixed z-50 min-w-44 origin-top rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 200),
            top: Math.min(ctxMenu.y, window.innerHeight - 280),
          }}
        >
          <div className="px-2 pt-1 pb-1 text-xs text-muted-foreground select-none">{ctxMenu.path}</div>
          {ctxMenu.kind === 'dir' && (
            <>
              <button role="menuitem" className="file-action-item" onClick={() => void openDirectoryAsProject()} data-testid="file-open-as-project">
                <FolderHeart className="size-3.5" />
                Open as project
              </button>
              <button role="menuitem" className="file-action-item" onClick={newFileInDir}>
                <FilePlus className="size-3.5" />
                New File
              </button>
              <button role="menuitem" className="file-action-item" onClick={newFolderInDir}>
                <FolderHeart className="size-3.5" />
                New Folder
              </button>
              <button
                role="menuitem"
                className="file-action-item"
                onClick={openUpload}
                data-testid="file-upload"
                disabled={uploading}
              >
                <Upload className="size-3.5" />
                Upload
              </button>
              <button
                role="menuitem"
                className="file-action-item"
                onClick={openGit}
                data-testid="file-open-git"
              >
                <GitBranch className="size-3.5" />
                Open Git
              </button>
              {taskTriggerIDFromDirectory(ctxMenu.path) && (
                <button
                  role="menuitem"
                  className="file-action-item"
                  onClick={runTriggerEntry}
                  data-testid="task-trigger-run"
                >
                  <Terminal className="size-3.5" />
                  Run trigger
                </button>
              )}
              <div className="my-1 h-px bg-border" />
            </>
          )}
          {ctxMenu.kind === 'file' && ctxMenu.executable && (
            <>
              <button
                role="menuitem"
                className="file-action-item"
                onClick={executeEntry}
                data-testid="file-execute"
                title="Run the file and show its output"
              >
                <Terminal className="size-3.5" />
                Execute
              </button>
              <div className="my-1 h-px bg-border" />
            </>
          )}
          {onOpenReference && (
            <button role="menuitem" className="file-action-item" onClick={openReference}>
              <PanelRightOpen className="size-3.5" />
              Open in reference pane
            </button>
          )}
          <button role="menuitem" className="file-action-item" onClick={duplicateEntry}>
            <Copy className="size-3.5" />
            Duplicate
          </button>
          <button role="menuitem" className="file-action-item" onClick={copyPath}>
            <Text className="size-3.5" />
            Copy Path
          </button>
          <button role="menuitem" className="file-action-item" onClick={copyRelativePath}>
            <Text className="size-3.5" />
            Copy Relative Path
          </button>
          <div className="my-1 h-px bg-border" />
          <button role="menuitem" className="file-action-item" onClick={renameEntry}>
            <Text className="size-3.5" />
            Rename
          </button>
          <button
            role="menuitem"
            className="file-action-item text-destructive"
            onClick={removeEntry}
          >
            <Trash2 className="size-3.5" />
            Delete
          </button>
        </div>
      )}
      {notice && (
        <div className="pointer-events-none fixed right-3 bottom-3 z-50 rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
          {notice}
        </div>
      )}
      {triggerRunState && (
        <TaskTriggerRunResultModal
          path={triggerRunState.path}
          running={triggerRunState.running}
          result={triggerRunState.result}
          error={triggerRunState.error}
          onClose={() => setTriggerRunState(null)}
        />
      )}
    </div>
  )
}

function TaskTriggerRunResultModal({
  path,
  running,
  result,
  error,
  onClose,
}: {
  path: string
  running: boolean
  result?: TaskTriggerRun
  error?: string
  onClose: () => void
}) {
  useEscapeKey(onClose)

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Run trigger ${path}`}
    >
      <div
        className="flex w-full max-w-lg flex-col rounded-lg border bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate text-sm font-semibold">{path}</span>
          </div>
          <button
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClose}
            aria-label="Close trigger result"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="p-4">
          {running ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Running trigger…
            </div>
          ) : error ? (
            <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          ) : result ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Status</dt>
              <dd className="font-medium">{result.status}</dd>
              <dt className="text-muted-foreground">Run ID</dt>
              <dd className="break-all font-mono text-xs">{result.id}</dd>
              {result.task_id && (
                <>
                  <dt className="text-muted-foreground">Task ID</dt>
                  <dd className="break-all font-mono text-xs">{result.task_id}</dd>
                </>
              )}
              {result.agent_name && (
                <>
                  <dt className="text-muted-foreground">Agent</dt>
                  <dd>{result.agent_name}</dd>
                </>
              )}
            </dl>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export interface PaneHandle {
  hasUnsavedChanges: () => boolean
  save: () => Promise<boolean>
  discardChanges: () => void
}

interface PaneProps {
  path: string
  entry?: BrowserEntry
  list: BrowserEntry[]
  loadCompletionDir: (dir: string) => Promise<LinkPathItem[]>
  favorites: Favorite[]
  refreshMeta: () => Promise<void>
  onRecentChanged?: (path: string) => void
  onChanged: (revealPath?: string) => void | Promise<void>
  onGitStatusChange: () => void
  onOpen: (path: string, line?: number, plainMode?: boolean) => void
  onDeleted: (path: string) => void
  onBeforeMove?: (oldPath: string, newPath: string) => Promise<boolean>
  onMoved?: (oldPath: string, newPath: string) => boolean | Promise<boolean> | void
  explorerOpen: boolean
  onToggleExplorer: () => void
  onRefresh: () => void
  refreshKey: number
  gitStatus?: string
  onGitDiffOpenChange?: (open: boolean) => void
  agentSidebarOpen?: boolean
  openAgentPaneId?: string | null
  taskAgentPaneId?: string
  taskAgentName?: string
  taskAgentStatus?: string
  onOpenAgentPane?: (paneId: string) => void
  refreshHerdr?: () => void | Promise<void>
  onOpenGit?: (path: string) => void
  searchHit?: FileSearchHit | null
  scrollRef?: RefObject<HTMLDivElement | null>
  paneLabel?: 'Main' | 'Reference'
  focusLine?: number
  plainMode?: boolean
  onDirtyChange?: (dirty: boolean) => void
  showExplorerToggle?: boolean
}

const Pane = forwardRef<PaneHandle, PaneProps>(function Pane({
  path,
  entry,
  list,
  loadCompletionDir,
  favorites,
  refreshMeta,
  onRecentChanged,
  onChanged,
  onGitStatusChange,
  onOpen,
  onDeleted,
  onBeforeMove,
  onMoved,
  explorerOpen,
  onToggleExplorer,
  onRefresh,
  refreshKey,
  gitStatus,
  onGitDiffOpenChange,
  agentSidebarOpen,
  openAgentPaneId,
  taskAgentPaneId,
  taskAgentName: linkedAgentName,
  taskAgentStatus: linkedAgentStatus,
  onOpenAgentPane,
  refreshHerdr,
  onOpenGit,
  searchHit,
  scrollRef,
  paneLabel = 'Main',
  focusLine,
  plainMode = false,
  onDirtyChange,
  showExplorerToggle = true,
}, ref) {
  const { prompt, confirm } = useDialogs()
  const { start: startFileExecution } = useFileExecution()
  const [content, setContent] = useState('')
  const [unsupportedMediaTypePath, setUnsupportedMediaTypePath] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [draftFm, setDraftFm] = useState<Record<string, unknown>>({})
  const [draftBody, setDraftBody] = useState('')
  const [editing, setEditing] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  const [showGitDiff, setShowGitDiff] = useState(false)
  const [gitDiffFiles, setGitDiffFiles] = useState<GitFile[]>([])
  const [gitDiffLoading, setGitDiffLoading] = useState(false)
  const [gitDiffError, setGitDiffError] = useState<string | null>(null)
  const gitDiffRequest = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [crlf, setCrlf] = useState(false)
  const [isFav, setIsFav] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [taskStatusUpdating, setTaskStatusUpdating] = useState(false)
  const [taskAgentLaunchOpen, setTaskAgentLaunchOpen] = useState(false)
  const [taskAgentKind, setTaskAgentKind] = useState(() => {
    const saved = window.localStorage.getItem(TASK_AGENT_KIND_STORAGE_KEY)
    return saved === 'opencode' || saved === 'codex' ? saved : 'codex'
  })
  const [startingTaskAgent, setStartingTaskAgent] = useState(false)
  const [taskAgentLaunchError, setTaskAgentLaunchError] = useState<string | null>(null)
  const [copyDialogOpen, setCopyDialogOpen] = useState(false)
  const [fileCopied, setFileCopied] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const editStartLine = useRef<number | null>(null)
  const viewScroll = useRef<{ path: string; top: number; maxTop: number } | null>(null)

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuOpen && !menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [menuOpen])

  const runAction = (fn: () => void) => {
    setMenuOpen(false)
    fn()
  }
  const [activeHeading, setActiveHeading] = useState<string | null>(null)
  const isMobile = useIsMobile()
  const outlineStorageKey = paneLabel === 'Reference' ? `${OUTLINE_STORAGE_KEY}_reference` : OUTLINE_STORAGE_KEY
  const [outlineOpen, setOutlineOpen] = useState<boolean>(() => {
    const saved = window.localStorage.getItem(outlineStorageKey)
    if (saved !== null) return saved === '1'
    return false
  })
  const outlineBeforeAgentRef = useRef<boolean | null>(null)
  const {
    width: outlineWidth,
    resizing: outlineResizing,
    handlePointerDown: handleOutlineResizeStart,
    handleKeyDown: handleOutlineResizeKeyDown,
  } = useResizableWidth({
    storageKey: DETAILS_WIDTH_STORAGE_KEY,
    defaultWidth: DEFAULT_DETAILS_WIDTH,
    handleSide: 'left',
  })

  useEffect(() => {
    if (agentSidebarOpen) return
    window.localStorage.setItem(outlineStorageKey, outlineOpen ? '1' : '0')
  }, [agentSidebarOpen, outlineOpen, outlineStorageKey])

  useEffect(() => {
    if (agentSidebarOpen) {
      if (outlineBeforeAgentRef.current === null) outlineBeforeAgentRef.current = outlineOpen
      setOutlineOpen(false)
      return
    }
    if (outlineBeforeAgentRef.current !== null) {
      setOutlineOpen(outlineBeforeAgentRef.current)
      outlineBeforeAgentRef.current = null
    }
  }, [agentSidebarOpen, outlineOpen])

  const byPath = useMemo(() => {
    const m = new Map<string, string>()
    for (const e of list) m.set(normalizePath(e.path), e.path)
    return m
  }, [list])

  const isDir = entry?.kind === 'dir'
  const taskAgentPanelOpen = Boolean(
    taskAgentPaneId && agentSidebarOpen && openAgentPaneId === taskAgentPaneId,
  )
  const taskAgentState = !taskAgentPaneId ? 'not-started' : taskAgentPanelOpen ? 'open' : 'available'
  const taskAgentStatus = taskAgentPaneId ? linkedAgentStatus ?? 'unknown' : null
  const taskAgentButtonLabel = !taskAgentPaneId
    ? 'Start task agent'
    : taskAgentPanelOpen
      ? `Task agent panel open; status: ${taskAgentStatus}`
      : `Open task agent panel; status: ${taskAgentStatus}`

  useEffect(() => {
    window.localStorage.setItem(TASK_AGENT_KIND_STORAGE_KEY, taskAgentKind)
  }, [taskAgentKind])

  useEffect(() => {
    if (!taskAgentLaunchOpen) setTaskAgentLaunchError(null)
  }, [taskAgentLaunchOpen])

  const startTaskAgent = useCallback(async () => {
    if (startingTaskAgent) return
    setStartingTaskAgent(true)
    setTaskAgentLaunchError(null)
    try {
      const result = await api.startHerdrFileAgent(path, taskAgentKind)
      if (!result.agent?.pane_id) throw new Error('The task agent started without a pane.')
      setTaskAgentLaunchOpen(false)
      onOpenAgentPane?.(result.agent.pane_id)
      try {
        await refreshHerdr?.()
      } catch (refreshError) {
        setError(`Task agent started, but its status could not be refreshed: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`)
      }
    } catch (e) {
      setTaskAgentLaunchError(e instanceof Error ? e.message : String(e))
    } finally {
      setStartingTaskAgent(false)
    }
  }, [onOpenAgentPane, path, refreshHerdr, startingTaskAgent, taskAgentKind])

  const isImage =
    !isDir && /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path)
  const isPdf = !isDir && /\.pdf$/i.test(path)
  const isHtml = !isDir && /\.html?$/i.test(path)
  const isUnsupported = !isDir && !isImage && !isPdf && unsupportedMediaTypePath === path

  const readmePath = useMemo(() => {
    if (!isDir) return null
    for (const name of ['README.md', 'README.markdown', 'task.md']) {
      const p = `${path}/${name}`
      if (byPath.has(normalizePath(p))) return p
    }
    return null
  }, [isDir, path, byPath])

  const listing = useMemo(
    () => (isDir && !readmePath ? buildDirListing(path, list) : null),
    [isDir, readmePath, path, list],
  )

  useEffect(() => {
    setUnsupportedMediaTypePath(null)
    gitDiffRequest.current += 1
    setError(null)
    setEditing(false)
    setShowDiff(false)
    setShowGitDiff(false)
    setGitDiffFiles([])
    setGitDiffLoading(false)
    setGitDiffError(null)
    setSaved(false)
    setCrlf(false)
    setCopyDialogOpen(false)
    setFileCopied(false)
    editStartLine.current = null
    if (isPdf) {
      setContent('')
      setDraft('')
      setDraftFm({})
      setDraftBody('')
      void api.recordRecent(path).then(() => onRecentChanged?.(path)).catch(() => undefined)
      return
    }
    if (isImage) return
    if (isDir) {
      if (readmePath) {
        void api
          .getFileContent(readmePath)
          .then((c) => {
            setContent(c.content)
            setDraft(c.content)
            setCrlf(hasCRLF(c.content))
            const split = splitFrontmatterForPreview(c.content)
            setDraftBody(split.body)
            setDraftFm(parseTaskFrontmatter(readmePath, split.frontmatter))
          })
          .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      } else {
        const text = listing ?? ''
        setContent(text)
        setDraft(text)
        const split = splitFrontmatterForPreview(text)
        setDraftBody(split.body)
        setDraftFm(parseTaskFrontmatter(path, split.frontmatter))
      }
      return
    }
    void api.getFileContent(path)
      .then((c) => {
        setContent(c.content)
        setDraft(c.content)
        setCrlf(hasCRLF(c.content))
        const split = splitFrontmatterForPreview(c.content)
        setDraftBody(split.body)
        setDraftFm(parseTaskFrontmatter(path, split.frontmatter))
      })
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 415 || e.status === 413)) {
          setUnsupportedMediaTypePath(path)
          setContent('')
          setDraft('')
          setDraftFm({})
          setDraftBody('')
          setCrlf(false)
          return
        }
        setError(e instanceof Error ? e.message : String(e))
      })
    void api.recordRecent(path).then(() => onRecentChanged?.(path)).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, isDir, isImage, isPdf, readmePath, listing, refreshKey])

  useEffect(() => {
    const project = getProject()
    setIsFav(favorites.some((favorite) => favorite.path === path && (!favorite.project || favorite.project === project)))
  }, [favorites, path])

  useEffect(() => {
    if (gitStatus) return
    gitDiffRequest.current += 1
    setShowGitDiff(false)
    setGitDiffFiles([])
  }, [gitStatus])

  useEffect(() => {
    onGitDiffOpenChange?.(showGitDiff)
  }, [onGitDiffOpenChange, showGitDiff])

  const isMarkdown =
    !isUnsupported && (isDir || (entry?.markdown ?? /\.(md|markdown)$/i.test(path)))
  const largeFileTextView = useMemo(() => requiresPlainTextPreview(content), [content])
  const plainMarkdownSource = isMarkdown && plainMode
  const showMarkdownPreview = isMarkdown && !plainMarkdownSource

  const fmSplit = useMemo(
    () => splitFrontmatterForPreview(content),
    [content],
  )
  const metadataPath = readmePath ?? path
  const fmParsed = useMemo(() => {
    if (largeFileTextView) return { ok: true, data: {} }
    const parsed = parseFrontmatter(fmSplit.frontmatter)
    return { ...parsed, data: parseTaskFrontmatter(metadataPath, fmSplit.frontmatter) }
  }, [fmSplit, largeFileTextView, metadataPath])
  const useForm = isMarkdown && !largeFileTextView && fmParsed.ok
  const brokenFrontmatter = isMarkdown && !largeFileTextView && fmSplit.has && !fmParsed.ok

  const tags = useMemo(
    () => largeFileTextView ? [] : extractFrontmatterTags(content),
    [content, largeFileTextView],
  )

  const fav = (enabled: boolean) => {
    void api
      .setFavorite(path, enabled)
      .then(() => {
        setIsFav(enabled)
        void refreshMeta()
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const dirOf = (p: string) => {
    const i = p.lastIndexOf('/')
    return i >= 0 ? p.slice(0, i) : ''
  }

  const baseOf = (p: string) => p.split('/').pop() ?? p

  const duplicate = async () => {
    const base = baseOf(path)
    const dot = base.lastIndexOf('.')
    const copyName = dot > 0 ? base.slice(0, dot) + '-copy' + base.slice(dot) : base + '-copy'
    const dir = dirOf(path)
    const defaultPath = dir ? `${dir}/${copyName}` : copyName
    const newPath = await prompt(isDir ? 'New directory path' : 'New file path', defaultPath)
    if (!newPath || !newPath.trim() || newPath.trim() === path) return
    void api
      .copyFile(path, newPath.trim())
      .then(async () => {
        onChanged()
        onGitStatusChange()
        onOpen(newPath.trim())
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const remove = async () => {
    const label = isDir ? `directory "${path}" and all its contents` : `"${path}"`
    if (!(await confirm(`Delete ${label}?`))) return
    void api
      .deleteFile(path)
      .then(() => {
        onChanged()
        onGitStatusChange()
        onDeleted(path)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const taskID = taskIDFromPath(metadataPath)
  const isTaskFile = taskID !== null
  const taskStatus = TASK_STATUS_OPTIONS.includes(fmParsed.data.status as TaskStatus)
    ? (fmParsed.data.status as TaskStatus)
    : 'todo'

  const updateTaskStatus = async (status: TaskStatus) => {
    if (!taskID || taskStatusUpdating || status === fmParsed.data.status) return
    setTaskStatusUpdating(true)
    setError(null)
    try {
      await api.updateTask(taskID, { status })
      onRefresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setTaskStatusUpdating(false)
    }
  }

  const archiveTask = async () => {
    if (!taskID) return
    let message = `「${taskID}」をアーカイブしますか？`
    try {
      const tmpFiles = await api.listFiles({ path: `_tasks/${taskID}/tmp` })
      if (tmpFiles.length > 0) {
        const names = tmpFiles.slice(0, 5).map((file) => file.name).join(', ')
        const more = tmpFiles.length > 5 ? ` ほか${tmpFiles.length - 5}件` : ''
        message = `「${taskID}」をアーカイブしますか？\nタスク内の tmp ディレクトリ（${tmpFiles.length}件: ${names}${more}）も削除されます。元に戻せません。`
      }
    } catch {
      // tmp の確認に失敗してもアーカイブ確認自体は続行する
    }
    if (!(await confirm(message))) return
    try {
      await api.archiveTask(taskID)
      onRefresh()
      onOpen('')
      await api.deleteRecent(path).catch(() => undefined)
      await refreshMeta()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const execute = () => {
    startFileExecution(path)
  }

  const copyPath = async () => {
    let abs = path
    const proj = getProject()
    try {
      if (proj) {
        const projects = await api.listProjects()
        const current = projects.find((p) => p.name === proj)
        if (current?.path) abs = `${current.path.replace(/\/+$/, '')}/${path}`
      }
      await copyToClipboard(abs)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const copyRelativePath = () => {
    void copyToClipboard(path).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const openHtmlPreview = () => {
    const previewWindow = window.open('about:blank', '_blank')
    if (!previewWindow) return

    previewWindow.opener = null
    const previewDocument = previewWindow.document
    previewDocument.title = `HTML preview: ${baseOf(path)}`
    previewDocument.documentElement.style.height = '100%'
    previewDocument.body.style.height = '100%'
    previewDocument.body.style.margin = '0'

    const frame = previewDocument.createElement('iframe')
    frame.title = `HTML preview: ${baseOf(path)}`
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.style.cssText = 'display:block;width:100%;height:100%;border:0'
    frame.src = htmlPreviewUrl(path)
    previewDocument.body.replaceChildren(frame)
  }

  const copyFileContents = () => {
    void copyToClipboard(content)
      .then(() => {
        setFileCopied(true)
        window.setTimeout(() => setFileCopied(false), 1500)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const rename = async () => {
    const label = isDir ? 'folder' : 'file'
    const newPath = await prompt(`Move ${label} — enter a path relative to the project root.`, path)
    if (!newPath || !newPath.trim() || newPath.trim() === path) return
    const targetPath = newPath.trim()
    if (onBeforeMove && !(await onBeforeMove(path, targetPath))) return
    void api
      .moveFile(path, targetPath)
      .then(async () => {
        onChanged(targetPath)
        onGitStatusChange()
        const handled = await onMoved?.(path, targetPath)
        if (handled !== true) onOpen(targetPath)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const newFileInDir = async () => {
    const prefix = path ? `${path}/` : ''
    const name = await prompt('New file path', prefix)
    if (!name || !name.trim()) return
    void api
      .createFile(prefix + name.trim())
      .then(() => {
        onChanged()
        onOpen(prefix + name.trim())
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const newFolderInDir = async () => {
    const prefix = path ? `${path}/` : ''
    const name = await prompt('New folder name', prefix)
    if (!name || !name.trim()) return
    void api
      .createDir(prefix + name.trim())
      .then(() => {
        onChanged()
        onOpen(prefix + name.trim())
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const openGit = () => onOpenGit?.(path)

  const toggleGitDiff = async () => {
    if (showGitDiff) {
      setShowGitDiff(false)
      return
    }
    const requestId = ++gitDiffRequest.current
    setShowGitDiff(true)
    setGitDiffLoading(true)
    setGitDiffError(null)
    try {
      const detail = await api.getGitStatus(undefined, false)
      if (requestId !== gitDiffRequest.current) return
      const files = gitFilesForPath(detail, path)
      const withDiffs = await Promise.all(
        files.map(async (file) => {
          const result = await api.getGitFileDiff(undefined, path, file.status)
          return { ...file, diff: result.diff }
        }),
      )
      if (requestId !== gitDiffRequest.current) return
      setGitDiffFiles(withDiffs)
    } catch (e) {
      if (requestId !== gitDiffRequest.current) return
      setGitDiffError(e instanceof Error ? e.message : String(e))
    } finally {
      if (requestId === gitDiffRequest.current) setGitDiffLoading(false)
    }
  }

  const persist = async (raw: string): Promise<boolean> => {
    setSaved(false)
    const out = normalizeLineEndings(removeTaskTitle(metadataPath, raw))
    try {
      await api.saveFileContent(readmePath ?? path, out)
      setContent(out)
      setDraft(out)
      setCrlf(hasCRLF(out))
      const split = splitFrontmatterForPreview(out)
      setDraftBody(split.body)
      setDraftFm(parseTaskFrontmatter(metadataPath, split.frontmatter))
      setEditing(false)
      setShowDiff(false)
      setShowGitDiff(false)
      setGitDiffFiles([])
      await onChanged()
      onGitStatusChange()
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
  }

  const save = async (): Promise<boolean> => {
    const raw = useForm ? buildMarkdown(serializeFrontmatter(draftFm), draftBody) : draft
    return persist(raw)
  }

  const discardChanges = () => {
    setDraft(content)
    const split = splitFrontmatterForPreview(content)
    setDraftBody(split.body)
    setDraftFm(parseTaskFrontmatter(metadataPath, split.frontmatter))
    setEditing(false)
    setShowDiff(false)
    setShowGitDiff(false)
    setGitDiffFiles([])
  }

  const viewText = useForm ? fmSplit.body : content
  const taskProgress = isTaskFile && !plainMarkdownSource && !largeFileTextView
    ? extractMarkdownTaskProgress(viewText)
    : null
  const viewSourceLineOffset = useForm
    ? content.slice(0, Math.max(0, content.length - fmSplit.body.length)).split(/\r?\n/).length - 1
    : 0
  const previewText = plainMarkdownSource || largeFileTextView ? content : viewText
  const activeSearchHit = searchHit?.path === path ? searchHit : null
  const navigationFocusLine = paneLabel === 'Main' ? focusLine : undefined
  const focusedLine = navigationFocusLine ?? activeSearchHit?.line
  const viewRelativeTo = isDir ? readmePath ?? `${path}/` : path
  const viewFileName = isDir && readmePath ? baseOf(readmePath) : null
  const toggleTask = async (line: number, checked: boolean): Promise<boolean> => {
    const nextBody = setMarkdownTaskChecked(viewText, line, checked)
    if (nextBody === null) return false
    const raw = useForm ? replaceMarkdownBody(content, nextBody) : nextBody
    return persist(raw)
  }

  const useLargePlainTextPreview = largeFileTextView && !isPdf && !isUnsupported && !isImage
  const filePreview = useLargePlainTextPreview ? (
    <pre className="file-raw overflow-x-auto rounded-md bg-muted p-3 font-mono text-[13px] leading-6 whitespace-pre-wrap break-words">
      <code>{previewText}</code>
    </pre>
  ) : showMarkdownPreview ? (
    <RichMarkdown
      text={viewText}
      copyText={content}
      relativeTo={viewRelativeTo}
      linkUrl={filesUrl}
      imageUrl={rawFileUrl}
      dataUrl={rawFileUrl}
      preserveExtension
      onTaskToggle={!isDir || Boolean(readmePath) ? toggleTask : undefined}
      copyDialogOpen={copyDialogOpen}
      onCopyDialogClose={() => setCopyDialogOpen(false)}
      focusLine={focusedLine}
      searchQuery={activeSearchHit?.query}
      sourceLineOffset={viewSourceLineOffset}
      onOpenFile={onOpen}
    />
  ) : isPdf ? (
    <div className="file-pdf my-2 w-full">
      <iframe
        src={rawFileUrl(path)}
        title={`PDF preview: ${baseOf(path)}`}
        className="w-full rounded-md border bg-muted"
        style={{ height: 'min(80vh, 800px)', minHeight: 420 }}
      />
    </div>
  ) : isHtml ? (
    <div className="file-html my-2 w-full">
      <iframe
        src={htmlPreviewUrl(path)}
        title={`HTML preview: ${baseOf(path)}`}
        sandbox="allow-scripts"
        className="w-full rounded-md border bg-muted"
        style={{ height: 'min(80vh, 800px)', minHeight: 420 }}
      />
    </div>
  ) : isUnsupported ? (
    <div className="my-4 flex flex-col items-start gap-3" role="status">
      <p className="text-sm text-muted-foreground">
        Preview is not available for this file.
      </p>
      <a
        href={rawFileUrl(path)}
        download={baseOf(path)}
        className={buttonVariants({ variant: 'outline', size: 'sm' })}
      >
        Download file
      </a>
    </div>
  ) : isImage ? (
    <div className="file-image flex justify-center py-3">
      <img src={rawFileUrl(path)} alt={baseOf(path)} className="max-w-full rounded-md" />
    </div>
  ) : (
    <SyntaxHighlighter
      text={previewText}
      language={languageFromPath(viewFileName ?? path)}
      className="file-raw rounded-md bg-muted p-3"
      focusLine={focusedLine}
      searchQuery={activeSearchHit?.query}
      showLineNumbers
    />
  )

  const diffModified = useMemo(
    () => (useForm ? buildMarkdown(serializeFrontmatter(draftFm), draftBody) : draft),
    [useForm, draftFm, draftBody, draft],
  )
  const diffOriginal = content
  const diffOriginalBody = fmSplit.body
  const hasUnsavedChanges = diffOriginal !== diffModified

  useImperativeHandle(
    ref,
    () => ({
      hasUnsavedChanges: () => hasUnsavedChanges,
      save,
      discardChanges,
    }),
    [hasUnsavedChanges, save],
  )

  useEffect(() => {
    onDirtyChange?.(editing && hasUnsavedChanges)
  }, [editing, hasUnsavedChanges, onDirtyChange])

  useEffect(() => {
    if (!(editing && hasUnsavedChanges)) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [editing, hasUnsavedChanges])

  const startEdit = () => {
    const scroller = scrollRef?.current ?? null
    editStartLine.current = computeViewStartLine(scroller, viewText)
    viewScroll.current = scroller
      ? { path, top: scroller.scrollTop, maxTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight) }
      : null
    setShowDiff(true)
    setShowGitDiff(false)
    setEditing(true)
  }

  useEffect(() => {
    if (editing) return
    const snap = viewScroll.current
    viewScroll.current = null
    if (!snap || snap.path !== path) return
    // Wait until the view has been re-rendered and laid out before restoring.
    requestAnimationFrame(() => {
    const scroller = scrollRef?.current ?? null
      if (!scroller) return
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      scroller.scrollTop = snap.maxTop > 0 && maxTop > 0 ? (snap.top / snap.maxTop) * maxTop : snap.top
    })
  }, [editing, path, scrollRef])

  const outlineItems = useMemo(
    () => largeFileTextView ? [] : extractOutline(viewText),
    [largeFileTextView, viewText],
  )

  useEffect(() => {
    const container = scrollRef?.current
    const els = container
      ? outlineItems.map((h) => Array.from(container.querySelectorAll<HTMLElement>('[id]')).find((element) => element.id === h.id) ?? null)
      : []
    const validEls = els.filter((el): el is HTMLElement => el !== null)
    if (validEls.length === 0) {
      setActiveHeading(null)
      return
    }
    const update = () => {
      let current: string | null = null
      for (const el of validEls) {
        if (el.getBoundingClientRect().top <= 150) current = el.id
      }
      setActiveHeading(current)
    }
    update()
    document.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      document.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [outlineItems, scrollRef])

  const sectionTitle = 'mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase'

  const outlinePanel = (
    <>
      <div className="outline-header flex items-center border-b border-border px-4 py-3 pr-10">
        <div className="min-w-0">
          <div className="text-sm font-semibold leading-tight">Outline</div>
        </div>
      </div>
      <div className="outline-body min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="outline-section mb-4 flex flex-col gap-1 border-b border-border pb-4 last:mb-0 last:border-b-0 last:pb-0">
          <div className="outline-title mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            <ListTree className="size-3.5" />
            Contents
          </div>
          {outlineItems.map((h, i) => (
            <a
              key={i}
              href={`#${h.id}`}
              className={cn(
                'outline-link rounded-sm px-1.5 py-0.5 text-[13px] leading-[1.4] text-muted-foreground no-underline transition-colors hover:bg-muted/60 hover:text-primary',
                `level-${h.level}`,
                h.level === 1 && 'font-semibold',
                (h.level === 3 || h.level === 4) && 'pl-3',
                activeHeading === h.id && 'bg-muted/70 text-primary',
              )}
              onClick={(e) => {
                e.preventDefault()
                const target = scrollRef?.current
                  ? Array.from(scrollRef.current.querySelectorAll<HTMLElement>('[id]')).find((element) => element.id === h.id)
                  : null
                target?.scrollIntoView({ behavior: 'smooth' })
              }}
            >
              {h.text}
            </a>
          ))}
        </div>
        <div className="outline-section mb-4 flex flex-col gap-1 border-b border-border pb-4 last:mb-0 last:border-b-0 last:pb-0">
          <div className="outline-title mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            <Tag className="size-3.5" />
            Tags
          </div>
          {tags.length === 0 ? (
            <span className="muted outline-none px-1.5 text-[13px] text-muted-foreground">No tags</span>
          ) : (
            <div className="outline-tags flex flex-wrap gap-1.5 px-1">
              {tags.map((t) => (
                <TagBadge key={t}>{t}</TagBadge>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  )

  return (
    <div
      className={cn('min-w-0 w-full md:transition-[padding-right] md:duration-200 md:ease-linear', (editing || showGitDiff) && 'flex h-full flex-col')}
      style={{ paddingRight: outlineOpen && !isMobile ? outlineWidth : undefined }}
    >
      <div className={cn('knowledge-body flex gap-4 max-md:flex-col', (editing || showGitDiff) && 'min-h-0 flex-1')}>
        <div className={cn('knowledge-main min-w-0 flex-1 md:transition-[margin]', (editing || showGitDiff) && 'flex min-h-0 flex-col')}>
          <div className="page-header note-toolbar sticky top-0 z-20 mb-3 flex shrink-0 items-center justify-between gap-3 border-b bg-card/95 py-2 backdrop-blur">
            <div className="actions flex flex-wrap gap-2">
              <span className="self-center px-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {paneLabel}
              </span>
              {showExplorerToggle && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Toggle file explorer"
                  title={explorerOpen ? 'Hide file explorer' : 'Show file explorer'}
                  onClick={onToggleExplorer}
                >
                  {explorerOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                aria-label="Toggle details"
                title={outlineOpen ? 'Hide details' : 'Show details'}
                onClick={() => setOutlineOpen((o) => !o)}
              >
                {outlineOpen ? <PanelRightClose /> : <PanelRightOpen />}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={isFav ? '★ Favorite' : '☆ Favorite'}
                title={isFav ? '★ Favorite' : '☆ Favorite'}
                className={isFav ? 'text-primary' : ''}
                onClick={() => fav(!isFav)}
              >
                {isFav ? <Star fill="currentColor" /> : <Star />}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Refresh explorer and file"
                title="Refresh explorer and file"
                onClick={onRefresh}
              >
                <RefreshCw />
              </Button>
              {linkedAgentName && (
                <Button
                  variant={taskAgentState === 'not-started' ? 'outline' : taskAgentState === 'open' ? 'default' : 'ghost'}
                  size="icon-sm"
                  className={cn(
                    'relative cursor-pointer',
                    taskAgentState === 'not-started' && 'border-dashed text-muted-foreground',
                    taskAgentState === 'available' && 'border border-border text-foreground',
                    taskAgentState === 'open' && 'ring-2 ring-primary/30',
                  )}
                  aria-label={taskAgentButtonLabel}
                  aria-pressed={taskAgentPaneId ? taskAgentPanelOpen : undefined}
                  title={!taskAgentPaneId
                    ? `Start task agent for _tasks/${taskDirFromPath(path) ?? linkedAgentName}`
                    : taskAgentPanelOpen
                    ? `${linkedAgentName} — ${taskAgentStatus}; panel open`
                    : `${linkedAgentName} — ${taskAgentStatus}; panel is not open`}
                  data-agent-state={taskAgentState}
                  data-agent-status={taskAgentStatus ?? 'not-started'}
                  onClick={() => {
                    if (taskAgentPaneId) {
                      onOpenAgentPane?.(taskAgentPaneId)
                    } else {
                      setTaskAgentLaunchOpen(true)
                    }
                  }}
                  data-testid="open-task-agent-panel"
                >
                  <Bot aria-hidden="true" />
                  {taskAgentPaneId && (
                    <StatusDot
                      status={taskAgentStatus ?? 'unknown'}
                      className="absolute -top-0.5 -right-0.5 size-2.5 ring-2 ring-background"
                    />
                  )}
                </Button>
              )}
              {taskID && !editing && !largeFileTextView && (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>Status</span>
                  <select
                    value={taskStatus}
                    onChange={(e) => void updateTaskStatus(e.target.value as TaskStatus)}
                    disabled={taskStatusUpdating}
                    aria-label="Task status"
                    className="h-8 rounded-md border border-input bg-card px-2 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm"
                  >
                    {TASK_STATUS_OPTIONS.map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!editing && !isDir && gitStatus && (
                <Button
                  variant={showGitDiff ? 'default' : 'ghost'}
                  size="sm"
                  aria-label={showGitDiff ? 'Hide Git diff' : 'Show Git diff'}
                  title={showGitDiff ? 'Hide Git diff' : 'Show Git diff'}
                  onClick={() => void toggleGitDiff()}
                  disabled={gitDiffLoading}
                  data-testid="file-git-diff-button"
                >
                  <GitBranch />
                  <span className="hidden sm:inline">Git</span>
                </Button>
              )}
              <div className="file-actions relative" ref={menuRef}>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="File actions"
                    aria-expanded={menuOpen}
                    title="File actions"
                    onClick={() => setMenuOpen((o) => !o)}
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                  {menuOpen && (
                    <div
                      role="menu"
                      aria-label="File actions"
                      className="absolute left-0 top-full z-50 mt-1 min-w-44 origin-top rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
                      onMouseDown={(event) => event.stopPropagation()}
                    >
                      {isDir && (
                        <>
                          <button role="menuitem" className="file-action-item" onClick={() => runAction(newFileInDir)}>
                            <FilePlus className="size-3.5" />
                            New File
                          </button>
                          <button role="menuitem" className="file-action-item" onClick={() => runAction(newFolderInDir)}>
                            <FolderHeart className="size-3.5" />
                            New Folder
                          </button>
                          <button role="menuitem" className="file-action-item" onClick={() => runAction(openGit)} data-testid="file-open-git">
                            <GitBranch className="size-3.5" />
                            Open Git
                          </button>
                          <div className="my-1 h-px bg-border" />
                        </>
                      )}
                      {!isDir && entry?.executable && (
                        <>
                          <button
                            role="menuitem"
                            className="file-action-item"
                            onClick={() => runAction(execute)}
                            data-testid="file-execute"
                            title="Run the file and show its output"
                          >
                            <Terminal className="size-3.5" />
                            Execute
                          </button>
                          <div className="my-1 h-px bg-border" />
                        </>
                      )}
                      {taskID && !editing && (
                        <>
                          <button
                            role="menuitem"
                            className="file-action-item"
                            onClick={() => runAction(archiveTask)}
                            data-testid="task-archive"
                          >
                            <Archive className="size-3.5" />
                            Archive task
                          </button>
                          <div className="my-1 h-px bg-border" />
                        </>
                      )}
                      <button role="menuitem" className="file-action-item" onClick={() => runAction(duplicate)}>
                        <Copy className="size-3.5" />
                        Duplicate
                      </button>
                      <button role="menuitem" className="file-action-item" onClick={() => runAction(copyPath)}>
                        <Text className="size-3.5" />
                        Copy Path
                      </button>
                      <button role="menuitem" className="file-action-item" onClick={() => runAction(copyRelativePath)}>
                        <Text className="size-3.5" />
                        Copy Relative Path
                      </button>
                      <div className="my-1 h-px bg-border" />
                      <button role="menuitem" className="file-action-item" onClick={() => runAction(rename)}>
                        <Text className="size-3.5" />
                        Move
                      </button>
                      <button
                        role="menuitem"
                        className="file-action-item text-destructive"
                        onClick={() => runAction(remove)}
                      >
                        <Trash2 className="size-3.5" />
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              {!isDir && !isImage && !isPdf && !isUnsupported && (
                editing ? (
                  <>
                    <Button
                      variant={showDiff ? 'default' : 'ghost'}
                      size="sm"
                      aria-label={showDiff ? 'Switch to editor mode' : 'Switch to diff mode'}
                      title={showDiff ? 'Show editor' : 'Show unsaved diff'}
                      onClick={() => setShowDiff((d) => !d)}
                    >
                      {showDiff ? (
                        <Text className="size-4" />
                      ) : (
                        <FileDiff className="size-4" />
                      )}
                      <span className="sr-only">{showDiff ? 'Editor' : 'Diff'}</span>
                    </Button>
                    <Button size="sm" onClick={save}>
                      Save
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        discardChanges()
                      }}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button size="sm" onClick={startEdit}>
                    Edit
                  </Button>
                )
              )}
              {!editing && isHtml && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Open HTML in a new tab"
                  title="Open HTML in a new tab"
                  onClick={openHtmlPreview}
                >
                  <ExternalLink aria-hidden="true" />
                  <span className="hidden sm:inline">Open in new tab</span>
                </Button>
              )}
            </div>
          </div>
          {error && (
            <div className={cn('error-banner my-2 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700', editing && 'shrink-0')}>
              {error}
            </div>
          )}
          {brokenFrontmatter && (!plainMarkdownSource || editing) && (
            <div className={cn('my-2 flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700', editing && 'shrink-0')} data-testid="frontmatter-error">
              <div className="min-w-0">
                <p className="font-semibold">このファイルのYAML front matterを解析できません</p>
                <p className="mt-0.5 break-all text-muted-foreground">{fmParsed.error}</p>
              </div>
            </div>
          )}
          {crlf && (
            <div className={cn('my-2 flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2 text-sm text-amber-700', editing && 'shrink-0')}>
              <span>CRLF改行を検出しました。保存時にLFへ変換されます。</span>
              <button
                type="button"
                aria-label="Dismiss CRLF warning"
                className="shrink-0 text-amber-600 hover:text-amber-800"
                onClick={() => setCrlf(false)}
              >
                <X className="size-4" />
              </button>
            </div>
          )}
          {saved && (
            <div className={cn('notice my-2 rounded-md border border-green-200 bg-green-50 px-3.5 py-2 text-sm text-green-700', editing && 'shrink-0')}>
              Saved.
            </div>
          )}
          {editing ? (
            <Card className="min-h-0 flex-1 gap-0 p-4">
              {useForm ? (
                <>
                  <CardContent className="shrink-0 border-t px-0 pt-4">
                    <Collapsible defaultOpen={false}>
                      <CollapsibleTrigger asChild>
                        <button
                          type="button"
                          className="group flex w-full items-center gap-1.5 text-left"
                        >
                          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180" />
                          <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                            Metadata
                          </h3>
                          {Object.keys(draftFm).length > 0 && (
                            <span className="text-xs text-muted-foreground">
                              {Object.keys(draftFm).length}
                            </span>
                          )}
                        </button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <div className="mt-3">
                          <FrontmatterForm value={draftFm} onChange={setDraftFm} taskMode={isTaskFile} />
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  </CardContent>
                  <CardContent className="mt-4 flex min-h-0 flex-1 flex-col border-t px-0 pt-4">
                    <h3 className={sectionTitle}>Body</h3>
                    {showDiff ? (
                      <MonacoEditor
                        className="editor mt-1 min-h-0 flex-1"
                        value={draftBody}
                        onChange={setDraftBody}
                        path={path}
                        language="markdown"
                        ariaLabel="File editor"
                        height="100%"
                        original={diffOriginalBody}
                        initialLine={editStartLine.current ?? undefined}
                        completions={list}
                        loadCompletionDir={loadCompletionDir}
                      />
                    ) : (
                      <MonacoEditor
                        className="editor mt-1 min-h-0 flex-1"
                        value={draftBody}
                        onChange={setDraftBody}
                        path={path}
                        language="markdown"
                        ariaLabel="File editor"
                        height="100%"
                        initialLine={editStartLine.current ?? undefined}
                        completions={list}
                        loadCompletionDir={loadCompletionDir}
                      />
                    )}
                  </CardContent>
                </>
              ) : (
                <CardContent className="flex min-h-0 flex-1 flex-col px-0 py-0">
                  {showDiff ? (
                    <MonacoEditor
                      className="editor min-h-0 flex-1"
                      value={draft}
                      onChange={setDraft}
                      path={path}
                      ariaLabel="File editor"
                      height="100%"
                      original={diffOriginal}
                      initialLine={editStartLine.current ?? undefined}
                      completions={list}
                      loadCompletionDir={loadCompletionDir}
                    />
                  ) : (
                    <MonacoEditor
                      className="editor min-h-0 flex-1"
                      value={draft}
                      onChange={setDraft}
                      path={path}
                      ariaLabel="File editor"
                      height="100%"
                      initialLine={editStartLine.current ?? undefined}
                      completions={list}
                      loadCompletionDir={loadCompletionDir}
                    />
                  )}
                </CardContent>
              )}
              {showDiff && !hasUnsavedChanges && (
                <CardContent className="px-0 py-0">
                  <p className="text-sm text-muted-foreground">No unsaved changes.</p>
                </CardContent>
              )}
            </Card>
          ) : (
            <div className={cn('grid min-w-0 gap-4', showGitDiff && 'min-h-0 flex-1 grid-rows-2 lg:grid-cols-2 lg:grid-rows-1')}>
              <Card data-testid={showGitDiff ? 'git-file-content-pane' : undefined} className={cn('min-w-0 gap-0 p-4', showGitDiff && 'min-h-0 overflow-y-auto')}>
                <CardContent className="px-0 py-0">
                  <div className="meta-line my-2 flex items-center gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      <span className="muted text-sm text-muted-foreground">{path}</span>
                      {tags.map((t) => (
                        <TagBadge key={t}>{t}</TagBadge>
                      ))}
                    </div>
                    {(isMarkdown || (!isDir && !isImage && !isPdf && !isUnsupported)) && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="ml-auto"
                        onClick={isMarkdown ? () => setCopyDialogOpen(true) : copyFileContents}
                        aria-label="Copy file contents"
                        title="Copy file contents"
                      >
                        {fileCopied ? <Check className="size-4" /> : <Copy className="size-4" />}
                      </Button>
                    )}
                  </div>
                  {viewFileName && (
                    <>
                      <Separator className="my-2" />
                      <div className="view-file-name mb-2 text-sm font-semibold text-muted-foreground">{viewFileName}</div>
                    </>
                  )}
                  {useLargePlainTextPreview && (
                    <p role="status" className="mb-3 rounded-md border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Large file: showing source text to keep the page responsive. Rich rendering, syntax highlighting, outline navigation, line highlighting, and task summaries are disabled.
                    </p>
                  )}
                  {useForm && !plainMarkdownSource && !useLargePlainTextPreview && <FrontmatterSummary data={fmParsed.data} />}
                  {taskProgress && <TaskProgress {...taskProgress} className="my-3" />}
                  {filePreview}
                </CardContent>
              </Card>
              {showGitDiff && (
                <Card data-testid="git-file-diff-pane" className="min-h-0 min-w-0 gap-0 overflow-y-auto p-4">
                  <CardContent className="px-0 py-0">
                    <h2 className="mb-3 text-sm font-semibold">Git diff</h2>
                    <GitDiffPanel files={gitDiffFiles} loading={gitDiffLoading} error={gitDiffError} />
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </div>
        {!isMobile && (
          <div
            data-outline-open={outlineOpen ? 'true' : 'false'}
            className={cn(
              'outline-pane absolute right-0 top-0 bottom-0 z-40 hidden overflow-hidden md:block',
              !outlineResizing && 'transition-[width] duration-200 ease-linear',
            )}
            style={{ width: outlineOpen ? outlineWidth : 0 }}
          >
            <aside
              aria-hidden={!outlineOpen}
              className={cn(
                'outline absolute top-0 right-0 flex h-full flex-col overflow-hidden border-l border-border bg-card transition-transform duration-200 ease-linear',
                outlineOpen ? 'translate-x-0' : 'translate-x-full',
              )}
              style={{ width: outlineWidth }}
            >
              {outlinePanel}
            </aside>
            {outlineOpen && (
              <div
                data-testid="details-resize-handle"
                role="separator"
                aria-label="Resize details"
                aria-orientation="vertical"
                aria-valuemin={MIN_RESIZABLE_WIDTH}
                aria-valuemax={MAX_RESIZABLE_WIDTH}
                aria-valuenow={outlineWidth}
                tabIndex={0}
                className={cn(
                  'absolute top-0 left-0 z-10 h-full w-2 cursor-col-resize touch-none rounded-sm outline-none hover:bg-primary/20 focus-visible:bg-primary/30',
                  outlineResizing && 'bg-primary/30',
                )}
                onPointerDown={handleOutlineResizeStart}
                onKeyDown={handleOutlineResizeKeyDown}
              />
            )}
          </div>
        )}
      </div>
      {isMobile && (
        <Sheet open={outlineOpen} onOpenChange={setOutlineOpen}>
          <SheetContent
            side="right"
            className="outline w-[85vw] max-w-sm gap-0 border-l bg-card p-0 text-sidebar-foreground"
          >
            {outlinePanel}
          </SheetContent>
        </Sheet>
      )}
      <TaskAgentLaunchDialog
        open={taskAgentLaunchOpen}
        taskPath={path}
        taskDirectory={`_tasks/${taskDirFromPath(path) ?? linkedAgentName ?? ''}`}
        agentKind={taskAgentKind}
        starting={startingTaskAgent}
        error={taskAgentLaunchError}
        onAgentKindChange={setTaskAgentKind}
        onOpenChange={setTaskAgentLaunchOpen}
        onSubmit={() => void startTaskAgent()}
      />
    </div>
  )
})

function ViewerPaneHeader({
  label,
  path,
  onClose,
  onSwap,
}: {
  label: 'Main' | 'Reference'
  path: string
  onClose?: () => void
  onSwap?: () => void
}) {
  const name = path.split('/').pop() ?? path
  return (
    <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2">
      <span className="shrink-0 text-xs font-semibold tracking-wider text-muted-foreground uppercase">{label}</span>
      <span className="min-w-0 flex-1 truncate text-sm" title={path}>{name}</span>
      {onSwap && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Swap main and reference panes"
          title="Swap main and reference panes"
          onClick={onSwap}
        >
          <ArrowLeftRight className="size-4" />
        </Button>
      )}
      {onClose && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close reference pane"
          title="Close reference pane"
          onClick={onClose}
        >
          <X className="size-4" />
        </Button>
      )}
    </div>
  )
}

function UnsavedRouteGuard({
  mainDirty,
  mainPath,
  mainPaneRef,
  referenceDirty,
  referencePath,
  referencePaneRef,
}: {
  mainDirty: boolean
  mainPath: string
  mainPaneRef: RefObject<PaneHandle>
  referenceDirty: boolean
  referencePath: string | null
  referencePaneRef: RefObject<PaneHandle>
}) {
  const { confirm3 } = useDialogs()
  const blocker = useBlocker(mainDirty || referenceDirty)

  useEffect(() => {
    if (blocker.state !== 'blocked') return
    let active = true

    const confirmLeave = async (paneRef: RefObject<PaneHandle>, dirty: boolean, path: string) => {
      if (!dirty) return true
      const choice = await confirm3(
        `「${path}」には保存されていない変更があります。どうしますか？`,
        { primary: '保存して移動', secondary: '変更を破棄', cancel: 'キャンセル' },
      )
      if (choice === 'primary') return paneRef.current?.save() ?? true
      if (choice === 'secondary') {
        paneRef.current?.discardChanges()
        return true
      }
      return false
    }

    void (async () => {
      if (!(await confirmLeave(mainPaneRef, mainDirty, mainPath))) {
        if (active) blocker.reset()
        return
      }
      if (referencePath && !(await confirmLeave(referencePaneRef, referenceDirty, referencePath))) {
        if (active) blocker.reset()
        return
      }
      if (active) blocker.proceed()
    })()

    return () => {
      active = false
    }
    // The blocker state intentionally starts one confirmation flow per blocked navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker.state])

  return null
}

export function BrowserPage({
  title,
  selected,
  onSelect,
  onBack,
  favorites,
  recentFiles,
  refreshMeta,
  onRecentChanged,
  defaultSelect,
  onClose,
  herdrOverview,
  refreshHerdr,
  agentSidebarOpen,
  openAgentPaneId,
  onOpenAgentPane,
  revealPath,
  onRevealPathHandled,
}: BrowserPageProps) {
  const { confirm3 } = useDialogs()
  const { search, hash } = useLocation()
  const { project: routeProject } = useParams<{ project?: string }>()
  const project = routeProject ? decodeURIComponent(routeProject) : getProject()
  const searchParams = new URLSearchParams(search)
  const hashLine = hash.match(/^#L(\d+)(?:-L?\d+)?$/i)?.[1]
  const requestedLine = Number(searchParams.get('line') ?? hashLine)
  const focusLine = Number.isSafeInteger(requestedLine) && requestedLine > 0 ? requestedLine : undefined
  const plainMode = searchParams.get('plain') === '1'
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => (project ? loadExplorerExpandedPaths(project) : null) ?? new Set(),
  )
  const [graphMode, setGraphMode] = useState(() => (project ? loadGraphMode(project) : false))
  const [graphInitialized, setGraphInitialized] = useState(() => (project ? loadGraphMode(project) : false))
  const [childrenByDir, setChildrenByDir] = useState<Record<string, BrowserEntry[]>>({})
  const [gitStatus, setGitStatus] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moveError, setMoveError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [openGitDir, setOpenGitDir] = useState<string | null>(null)
  const [gitDiffOpen, setGitDiffOpen] = useState(false)
  const [referenceGitDiffOpen, setReferenceGitDiffOpen] = useState(false)
  const [referencePath, setReferencePath] = useState<string | null>(null)
  const [referenceFocusLine, setReferenceFocusLine] = useState<number | undefined>()
  const [referencePlainMode, setReferencePlainMode] = useState(false)
  const [mobileViewer, setMobileViewer] = useState<'main' | 'reference'>('main')
  const [mainDirty, setMainDirty] = useState(false)
  const [referenceDirty, setReferenceDirty] = useState(false)
  const mainScrollRef = useRef<HTMLDivElement>(null)
  const referenceScrollRef = useRef<HTMLDivElement>(null)
  const mainPaneRef = useRef<PaneHandle>(null)
  const referencePaneRef = useRef<PaneHandle>(null)
  const pendingSwapReferenceRef = useRef<string | null>(null)
  const [searchHit, setSearchHit] = useState<FileSearchHit | null>(null)
  const autoDefaulted = useRef(false)
  const loadedDirsRef = useRef(new Set<string>())
  const loadingDirsRef = useRef(new Set<string>())
  const autoLoadSeq = useRef(0)
  const gitStatusLoaded = useRef(false)
  const completionDirCacheRef = useRef<{
    version: string
    entries: Map<string, Promise<LinkPathItem[]>>
  } | null>(null)

  const {
    width: referenceWidth,
    resizing: referenceResizing,
    handlePointerDown: handleReferenceResizeStart,
    handleKeyDown: handleReferenceResizeKeyDown,
  } = useResizableWidth({
    storageKey: REFERENCE_WIDTH_STORAGE_KEY,
    defaultWidth: 420,
    minWidth: 280,
    maxWidth: MAX_REFERENCE_WIDTH,
    handleSide: 'left',
  })

  const entries = useMemo(() => Object.values(childrenByDir).flat(), [childrenByDir])
  const taskAgents = useMemo(
    () => (herdrOverview && project ? projectAgentsFor(herdrOverview, project) : []),
    [herdrOverview, project],
  )
  const taskAgentForPath = useCallback(
    (path: string) => {
      const name = taskAgentName(path)
      if (!name) return undefined
      return { name, agent: taskAgents.find((agent) => agent.name === name) }
    },
    [taskAgents],
  )

  const isMobile = useIsMobile()
  const [explorerOpen, setExplorerOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true
    if (window.innerWidth < 768) return false
    const saved = window.localStorage.getItem(EXPLORER_STORAGE_KEY)
    if (saved !== null) return saved === '1'
    return true
  })
  const handleNewTask = () => {
    if (isMobile) setExplorerOpen(false)
    dispatchNavAction('new-task')
  }
  const {
    width: explorerWidth,
    resizing: explorerResizing,
    handlePointerDown: handleExplorerResizeStart,
    handleKeyDown: handleExplorerResizeKeyDown,
  } = useResizableWidth({
    storageKey: EXPLORER_WIDTH_STORAGE_KEY,
    defaultWidth: DEFAULT_EXPLORER_WIDTH,
  })

  const [showHidden, setShowHidden] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true
    const saved = window.localStorage.getItem(SHOW_HIDDEN_STORAGE_KEY)
    return saved === null ? true : saved === '1'
  })

  const loadCompletionDir = useCallback(
    (dir: string) => {
      const version = `${showHidden ? 'hidden' : 'visible'}:${refreshKey}`
      let cache = completionDirCacheRef.current
      if (!cache || cache.version !== version) {
        cache = { version, entries: new Map() }
        completionDirCacheRef.current = cache
      }
      const cached = cache.entries.get(dir)
      if (cached) return cached
      const request = api
        .listFiles({ path: dir, showHidden })
        .then((list) => list.map(({ path, kind }) => ({ path, kind })))
      cache.entries.set(dir, request)
      return request
    },
    [refreshKey, showHidden],
  )

  useEffect(() => {
    if (!isMobile) window.localStorage.setItem(EXPLORER_STORAGE_KEY, explorerOpen ? '1' : '0')
  }, [explorerOpen, isMobile])

  useEffect(() => {
    if (!project) return
    saveExplorerExpandedPaths(project, expandedPaths)
  }, [expandedPaths, project])

  useEffect(() => {
    if (!project) return
    saveGraphMode(project, graphMode)
  }, [graphMode, project])

  const handleToggleGraphMode = useCallback(() => {
    const next = !graphMode
    if (next) setGraphInitialized(true)
    setGraphMode(next)
  }, [graphMode])

  useEffect(() => {
    window.localStorage.setItem(SHOW_HIDDEN_STORAGE_KEY, showHidden ? '1' : '0')
  }, [showHidden])

  useEffect(() => {
    setOpenGitDir(null)
    setGitDiffOpen(false)
  }, [selected])

  const confirmPaneLeave = useCallback(
    async (paneRef: RefObject<PaneHandle>, dirty: boolean, path: string) => {
      if (!dirty) return true
      const choice = await confirm3(
        `「${path}」には保存されていない変更があります。どうしますか？`,
        { primary: '保存して移動', secondary: '変更を破棄', cancel: 'キャンセル' },
      )
      if (choice === 'primary') return paneRef.current?.save() ?? true
      if (choice === 'secondary') {
        paneRef.current?.discardChanges()
        return true
      }
      return false
    },
    [confirm3],
  )

  const handleSelect = useCallback(
    (p: string, nextSearchHit: FileSearchHit | null = null, project?: string, line?: number, nextPlainMode = false) => {
      setSearchHit(nextSearchHit)
      if (project === undefined) onSelect(p, undefined, line, nextPlainMode)
      else onSelect(p, project, line, nextPlainMode)
      if (isMobile) setExplorerOpen(false)
    },
    [isMobile, onSelect],
  )

  const handleOpenGraphFile = useCallback(
    (path: string) => {
      setGraphMode(false)
      handleSelect(path)
    },
    [handleSelect],
  )

  const changeReference = useCallback(
    async (nextPath: string | null, line?: number, nextPlainMode = false) => {
      if (nextPath === referencePath) {
        setReferenceFocusLine(line)
        setReferencePlainMode(nextPlainMode)
        return true
      }
      if (referencePath && !(await confirmPaneLeave(referencePaneRef, referenceDirty, referencePath))) return false
      setReferenceFocusLine(line)
      setReferencePlainMode(nextPlainMode)
      setReferencePath(nextPath)
      setReferenceGitDiffOpen(false)
      setReferenceDirty(false)
      if (nextPath) setMobileViewer('reference')
      else setMobileViewer('main')
      return true
    },
    [confirmPaneLeave, referenceDirty, referencePath],
  )

  const openReference = useCallback(
    (path: string) => {
      if (!selected) {
        handleSelect(path)
        return
      }
      void changeReference(path)
    },
    [changeReference, handleSelect, selected],
  )

  const closeReference = useCallback(() => {
    void changeReference(null)
  }, [changeReference])

  const handleReferenceDeleted = useCallback(
    (deletedPath: string) => {
      if (deletedPath === selected) {
        onBack()
      } else {
        closeReference()
      }
    },
    [closeReference, onBack, selected],
  )

  const swapPanes = useCallback(async () => {
    if (!referencePath || !selected || referencePath === selected) return
    if (!(await confirmPaneLeave(mainPaneRef, mainDirty, selected))) return
    if (!(await confirmPaneLeave(referencePaneRef, referenceDirty, referencePath))) return
    const nextMain = referencePath
    const nextReference = selected
    pendingSwapReferenceRef.current = nextReference
    setMainDirty(false)
    setReferenceDirty(false)
    setReferenceGitDiffOpen(false)
    onSelect(nextMain)
  }, [confirmPaneLeave, mainDirty, onSelect, referenceDirty, referencePath, selected])

  useEffect(() => {
    const pendingReference = pendingSwapReferenceRef.current
    if (pendingReference && selected && referencePath === selected) {
      pendingSwapReferenceRef.current = null
      setReferencePath(pendingReference)
      return
    }
    if (!selected) {
      pendingSwapReferenceRef.current = null
      if (referencePath) {
        setReferencePath(null)
        setReferenceDirty(false)
      }
      setMobileViewer('main')
    }
  }, [referencePath, selected])

  const handleSearchHit = useCallback(
    (hit: FileSearchHit) => {
      handleSelect(hit.path, hit)
    },
    [handleSelect],
  )

  const loadDir = useCallback(
    (dir: string, force = false) => {
      if (!force && (loadedDirsRef.current.has(dir) || loadingDirsRef.current.has(dir))) {
        return Promise.resolve()
      }
      if (loadingDirsRef.current.has(dir)) return Promise.resolve()
      loadingDirsRef.current.add(dir)
      return api
        .listFiles({ path: dir, showHidden })
        .then((list) => {
          const children = toEntries(list)
          loadedDirsRef.current.add(dir)
          setChildrenByDir((prev) => ({ ...prev, [dir]: children }))
          setError(null)
        })
        .catch((e) => {
          loadedDirsRef.current.delete(dir)
          setError(e instanceof Error ? e.message : String(e))
        })
        .finally(() => {
          loadingDirsRef.current.delete(dir)
        })
    },
    [showHidden],
  )

  const clearSubtree = useCallback(
    (path: string) => {
      loadedDirsRef.current.delete(path)
      setChildrenByDir((prev) => {
        const next: Record<string, BrowserEntry[]> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (k === path || k.startsWith(`${path}/`)) {
            loadedDirsRef.current.delete(k)
            continue
          }
          next[k] = v
        }
        return next
      })
    },
    [],
  )

  const load = useCallback(() => {
    loadedDirsRef.current.clear()
    loadingDirsRef.current.clear()
    setLoaded(false)
    setChildrenByDir({})
    void loadDir('').then(() => setLoaded(true))
  }, [loadDir])

  const refreshGitStatus = useCallback(() => {
    void api
      .getFileGitStatus()
      .then(setGitStatus)
      .catch(() => undefined)
  }, [])

  const handleChanged = useCallback((pathToReveal?: string) => {
    setRefreshKey((key) => key + 1)
    const directories = new Set<string>([''])
    if (selected) {
      const dir = selected.includes('/') ? selected.slice(0, selected.lastIndexOf('/')) : ''
      if (dir) directories.add(dir)
    }
    if (pathToReveal) {
      const parts = pathToReveal.split('/').filter(Boolean)
      let prefix = ''
      for (let i = 0; i < parts.length - 1; i++) {
        prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
        directories.add(prefix)
      }
    }
    return Promise.all([...directories].map((dir) => loadDir(dir, true))).then(() => undefined)
  }, [loadDir, selected])

  const linkedTaskMoveForPath = useCallback(
    (oldPath: string, newPath: string) => {
      const link = herdrOverview
        ? linkedTaskAgentForPath(oldPath, herdrOverview.agents, herdrOverview.panes, herdrOverview.tabs)
        : null
      if (!link || oldPath !== link.taskDirectory) return undefined
      const plan = linkedTaskRenameForPathMove(link, newPath)
      return { link, plan: plan && plan.newTaskDirectory === newPath ? plan : null }
    },
    [herdrOverview],
  )

  const syncLinkedPathMove = useCallback(
    async (oldPath: string, newPath: string): Promise<LinkedMoveResult> => {
      const move = linkedTaskMoveForPath(oldPath, newPath)
      if (!move) return { success: true, rolledBack: false }
      const { link, plan: renamePlan } = move
      if (!renamePlan || renamePlan.oldTaskDirectory === renamePlan.newTaskDirectory) {
        return { success: false, rolledBack: false }
      }

      let agentRenamed = false
      let tabRenamed = false
      try {
        if (renamePlan.oldAgentName !== renamePlan.newAgentName) {
          await api.renameHerdrAgent(link.agent.pane_id, renamePlan.newAgentName)
          agentRenamed = true
        }
        await api.renameHerdrTab(link.tab.tab_id, renamePlan.label)
        tabRenamed = true
        refreshHerdr?.()
        return { success: true, rolledBack: false }
      } catch (e) {
        const rollbackErrors: string[] = []
        if (tabRenamed) {
          try {
            await api.renameHerdrTab(link.tab.tab_id, link.tab.label)
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
          }
        }
        if (agentRenamed) {
          try {
            await api.renameHerdrAgent(link.agent.pane_id, renamePlan.oldAgentName)
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
          }
        }
        try {
          await api.moveFile(renamePlan.newTaskDirectory, renamePlan.oldTaskDirectory)
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
        }
        const message = e instanceof Error ? e.message : String(e)
        setError(rollbackErrors.length > 0 ? `${message}; rollback failed: ${rollbackErrors.join('; ')}` : message)
        refreshHerdr?.()
        return { success: false, rolledBack: rollbackErrors.length === 0 }
      }
    },
    [linkedTaskMoveForPath, refreshHerdr],
  )

  const restoreMovedExplorer = useCallback(
    async (oldPath: string, newPath: string) => {
      clearSubtree(oldPath)
      clearSubtree(newPath)
      await Promise.all([handleChanged(oldPath), loadDir(oldPath, true)])
    },
    [clearSubtree, handleChanged, loadDir],
  )

  const handleReferenceMoved = useCallback(
    async (oldPath: string, newPath: string) => {
      const result = await syncLinkedPathMove(oldPath, newPath)
      const path = result.success || !result.rolledBack ? newPath : oldPath
      if (!result.success && result.rolledBack) await restoreMovedExplorer(oldPath, newPath)
      setReferencePath(path)
      setReferenceGitDiffOpen(false)
      setReferenceDirty(false)
      if (oldPath === selected) onSelect(path)
      await refreshMeta()
      return true
    },
    [onSelect, refreshMeta, restoreMovedExplorer, selected, syncLinkedPathMove],
  )

  const validateLinkedPathMove = useCallback(
    async (oldPath: string, newPath: string) => {
      const move = linkedTaskMoveForPath(oldPath, newPath)
      if (!move) return true
      if (move.plan === null) {
        setError(LINKED_TASK_MOVE_ERROR)
        return false
      }
      try {
        const entries = await api.listFiles({ path: '_tasks', showHidden: true })
        if (entries.some((entry) => entry.path === move.plan?.newTaskDirectory)) {
          setError(`The task directory already exists: ${move.plan.newTaskDirectory}`)
          return false
        }
        return true
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        return false
      }
    },
    [linkedTaskMoveForPath],
  )

  const handleBeforeExplorerMove = useCallback(
    (oldPath: string, newPath: string) => {
      return validateLinkedPathMove(oldPath, newPath).then((valid) => {
        if (!valid) return false
        if (!referencePath || pathAfterMove(referencePath, oldPath, newPath) === referencePath) return true
        return confirmPaneLeave(referencePaneRef, referenceDirty, referencePath)
      })
    },
    [confirmPaneLeave, referenceDirty, referencePath, validateLinkedPathMove],
  )

  const handleBeforeMainPaneMove = useCallback(
    (oldPath: string, newPath: string) => validateLinkedPathMove(oldPath, newPath),
    [validateLinkedPathMove],
  )

  const handleBeforeReferencePaneMove = useCallback(
    (oldPath: string, newPath: string) => {
      return validateLinkedPathMove(oldPath, newPath).then((valid) => {
        if (!valid) return false
        return confirmPaneLeave(referencePaneRef, referenceDirty, referencePath ?? oldPath)
      })
    },
    [confirmPaneLeave, referenceDirty, referencePath, validateLinkedPathMove],
  )

  const handleExplorerMoved = useCallback(
    async (oldPath: string, newPath: string) => {
      const result = await syncLinkedPathMove(oldPath, newPath)
      if (!result.success) {
        if (result.rolledBack) {
          await restoreMovedExplorer(oldPath, newPath)
        }
        await refreshMeta()
        return false
      }
      if (!referencePath) {
        await refreshMeta()
        return true
      }
      const nextPath = pathAfterMove(referencePath, oldPath, newPath)
      if (nextPath === referencePath) {
        await refreshMeta()
        return true
      }
      setReferencePath(nextPath)
      setReferenceGitDiffOpen(false)
      setReferenceDirty(false)
      await refreshMeta()
      return true
    },
    [referencePath, refreshMeta, restoreMovedExplorer, syncLinkedPathMove],
  )

  const handleMainPaneMoved = useCallback(
    async (oldPath: string, newPath: string) => {
      const result = await syncLinkedPathMove(oldPath, newPath)
      const path = result.success || !result.rolledBack ? newPath : oldPath
      if (!result.success && result.rolledBack) await restoreMovedExplorer(oldPath, newPath)
      onSelect(path)
      await refreshMeta()
      return true
    },
    [onSelect, refreshMeta, restoreMovedExplorer, syncLinkedPathMove],
  )

  const revealFile = useCallback(
    async (path: string) => {
      const parts = path.split('/').filter(Boolean)
      if (parts.length === 0) return
      const directories = ['']
      let prefix = ''
      for (let i = 0; i < parts.length - 1; i++) {
        prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
        directories.push(prefix)
      }
      for (const dir of directories) await loadDir(dir, true)
      onSelect(path)
    },
    [loadDir, onSelect],
  )

  const handleRefresh = useCallback(() => {
    const dirs = [...loadedDirsRef.current]
    loadingDirsRef.current.clear()
    for (const d of dirs) void loadDir(d, true)
    refreshGitStatus()
    setRefreshKey((k) => k + 1)
  }, [loadDir, refreshGitStatus])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!loaded) return
    for (const path of expandedPaths) void loadDir(path)
  }, [expandedPaths, loadDir, loaded])

  useEffect(() => {
    if (!revealPath) return
    let cancelled = false
    void revealFile(revealPath).then(() => {
      if (!cancelled) onRevealPathHandled?.(revealPath)
    })
    return () => {
      cancelled = true
    }
  }, [revealPath, revealFile, onRevealPathHandled])

  // Fetch the ancestor directories of the selected entry one by one so a deep
  // file can be revealed without ever walking the whole tree. When a directory
  // itself is selected, also load its children (used by the directory listing
  // in the pane).
  useEffect(() => {
    if (!selected) return
    const parts = selected.split('/')
    const targets: string[] = []
    let prefix = ''
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
      targets.push(prefix)
    }
    const sel = entries.find((e) => e.path === selected)
    if (sel?.kind === 'dir') targets.push(selected)
    const seq = ++autoLoadSeq.current
    ;(async () => {
      for (const t of targets) {
        if (autoLoadSeq.current !== seq) return
        if (!loadedDirsRef.current.has(t)) await loadDir(t)
      }
    })()
  }, [selected, loadDir, entries])

  useEffect(() => {
    if (!referencePath) return
    const parts = referencePath.split('/').filter(Boolean)
    const targets: string[] = []
    let prefix = ''
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
      targets.push(prefix)
    }
    const seq = ++autoLoadSeq.current
    ;(async () => {
      for (const target of targets) {
        if (autoLoadSeq.current !== seq) return
        if (!loadedDirsRef.current.has(target)) await loadDir(target)
      }
    })()
  }, [referencePath, loadDir])

  useEffect(() => {
    if (gitStatusLoaded.current) return
    gitStatusLoaded.current = true
    void api
      .getFileGitStatus()
      .then(setGitStatus)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (loaded && !selected && !autoDefaulted.current && defaultSelect) {
      const p = defaultSelect(entries)
      if (p) {
        autoDefaulted.current = true
        onSelect(p)
      }
    }
  }, [loaded, selected, entries, defaultSelect, onSelect])

  const selectedEntry = entries.find((e) => e.path === selected)
  const referenceEntry = referencePath ? entries.find((e) => e.path === referencePath) : undefined

  const knownPaths = useMemo(() => {
    const set = new Set<string>()
    for (const e of entries) {
      set.add(e.path)
      const parts = e.path.split('/')
      let prefix = ''
      for (let i = 0; i < parts.length - 1; i++) {
        prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
        set.add(prefix)
      }
    }
    return set
  }, [entries])

  const visibleRecents = useMemo(
    () => recentFiles.filter((p) => knownPaths.has(p)).slice(0, 10),
    [recentFiles, knownPaths],
  )

  const handleCloseRecent = useCallback(
    (p: string) => {
      void api
        .deleteRecent(p)
        .then(() => {
          void refreshMeta()
          if (p === selected) {
            const next = visibleRecents.find((q) => q !== p)
            onSelect(next ?? '')
          }
        })
        .catch(() => undefined)
    },
    [selected, visibleRecents, onSelect, refreshMeta],
  )

  const handleRemoveFavorite = useCallback(
    (favorite: Favorite) => {
      void api
        .setFavorite(favorite.path, false, favorite.project)
        .then(() => refreshMeta())
        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
    },
    [refreshMeta],
  )

  const handleMoveFile = async (filePath: string, dirPath: string) => {
    const name = filePath.split('/').pop() ?? filePath
    const newPath = dirPath ? `${dirPath}/${name}` : name
    if (newPath === filePath) return
    if (!(await validateLinkedPathMove(filePath, newPath))) {
      return
    }
    const nextReferencePath = referencePath ? pathAfterMove(referencePath, filePath, newPath) : null
    if (referencePath && nextReferencePath !== referencePath) {
      if (!(await confirmPaneLeave(referencePaneRef, referenceDirty, referencePath))) return
    }
    setMoveError(null)
    void api
      .moveFile(filePath, newPath)
      .then(async () => {
        const result = await syncLinkedPathMove(filePath, newPath)
        if (!result.success && result.rolledBack) {
          await restoreMovedExplorer(filePath, newPath)
          if (referencePath && nextReferencePath && nextReferencePath !== referencePath) {
            setReferencePath(referencePath)
            setReferenceGitDiffOpen(false)
            setReferenceDirty(false)
          }
          onSelect(filePath)
          await refreshMeta()
          return
        }
        clearSubtree(filePath)
        loadDir('', true)
        if (dirPath) loadDir(dirPath, true)
        const srcDir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : ''
        if (srcDir && srcDir !== dirPath) loadDir(srcDir, true)
        if (referencePath && nextReferencePath && nextReferencePath !== referencePath) {
          setReferencePath(nextReferencePath)
          setReferenceGitDiffOpen(false)
          setReferenceDirty(false)
        }
        onSelect(newPath)
        await refreshMeta()
      })
      .catch((e) => setMoveError(e instanceof Error ? e.message : String(e)))
  }

  const renderPane = (
    slot: 'main' | 'reference',
    path: string,
    entry: BrowserEntry | undefined,
    scrollRef: RefObject<HTMLDivElement | null>,
    paneRef: RefObject<PaneHandle>,
  ) => {
    const taskAgent = taskAgentForPath(path)
    return (
      <Pane
        ref={paneRef}
        path={path}
        entry={entry}
        list={entries}
        loadCompletionDir={loadCompletionDir}
        favorites={favorites}
        refreshMeta={refreshMeta}
        onRecentChanged={onRecentChanged}
        onChanged={handleChanged}
        onGitStatusChange={refreshGitStatus}
        onOpen={slot === 'main'
          ? (nextPath, line, nextPlainMode) => handleSelect(nextPath, null, undefined, line, nextPlainMode)
          : (nextPath, line, nextPlainMode) => void changeReference(nextPath, line, nextPlainMode)}
        onDeleted={slot === 'main' ? () => onBack() : handleReferenceDeleted}
        onBeforeMove={slot === 'reference' ? handleBeforeReferencePaneMove : handleBeforeMainPaneMove}
        onMoved={slot === 'reference' ? handleReferenceMoved : handleMainPaneMoved}
        explorerOpen={explorerOpen}
        onToggleExplorer={() => setExplorerOpen((o) => !o)}
        onRefresh={handleRefresh}
        refreshKey={refreshKey}
        gitStatus={gitStatus[path]}
        onGitDiffOpenChange={slot === 'main' ? setGitDiffOpen : setReferenceGitDiffOpen}
        agentSidebarOpen={agentSidebarOpen}
        openAgentPaneId={openAgentPaneId}
        taskAgentPaneId={taskAgent?.agent?.pane_id}
        taskAgentName={taskAgent?.name}
        taskAgentStatus={taskAgent?.agent?.status}
        onOpenAgentPane={onOpenAgentPane}
        refreshHerdr={refreshHerdr}
        onOpenGit={setOpenGitDir}
        searchHit={slot === 'main' ? searchHit : null}
        focusLine={slot === 'main' ? focusLine : referenceFocusLine}
        plainMode={slot === 'main' ? plainMode : referencePlainMode}
        scrollRef={scrollRef}
        paneLabel={slot === 'main' ? 'Main' : 'Reference'}
        onDirtyChange={slot === 'main' ? setMainDirty : setReferenceDirty}
        showExplorerToggle={slot === 'main'}
      />
    )
  }

  return (
    <div className="page relative h-full min-h-0">
      {selected && (mainDirty || referenceDirty) && (
        <UnsavedRouteGuard
          mainDirty={mainDirty}
          mainPath={selected}
          mainPaneRef={mainPaneRef}
          referenceDirty={referenceDirty}
          referencePath={referencePath}
          referencePaneRef={referencePaneRef}
        />
      )}
      {error && (
        <div className="error-banner my-2 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
          <button type="button" onClick={() => setError(null)} className="text-red-500 hover:text-red-800" aria-label="Close error">
            <X className="size-4" />
          </button>
        </div>
      )}
      {moveError && (
        <div className="error-banner my-2 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {moveError}
          <button type="button" onClick={() => setMoveError(null)} className="text-red-500 hover:text-red-800" aria-label="Close error">
            <X className="size-4" />
          </button>
        </div>
      )}
      <div className={cn('knowledge-layout flex h-full min-h-0 flex-col items-stretch overflow-hidden max-md:flex-col', selected && 'has-selection')}>
        <div className="flex min-h-0 flex-1 max-md:flex-col">
          {!isMobile && (
            <div
              data-explorer-open={explorerOpen ? 'true' : 'false'}
              aria-hidden={!explorerOpen}
              className={cn(
                'explorer-pane relative hidden shrink-0 overflow-hidden border-r border-border bg-card md:block',
                !explorerResizing && 'transition-[width] duration-200 ease-linear',
              )}
              style={{ width: explorerOpen ? explorerWidth : 0 }}
            >
              <div className="flex h-full w-full min-w-0 flex-col overflow-hidden">
                <div className="flex-1 min-h-0 overflow-y-auto">
<Explorer
                    entries={entries}
                    selected={selected}
                    onSelect={handleSelect}
                    onOpenProject={(projectName) => onSelect('', projectName)}
                    title={title}
                    onNewTask={handleNewTask}
                    gitStatus={gitStatus}
                    onClose={onClose}
                    onMoveFile={handleMoveFile}
                    onChanged={handleChanged}
                    onError={setError}
                    showHidden={showHidden}
                    onToggleHidden={() => setShowHidden((s) => !s)}
                    onOpenGit={setOpenGitDir}
                    onOpenReference={openReference}
                    onLoadDir={loadDir}
                    onClearSubtree={clearSubtree}
                    onBeforePathMove={handleBeforeExplorerMove}
                    onPathMoved={handleExplorerMoved}
                    onSearchHit={handleSearchHit}
                    expandedPaths={expandedPaths}
                    onExpandedPathsChange={setExpandedPaths}
                  />
                </div>
              </div>
              {explorerOpen && (
                <div
                  data-testid="explorer-resize-handle"
                  role="separator"
                  aria-label="Resize file explorer"
                  aria-orientation="vertical"
                  aria-valuemin={MIN_RESIZABLE_WIDTH}
                  aria-valuemax={MAX_RESIZABLE_WIDTH}
                  aria-valuenow={explorerWidth}
                  tabIndex={0}
                  className={cn(
                    'absolute top-0 right-0 z-10 h-full w-2 cursor-col-resize touch-none rounded-sm outline-none hover:bg-primary/20 focus-visible:bg-primary/30',
                    explorerResizing && 'bg-primary/30',
                  )}
                  onPointerDown={handleExplorerResizeStart}
                  onKeyDown={handleExplorerResizeKeyDown}
                />
              )}
            </div>
          )}
          {isMobile && (
            <Sheet open={explorerOpen} onOpenChange={setExplorerOpen}>
              <SheetContent
                side="left"
                className="explorer w-[85vw] max-w-sm gap-0 border-r bg-card p-0 text-sidebar-foreground"
              >
<Explorer
                    entries={entries}
                    selected={selected}
                    onSelect={handleSelect}
                    onOpenProject={(projectName) => onSelect('', projectName)}
                    title={title}
                    onNewTask={handleNewTask}
                    gitStatus={gitStatus}
                    onClose={onClose}
                    onMoveFile={handleMoveFile}
                    onChanged={handleChanged}
                    onError={setError}
                    showHidden={showHidden}
                    onToggleHidden={() => setShowHidden((s) => !s)}
                    onOpenGit={setOpenGitDir}
                    onOpenReference={openReference}
                    onLoadDir={loadDir}
                    onClearSubtree={clearSubtree}
                    onBeforePathMove={handleBeforeExplorerMove}
                    onPathMoved={handleExplorerMoved}
                    onSearchHit={handleSearchHit}
                    expandedPaths={expandedPaths}
                    onExpandedPathsChange={setExpandedPaths}
                  />
              </SheetContent>
            </Sheet>
          )}
          <div
            className={cn(
              'knowledge-pane relative min-w-0 min-h-0 flex-1 bg-card p-4',
              'flex flex-col lg:overflow-hidden',
            )}
          >
            <FileTabs
              tabs={visibleRecents}
              active={selected}
              favorites={favorites}
              graphMode={graphMode}
              onToggleGraph={handleToggleGraphMode}
              onSelect={handleSelect}
              onClose={handleCloseRecent}
              onSelectFavorite={(favorite) => handleSelect(favorite.path, null, favorite.project)}
              onRemoveFavorite={handleRemoveFavorite}
            />
            <div
              hidden={graphMode}
              className={cn('flex min-h-0 min-w-0 flex-1 flex-col', graphMode && 'hidden')}
              data-testid="files-viewer-region"
            >
            {referencePath && (
              <div className="flex shrink-0 items-center gap-1 border-b border-border py-1 md:hidden" role="tablist" aria-label="File viewer pane">
                <Button
                  variant={mobileViewer === 'main' ? 'secondary' : 'ghost'}
                  size="xs"
                  role="tab"
                  aria-selected={mobileViewer === 'main'}
                  onClick={() => setMobileViewer('main')}
                >
                  Main
                </Button>
                <Button
                  variant={mobileViewer === 'reference' ? 'secondary' : 'ghost'}
                  size="xs"
                  role="tab"
                  aria-selected={mobileViewer === 'reference'}
                  onClick={() => setMobileViewer('reference')}
                >
                  Reference
                </Button>
              </div>
            )}
            {referencePath && !isMobile ? (
              <div className="file-viewer-split flex min-h-0 min-w-0 flex-1">
                <div data-testid="main-file-viewer-pane" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                  {selected && <ViewerPaneHeader label="Main" path={selected} onSwap={() => void swapPanes()} />}
                  <div
                    data-testid="git-files-scroll-container"
                    data-git-diff-open={gitDiffOpen ? 'true' : 'false'}
                    className={cn('knowledge-files min-h-0 min-w-0 flex-1', gitDiffOpen ? 'overflow-hidden' : 'overflow-y-auto')}
                    onClick={handleAnchorClick}
                  >
                    {selected && loaded ? renderPane('main', selected, selectedEntry, mainScrollRef, mainPaneRef) : (
                      <div className="knowledge-empty flex items-center justify-center p-12 text-center text-muted-foreground">
                        Loading files…
                      </div>
                    )}
                  </div>
                </div>
                <div
                  data-testid="reference-resize-handle"
                  role="separator"
                  aria-label="Resize reference pane"
                  aria-orientation="vertical"
                  aria-valuemin={280}
                  aria-valuemax={MAX_REFERENCE_WIDTH}
                  aria-valuenow={referenceWidth}
                  tabIndex={0}
                  className={cn(
                    'z-10 w-2 shrink-0 cursor-col-resize touch-none rounded-sm outline-none hover:bg-primary/20 focus-visible:bg-primary/30',
                    referenceResizing && 'bg-primary/30',
                  )}
                  onPointerDown={handleReferenceResizeStart}
                  onKeyDown={handleReferenceResizeKeyDown}
                />
                <div data-testid="reference-file-viewer-pane" className="relative flex min-h-0 min-w-0 shrink-0 flex-col border-l border-border" style={{ width: referenceWidth }}>
                  <ViewerPaneHeader label="Reference" path={referencePath} onClose={closeReference} onSwap={() => void swapPanes()} />
                  <div
                    data-git-diff-open={referenceGitDiffOpen ? 'true' : 'false'}
                    className={cn('knowledge-files min-h-0 min-w-0 flex-1', referenceGitDiffOpen ? 'overflow-hidden' : 'overflow-y-auto')}
                    onClick={handleAnchorClick}
                  >
                    {loaded ? renderPane('reference', referencePath, referenceEntry, referenceScrollRef, referencePaneRef) : (
                      <div className="knowledge-empty flex items-center justify-center p-12 text-center text-muted-foreground">
                        Loading files…
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : referencePath && isMobile ? (
              <>
                <div
                  aria-hidden={mobileViewer !== 'main'}
                  className={cn('min-h-0 min-w-0 flex-1', mobileViewer !== 'main' && 'hidden')}
                >
                  <div
                    data-testid="git-files-scroll-container"
                    data-git-diff-open={gitDiffOpen ? 'true' : 'false'}
                    className={cn('knowledge-files h-full min-h-0 min-w-0', gitDiffOpen ? 'overflow-hidden' : 'overflow-y-auto')}
                    onClick={handleAnchorClick}
                  >
                    {selected && loaded ? renderPane('main', selected, selectedEntry, mainScrollRef, mainPaneRef) : null}
                  </div>
                </div>
                <div
                  aria-hidden={mobileViewer !== 'reference'}
                  className={cn('min-h-0 min-w-0 flex-1', mobileViewer !== 'reference' && 'hidden')}
                >
                  <div className="flex h-full min-h-0 flex-col">
                    <ViewerPaneHeader label="Reference" path={referencePath} onClose={closeReference} />
                    <div
                      data-git-diff-open={referenceGitDiffOpen ? 'true' : 'false'}
                      className={cn('knowledge-files min-h-0 min-w-0 flex-1', referenceGitDiffOpen ? 'overflow-hidden' : 'overflow-y-auto')}
                      onClick={handleAnchorClick}
                    >
                      {loaded ? renderPane('reference', referencePath, referenceEntry, referenceScrollRef, referencePaneRef) : null}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div
                data-testid="git-files-scroll-container"
                data-git-diff-open={gitDiffOpen ? 'true' : 'false'}
                className={cn('knowledge-files min-h-0 min-w-0 flex-1', gitDiffOpen ? 'overflow-hidden' : 'overflow-y-auto')}
                onClick={handleAnchorClick}
              >
                {selected && loaded ? (
                  renderPane('main', selected, selectedEntry, mainScrollRef, mainPaneRef)
                ) : selected ? (
                  <div className="knowledge-empty flex items-center justify-center p-12 text-center text-muted-foreground">
                    Loading files…
                  </div>
                ) : (
                  <Card className="knowledge-empty items-center justify-center gap-2 p-12 text-center">
                    <h2 className="text-xl font-bold">{title}</h2>
                    <p className="text-muted-foreground">
                      Select a file from the explorer to view it here.
                    </p>
                    {loaded && entries.length === 0 && (
                      <p className="text-muted-foreground">
                        No files yet.
                      </p>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="cursor-pointer"
                      onClick={() => setExplorerOpen(true)}
                    >
                      <PanelLeftOpen />
                      Open file explorer
                    </Button>
                  </Card>
                )}
              </div>
            )}
            </div>
            {graphInitialized && project && (
              <div
                hidden={!graphMode}
                className={cn('min-h-0 min-w-0 flex-1', !graphMode && 'hidden')}
                data-testid="graph-view-region"
              >
                <GraphWorkspace
                  project={project}
                  refreshKey={refreshKey}
                  expandedPaths={expandedPaths}
                  onExpandedPathsChange={setExpandedPaths}
                  onLoadDir={(path) => loadDir(path)}
                  onOpenFile={handleOpenGraphFile}
                />
              </div>
            )}
          </div>
        </div>
      </div>
      {openGitDir && (
        <GitViewer path={openGitDir} onClose={() => setOpenGitDir(null)} refreshMeta={refreshMeta} />
      )}
    </div>
  )
}
