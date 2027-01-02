import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { api, CodexThreadHistory } from '../api/client'
import { Button } from '../components/ui/button'

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('\n')
  if (!value || typeof value !== 'object') return ''
  const item = value as Record<string, unknown>
  if (typeof item.text === 'string') return item.text
  if (typeof item.content === 'string') return item.content
  if (Array.isArray(item.content)) return item.content.map(text).filter(Boolean).join('\n')
  return ''
}

function printable(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return String(value)
  }
}

interface HistoryMessage {
  key: string
  kind: string
  role: string
  body: string
  output?: string
  cwd?: string
  status?: string
  changes?: Array<{ path: string; diff: string }>
}

function turnMessages(history: CodexThreadHistory): HistoryMessage[] {
  return history.turns.flatMap<HistoryMessage>((turn, turnIndex) => {
    const items = Array.isArray(turn.items) ? turn.items as Array<Record<string, unknown>> : []
    return items.flatMap<HistoryMessage>((item, itemIndex) => {
      const kind = typeof item.type === 'string' ? item.type : ''
      if (kind === 'reasoning' || kind === 'reasoningSummary') return []
      const key = `${turn.id ?? turnIndex}-${item.id ?? itemIndex}`
      if (kind === 'userMessage' || kind === 'agentMessage' || kind === 'plan') {
        const body = typeof item.text === 'string' ? item.text : text(item.content)
        return body ? [{ key, kind, role: kind === 'userMessage' ? 'ユーザー' : kind === 'plan' ? '作業計画' : 'Codex', body }] : []
      }
      if (kind === 'commandExecution') {
        return [{
          key, kind, role: 'コマンド実行', body: typeof item.command === 'string' ? item.command : 'Command execution',
          output: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '',
          cwd: typeof item.cwd === 'string' ? item.cwd : '',
          status: typeof item.status === 'string' ? item.status : '',
        }]
      }
      if (kind === 'fileChange') {
        const changes = Array.isArray(item.changes) ? item.changes as Array<Record<string, unknown>> : []
        return [{
          key, kind, role: 'ファイル変更', body: typeof item.status === 'string' ? item.status : '',
          changes: changes.map((change) => ({
            path: typeof change.path === 'string' ? change.path : '変更',
            diff: typeof change.diff === 'string' ? change.diff : '',
          })),
          output: typeof item.output === 'string' ? item.output : '',
        }]
      }
      const details = item.output ?? item.aggregatedOutput ?? item.result ?? item.content ?? item.arguments ?? item.text
      return [{
        key, kind, role: kind || 'activity',
        body: typeof item.command === 'string' ? item.command : typeof item.tool === 'string' ? item.tool : '',
        output: printable(details),
        status: typeof item.status === 'string' ? item.status : '',
      }]
    })
  })
}

export function CronSessionHistoryDialog({ project, cronName, threadId, startedAt, timezone, onClose }: { project: string; cronName: string; threadId: string; startedAt: string; timezone: string; onClose: () => void }) {
  const [history, setHistory] = useState<CodexThreadHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void api.getCodexThreadHistory(threadId, { limit: 50 }, project).then((result) => {
      if (!cancelled) setHistory(result)
    }).catch((err: unknown) => {
      if (!cancelled) setError(err instanceof Error ? err.message : String(err))
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [project, threadId])

  const loadOlder = async () => {
    if (!history?.next_cursor || loadingOlder) return
    setLoadingOlder(true)
    setError(null)
    try {
      const older = await api.getCodexThreadHistory(threadId, { cursor: history.next_cursor, limit: 50 }, project)
      setHistory((current) => current ? { ...older, turns: [...older.turns, ...current.turns] } : older)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingOlder(false)
    }
  }

  const messages = history ? turnMessages(history) : []
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
      <Dialog.Content className="fixed top-1/2 left-1/2 z-[70] flex max-h-[90vh] w-[calc(100vw-1.5rem)] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border bg-background shadow-xl" aria-describedby="cron-history-description">
        <header className="flex items-center justify-between border-b px-4 py-3">
          <div><Dialog.Title className="font-semibold">実行ログ · {cronName}</Dialog.Title><Dialog.Description id="cron-history-description" className="text-xs text-muted-foreground">{project} · {new Date(startedAt).toLocaleString('ja-JP', { timeZone: timezone })}</Dialog.Description><p className="text-xs text-muted-foreground">読み取り専用 · archive状態は変更されません</p></div>
          <Button variant="ghost" size="icon" aria-label="閉じる" onClick={onClose}><X className="size-4" /></Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading && <p className="text-sm text-muted-foreground">会話を読み込み中…</p>}
          {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
          {!loading && messages.length === 0 && !error && <p className="text-sm text-muted-foreground">表示できる会話はありません。</p>}
          <div className="space-y-4">{messages.map((message) => <article key={message.key} className="rounded-md border p-3"><h3 className="mb-1 text-xs font-medium text-muted-foreground">{message.role}{message.status ? ` · ${message.status}` : ''}</h3>{message.kind !== 'userMessage' && message.kind !== 'agentMessage' ? <details><summary className="cursor-pointer whitespace-pre-wrap break-words text-sm">{message.body || `${message.role} の詳細`}</summary>{message.cwd && <div className="mt-2 break-all font-mono text-[11px] text-muted-foreground">作業ディレクトリ: {message.cwd}</div>}{message.changes?.map((change) => <section key={change.path} className="mt-2 border-t pt-2"><h4 className="mb-1 break-all font-mono text-xs">{change.path}</h4>{change.diff && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-xs">{change.diff}</pre>}</section>)}{message.output && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-xs">{message.output}</pre>}</details> : <div className="whitespace-pre-wrap break-words text-sm">{message.body}</div>}</article>)}</div>
          {history?.next_cursor && <div className="mt-4 text-center"><Button variant="outline" onClick={() => void loadOlder()} disabled={loadingOlder}>{loadingOlder ? '読み込み中…' : '過去のログを読み込む'}</Button></div>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
