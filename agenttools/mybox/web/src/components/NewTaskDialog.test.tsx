import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { NewTaskDialog } from './NewTaskDialog'
import { api } from '../api/client'

vi.mock('../api/client', () => ({
  api: {
    createTask: vi.fn(),
    getTaskTemplate: vi.fn(),
    startTaskAgent: vi.fn(),
  },
}))

const DEFAULT_TASK_TEMPLATE = '---\nstatus: todo\n---\n\n## TODO\n\n- [ ]\n'
const DEFAULT_TASK_BODY = '\n## TODO\n\n- [ ]\n'

describe('NewTaskDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.createTask).mockResolvedValue({
      id: '20260927_task',
      title: '20260927_task',
      status: 'todo',
    })
    vi.mocked(api.getTaskTemplate).mockResolvedValue({ content: DEFAULT_TASK_TEMPLATE })
    vi.mocked(api.startTaskAgent).mockResolvedValue({ ok: true })
  })

  it('creates a normal task without agent launch settings', async () => {
    render(<NewTaskDialog open onOpenChange={() => undefined} />)

    expect(screen.queryByLabelText(/Agent kind/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Prompt/)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('タスク名 (required)'), { target: { value: 'Task' } })
    await waitFor(() => expect(screen.getByLabelText(/task\.md本文/)).toHaveValue(DEFAULT_TASK_BODY))
    fireEvent.change(screen.getByLabelText(/task\.md本文/), { target: { value: 'custom task body' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(api.createTask).toHaveBeenCalledWith({
      name: 'Task',
      content: DEFAULT_TASK_TEMPLATE.replace(DEFAULT_TASK_BODY, 'custom task body'),
    }))
    expect(api.startTaskAgent).not.toHaveBeenCalled()
  })

  it('resizes to the visible mobile viewport and keeps actions outside the scroll area', () => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 700 })
    const previousViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    const previousMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: true }),
    })

    const { unmount } = render(<NewTaskDialog open onOpenChange={() => undefined} />)
    try {
      const frame = screen.getByTestId('new-task-dialog-viewport')
      expect(frame).toHaveStyle({ top: '0px', height: '700px' })
      expect(frame.parentElement).toBe(document.body)
      expect(screen.getByLabelText('タスク名 (required)')).not.toHaveFocus()
      expect(screen.getByTestId('new-task-dialog-body')).toHaveClass('min-h-0', 'overflow-y-auto')
      expect(screen.getByTestId('new-task-dialog-actions')).toBeInTheDocument()

      act(() => {
        viewport.height = 340
        viewport.dispatchEvent(new Event('resize'))
      })
      expect(frame).toHaveStyle({ height: '340px' })
    } finally {
      unmount()
      if (previousViewport) Object.defineProperty(window, 'visualViewport', previousViewport)
      else Reflect.deleteProperty(window, 'visualViewport')
      if (previousMatchMedia) Object.defineProperty(window, 'matchMedia', previousMatchMedia)
      else Reflect.deleteProperty(window, 'matchMedia')
    }
  })

})
