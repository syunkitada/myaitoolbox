import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { FolderOpen, GitBranch, GitFork, RefreshCw, Trash2 } from 'lucide-react'
import { api, type GitWorktree } from '../api/client'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { useDialogs } from './AppDialogs'

interface GitWorktreesPanelProps {
  onOpenProject: (projectName: string, tab: 'git' | 'files') => void
  refreshMeta: () => Promise<void>
}

export function GitWorktreesPanel({ onOpenProject, refreshMeta }: GitWorktreesPanelProps) {
  const { confirm } = useDialogs()
  const [worktrees, setWorktrees] = useState<GitWorktree[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [branch, setBranch] = useState('agent-work')
  const [path, setPath] = useState('')
  const [startPoint, setStartPoint] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api.getGitWorktrees()
      setWorktrees(result)
      setError(null)
      setPath((current) => {
        if (current) return current
        const base = result.find((worktree) => worktree.current)?.path
        return base ? `${base}-agent-work` : ''
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const openWorktree = async (worktree: GitWorktree, tab: 'git' | 'files') => {
    setBusy(true)
    setError(null)
    try {
      let projectName = worktree.project_name
      if (!projectName) {
        const project = await api.createProject(worktree.path)
        projectName = project.name
        await refreshMeta()
        await refresh()
      }
      onOpenProject(projectName, tab)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const createWorktree = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!path.trim() || !branch.trim()) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const created = await api.createGitWorktree({
        path: path.trim(),
        branch: branch.trim(),
        start_point: startPoint.trim() || undefined,
      })
      setMessage(`Created ${created.branch} at ${created.path}.`)
      await refreshMeta()
      await refresh()
      if (created.project_name) onOpenProject(created.project_name, 'git')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const removeWorktree = async (worktree: GitWorktree) => {
    const force = worktree.dirty || worktree.locked
    let prompt: string
    if (worktree.prunable) {
      prompt = `This directory is already missing. Git will prune all stale worktree metadata for this repository, including this entry. Continue?`
    } else if (worktree.dirty) {
      prompt = `Remove ${worktree.path} and permanently discard its uncommitted changes? Its branch will remain.`
    } else if (worktree.locked) {
      prompt = `Remove locked worktree ${worktree.path}? Its branch will remain.`
    } else {
      prompt = `Remove worktree ${worktree.path}? Its branch will remain.`
    }
    if (!(await confirm(prompt))) return

    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await api.deleteGitWorktree(worktree.path, force)
      setMessage(worktree.prunable ? 'Pruned stale worktree metadata.' : `Removed ${worktree.path}.`)
      await refreshMeta()
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4" data-testid="git-worktrees-panel">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            Each worktree opens as a separate mybox project, with its own files and agent context.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading || busy} aria-label="Refresh worktrees">
          <RefreshCw className={loading ? 'animate-spin' : ''} />
          Refresh
        </Button>
      </div>

      {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</div>}
      {message && <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{message}</div>}

      {loading ? (
        <div className="flex items-center gap-2 py-3 text-sm text-muted-foreground"><RefreshCw className="size-4 animate-spin" />Loading worktrees…</div>
      ) : worktrees.length === 0 ? (
        <p className="rounded-md border px-3 py-4 text-sm text-muted-foreground">No worktrees found.</p>
      ) : (
        <ul className="m-0 list-none divide-y rounded-md border p-0">
          {worktrees.map((worktree) => (
            <li className="space-y-2 p-3" key={worktree.path} data-testid="git-worktree-row">
              <div className="flex items-center gap-2 text-sm font-medium">
                <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{worktree.branch || (worktree.detached ? `Detached at ${worktree.head.slice(0, 8)}` : 'Bare repository')}</span>
                {worktree.current && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">Current</span>}
                {worktree.main && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Main</span>}
                {worktree.dirty && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">Changes</span>}
                {worktree.locked && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Locked</span>}
                {worktree.prunable && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Stale metadata</span>}
              </div>
              <p className="break-all font-mono text-xs text-muted-foreground">{worktree.path}</p>
              <div className="flex flex-wrap items-center gap-2">
                {worktree.project_name ? (
                  <>
                    <Button size="sm" variant="outline" disabled={busy || worktree.prunable} onClick={() => void openWorktree(worktree, 'git')}>
                      <GitFork /> Open Git
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy || worktree.prunable} onClick={() => void openWorktree(worktree, 'files')}>
                      <FolderOpen /> Open Files
                    </Button>
                  </>
                ) : worktree.prunable ? null : (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void openWorktree(worktree, 'files')}>
                    <FolderOpen /> Register &amp; open
                  </Button>
                )}
                {!worktree.main && !worktree.current && !worktree.bare && (
                  <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy || (worktree.prunable && worktree.exists)} onClick={() => void removeWorktree(worktree)}>
                    <Trash2 /> {worktree.prunable ? 'Prune stale' : 'Remove'}
                  </Button>
                )}
                {worktree.prunable && worktree.exists && <p className="basis-full text-xs text-muted-foreground">The directory still exists. Inspect it manually; pruning would remove only Git metadata.</p>}
              </div>
              {worktree.project_name && <p className="text-xs text-muted-foreground">Project: {worktree.project_name}</p>}
            </li>
          ))}
        </ul>
      )}

      <form className="space-y-3 rounded-md border p-3" onSubmit={(event) => void createWorktree(event)}>
        <div>
          <h3 className="text-sm font-semibold">Create worktree</h3>
          <p className="mt-1 text-xs text-muted-foreground">Creates a new branch and registers the worktree as its own project.</p>
        </div>
        <label className="block space-y-1 text-xs font-medium">
          Branch
          <Input aria-label="Worktree branch" value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="agent/task-name" required />
        </label>
        <label className="block space-y-1 text-xs font-medium">
          Absolute path
          <Input aria-label="Worktree path" value={path} onChange={(event) => setPath(event.target.value)} placeholder="/path/to/worktree" required />
        </label>
        <label className="block space-y-1 text-xs font-medium">
          Start point <span className="font-normal text-muted-foreground">(optional, defaults to HEAD)</span>
          <Input aria-label="Worktree start point" value={startPoint} onChange={(event) => setStartPoint(event.target.value)} placeholder="HEAD" />
        </label>
        <Button type="submit" disabled={busy || loading || !branch.trim() || !path.trim()}>
          <GitFork /> Create worktree
        </Button>
      </form>
    </div>
  )
}
