import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, type ProjectStats, type ProjectStatsMetric } from '../api/client'
import { RichMarkdown } from '../components/RichMarkdown'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card'
import { cn } from '@/lib/utils'

const PROJECT_STATS_REFRESH_INTERVAL_MS = 30000

function ProjectMetric({ metric }: { metric: ProjectStatsMetric }) {
  const colorClass = metric.color === 'green'
    ? 'text-emerald-600 dark:text-emerald-400'
    : metric.color === 'orange'
      ? 'text-orange-600 dark:text-orange-400'
      : metric.color === 'red'
        ? 'text-red-600 dark:text-red-400'
        : ''
  const value = metric.type === 'number' ? `${metric.value}${metric.unit ?? ''}` : metric.value

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="py-3">
        <CardTitle className="text-sm font-medium">{metric.label || metric.id}</CardTitle>
      </CardHeader>
      <CardContent className="py-3">
        <div className={cn('break-words text-lg font-semibold', colorClass)}>{value}</div>
      </CardContent>
    </Card>
  )
}

export function ProjectStatsTab({ project }: { project: string }) {
  const requestSeq = useRef(0)
  const [statsState, setStatsState] = useState<{
    project: string
    data?: ProjectStats
    error?: string
  } | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    try {
      const data = await api.getProjectStats(project)
      if (seq !== requestSeq.current) return
      setStatsState({ project, data })
    } catch (cause) {
      if (seq !== requestSeq.current) return
      setStatsState({ project, error: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [project])

  useEffect(() => {
    void refresh()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, PROJECT_STATS_REFRESH_INTERVAL_MS)
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      requestSeq.current += 1
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  const stats = statsState?.project === project ? statsState.data : null
  const error = statsState?.project === project ? statsState.error : null

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Project stats for {project}</p>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw className={cn('size-4', loading && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {error ? (
        <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm text-muted-foreground" role="status">
          {error.toLowerCase().includes('not configured')
            ? 'Project stats are not configured.'
            : `Project stats unavailable: ${error}`}
        </div>
      ) : loading && !stats ? (
        <div className="h-24 animate-pulse rounded-xl bg-muted" />
      ) : stats ? (
        <>
          <p className="text-xs text-muted-foreground">Updated {new Date(stats.updated_at).toLocaleString()}</p>
          {stats.metrics.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {stats.metrics.map((metric) => <ProjectMetric key={metric.id} metric={metric} />)}
            </div>
          ) : (
            <div className="text-sm text-muted-foreground">No project metrics are available.</div>
          )}
          {stats.markdown && (
            <Card className="p-4">
              <RichMarkdown text={stats.markdown} relativeTo="_project/stats.md" />
            </Card>
          )}
        </>
      ) : null}
    </div>
  )
}
