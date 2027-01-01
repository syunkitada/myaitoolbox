import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { CodexDiagnosticsPage } from './CodexDiagnosticsPage'

vi.mock('../api/client', () => ({
  api: {
    getCodexDiagnostics: vi.fn(),
    getCodexDiagnosticContent: vi.fn(),
    getCodexSkillFiles: vi.fn(),
    getProjectStats: vi.fn(),
  },
}))

const diagnostics = {
  project: 'demo',
  working_directory: '/tmp/demo',
  git_root: '/tmp/demo',
  fetched_at: '2026-10-12T00:00:00Z',
  codex: {
    status: 'ok',
    available: true,
    version: '0.162.1',
    model: 'gpt-5',
    model_provider: 'openai',
    authenticated: true,
    feature_flags: ['hooks'],
    status_reasons: [],
  },
  config_files: [{ scope: 'user', path: '/tmp/config.toml', exists: true, readable: true, status: 'loaded', is_symlink: true }],
  instructions: [{ scope: 'project', path: '/tmp/AGENTS.md', exists: true, status: 'present', is_symlink: true }],
  skills: [{ name: 'demo-skill', description: 'A demo skill', scope: 'user', path: '/tmp/SKILL.md', status: 'available', is_symlink: true }],
  skills_truncated: false,
  mcp_servers: [{ name: 'demo', scope: 'effective', source: 'codex mcp list', transport: 'stdio', command: 'node', status: 'enabled', auth_status: 'Unsupported', health_status: 'not_checked' }],
  errors: [],
}

describe('CodexDiagnosticsPage', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/')
  })

  beforeEach(() => {
    vi.mocked(api.getCodexDiagnostics).mockResolvedValue(diagnostics)
    vi.mocked(api.getProjectStats).mockResolvedValue({
      version: 1,
      updated_at: '2027-01-02T12:00:00Z',
      metrics: [],
      markdown: '',
    })
    vi.mocked(api.getCodexDiagnosticContent).mockImplementation(async (kind, path) => ({
      kind,
      scope: kind === 'config' ? 'user' : 'project',
      path,
      content: kind === 'config' ? 'model = "gpt-5"\napi_key = "[REDACTED]"\n' : `${kind} source\n`,
      is_symlink: kind === 'skill',
      redacted: kind === 'config',
      truncated: false,
      size_bytes: 42,
      fetched_at: '2026-10-12T00:00:00Z',
    }))
    vi.mocked(api.getCodexSkillFiles).mockResolvedValue({
      path: '/tmp',
      entries: [
        { name: 'SKILL.md', path: '/tmp/SKILL.md', kind: 'file', size_bytes: 42, is_symlink: true, target: '/real/SKILL.md' },
        { name: 'references', path: '/tmp/references', kind: 'directory', size_bytes: 0, is_symlink: false, target: '' },
      ],
      truncated: false,
      fetched_at: '2026-10-12T00:00:00Z',
    })
  })

  it('shows diagnostics and keeps MCP health explicitly unchecked', async () => {
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    expect(await screen.findByText('0.162.1')).toBeInTheDocument()
    expect(screen.getByText('gpt-5')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('tab', { name: /MCP/ }))
    expect(await screen.findByText('not checked')).toBeInTheDocument()
    expect(await screen.findByText(/not launched or health-checked/)).toBeInTheDocument()
  })

  it('shows why Codex runtime is warning', async () => {
    vi.mocked(api.getCodexDiagnostics).mockResolvedValue({
      ...diagnostics,
      codex: {
        ...diagnostics.codex,
        status: 'warning',
        status_reasons: ['state.rollout_db_parity (warning): missing active rows=4'],
      },
    })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    expect(await screen.findByText('Why this is warning')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('missing active rows=4')
  })

  it('styles Codex runtime error reasons as destructive', async () => {
    vi.mocked(api.getCodexDiagnostics).mockResolvedValue({
      ...diagnostics,
      codex: {
        ...diagnostics.codex,
        status: 'error',
        status_reasons: ['auth.credentials (error): auth configuration failed'],
      },
    })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Why this is error')
    expect(alert).toHaveClass('border-red-200', 'bg-red-50', 'text-red-900')
  })

  it('allows manual refresh', async () => {
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)
    await screen.findByText('0.162.1')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(api.getCodexDiagnostics).toHaveBeenCalledTimes(2))
  })

  it('shows when the standard Skill list is truncated', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getCodexDiagnostics).mockResolvedValue({ ...diagnostics, skills_truncated: true })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await user.click(await screen.findByRole('tab', { name: 'Skills' }))
    expect(await screen.findByText(/Only the first 256 Skills/)).toBeInTheDocument()
  })

  it('shows project stats in the Project page Stats tab', async () => {
    const user = userEvent.setup()
    window.history.replaceState({}, '', '/projects/demo/project')
    vi.mocked(api.getProjectStats).mockResolvedValue({
      version: 1,
      updated_at: '2027-01-02T12:00:00Z',
      metrics: [{
        id: 'build',
        type: 'message',
        value: 'Build passed',
        color: 'green',
        show_in_sidebar: true,
      }],
      markdown: '# Project notes\n\nChecks completed.',
    })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Stats' }))

    expect(await screen.findByText('Build passed')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Project notes' })).toBeInTheDocument()
    expect(api.getProjectStats).toHaveBeenCalledWith('demo')
  })

  it('keeps the Stats tab available when Codex diagnostics fail', async () => {
    window.history.replaceState({}, '', '/projects/demo/project')
    vi.mocked(api.getCodexDiagnostics).mockRejectedValueOnce(new Error('Codex diagnostics unavailable'))
    vi.mocked(api.getProjectStats).mockResolvedValueOnce({
      version: 1,
      updated_at: '2027-01-02T12:00:00Z',
      metrics: [{ id: 'build', type: 'message', value: 'Build passed', show_in_sidebar: false }],
      markdown: '',
    })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    expect(await screen.findByText('Codex diagnostics unavailable')).toBeInTheDocument()
    expect(await screen.findByText('Build passed')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Stats' })).toBeInTheDocument()
    expect(api.getProjectStats).toHaveBeenCalledWith('demo')
  })

  it('loads selected config content into the same page panel', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Config' }))
    await user.click(screen.getByRole('button', { name: /\/tmp\/config\.toml/ }))

    expect(api.getCodexDiagnosticContent).toHaveBeenCalledWith('config', '/tmp/config.toml', undefined)
    expect(screen.getAllByText('Symbolic link').length).toBeGreaterThan(0)
    expect(await screen.findByText(/api_key = "\[REDACTED\]"/)).toBeInTheDocument()
    expect(screen.getAllByText(/secret-like values are masked/i).length).toBeGreaterThan(0)
  })

  it('loads instruction and skill source text from their selected tabs', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Instructions' }))
    await user.click(screen.getByRole('button', { name: /\/tmp\/AGENTS\.md/ }))
    expect(api.getCodexDiagnosticContent).toHaveBeenCalledWith('instruction', '/tmp/AGENTS.md', undefined)
    expect(await screen.findByText('instruction source')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Skills' }))
    await user.click(screen.getByRole('button', { name: /demo-skill/ }))
    expect(api.getCodexSkillFiles).toHaveBeenCalledWith('/tmp', undefined)
    await user.click(await screen.findByRole('button', { name: /SKILL\.md/ }))
    expect(api.getCodexDiagnosticContent).toHaveBeenCalledWith('skill', '/tmp/SKILL.md', undefined)
    expect(screen.getAllByText('Symbolic link').length).toBeGreaterThan(0)
    expect(await screen.findByText('skill source')).toBeInTheDocument()
  })

  it('keeps Skill files collapsed and waits for a file selection before loading content', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Skills' }))
    expect(screen.queryByText('Skill files')).not.toBeInTheDocument()
    expect(api.getCodexSkillFiles).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /demo-skill/ }))
    expect(await screen.findByText('Skill files')).toBeInTheDocument()
    expect(api.getCodexSkillFiles).toHaveBeenCalledWith('/tmp', undefined)
    expect(screen.getByText('Select a file to view its content.')).toBeInTheDocument()
    expect(api.getCodexDiagnosticContent).not.toHaveBeenCalledWith('skill', '/tmp/SKILL.md', undefined)

    await user.click(await screen.findByRole('button', { name: /SKILL\.md/ }))
    expect(await screen.findByText('skill source')).toBeInTheDocument()
    expect(api.getCodexDiagnosticContent).toHaveBeenCalledWith('skill', '/tmp/SKILL.md', undefined)
  })

  it('shows the source path for an unreadable Skill while keeping its file browser disabled', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getCodexDiagnostics).mockResolvedValue({
      ...diagnostics,
      skills: [{ ...diagnostics.skills[0], status: 'unreadable' }],
    })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Skills' }))

    expect(screen.getByText('Source: /tmp/SKILL.md')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /demo-skill/ })).toBeDisabled()
    expect(screen.queryByText('Skill files')).not.toBeInTheDocument()
    expect(api.getCodexSkillFiles).not.toHaveBeenCalled()
  })

  it('expands Skill directories and loads a selected nested file', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getCodexSkillFiles).mockImplementation(async (path) => ({
      path,
      entries: path === '/tmp'
        ? [{ name: 'references', path: '/tmp/references', kind: 'directory', size_bytes: 0, is_symlink: false, target: '' }]
        : [{ name: 'guide.md', path: '/tmp/references/guide.md', kind: 'file', size_bytes: 18, is_symlink: false, target: '' }],
      truncated: false,
      fetched_at: '2026-10-12T00:00:00Z',
    }))
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Skills' }))
    await user.click(screen.getByRole('button', { name: /demo-skill/ }))
    await user.click(await screen.findByRole('button', { name: /references/ }))
    expect(api.getCodexSkillFiles).toHaveBeenCalledWith('/tmp/references', undefined)
    await user.click(await screen.findByRole('button', { name: /guide\.md/ }))
    expect(api.getCodexDiagnosticContent).toHaveBeenCalledWith('skill', '/tmp/references/guide.md', undefined)
  })

  it('shows when a Skill directory listing is truncated', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getCodexSkillFiles).mockResolvedValue({
      path: '/tmp',
      entries: [{ name: 'SKILL.md', path: '/tmp/SKILL.md', kind: 'file', size_bytes: 42, is_symlink: false, target: '' }],
      truncated: true,
      fetched_at: '2026-10-12T00:00:00Z',
    })
    render(<MemoryRouter initialEntries={['/projects/demo/project']}><CodexDiagnosticsPage /></MemoryRouter>)

    await screen.findByText('0.162.1')
    await user.click(screen.getByRole('tab', { name: 'Skills' }))
    await user.click(screen.getByRole('button', { name: /demo-skill/ }))
    expect(await screen.findByText('Only the first 512 entries are shown.')).toBeInTheDocument()
  })
})
