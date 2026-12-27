export function codexSessionIdFromTaskMetadata(content: string): string | null {
  let value: unknown
  try {
    value = JSON.parse(content) as unknown
  } catch {
    return null
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const metadata = value as Record<string, unknown>
  if (metadata.agent_kind !== 'codex' || typeof metadata.session_id !== 'string') return null

  const sessionId = metadata.session_id.trim()
  if (!sessionId || /[\u0000-\u001f\u007f]/u.test(sessionId)) return null
  return sessionId
}
