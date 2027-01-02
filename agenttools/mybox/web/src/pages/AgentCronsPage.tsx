import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, ArrowUpRight, CalendarClock, RefreshCw } from 'lucide-react'
import { api, AgentCronCrossProjectList, AgentCronDetail } from '../api/client'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Badge } from '../components/ui/badge'
import { setProject } from '../api/client'
import { projectUrlFor } from '../utils/routes'
import { CronSessionHistoryDialog } from './CronSessionHistoryDialog'

export function AgentCronsPage({ onOpenCodexSession }: { onOpenCodexSession?: (project: string, threadId: string, unarchive?: boolean) => void }) {
  const navigate = useNavigate()
  const [data, setData] = useState<AgentCronCrossProjectList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<AgentCronDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [historyTarget, setHistoryTarget] = useState<{ project: string; threadId: string } | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try { setData(await api.getAllAgentCrons()) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setLoading(false) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const cron = data?.crons.find((item) => `${item.project}/${item.name}` === selected)
    if (!cron) { setSelected(null); setDetail(null); setDetailError(null); return }
    let cancelled = false
    setDetail(null)
    setDetailError(null)
    void api.getAgentCronDetail(cron.project, cron.name).then((result) => {
      if (!cancelled) setDetail(result)
    }).catch((err: unknown) => {
      if (!cancelled) setDetailError(err instanceof Error ? err.message : String(err))
    })
    return () => { cancelled = true }
  }, [data, selected])

  const projects = useMemo(() => [...new Set(data?.crons.map((cron) => cron.project) ?? [])].sort(), [data])
  const crons = useMemo(() => (data?.crons ?? []).filter((cron) =>
    (!projectFilter || cron.project === projectFilter)
    && `${cron.project} ${cron.name}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  ).sort((a, b) => Date.parse(a.next_run_at) - Date.parse(b.next_run_at)), [data, projectFilter, query])

  return <main className="page space-y-4 p-4 md:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="flex items-center gap-2 text-2xl font-semibold"><CalendarClock className="size-6" />Agent cron</h1><p className="mt-1 text-sm text-muted-foreground">全プロジェクトのスケジュール設定と直近の実行結果</p></div>
      <Button variant="outline" onClick={() => void refresh()} disabled={loading}><RefreshCw className={`mr-2 size-4 ${loading ? 'animate-spin' : ''}`} />更新</Button>
    </div>
    {error && <Card><CardContent className="flex items-center gap-2 pt-6 text-destructive"><AlertCircle className="size-4" />{error}</CardContent></Card>}
    {data && <>
      <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
        <div><div className="text-sm text-muted-foreground">全体設定</div><div className="mt-1 font-medium">cron機能 {data.enabled ? '有効' : '無効'}</div></div>
        <div className="text-sm text-muted-foreground">表示 {crons.length}件 · cron設定あり {projects.length}プロジェクト · 取得 {new Date(data.fetched_at).toLocaleString()}</div>
      </CardContent></Card>
      {Object.entries(data.project_errors).length > 0 && <Card><CardContent className="space-y-1 pt-6 text-sm"><p className="font-medium">一部プロジェクトを読み込めませんでした</p>{Object.entries(data.project_errors).map(([name, message]) => <p key={name} className="text-muted-foreground">{name}: {message}</p>)}</CardContent></Card>}
      <div className="flex flex-wrap gap-2"><Input className="max-w-sm" placeholder="プロジェクト名・cron名で検索" value={query} onChange={(event) => setQuery(event.target.value)} /><select aria-label="プロジェクトで絞り込み" className="h-9 rounded-md border bg-background px-3 text-sm" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}><option value="">すべてのプロジェクト</option>{projects.map((project) => <option key={project}>{project}</option>)}</select></div>
      <Card><CardHeader><CardTitle className="text-base">スケジュール一覧</CardTitle><CardDescription>時刻は各cronに設定されたタイムゾーンで表示します。</CardDescription></CardHeader><CardContent>
        {crons.length === 0 ? <p className="py-6 text-sm text-muted-foreground">{data.crons.length === 0 ? 'cron設定はありません。' : '条件に一致するcronはありません。'}</p> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><thead><tr className="border-b text-muted-foreground"><th className="p-2">プロジェクト</th><th className="p-2">名前</th><th className="p-2">スケジュール</th><th className="p-2">次回実行</th><th className="p-2">前回実行</th></tr></thead><tbody>{crons.map((cron) => { const key = `${cron.project}/${cron.name}`; const isSelected = selected === key; return <tr key={key} className="border-b hover:bg-muted/50"><td className="p-2"><button className="text-primary underline-offset-4 hover:underline" onClick={() => { setProject(cron.project, navigate); navigate(projectUrlFor(cron.project, '/dashboard')) }}>{cron.project}</button></td><td className="p-2 font-medium"><button type="button" aria-expanded={isSelected} className="text-left underline-offset-4 hover:underline" onClick={() => setSelected(isSelected ? null : key)}>{cron.name}</button></td><td className="p-2"><code>{cron.cron}</code><div className="text-xs text-muted-foreground">{cron.timezone}</div></td><td className="p-2">{data.enabled ? new Date(cron.next_run_at).toLocaleString('ja-JP', { timeZone: cron.timezone }) : <Badge variant="secondary">全体で無効</Badge>}</td><td className="p-2">{cron.last_run_at ? <>{new Date(cron.last_run_at).toLocaleString('ja-JP', { timeZone: cron.timezone })}<div className="text-xs text-muted-foreground">{cron.last_status}</div></> : '未実行'}</td></tr> })}</tbody></table></div>}
        {selected && <section className="mt-4 rounded-md border p-4"><h2 className="font-medium">cron詳細と実行履歴</h2>{detailError && <p className="mt-2 text-sm text-destructive">{detailError}</p>}{!detail && !detailError && <p className="mt-2 text-sm text-muted-foreground">読み込み中…</p>}{detail && <><p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">{detail.prompt}</p><div className="mt-4 space-y-2">{detail.runs.length === 0 ? <p className="text-sm text-muted-foreground">実行履歴はありません。</p> : detail.runs.map((run) => <div key={run.run_id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm"><span>{new Date(run.started_at).toLocaleString('ja-JP', { timeZone: data?.crons.find((cron) => `${cron.project}/${cron.name}` === selected)?.timezone })}</span><span className="flex flex-wrap items-center gap-2">{run.status}{run.failure_reason ? ` · ${run.failure_reason}` : ''}{run.archived_at && <Badge variant="secondary">archive済み</Badge>}{run.finished_at && run.session_id && !run.archived_at && !run.archive_error && <Badge variant="outline">archive待ち</Badge>}{run.archive_error && <span className="text-destructive">archive失敗: {run.archive_error}</span>}{run.session_id && run.archived_at && <Button size="sm" variant="outline" onClick={() => setHistoryTarget({ project: detail.project, threadId: run.session_id! })}>ログを読む</Button>}{run.session_id && run.archived_at && onOpenCodexSession && <Button size="sm" variant="outline" onClick={() => onOpenCodexSession(detail.project, run.session_id!, true)}><ArrowUpRight className="mr-1 size-3.5" />会話を開く</Button>}</span></div>)}</div></>}</section>}
      </CardContent></Card>
    </>}
    {historyTarget && <CronSessionHistoryDialog project={historyTarget.project} threadId={historyTarget.threadId} onClose={() => setHistoryTarget(null)} />}
  </main>
}
