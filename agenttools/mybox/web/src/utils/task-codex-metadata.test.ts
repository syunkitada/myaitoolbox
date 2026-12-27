import { describe, expect, it } from 'vitest'
import { codexSessionIdFromTaskMetadata } from './task-codex-metadata'

describe('codexSessionIdFromTaskMetadata', () => {
  it('returns the Codex session id from task metadata', () => {
    expect(codexSessionIdFromTaskMetadata(JSON.stringify({
      agent_kind: 'codex',
      session_id: ' thread-123 ',
      last_seen_at: '2026-12-27T09:00:00+09:00',
    }))).toBe('thread-123')
  })

  it.each([
    '{',
    '[]',
    JSON.stringify({ agent_kind: 'opencode', session_id: 'thread-123' }),
    JSON.stringify({ agent_kind: 'codex', session_id: '' }),
    JSON.stringify({ agent_kind: 'codex', session_id: 'thread\n123' }),
    JSON.stringify({ session_id: 'thread-123' }),
  ])('rejects invalid or non-Codex metadata: %s', (content) => {
    expect(codexSessionIdFromTaskMetadata(content)).toBeNull()
  })
})
