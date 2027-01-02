import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, ArrowUpRight, CalendarClock, ChevronRight, FolderOpen, RefreshCw } from 'lucide-react'
import { api, AgentCronCrossProjectList, AgentCronDetail, ProjectAgentCron, StatsCodexUsage } from '../api/client'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Badge } from '../components/ui/badge'
import { setProject } from '../api/client'
import { projectUrlFor } from '../utils/routes'
import { CronSessionHistoryDialog } from './CronSessionHistoryDialog'

function cronRunStatusLabel(status?: string | null): string {
  switch (status?.toLowerCase()) {
    case 'running': return '実行中'
    case 'waiting_input': return '入力待ち'
    case 'waiting_approval': return '承認待ち'
    case 'completed': return '完了'
    case 'failed': return '失敗'
    case 'interrupted': return '中断'
    default: return status || '未実行'
  }
}

function cronDate(value: string, timezone: string): string {
  return new Date(value).toLocaleString('ja-JP', { timeZone: timezone })
}

function formatTokens(value: number): string {
  return `${value.toLocaleString('ja-JP')} tokens`
}

function quotaWindowLabel(minutes?: number): string {
  if (minutes === 60) return '1時間'
  if (minutes === 300) return '5時間'
  if (minutes === 1440) return '日次'
  if (minutes === 10080) return '週間'
  if (minutes === 43200) return '月間'
  if (minutes === 525600) return '年間'
  return minutes ? `${minutes}分` : 'quota'
}

export function AgentCronsPage({ onOpenCodexSession }: { onOpenCodexSession?: (project: string, threadId: string, unarchive?: boolean) => void }) {
  const navigate = useNavigate()
  const [data, setData] = useState<AgentCronCrossProjectList | null>(null)
  const [codexUsage, setCodexUsage] = useState<StatsCodexUsage | null>(null)
  const [codexUsageLoaded, setCodexUsageLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<AgentCronDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [historyTarget, setHistoryTarget] = useState<{ project: string; name: string; threadId: string; startedAt: string; timezone: string } | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try { setData(await api.getAllAgentCrons()) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setLoading(false) }
    setCodexUsageLoaded(false)
    void api.getStats().then((stats) => setCodexUsage(stats.codex_usage ?? null)).catch(() => setCodexUsage(null)).finally(() => setCodexUsageLoaded(true))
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
  const selectedCron = data?.crons.find((cron) => `${cron.project}/${cron.name}` === selected)

  const openProject = (project: string) => {
    setProject(project, navigate)
    navigate(projectUrlFor(project, '/dashboard'))
  }
  const selectCron = (cron: ProjectAgentCron) => {
    const key = `${cron.project}/${cron.name}`
    setSelected((current) => current === key ? null : key)
  }
  const openHistory = (cronName: string, run: AgentCronDetail['runs'][number], timezone: string) => {
    if (!run.session_id || !run.started_at) return
    setHistoryTarget({ project: detail?.project ?? '', name: cronName, threadId: run.session_id, startedAt: run.started_at, timezone })
  }

  const renderRunActions = (cronName: string, timezone: string) => detail?.runs.map((run) => <div key={run.run_id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm">
    <span>{cronDate(run.started_at, timezone)}</span>
    <span className="flex flex-wrap items-center gap-2">
      {cronRunStatusLabel(run.status)}{run.failure_reason ? ` · ${run.failure_reason}` : ''}
      {run.token_usage && <span className="text-muted-foreground">{formatTokens(run.token_usage.total_tokens)}（入力 {run.token_usage.input_tokens.toLocaleString('ja-JP')} / 出力 {run.token_usage.output_tokens.toLocaleString('ja-JP')}）</span>}
      {!run.token_usage && run.finished_at && run.session_id && <span className="text-muted-foreground">利用量未取得</span>}
      {run.archived_at && <Badge variant="secondary">archive済み</Badge>}
      {run.finished_at && run.session_id && !run.archived_at && !run.archive_error && <Badge variant="outline">archive待ち</Badge>}
      {run.archive_error && <span className="text-destructive">archive失敗: {run.archive_error}</span>}
      {run.session_id && run.archived_at && <Button size="sm" variant="outline" onClick={() => openHistory(cronName, run, timezone)}>ログを読む</Button>}
      {run.session_id && run.archived_at && onOpenCodexSession && <Button size="sm" variant="outline" onClick={() => onOpenCodexSession(detail.project, run.session_id!, true)}><ArrowUpRight className="size-3.5" />会話を開く</Button>}
    </span>
  </div>)

  const renderCronCard = (cron: ProjectAgentCron) => {
    const isSelected = selected === `${cron.project}/${cron.name}`
    return <Card key={`${cron.project}/${cron.name}`}>
      <CardContent className="space-y-3 pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <button type="button" aria-label={`プロジェクトを開く: ${cron.project}`} className="inline-flex cursor-pointer items-center gap-1 rounded-sm py-1 text-left text-sm text-primary underline decoration-primary/50 underline-offset-4 hover:bg-primary/5 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => openProject(cron.project)}><FolderOpen className="size-3.5 shrink-0" />{cron.project}</button>
            <button type="button" aria-label={`cron詳細を${isSelected ? '閉じる' : '開く'}: ${cron.name}`} aria-expanded={isSelected} className="mt-1 inline-flex cursor-pointer items-center gap-1 rounded-sm py-1 text-left font-semibold underline decoration-foreground/40 underline-offset-4 hover:bg-muted/70 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => selectCron(cron)}><ChevronRight className={`size-4 shrink-0 transition-transform ${isSelected ? 'rotate-90' : ''}`} />{cron.name}<span className="font-normal text-xs text-muted-foreground">詳細・履歴</span></button>
          </div>
          <Badge variant={data?.enabled ? 'outline' : 'secondary'}>{data?.enabled ? '有効' : '全体で無効'}</Badge>
        </div>
        <div className="text-sm"><code>{cron.cron}</code><span className="ml-2 text-xs text-muted-foreground">{cron.timezone}</span></div>
        <dl className="grid grid-cols-1 gap-2 border-t pt-3 text-sm">
          <div><dt className="text-xs text-muted-foreground">次回実行</dt><dd className="mt-0.5">{data?.enabled ? cronDate(cron.next_run_at, cron.timezone) : '全体で無効'}</dd></div>
          <div><dt className="text-xs text-muted-foreground">前回実行</dt><dd className="mt-0.5">{cron.last_run_at ? <>{cronDate(cron.last_run_at, cron.timezone)} · {cronRunStatusLabel(cron.last_status)}</> : '未実行'}</dd></div>
        </dl>
      </CardContent>
    </Card>
  }

  return <main className="page space-y-4 p-4 md:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="flex items-center gap-2 text-2xl font-semibold"><CalendarClock className="size-6" />Agent cron</h1><p className="mt-1 text-sm text-muted-foreground">全プロジェクトのスケジュール設定と直近の実行結果</p></div>
      <Button variant="outline" onClick={() => void refresh()} disabled={loading}><RefreshCw className={`mr-2 size-4 ${loading ? 'animate-spin' : ''}`} />更新</Button>
    </div>
    {error && <Card><CardContent className="flex items-center gap-2 pt-6 text-destructive"><AlertCircle className="size-4" />{error}</CardContent></Card>}
    {!data && loading && <Card aria-live="polite"><CardContent className="pt-6 text-sm text-muted-foreground">cron設定を読み込み中…</CardContent></Card>}
    {data && <>
      <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
        <div><div className="text-sm text-muted-foreground">全体設定</div><div className="mt-1 font-medium">cron機能 {data.enabled ? '有効' : '無効'}</div></div>
        <div className="text-sm text-muted-foreground">表示 {crons.length}件 · cron設定あり {projects.length}プロジェクト · 取得 {new Date(data.fetched_at).toLocaleString()}</div>
      </CardContent></Card>
      {Object.entries(data.project_errors).length > 0 && <Card><CardContent className="space-y-1 pt-6 text-sm"><p className="font-medium">一部プロジェクトを読み込めませんでした</p>{Object.entries(data.project_errors).map(([name, message]) => <p key={name} className="text-muted-foreground">{name}: {message}</p>)}</CardContent></Card>}
      <Card><CardContent className="space-y-3 pt-5">
        <div><h2 className="font-medium">Codex quota</h2><p className="text-xs text-muted-foreground">アカウント全体の現在値です。cronごとの消費割合ではありません。</p></div>
        {!codexUsageLoaded ? <p className="text-sm text-muted-foreground">quota情報を読み込み中…</p> : !codexUsage?.available ? <p className="text-sm text-muted-foreground">{codexUsage?.error ?? 'quota情報を取得できません。'}</p> : codexUsage.limits.length === 0 ? <p className="text-sm text-muted-foreground">表示できるquotaウィンドウはありません。</p> : codexUsage.limits.flatMap((limit, index) => ([
          limit.primary ? <div key={`${index}-primary`} className="flex items-center justify-between gap-3 text-sm"><span>{limit.name || limit.plan_type || 'Codex'} · {quotaWindowLabel(limit.primary.window_minutes)}</span><span className="tabular-nums font-medium">{limit.primary.used_percent.toFixed(0)}% 使用</span></div> : null,
          limit.secondary ? <div key={`${index}-secondary`} className="flex items-center justify-between gap-3 text-sm"><span>{limit.name || limit.plan_type || 'Codex'} · {quotaWindowLabel(limit.secondary.window_minutes)}</span><span className="tabular-nums font-medium">{limit.secondary.used_percent.toFixed(0)}% 使用</span></div> : null,
        ])).filter(Boolean)}
        {codexUsage?.collected_at && <p className="text-xs text-muted-foreground">取得: {new Date(codexUsage.collected_at).toLocaleString('ja-JP')}</p>}
      </CardContent></Card>
      <div className="flex flex-wrap gap-2"><Input className="max-w-sm" placeholder="プロジェクト名・cron名で検索" value={query} onChange={(event) => setQuery(event.target.value)} /><select aria-label="プロジェクトで絞り込み" className="h-9 rounded-md border bg-background px-3 text-sm" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}><option value="">すべてのプロジェクト</option>{projects.map((project) => <option key={project}>{project}</option>)}</select></div>
      <Card><CardHeader><CardTitle className="text-base">スケジュール一覧</CardTitle><CardDescription>時刻は各cronに設定されたタイムゾーンで表示します。</CardDescription></CardHeader><CardContent>
        {crons.length === 0 ? <p className="py-6 text-sm text-muted-foreground">{data.crons.length === 0 ? 'cron設定はありません。' : '条件に一致するcronはありません。'}</p> : <>
          <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[760px] text-left text-sm"><thead><tr className="border-b text-muted-foreground"><th className="p-2">プロジェクト</th><th className="p-2">名前</th><th className="p-2">スケジュール</th><th className="p-2">次回実行</th><th className="p-2">前回実行</th></tr></thead><tbody>{crons.map((cron) => { const isSelected = selected === `${cron.project}/${cron.name}`; return <tr key={`${cron.project}/${cron.name}`} className="border-b hover:bg-muted/50"><td className="p-2"><button type="button" aria-label={`プロジェクトを開く: ${cron.project}`} className="inline-flex cursor-pointer items-center gap-1 rounded-sm py-1 text-primary underline decoration-primary/50 underline-offset-4 hover:bg-primary/5 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => openProject(cron.project)}><FolderOpen className="size-3.5 shrink-0" />{cron.project}</button></td><td className="p-2 font-medium"><button type="button" aria-label={`cron詳細を${isSelected ? '閉じる' : '開く'}: ${cron.name}`} aria-expanded={isSelected} className="inline-flex cursor-pointer items-center gap-1 rounded-sm py-1 text-left underline decoration-foreground/40 underline-offset-4 hover:bg-muted/70 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => selectCron(cron)}><ChevronRight className={`size-4 shrink-0 transition-transform ${isSelected ? 'rotate-90' : ''}`} />{cron.name}<span className="font-normal text-xs text-muted-foreground">詳細</span></button></td><td className="p-2"><code>{cron.cron}</code><div className="text-xs text-muted-foreground">{cron.timezone}</div></td><td className="p-2">{data.enabled ? cronDate(cron.next_run_at, cron.timezone) : <Badge variant="secondary">全体で無効</Badge>}</td><td className="p-2">{cron.last_run_at ? <>{cronDate(cron.last_run_at, cron.timezone)}<div className="text-xs text-muted-foreground">{cronRunStatusLabel(cron.last_status)}</div></> : '未実行'}</td></tr> })}</tbody></table></div>
          <div className="space-y-3 md:hidden">{crons.map(renderCronCard)}</div>
        </>}
        {selected && <section className="mt-4 rounded-md border p-4"><h2 className="font-medium">cron詳細と実行履歴</h2>{detailError && <p className="mt-2 text-sm text-destructive">{detailError}</p>}{!detail && !detailError && <p className="mt-2 text-sm text-muted-foreground">読み込み中…</p>}{detail && <><p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">{detail.prompt}</p><div className="mt-4 space-y-2">{detail.runs.length === 0 ? <p className="text-sm text-muted-foreground">実行履歴はありません。</p> : renderRunActions(selectedCron?.name ?? '', selectedCron?.timezone ?? 'UTC')}</div></>}</section>}
      </CardContent></Card>
    </>}
    {historyTarget && <CronSessionHistoryDialog project={historyTarget.project} cronName={historyTarget.name} threadId={historyTarget.threadId} startedAt={historyTarget.startedAt} timezone={historyTarget.timezone} onClose={() => setHistoryTarget(null)} />}
  </main>
}
