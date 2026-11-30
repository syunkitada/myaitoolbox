export const CODEX_SESSIONS_DELETED_EVENT = 'mybox:codex-sessions-deleted'

export interface CodexSessionsDeletedDetail {
  project: string
  threadIds: string[]
}

export function dispatchCodexSessionsDeleted(project: string, threadIds: string[]): void {
  if (threadIds.length === 0) return
  window.dispatchEvent(new CustomEvent<CodexSessionsDeletedDetail>(CODEX_SESSIONS_DELETED_EVENT, {
    detail: { project, threadIds },
  }))
}
