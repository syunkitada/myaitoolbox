import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type GitWorktree } from '../api/client'
import { GitWorktreesPanel } from './GitWorktreesPanel'

const confirm = vi.hoisted(() => vi.fn())
vi.mock('./AppDialogs', () => ({ useDialogs: () => ({ confirm }) }))

const current: GitWorktree = {
  path: '/workspace/app',
  head: 'abc12345',
  branch: 'main',
  detached: false,
  bare: false,
  current: true,
  main: true,
  exists: true,
  dirty: false,
  locked: false,
  prunable: false,
  project_name: 'app',
}

const feature: GitWorktree = {
  ...current,
  path: '/workspace/app-agent-work',
  branch: 'agent/task',
  current: false,
  main: false,
  dirty: true,
  project_name: 'app-agent-work',
}

describe('GitWorktreesPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    confirm.mockReset()
  })

  it('opens a registered worktree in its isolated Files context', async () => {
    vi.spyOn(api, 'getGitWorktrees').mockResolvedValue([current, feature])
    const onOpenProject = vi.fn()

    render(<GitWorktreesPanel onOpenProject={onOpenProject} refreshMeta={vi.fn().mockResolvedValue(undefined)} />)

    await screen.findByText('agent/task')
    fireEvent.click(screen.getAllByRole('button', { name: 'Open Files' })[1])

    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith('app-agent-work', 'files'))
  })

  it('creates a branch worktree and opens its Git view', async () => {
    vi.spyOn(api, 'getGitWorktrees').mockResolvedValue([current])
    const create = vi.spyOn(api, 'createGitWorktree').mockResolvedValue({
      ...feature,
      project_name: 'created-worktree',
    })
    const refreshMeta = vi.fn().mockResolvedValue(undefined)
    const onOpenProject = vi.fn()

    render(<GitWorktreesPanel onOpenProject={onOpenProject} refreshMeta={refreshMeta} />)
    await screen.findByText('main')
    fireEvent.change(screen.getByLabelText('Worktree branch'), { target: { value: 'agent/new-task' } })
    fireEvent.change(screen.getByLabelText('Worktree path'), { target: { value: '/workspace/new-task' } })
    fireEvent.change(screen.getByLabelText('Worktree start point'), { target: { value: 'main' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create worktree' }))

    await waitFor(() => expect(create).toHaveBeenCalledWith({
      path: '/workspace/new-task',
      branch: 'agent/new-task',
      start_point: 'main',
    }))
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith('created-worktree', 'git'))
    expect(refreshMeta).toHaveBeenCalled()
  })

  it('requires confirmation and force-removes dirty worktrees', async () => {
    vi.spyOn(api, 'getGitWorktrees').mockResolvedValue([current, feature])
    confirm.mockResolvedValue(true)
    const remove = vi.spyOn(api, 'deleteGitWorktree').mockResolvedValue(undefined)

    render(<GitWorktreesPanel onOpenProject={vi.fn()} refreshMeta={vi.fn().mockResolvedValue(undefined)} />)
    await screen.findByText('agent/task')
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))

    await waitFor(() => expect(remove).toHaveBeenCalledWith(feature.path, true))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('permanently discard'))
  })
})
