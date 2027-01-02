import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Rocket, X } from 'lucide-react'
import { api, type Task } from '../api/client'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { useEscapeKey } from '../hooks/use-escape-key'

type ViewportFrame = { top: number; height: number }

const FRONT_MATTER_PATTERN = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/

function splitTaskTemplate(content: string): { header: string; body: string } {
  const match = content.match(FRONT_MATTER_PATTERN)
  if (!match) return { header: '', body: content }
  return { header: match[0], body: content.slice(match[0].length) }
}

function composeTaskContent(template: string, body: string): string {
  return splitTaskTemplate(template).header + body
}

export interface NewTaskDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: (task: Task) => void
  onError?: (message: string) => void
}

export function NewTaskDialog({
  open,
  onOpenChange,
  onCreated,
  onError,
}: NewTaskDialogProps) {
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const contentEditedRef = useRef(false)
  const [templateContent, setTemplateContent] = useState('')
  const [templateReady, setTemplateReady] = useState(false)
  const [creating, setCreating] = useState(false)
  const [viewportFrame, setViewportFrame] = useState<ViewportFrame | null>(null)

  const reset = () => {
    setName('')
    setContent('')
    contentEditedRef.current = false
    setTemplateContent('')
    setTemplateReady(false)
  }

  useEffect(() => {
    if (open) reset()
  }, [open])

  useEffect(() => {
    if (!open) {
      setViewportFrame(null)
      return
    }
    const viewport = window.visualViewport
    if (!viewport) return

    const updateViewportFrame = () => {
      setViewportFrame({ top: viewport.offsetTop, height: viewport.height })
    }
    updateViewportFrame()
    viewport.addEventListener('resize', updateViewportFrame)
    viewport.addEventListener('scroll', updateViewportFrame)
    return () => {
      viewport.removeEventListener('resize', updateViewportFrame)
      viewport.removeEventListener('scroll', updateViewportFrame)
    }
  }, [open])

  useEffect(() => {
    if (!open || window.matchMedia?.('(max-width: 767px)').matches) return
    document.getElementById('new-task-name')?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setTemplateReady(false)
    void api.getTaskTemplate(name.trim()).then(
      (template) => {
        if (!cancelled) {
          setTemplateContent(template.content)
          if (!contentEditedRef.current) setContent(splitTaskTemplate(template.content).body)
          setTemplateReady(true)
        }
      },
      (e) => {
        if (!cancelled) {
          setTemplateReady(true)
          onError?.(e instanceof Error ? e.message : String(e))
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [open, name, onError])

  const close = () => {
    reset()
    onOpenChange(false)
  }

  useEscapeKey(close, open)

  const reportError = (e: unknown) => {
    onError?.(e instanceof Error ? e.message : String(e))
  }

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    setCreating(true)
    try {
      const task = await api.createTask({
        name: trimmed,
        content: composeTaskContent(templateContent, content),
      })
      reset()
      onOpenChange(false)
      onCreated?.(task)
    } catch (e) {
      reportError(e)
    } finally {
      setCreating(false)
    }
  }

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-x-0 top-0 z-[80] flex h-dvh items-start justify-center overflow-hidden bg-black/40 p-2 sm:items-center sm:p-4"
      style={viewportFrame ?? undefined}
      onClick={close}
      data-testid="new-task-dialog-viewport"
    >
      <div
        className="flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-lg border bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="New task"
      >
        <div className="flex shrink-0 items-center justify-between border-b px-4 py-3 sm:px-5">
          <h2 className="text-lg font-semibold">New task</h2>
          <Button variant="ghost" size="icon" aria-label="Close" onClick={close}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div
          className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
          data-testid="new-task-dialog-body"
        >
          <div>
            <Label htmlFor="new-task-name" className="mb-1.5 block text-sm">
              タスク名 (required)
            </Label>
            <Input
              id="new-task-name"
              value={name}
              onChange={(e) => {
                const value = e.target.value
                setName(value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit()
              }}
              placeholder="e.g. Refactor authentication flow"
            />
          </div>

          <div>
            <Label htmlFor="new-task-content" className="mb-1.5 block text-sm">
              task.md本文 (YAMLヘッダー除外)
            </Label>
            <textarea
              id="new-task-content"
              value={content}
              onChange={(e) => {
                contentEditedRef.current = true
                setContent(e.target.value)
              }}
              rows={18}
              spellCheck={false}
              className="min-h-[240px] w-full resize-y rounded-md border bg-transparent px-3 py-2 font-mono text-base leading-6 outline-none focus:ring-2 focus:ring-ring sm:min-h-[360px] md:text-sm"
            />
          </div>

        </div>

        <div
          className="flex shrink-0 justify-end gap-2 border-t bg-card px-4 py-3 sm:px-5"
          data-testid="new-task-dialog-actions"
        >
          <Button variant="outline" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => void submit()}
            disabled={
              !name.trim() ||
              !templateReady ||
              creating
            }
          >
            <Rocket />
            <span>{creating ? 'Creating…' : 'Create'}</span>
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
