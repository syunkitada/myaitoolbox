import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ArrowLeft, Bell, BellOff, Check, ChevronDown, CirclePause, CircleX, GitFork, Keyboard, Loader2, MessageCircleQuestion, MessageSquarePlus, Pencil, RefreshCw, Send, Square, Trash2, X } from 'lucide-react'
import { api, type CodexSkill, type CodexThread, type Project } from '../api/client'
import { codexThreadWsUrl, encodePath, getBasePath, projectUrlFor } from '../utils/routes'
import { Button } from './ui/button'
import { Markdown } from './Markdown'
import { DiffView } from './DiffView'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet'
import { cn } from '@/lib/utils'
import { dispatchCodexSessionsDeleted } from '../lib/codex-session-events'
import { useDialogs } from './AppDialogs'

type JsonObject = Record<string, unknown>
const CODEX_IMAGE_MESSAGE_LIMIT_BYTES = 10 * 1024 * 1024
type CodexTurnPlanStep = { step: string; status?: string }
type CodexTurn = JsonObject & { id: string; status?: string; error?: unknown; items?: CodexItem[]; plan?: CodexTurnPlanStep[]; planExplanation?: string }
type CodexItem = JsonObject & { id?: string; type?: string; text?: string }
type CodexModel = { model: string; displayName: string; description?: string }
type ApprovalRequest = { request_id: string; method: string; params: JsonObject }
type AsyncQuestionReply = { answer: string; question: string; questionItemId: string }
type PendingInitialPrompt = {
  threadId: string
  type: 'plan_handoff'
  text: string
  cwd?: string
  attempted: boolean
  inFlight: boolean
  exceedsMessageLimit?: boolean
}
type CodexApprovalsReviewer = 'user' | 'auto_review' | 'guardian_subagent'
type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh'

function codexReasoningEffort(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function codexWorkingDirectoryName(path: string | undefined): string {
  if (!path) return ''
  const normalized = path.replace(/[\\/]+$/u, '')
  return normalized.split(/[\\/]/u).at(-1) ?? ''
}

function codexWorkingDirectorySuggestionTarget(projectRoot: string, inputPath: string): { parentPath: string; prefix: string; hasTrailingSlash: boolean } | null {
  const root = projectRoot.replace(/\\/gu, '/').replace(/\/+$/u, '') || '/'
  const input = inputPath.replace(/\\/gu, '/')
  if (input !== root && !input.startsWith(root === '/' ? '/' : `${root}/`)) return null
  const relative = input === root ? '' : input.slice(root === '/' ? 1 : root.length + 1)
  const hasTrailingSlash = relative.endsWith('/')
  const segments = relative.split('/').filter(Boolean)
  const prefix = hasTrailingSlash ? '' : segments.pop() ?? ''
  return { parentPath: segments.join('/'), prefix, hasTrailingSlash }
}

function absoluteProjectPath(projectRoot: string, relativePath: string): string {
  const separator = projectRoot.includes('\\') ? '\\' : '/'
  const trimmedRoot = projectRoot.replace(/[\\/]+$/u, '')
  const path = relativePath.replace(/^[/\\]+/u, '').replace(/[/\\]+/gu, separator)
  return trimmedRoot ? `${trimmedRoot}${separator}${path}` : `${separator}${path}`
}

function isCodexReasoningEffort(value: string): value is CodexReasoningEffort {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh'
}

function codexApprovalsReviewer(value: unknown): CodexApprovalsReviewer {
  return value === 'auto_review' || value === 'guardian_subagent' ? value : 'user'
}

const CODEX_COMMANDS = [
  { id: 'compact', label: '/compact', shortLabel: '/compact', kind: 'compact' as const },
  { id: 'continue', label: '進めて', shortLabel: '進めて', kind: 'prompt' as const, prompt: '進めて' },
  { id: 'next-step', label: '次は何をするとよいですか？', shortLabel: '次を聞く', kind: 'prompt' as const, prompt: '次は何をするとよいですか？' },
  { id: 'plan', label: '計画を立てて', shortLabel: '計画', kind: 'prompt' as const, prompt: 'まず作業計画を立ててください。実装を始める前に、手順と確認方法を示してください。' },
  { id: 'status', label: '状況を教えて', shortLabel: '状況', kind: 'prompt' as const, prompt: '現在の作業状況と次に行うことを簡潔に教えてください。' },
  { id: 'self-review', label: 'セルフレビューして', shortLabel: 'レビュー', kind: 'prompt' as const, prompt: 'セルフレビューして' },
  { id: 'retrospective', label: '振り返りをして', shortLabel: '振り返り', kind: 'prompt' as const, prompt: '振り返りをして' },
  { id: 'commit', label: 'Commitして', shortLabel: 'Commit', kind: 'prompt' as const, prompt: 'Commitして' },
]

const CODEX_RECENT_COMMAND_LIMIT = 5
const CODEX_NOTIFICATIONS_STORAGE_KEY = 'mybox.codex.notifications.enabled.v1'
const CODEX_DELEGATED_SESSION_STORAGE_PREFIX = 'mybox.codex.delegated-session.v1:'
const CODEX_RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000]
const CODEX_MAX_WS_CLIENT_MESSAGE_BYTES = 10 * 1024 * 1024
const CODEX_PLAN_HANDOFF_TOO_LARGE_ERROR = '計画がWebSocketの送信上限（10 MiB）を超えています。新しい会話へ引き継げないため、元の会話で実装してください。'

function planHandoffPayload(message: Pick<PendingInitialPrompt, 'type' | 'text' | 'cwd'>): string | null {
  const payload = JSON.stringify(message)
  if (new TextEncoder().encode(payload).byteLength > CODEX_MAX_WS_CLIENT_MESSAGE_BYTES) return null
  return payload
}

function sendPlanHandoff(socket: WebSocket, message: Pick<PendingInitialPrompt, 'type' | 'text' | 'cwd'>): boolean {
  const payload = planHandoffPayload(message)
  if (payload === null) return false
  socket.send(payload)
  return true
}

function codexRecentCommandsStorageKey(project: string): string {
  return `mybox.codex.recent-commands.v1:${encodeURIComponent(project)}`
}

function dismissedPlanPromptStorageKey(project: string, threadId: string): string {
  return `mybox.codex.dismissed-plan-prompt.v1:${encodeURIComponent(project)}:${encodeURIComponent(threadId)}`
}

function codexWorkingDirectoryStorageKey(project: string, threadId: string): string {
  return `mybox.codex.working-directory.v1:${encodeURIComponent(project)}:${encodeURIComponent(threadId)}`
}

function readCodexWorkingDirectoryOverride(project: string, threadId: string): string | null {
  try {
    const value = window.localStorage.getItem(codexWorkingDirectoryStorageKey(project, threadId))?.trim()
    return value || null
  } catch {
    return null
  }
}

export function getCodexThreadWorkingDirectory(project: string, thread: Pick<CodexThread, 'thread_id' | 'cwd'>): string {
  return readCodexWorkingDirectoryOverride(project, thread.thread_id) ?? thread.cwd ?? ''
}

function writeCodexWorkingDirectoryOverride(project: string, threadId: string, cwd: string): void {
  try {
    window.localStorage.setItem(codexWorkingDirectoryStorageKey(project, threadId), cwd)
  } catch {
    // Keep the override in component state when browser storage is unavailable.
  }
}

function readDismissedPlanPromptTurnId(project: string, threadId: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(dismissedPlanPromptStorageKey(project, threadId))
  } catch {
    return null
  }
}

function dismissPlanPrompt(project: string, threadId: string, turnId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(dismissedPlanPromptStorageKey(project, threadId), turnId)
  } catch {
    // Keep dismissal for the current render even when browser storage is unavailable.
  }
}

function readCodexRecentCommandIds(project: string): string[] {
  if (typeof window === 'undefined') return []
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(codexRecentCommandsStorageKey(project)) ?? '[]')
    if (!Array.isArray(stored)) return []
    const validIds = new Set<string>(CODEX_COMMANDS.map((command) => command.id))
    return [...new Set(stored.filter((id): id is string => typeof id === 'string' && validIds.has(id)))].slice(0, CODEX_RECENT_COMMAND_LIMIT)
  } catch {
    return []
  }
}

function readCodexNotificationsEnabled(): boolean {
  try {
    return window.localStorage.getItem(CODEX_NOTIFICATIONS_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function writeCodexNotificationsEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(CODEX_NOTIFICATIONS_STORAGE_KEY, String(enabled))
  } catch {
    // Keep the setting for the current render when browser storage is unavailable.
  }
}

function codexDelegatedSessionStorageKey(project: string, threadId: string): string {
  return `${CODEX_DELEGATED_SESSION_STORAGE_PREFIX}${encodeURIComponent(project)}:${encodeURIComponent(threadId)}`
}

function clearCodexThreadStorage(project: string, threadId: string): void {
  try {
    window.localStorage.removeItem(codexDelegatedSessionStorageKey(project, threadId))
    window.localStorage.removeItem(dismissedPlanPromptStorageKey(project, threadId))
    window.localStorage.removeItem(codexWorkingDirectoryStorageKey(project, threadId))
  } catch {
    // Deleted sessions remain usable even when browser storage cannot be cleared.
  }
}

function isCodexSessionDelegated(project: string, threadId: string): boolean {
  try {
    return window.localStorage.getItem(codexDelegatedSessionStorageKey(project, threadId)) === 'true'
  } catch {
    return false
  }
}

function setCodexSessionDelegated(project: string, threadId: string, delegated: boolean): void {
  try {
    const key = codexDelegatedSessionStorageKey(project, threadId)
    if (delegated) window.localStorage.setItem(key, 'true')
    else window.localStorage.removeItem(key)
  } catch {
    // The current UI still reflects the handoff when browser storage is unavailable.
  }
}

function codexTurnNotificationStatus(status: string): 'completed' | 'interrupted' | null {
  switch (status.trim().toLowerCase().replace(/[\s_-]/g, '')) {
    case 'completed':
    case 'complete':
    case 'done':
      return 'completed'
    case 'interrupted':
    case 'cancelled':
    case 'canceled':
      return 'interrupted'
    default:
      return null
  }
}

function record(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asyncQuestionItemID(item: CodexItem, index: number): string {
  const itemID = string(item.id)
  return itemID ? JSON.stringify(['request_user_input_async', itemID, index]) : ''
}

function utf8Prefix(value: string, maxBytes: number): string {
  const encoder = new TextEncoder()
  let result = ''
  let bytes = 0
  for (const character of value) {
    const characterBytes = encoder.encode(character).byteLength
    if (bytes + characterBytes > maxBytes) break
    result += character
    bytes += characterBytes
  }
  return result
}

function questionMetadataJSON(value: string): string {
  return JSON.stringify(value).replaceAll('$', '\\u0024').replaceAll('@', '\\u0040')
}

function asyncQuestionReplyText(replies: AsyncQuestionReply[]): string {
  const entries = replies.map((reply) => {
    const questionItemId = reply.questionItemId.length <= 512 ? reply.questionItemId : ''
    const question = utf8Prefix(reply.question.replace(/[\r\n]/g, ' '), 512)
    return `{"answer":${JSON.stringify(reply.answer)},"question":${questionMetadataJSON(question)},"questionItemId":${questionMetadataJSON(questionItemId)}}`
  })
  return `<send_user_message_question_reply>\n[${entries.join(',')}]\n</send_user_message_question_reply>`
}

function parseAsyncQuestionReplies(text: string): AsyncQuestionReply[] {
  let trimmed = text.trim()
  if (trimmed.startsWith('# Context from my IDE setup:\n')) {
    const requestPrefix = '\n## My request for Codex:\n'
    const separator = trimmed.lastIndexOf(requestPrefix)
    if (separator >= 0) {
      const requestText = trimmed.slice(separator + requestPrefix.length).trim()
      if (requestText) trimmed = requestText
    }
  }
  const start = '<send_user_message_question_reply>'
  const end = '</send_user_message_question_reply>'
  if (!trimmed.startsWith(start) || !trimmed.endsWith(end)) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed.slice(start.length, -end.length).trim())
  } catch {
    return []
  }
  const values = Array.isArray(parsed) ? parsed : [parsed]
  return values.map(record).map((value) => ({
    answer: string(value.answer),
    question: string(value.question),
    questionItemId: string(value.questionItemId),
  })).filter((reply) => reply.questionItemId.length > 0)
}

function answeredAsyncQuestions(turns: CodexTurn[]): Map<string, string> {
  const answers = new Map<string, string>()
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (item.type !== 'userMessage') continue
      const text = string(item.text) || itemText(item)
      for (const reply of parseAsyncQuestionReplies(text)) answers.set(reply.questionItemId, reply.answer)
    }
  }
  return answers
}

function unansweredAsyncQuestionIDs(turns: CodexTurn[], answered: Map<string, string>): string[] {
  const unanswered = new Set<string>()
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (item.type !== 'agentMessage' || item.delivery !== 'async' || !Array.isArray(item.questions)) continue
      item.questions.forEach((_question, index) => {
        const id = asyncQuestionItemID(item, index)
        if (id && !answered.has(id)) unanswered.add(id)
      })
    }
  }
  return [...unanswered]
}

function hasUnansweredAsyncQuestion(turns: CodexTurn[], answered: Map<string, string>): boolean {
  return unansweredAsyncQuestionIDs(turns, answered).length > 0
}

function activeStatus(value: unknown): boolean {
  return value === 'inProgress' || value === 'in_progress' || value === 'running'
}

function turnFailureMessage(turn: CodexTurn): string {
  const error = record(turn.error)
  return string(error.message) || string(error.detail) || string(turn.error)
}

function turnIsActive(turns: CodexTurn[]): boolean {
  return turns.some((turn) => activeStatus(turn.status))
}

function itemText(item: CodexItem): string {
  const content = item.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    const value = record(part)
    if (typeof value.text === 'string') return value.text
    if (value.type === 'image') return '[Image attached]'
    return ''
  }).filter(Boolean).join('\n')
}

function turnHasPlan(turn: CodexTurn): boolean {
  return (turn.items ?? []).some((item) => item.type === 'plan' && Boolean(string(item.text) || itemText(item)))
}

const PLAN_IMPLEMENTATION_CLEAR_CONTEXT_PREFIX = 'A previous agent produced the plan below to accomplish the user\'s task. Implement the plan in a fresh context. Treat the plan as the source of user intent, re-read files as needed, and carry the work through implementation and verification.'

function turnPlanText(turn: CodexTurn): string {
  const plans = (turn.items ?? [])
    .filter((item) => item.type === 'plan')
    .map((item) => string(item.text) || itemText(item))
    .filter(Boolean)
  return plans[plans.length - 1] ?? ''
}

function turnHasVisibleResult(turn: CodexTurn): boolean {
  return (turn.items ?? []).some((item) => {
    const type = string(item.type)
    if (type === 'userMessage' || type === 'reasoning' || type === 'reasoningSummary') return false
    if (type === 'agentMessage' || type === 'plan') return Boolean(string(item.text) || itemText(item))
    return true
  })
}

function turnsContainUserPrompt(turns: CodexTurn[], prompt: string): boolean {
  const expected = prompt.trim()
  return turns.some((turn) => (turn.items ?? []).some((item) => {
    if (item.type !== 'userMessage') return false
    return (string(item.text) || itemText(item)).trim() === expected
  }))
}

function itemSummary(item: CodexItem): string {
  const type = string(item.type)
  if (type === 'commandExecution') return string(item.command) || 'Command execution'
  if (type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : []
    return changes.map((change) => string(record(change).path)).filter(Boolean).join(', ') || 'File changes'
  }
  if (type === 'webSearch') return string(item.query) || 'Web search'
  if (type === 'mcpToolCall') return [string(item.server), string(item.tool)].filter(Boolean).join(' · ') || 'MCP tool'
  return string(item.title) || type.replace(/([A-Z])/g, ' $1').trim() || 'Activity'
}

function decodePathSegments(path: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return null
  }
  return normalizePathSegments(decoded)
}

function normalizePathSegments(path: string): string | null {
  const segments: string[] = []
  for (const segment of path.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return null
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join('/')
}

function normalizeAbsolutePath(path: string): string | null {
  if (!path.startsWith('/')) return null
  const relative = normalizePathSegments(path)
  if (relative === null) return null
  return relative ? `/${relative}` : '/'
}

function codexFileLinkLine(href: string): number | undefined {
  const fragment = href.match(/#(?:L|line=)(\d+)(?::\d+)?$/i)
  const query = href.match(/[?&]line=(\d+)(?:&|$)/i)
  const suffix = href.split(/[?#]/, 1)[0].match(/(?::|%3A)(\d+)(?:(?::|%3A)\d+)?$/i)
  const line = Number(fragment?.[1] ?? query?.[1] ?? suffix?.[1])
  return Number.isSafeInteger(line) && line > 0 ? line : undefined
}

function stripCodexFileLineSuffix(path: string): string {
  return path.replace(/(?::|%3A)\d+(?:(?::|%3A)\d+)?$/i, '')
}

type CodexFileLinkTarget = { project: string; path: string }

function stripCodexBasePath(pathname: string): string {
  const base = getBasePath()
  return base && (pathname === base || pathname.startsWith(`${base}/`)) ? pathname.slice(base.length) || '/' : pathname
}

function codexFileLinkAbsolutePath(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null
  let rawPath = stripCodexFileLineSuffix(trimmed.split(/[?#]/, 1)[0])
  let absolute = false
  if (/^(?:file|vscode|vscode-insiders|https?):/i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return null
    }
    const isFileURL = url.protocol === 'file:' && (url.hostname === '' || url.hostname === 'localhost')
    const isEditorURL = (url.protocol === 'vscode:' || url.protocol === 'vscode-insiders:') && url.hostname === 'file'
    const isLocalAppURL = (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === window.location.origin
    if (!isFileURL && !isEditorURL && !isLocalAppURL) return null
    rawPath = stripCodexFileLineSuffix(url.pathname)
    absolute = !isLocalAppURL
    if (isLocalAppURL) {
      rawPath = stripCodexBasePath(rawPath)
      if (rawPath.startsWith('/projects/')) return null
      absolute = true
    }
  } else if (/^https?:/i.test(trimmed) || /^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    return null
  } else if (trimmed.startsWith('/')) {
    let url: URL
    try {
      url = new URL(trimmed, window.location.origin)
    } catch {
      return null
    }
    rawPath = stripCodexFileLineSuffix(stripCodexBasePath(url.pathname))
    if (rawPath.startsWith('/projects/')) return null
    absolute = true
  }
  if (!absolute) return null
  const decoded = decodePathSegments(rawPath)
  return decoded === null ? null : normalizeAbsolutePath(`/${decoded}`)
}

function codexProjectFileTargetForAbsolutePath(path: string, projects: Project[]): CodexFileLinkTarget | null {
  const target = normalizeAbsolutePath(path)
  if (!target) return null
  const matches = projects.flatMap((candidate) => {
    const root = normalizeAbsolutePath(candidate.path)
    if (!root || target === root || !target.startsWith(`${root}/`)) return []
    return [{ project: candidate.name, path: target.slice(root.length + 1), root }]
  }).sort((a, b) => b.root.length - a.root.length)
  const match = matches[0]
  return match ? { project: match.project, path: match.path } : null
}

function codexProjectFileRouteTarget(pathname: string, projects: Project[]): CodexFileLinkTarget | null {
  const match = pathname.match(/^\/projects\/([^/]+)\/dashboard\/files\/(.+)$/)
  if (!match) return null
  let projectName: string
  try {
    projectName = decodeURIComponent(match[1])
  } catch {
    return null
  }
  const targetProject = projects.find((candidate) => candidate.name === projectName)
  const path = decodePathSegments(match[2])
  return targetProject && path ? { project: targetProject.name, path } : null
}

function codexFileLinkTarget(href: string, project: string, projects: Project[]): CodexFileLinkTarget | null {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null

  let rawPath = stripCodexFileLineSuffix(trimmed.split(/[?#]/, 1)[0])
  let absolute = false
  if (/^(?:file|vscode|vscode-insiders|https?):/i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return null
    }
    const isFileURL = url.protocol === 'file:' && (url.hostname === '' || url.hostname === 'localhost')
    const isEditorURL = (url.protocol === 'vscode:' || url.protocol === 'vscode-insiders:') && url.hostname === 'file'
    const isLocalAppURL = (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === window.location.origin
    if (!isFileURL && !isEditorURL && !isLocalAppURL) return null
    rawPath = stripCodexFileLineSuffix(url.pathname)
    absolute = !isLocalAppURL
    if (isLocalAppURL) {
      const pathname = stripCodexBasePath(rawPath)
      const routeTarget = codexProjectFileRouteTarget(pathname, projects)
      if (routeTarget) return routeTarget
      rawPath = stripCodexFileLineSuffix(pathname)
      absolute = true
    }
  } else if (/^https?:/i.test(trimmed) || /^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    return null
  } else if (trimmed.startsWith('/')) {
    let url: URL
    try {
      url = new URL(trimmed, window.location.origin)
    } catch {
      return null
    }
    const pathname = stripCodexBasePath(url.pathname)
    const routeTarget = codexProjectFileRouteTarget(stripCodexFileLineSuffix(pathname), projects)
    if (routeTarget) return routeTarget
    rawPath = stripCodexFileLineSuffix(pathname)
    absolute = true
  }

  if (!absolute) {
    const path = decodePathSegments(rawPath)
    return path ? { project, path } : null
  }
  const decodedTarget = decodePathSegments(rawPath)
  const target = decodedTarget === null ? null : normalizeAbsolutePath(`/${decodedTarget}`)
  return target ? codexProjectFileTargetForAbsolutePath(target, projects) : null
}

function updateTurn(turns: CodexTurn[], incoming: JsonObject): CodexTurn[] {
  const id = string(incoming.id)
  if (!id) return turns
  const index = turns.findIndex((turn) => turn.id === id)
  if (index < 0) return [...turns, incoming as CodexTurn].sort((a, b) => Number(a.startedAt ?? 0) - Number(b.startedAt ?? 0))
  return turns.map((turn, turnIndex) => {
    if (turnIndex !== index) return turn
    const merged = { ...turn, ...incoming } as CodexTurn
    // App-server turn snapshots such as turn/completed may deliberately omit
    // streamed items. Keep the client-side item events in that case.
    if (Array.isArray(incoming.items) && incoming.items.length === 0 && (turn.items?.length ?? 0) > 0) {
      merged.items = turn.items
    }
    return merged
  })
}

function updateItem(turns: CodexTurn[], turnId: string, incoming: CodexItem): CodexTurn[] {
  if (!turnId) return turns
  const current = turns.find((turn) => turn.id === turnId) ?? { id: turnId, status: 'inProgress', items: [] }
  const items = current.items ?? []
  const itemId = string(incoming.id)
  const index = itemId ? items.findIndex((item) => item.id === itemId) : -1
  const nextItems = index < 0
    ? [...items, incoming]
    : items.map((item, itemIndex) => itemIndex === index ? { ...item, ...incoming } : item)
  return updateTurn(turns, { ...current, items: nextItems })
}

function applyNotification(turns: CodexTurn[], method: string, params: JsonObject): CodexTurn[] {
  const turnId = string(params.turnId)
  if (method === 'turn/started' || method === 'turn/completed') {
    const turn = record(params.turn)
    if (Object.keys(turn).length > 0) return updateTurn(turns, turn)
    if (!turnId) return turns
    const current = turns.find((candidate) => candidate.id === turnId) ?? { id: turnId, items: [] }
    return updateTurn(turns, { ...current, status: method === 'turn/started' ? 'inProgress' : string(params.status) || 'completed' })
  }
  if (method === 'turn/plan/updated') {
    if (!turnId) return turns
    const current = turns.find((candidate) => candidate.id === turnId) ?? { id: turnId, status: 'inProgress', items: [] }
    const plan = Array.isArray(params.plan)
      ? params.plan.map((step) => {
        const value = record(step)
        return { step: string(value.step), status: string(value.status) }
      })
      : []
    return updateTurn(turns, { ...current, plan, planExplanation: string(params.explanation) })
  }
  const item = record(params.item) as CodexItem
  if (method === 'item/started' || method === 'item/completed') {
    return updateItem(turns, turnId, item)
  }
  if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') {
    const itemId = string(params.itemId)
    const delta = string(params.delta)
    if (!delta || !turnId) return turns
    const currentTurn = turns.find((candidate) => candidate.id === turnId) ?? { id: turnId, status: 'inProgress', items: [] }
    const currentItem = (currentTurn.items ?? []).find((candidate) => candidate.id === itemId) ?? { id: itemId, type: method === 'item/plan/delta' ? 'plan' : 'agentMessage', text: '' }
    return updateItem(turns, turnId, { ...currentItem, text: `${string(currentItem.text)}${delta}` })
  }
  if (method === 'item/commandExecution/outputDelta') {
    const itemId = string(params.itemId)
    const delta = string(params.delta)
    if (!delta || !turnId) return turns
    const currentTurn = turns.find((candidate) => candidate.id === turnId) ?? { id: turnId, status: 'inProgress', items: [] }
    const currentItem = (currentTurn.items ?? []).find((candidate) => candidate.id === itemId) ?? { id: itemId, type: 'commandExecution', aggregatedOutput: '' }
    return updateItem(turns, turnId, { ...currentItem, aggregatedOutput: `${string(currentItem.aggregatedOutput)}${delta}` })
  }
  return turns
}

function mergeTurnSnapshot(current: CodexTurn, snapshot: CodexTurn): CodexTurn {
  const snapshotItems = snapshot.items ?? []
  const currentItems = current.items ?? []
  const currentItemsById = new Map(currentItems.filter((item) => item.id).map((item) => [item.id, item]))
  const snapshotItemIds = new Set(snapshotItems.map((item) => item.id).filter(Boolean))
  const terminalStatuses = new Set(['completed', 'failed', 'interrupted', 'cancelled', 'canceled'])
  const currentStatus = string(current.status)
  const snapshotStatus = string(snapshot.status)
  const currentIsTerminal = terminalStatuses.has(currentStatus.toLowerCase())
  const snapshotIsTerminal = terminalStatuses.has(snapshotStatus.toLowerCase())
  const items = snapshotItems.map((item) => {
    const previous = item.id ? currentItemsById.get(item.id) : undefined
    if (!previous) return item
    const merged = { ...previous, ...item }
    if (!snapshotIsTerminal) {
      if (string(previous.text).length > string(item.text).length) merged.text = previous.text
      if (string(previous.aggregatedOutput).length > string(item.aggregatedOutput).length) merged.aggregatedOutput = previous.aggregatedOutput
    }
    return merged
  })
  items.push(...currentItems.filter((item) => !item.id || !snapshotItemIds.has(item.id)))

  return {
    ...current,
    ...snapshot,
    status: currentIsTerminal && !snapshotIsTerminal ? current.status : snapshot.status,
    items,
  }
}

function mergeHistorySnapshot(current: CodexTurn[], snapshot: CodexTurn[]): CodexTurn[] {
  const turnsById = new Map(current.map((turn) => [turn.id, turn]))
  for (const turn of snapshot) {
    const previous = turnsById.get(turn.id)
    turnsById.set(turn.id, previous ? mergeTurnSnapshot(previous, turn) : turn)
  }
  return [...turnsById.values()].sort((left, right) => Number(left.startedAt ?? 0) - Number(right.startedAt ?? 0))
}

function ApprovalCard({
  request,
  busy,
  onRespond,
}: {
  request: ApprovalRequest
  busy: boolean
  onRespond: (request: ApprovalRequest, decision: string) => void
}) {
  const commandApproval = request.method === 'item/commandExecution/requestApproval'
  const fileApproval = request.method === 'item/fileChange/requestApproval'
  const permissionsApproval = request.method === 'item/permissions/requestApproval'
  const command = string(request.params.command)
  const cwd = string(request.params.cwd)
  const reason = string(request.params.reason)
  const grantRoot = string(request.params.grantRoot)
  const decisions = stringList(request.params.availableDecisions)
  const allowDecision = decisions.length === 0 || decisions.includes('accept')
  const declineDecision = decisions.length === 0 || decisions.includes('decline')
  const cancelDecision = decisions.includes('cancel')

  return (
    <section className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100" aria-label="Codex approval request">
      <div className="text-xs font-semibold">{commandApproval ? 'コマンドの実行許可' : fileApproval ? 'ファイル変更の許可' : permissionsApproval ? '追加権限の許可' : 'Codexからの確認'}</div>
      {reason && <p className="mt-1 whitespace-pre-wrap text-xs">{reason}</p>}
      {command && <pre className="mt-2 max-h-36 overflow-auto rounded bg-black/5 p-2 font-mono text-xs dark:bg-black/20">{command}</pre>}
      {cwd && <p className="mt-1 truncate font-mono text-[11px]" title={cwd}>cwd: {cwd}</p>}
      {grantRoot && <p className="mt-1 truncate font-mono text-[11px]" title={grantRoot}>対象: {grantRoot}</p>}
      {permissionsApproval && (
        <details open className="mt-2 rounded border border-amber-300/70 p-2 text-[11px] dark:border-amber-700/70">
          <summary className="cursor-pointer font-medium">要求された権限を確認</summary>
          <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono">{JSON.stringify(request.params.permissions ?? {}, null, 2)}</pre>
          <p className="mt-1 text-muted-foreground">許可はこのターン内だけ有効です。</p>
        </details>
      )}
      {!commandApproval && !fileApproval && !permissionsApproval && <p className="mt-1 text-xs">この種類の確認にはまだ回答できません。</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {declineDecision && (
          <Button size="xs" variant="outline" className="cursor-pointer" disabled={busy} onClick={() => onRespond(request, 'decline')}>
            <X className="mr-1 size-3" />拒否
          </Button>
        )}
        {cancelDecision && (
          <Button size="xs" variant="outline" className="cursor-pointer" disabled={busy} onClick={() => onRespond(request, 'cancel')}>
            <Square className="mr-1 size-3" />拒否して停止
          </Button>
        )}
        {allowDecision && (commandApproval || fileApproval || permissionsApproval) && (
          <Button size="xs" className="cursor-pointer" disabled={busy} onClick={() => onRespond(request, 'accept')}>
            {busy ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Check className="mr-1 size-3" />}
            {permissionsApproval ? 'このターンで許可' : '今回許可'}
          </Button>
        )}
      </div>
    </section>
  )
}

type AnswerOption = { value: string; label: string; description?: string }

function AnswerOptions({
  name,
  question,
  options,
  value,
  disabled,
  onChange,
}: {
  name: string
  question: string
  options: AnswerOption[]
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <fieldset className="mt-1 flex min-w-0 flex-col gap-1.5" disabled={disabled}>
      <legend className="sr-only">{question}</legend>
      {options.map((option, index) => {
        const selected = value === option.value
        return (
          <label
            key={`${option.value}-${index}`}
            className={cn(
              'flex min-h-11 cursor-pointer items-start gap-2 rounded-md border bg-background px-3 py-2.5 text-xs text-foreground transition-colors',
              selected ? 'border-primary bg-primary/5' : 'hover:bg-accent/60',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={selected}
              onChange={() => onChange(option.value)}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{option.label}</span>
              {option.description && <span className="mt-0.5 block text-muted-foreground">{option.description}</span>}
            </span>
          </label>
        )
      })}
    </fieldset>
  )
}

function UserInputCard({
  request,
  busy,
  onSubmit,
}: {
  request: ApprovalRequest
  busy: boolean
  onSubmit: (request: ApprovalRequest, answers: JsonObject) => void
}) {
  const questions = Array.isArray(request.params.questions) ? request.params.questions.map(record) : []
  const [answers, setAnswers] = useState<Record<string, string>>({})
  return (
    <form
      className="rounded-lg border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault()
        const response: JsonObject = {}
        for (const question of questions) {
          const id = string(question.id)
          if (id) response[id] = { answers: [answers[id] ?? ''] }
        }
        onSubmit(request, response)
      }}
    >
      <div className="text-xs font-semibold">Codexからの質問</div>
      <div className="mt-2 flex flex-col gap-3">
        {questions.map((question, index) => {
          const id = string(question.id) || `question-${index}`
          const options = Array.isArray(question.options) ? question.options.map(record) : []
          return (
            <div key={id} className="flex flex-col gap-1 text-xs">
              <span className="font-medium">{string(question.question) || string(question.header)}</span>
              {options.length > 0 ? (
                <AnswerOptions
                  name={`${request.request_id}-${id}`}
                  question={string(question.question) || string(question.header)}
                  options={options.map((option) => ({ label: string(option.label), description: string(option.description), value: string(option.label) }))}
                  value={answers[id] ?? ''}
                  disabled={busy}
                  onChange={(value) => setAnswers((current) => ({ ...current, [id]: value }))}
                />
              ) : question.isSecret === true ? (
                <input
                  type="password"
                  className="min-h-11 rounded-md border bg-background px-3 text-xs"
                  value={answers[id] ?? ''}
                  onChange={(event) => setAnswers((current) => ({ ...current, [id]: event.target.value }))}
                  autoComplete="off"
                  aria-label={string(question.question) || string(question.header)}
                  disabled={busy}
                />
              ) : (
                <textarea
                  className="min-h-20 resize-y rounded-md border bg-background p-3 text-xs"
                  value={answers[id] ?? ''}
                  onChange={(event) => setAnswers((current) => ({ ...current, [id]: event.target.value }))}
                  aria-label={string(question.question) || string(question.header)}
                  disabled={busy}
                />
              )}
            </div>
          )
        })}
      </div>
      <div className="mt-3 flex justify-end">
        <Button size="xs" className="min-h-11 w-full cursor-pointer sm:w-auto" disabled={busy || questions.length === 0 || questions.some((question, index) => !(answers[string(question.id) || `question-${index}`] ?? '').trim())}>
          {busy ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Send className="mr-1 size-3" />}回答する
        </Button>
      </div>
    </form>
  )
}

function AsyncUserInputCard({
  item,
  answered,
  busy,
  onSubmit,
}: {
  item: CodexItem
  answered: Map<string, string>
  busy: boolean
  onSubmit: (replies: AsyncQuestionReply[], onResult: (accepted: boolean) => void) => boolean
}) {
  const questions = Array.isArray(item.questions) ? item.questions.map(record) : []
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [otherAnswers, setOtherAnswers] = useState<Record<string, string>>({})
  const [submitted, setSubmitted] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const replies = questions.flatMap((question, index) => {
    const questionItemId = asyncQuestionItemID(item, index)
    if (!questionItemId || answered.has(questionItemId) || Object.hasOwn(submitted, questionItemId)) return []
    const title = string(question.title)
    const options = stringList(question.options)
    const selected = answers[questionItemId] ?? ''
    const answer = options.length === 0 || selected === 'other'
      ? (otherAnswers[questionItemId] ?? '').trim()
      : selected === ''
        ? ''
        : options[Number(selected)] ?? ''
    return answer ? [{ answer, question: title, questionItemId }] : []
  })

  return (
    <form
      className="rounded-lg border border-blue-300 bg-blue-50 p-3 text-blue-950 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-100"
      data-testid="codex-async-question"
      onSubmit={(event) => {
        event.preventDefault()
        if (replies.length > 0 && !pending && onSubmit(replies, (accepted) => {
          setPending(false)
          if (accepted) {
            setSubmitted((current) => ({
              ...current,
              ...Object.fromEntries(replies.map((reply) => [reply.questionItemId, reply.answer])),
            }))
          }
        })) {
          setPending(true)
        }
      }}
    >
      <div className="text-xs font-semibold">Codexからの質問</div>
      <p className="mt-1 text-[11px] text-muted-foreground">選択肢から選ぶか自由入力し、回答できる質問を送信できます。</p>
      <div className="mt-3 flex flex-col gap-3">
        {questions.map((question, index) => {
          const questionItemId = asyncQuestionItemID(item, index)
          const title = string(question.title)
          const options = stringList(question.options)
          const answeredText = (questionItemId ? answered.get(questionItemId) : undefined) ?? submitted[questionItemId]
          const selected = answers[questionItemId] ?? ''
          return (
            <div key={questionItemId || `question-${index}`} data-async-question-id={questionItemId} className="flex flex-col gap-1 text-xs">
              <span className="font-medium">{title}</span>
              {answeredText !== undefined ? (
                <span className="rounded-md bg-background/70 px-2 py-1.5">回答済み: {answeredText}</span>
              ) : options.length > 0 ? (
                <>
                  <AnswerOptions
                    name={questionItemId || `question-${index}`}
                    question={title}
                    options={[
                      ...options.map((option, optionIndex) => ({ label: option, value: String(optionIndex) })),
                      { label: 'その他を入力', value: 'other' },
                    ]}
                    value={selected}
                    disabled={busy || pending}
                    onChange={(value) => setAnswers((current) => ({ ...current, [questionItemId]: value }))}
                  />
                  {selected === 'other' && (
                    <textarea
                      className="min-h-20 resize-y rounded-md border bg-background p-3 text-xs text-foreground"
                      value={otherAnswers[questionItemId] ?? ''}
                      onChange={(event) => setOtherAnswers((current) => ({ ...current, [questionItemId]: event.target.value }))}
                      aria-label={`${title}への自由入力`}
                      disabled={busy || pending}
                    />
                  )}
                </>
              ) : (
                <textarea
                  className="min-h-20 resize-y rounded-md border bg-background p-3 text-xs text-foreground"
                  value={otherAnswers[questionItemId] ?? ''}
                  onChange={(event) => setOtherAnswers((current) => ({ ...current, [questionItemId]: event.target.value }))}
                  aria-label={title}
                  disabled={busy || pending}
                />
              )}
            </div>
          )
        })}
      </div>
      {replies.length > 0 && (
        <div className="mt-3 flex justify-end">
          <Button size="xs" className="min-h-11 w-full cursor-pointer sm:w-auto" disabled={busy || pending}>
            {busy || pending ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Send className="mr-1 size-3" />}
            {pending ? '送信中…' : `回答を送信${replies.length > 1 ? `（${replies.length}件）` : ''}`}
          </Button>
        </div>
      )}
    </form>
  )
}

function ApprovalRequestView({
  request,
  busy,
  onRespond,
}: {
  request: ApprovalRequest
  busy: boolean
  onRespond: (request: ApprovalRequest, decision: string, answers?: JsonObject) => void
}) {
  if (request.method === 'item/tool/requestUserInput') {
    return <UserInputCard request={request} busy={busy} onSubmit={(current, answers) => onRespond(current, 'respond', answers)} />
  }
  return <ApprovalCard request={request} busy={busy} onRespond={onRespond} />
}

function TurnItem({
  item,
  transformHref,
  answeredQuestions,
  questionBusy = false,
  onAnswerQuestions,
}: {
  item: CodexItem
  transformHref?: (href: string) => string
  answeredQuestions?: Map<string, string>
  questionBusy?: boolean
  onAnswerQuestions?: (replies: AsyncQuestionReply[], onResult: (accepted: boolean) => void) => boolean
}) {
  const type = string(item.type)
  if (type === 'userMessage') {
    const text = itemText(item)
    const questionReplies = parseAsyncQuestionReplies(text)
    if (questionReplies.length > 0) {
      return (
        <div className="max-w-[90%] self-end rounded-lg bg-primary/10 px-3 py-2 text-sm break-words whitespace-pre-wrap">
          {questionReplies.map((reply, index) => (
            <div key={`${reply.questionItemId}-${index}`} className={cn(index > 0 && 'mt-2 border-t border-primary/10 pt-2')}>
              <div className="mb-1 text-[11px] text-muted-foreground">{reply.question}</div>
              <div>{reply.answer}</div>
            </div>
          ))}
        </div>
      )
    }
    return text ? <div className="max-w-[90%] self-end rounded-lg bg-primary/10 px-3 py-2 text-sm break-words whitespace-pre-wrap">{text}</div> : null
  }
  if (type === 'agentMessage') {
    if (item.delivery === 'async' && Array.isArray(item.questions) && item.questions.length > 0 && string(item.id) && onAnswerQuestions) {
      return <AsyncUserInputCard item={item} answered={answeredQuestions ?? new Map()} busy={questionBusy} onSubmit={onAnswerQuestions} />
    }
    const text = string(item.text) || itemText(item)
    return text ? <Markdown text={text} className="markdown-body min-w-0 text-sm" transformHref={transformHref} /> : null
  }
  if (type === 'plan') {
    const text = string(item.text) || itemText(item)
    return text ? (
      <div className="codex-plan min-w-0 rounded-lg border bg-card px-3 py-2.5" data-testid="codex-plan-item">
        <div className="mb-2 text-[11px] font-semibold text-muted-foreground">提案された計画</div>
        <Markdown text={text} className="markdown-body min-w-0 text-sm" transformHref={transformHref} />
      </div>
    ) : null
  }
  if (type === 'reasoning' || type === 'reasoningSummary') return null

  if (type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes.map(record) : []
    return (
      <details className="rounded-lg border bg-card text-xs">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium">
          <ChevronDown className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">変更ファイル: {itemSummary(item)}</span>
          {string(item.status) && <span className="text-muted-foreground">{string(item.status)}</span>}
        </summary>
        <div className="flex flex-col gap-2 border-t p-2">
          {changes.map((change, index) => (
            <div key={`${string(change.path)}-${index}`} className="min-w-0">
              <div className="mb-1 truncate font-mono text-[11px]">{string(change.path) || '変更'}</div>
              <DiffView diff={string(change.diff)} className="max-h-64" />
            </div>
          ))}
          {changes.length === 0 && <pre className="overflow-auto whitespace-pre-wrap text-[11px]">{string(item.output)}</pre>}
        </div>
      </details>
    )
  }

  if (type === 'commandExecution') {
    const output = string(item.aggregatedOutput)
    return (
      <details className="rounded-lg border bg-muted/30 text-xs">
        <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-2">
          <ChevronDown className="mt-0.5 size-3 shrink-0" />
          <span className="min-w-0 flex-1 font-mono whitespace-pre-wrap break-all">{string(item.command) || 'Command execution'}</span>
          <span className="shrink-0 text-muted-foreground">{string(item.status)}</span>
        </summary>
        <div className="border-t p-2">
          {string(item.cwd) && <div className="mb-1 truncate font-mono text-[10px] text-muted-foreground">{string(item.cwd)}</div>}
          {output && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">{output}</pre>}
        </div>
      </details>
    )
  }

  const summary = itemSummary(item)
  const details = string(item.text) || string(item.output) || string(item.content)
  return (
    <details className="rounded-lg border bg-muted/20 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
        <ChevronDown className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <span className="text-muted-foreground">{type || 'activity'}</span>
      </summary>
      {details && <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words border-t p-2 font-mono text-[11px]">{details}</pre>}
    </details>
  )
}

function TurnPlanProgress({ plan, explanation }: { plan: CodexTurnPlanStep[]; explanation?: string }) {
  if (plan.length === 0) return null
  return (
    <div className="rounded-lg border bg-muted/20 px-3 py-2.5 text-xs" data-testid="codex-turn-plan">
      <div className="font-semibold">作業計画</div>
      {explanation && <p className="mt-1 text-muted-foreground">{explanation}</p>}
      <ol className="mt-2 flex flex-col gap-1.5">
        {plan.map((step, index) => {
          const status = string(step.status).toLowerCase().replace(/[\s_-]/g, '')
          const completed = status === 'completed' || status === 'complete'
          const inProgress = status === 'inprogress' || status === 'running'
          return (
            <li key={`${step.step}-${index}`} className="flex min-w-0 items-start gap-2">
              <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
                {completed ? <Check className="size-3 text-green-600" /> : inProgress ? <Loader2 className="size-3 animate-spin text-blue-600" /> : <span className="size-2 rounded-full border border-muted-foreground/50" />}
              </span>
              <span className={cn('min-w-0', completed && 'text-muted-foreground')}>{step.step}</span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function formatUpdatedAt(value: number): string {
  if (!value) return ''
  const date = new Date(value * 1000)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

type CodexThreadStatusKind = 'working' | 'input' | 'blocked' | 'error' | 'interrupted' | 'idle' | 'done' | 'unknown'

function codexThreadStatus(status: string): { kind: CodexThreadStatusKind; label: string } {
  const normalized = status.trim().toLowerCase().replace(/[\s_-]/g, '')
  switch (normalized) {
    case 'active':
    case 'inprogress':
    case 'running':
      return { kind: 'working', label: '作業中' }
    case 'input':
    case 'waitingonuserinput':
    case 'needsinput':
      return { kind: 'input', label: '入力待ち' }
    case 'blocked':
    case 'waitingonapproval':
    case 'needsapproval':
    case 'approvalrequired':
      return { kind: 'blocked', label: '確認待ち' }
    case 'idle':
      return { kind: 'idle', label: '待機中' }
    case 'completed':
    case 'complete':
    case 'done':
      return { kind: 'done', label: '完了' }
    case 'systemerror':
    case 'failed':
    case 'error':
      return { kind: 'error', label: 'エラー' }
    case 'interrupted':
    case 'cancelled':
    case 'canceled':
      return { kind: 'interrupted', label: '中断' }
    default:
      return { kind: 'unknown', label: status.trim() || '状態不明' }
  }
}

export function CodexThreadStatus({ status, compact = false }: { status: string; compact?: boolean }) {
  const display = codexThreadStatus(status)
  const dotClass = {
    working: 'bg-blue-500',
    input: 'bg-amber-500',
    blocked: 'bg-red-500',
    error: 'bg-red-500',
    interrupted: 'bg-zinc-500',
    idle: 'bg-emerald-500',
    done: 'bg-violet-500',
    unknown: 'bg-zinc-400',
  }[display.kind]
  return (
    <span
      role="img"
      aria-label={`セッション状態: ${display.label}`}
      title={`セッション状態: ${display.label}`}
      className={cn('inline-flex shrink-0 items-center gap-1.5 text-[10px] text-muted-foreground', compact && 'size-8 justify-center')}
    >
      {display.kind === 'input' ? (
        <MessageCircleQuestion aria-hidden="true" className={cn(compact ? 'size-4' : 'size-3.5', 'text-amber-600 dark:text-amber-400')} />
      ) : display.kind === 'error' ? (
        <CircleX aria-hidden="true" className={cn(compact ? 'size-4' : 'size-3.5', 'text-red-600 dark:text-red-400')} />
      ) : display.kind === 'interrupted' ? (
        <CirclePause aria-hidden="true" className={cn(compact ? 'size-4' : 'size-3.5', 'text-zinc-500')} />
      ) : (
        <span aria-hidden="true" className={cn('rounded-full', compact ? 'size-3' : 'size-2', dotClass, display.kind === 'working' && 'animate-pulse')} />
      )}
      {!compact && display.label}
    </span>
  )
}

export function CodexChat({
  project,
  requestedThreadId,
  onThreadSelected,
  onFilePathClick,
  onSessionStatusChange,
}: {
  project: string
  requestedThreadId?: string | null
  onThreadSelected?: (threadId: string | null) => void
  onFilePathClick?: (path: string, line?: number, project?: string) => void
  onSessionStatusChange?: (status: string | null) => void
}) {
  const { confirm, prompt } = useDialogs()
  const [threads, setThreads] = useState<CodexThread[]>([])
  const [selectedThread, setSelectedThread] = useState<CodexThread | null>(null)
  const [workingDirectoryOverrides, setWorkingDirectoryOverrides] = useState<Record<string, string>>({})
  const workingDirectoryOverridesRef = useRef<Record<string, string>>({})
  const selectedThreadStorageKey = selectedThread ? codexWorkingDirectoryStorageKey(project, selectedThread.thread_id) : ''
  const workingDirectoryOverride = selectedThread
    ? workingDirectoryOverrides[selectedThreadStorageKey] ?? readCodexWorkingDirectoryOverride(project, selectedThread.thread_id)
    : null
  const workingDirectory = workingDirectoryOverride ?? selectedThread?.cwd ?? ''
  const [turns, setTurns] = useState<CodexTurn[]>([])
  const [pendingRequests, setPendingRequests] = useState<ApprovalRequest[]>([])
  const [busyRequests, setBusyRequests] = useState<Set<string>>(() => new Set())
  const [draft, setDraft] = useState('')
  const [codexSkills, setCodexSkills] = useState<CodexSkill[]>([])
  const [skillQuery, setSkillQuery] = useState<{ start: number; end: number; query: string } | null>(null)
  const [selectedSkillIndex, setSelectedSkillIndex] = useState(0)
  const [imageAttachments, setImageAttachments] = useState<Array<{ id: string; data: string; name: string }>>([])
  const attachmentMessageBytes = new TextEncoder().encode(JSON.stringify({
    type: 'prompt',
    text: draft.trim(),
    images: imageAttachments.map(({ data }) => data),
    ...(workingDirectoryOverride ? { cwd: workingDirectory } : {}),
  })).byteLength
  const attachmentWarning = attachmentMessageBytes > CODEX_IMAGE_MESSAGE_LIMIT_BYTES
    ? '送信メッセージが10 MiBを超えています。画像を減らすか小さくしてください。'
    : null
  const [listLoading, setListLoading] = useState(true)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [refreshingHistory, setRefreshingHistory] = useState(false)
  const [creating, setCreating] = useState(false)
  const [forkingThread, setForkingThread] = useState(false)
  const [renamingThread, setRenamingThread] = useState(false)
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null)
  const [deletingAllThreads, setDeletingAllThreads] = useState(false)
  const [conversationUnavailable, setConversationUnavailable] = useState(false)
  const [sending, setSending] = useState(false)
  const [socketConnecting, setSocketConnecting] = useState(false)
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [recentCommandState, setRecentCommandState] = useState(() => ({ project, ids: readCodexRecentCommandIds(project) }))
  const [goalEditorOpen, setGoalEditorOpen] = useState(false)
  const [goalDraft, setGoalDraft] = useState('')
  const [goal, setGoal] = useState<JsonObject | null>(null)
  const [collaborationMode, setCollaborationMode] = useState<string | null>(null)
  const [codexModels, setCodexModels] = useState<CodexModel[]>([])
  const [selectedModel, setSelectedModel] = useState('')
  const [reasoningEffort, setReasoningEffort] = useState('')
  const [modelsLoading, setModelsLoading] = useState(false)
  const [approvalsReviewer, setApprovalsReviewer] = useState<CodexApprovalsReviewer>('guardian_subagent')
  const [planPromptTurnId, setPlanPromptTurnId] = useState<string | null>(null)
  const [initialPromptRetryThreadId, setInitialPromptRetryThreadId] = useState<string | null>(null)
  const [controlBusy, setControlBusy] = useState(false)
  const [asyncQuestionReplyPending, setAsyncQuestionReplyPending] = useState(false)
  const [asyncQuestionAcceptedAnswers, setAsyncQuestionAcceptedAnswers] = useState<Map<string, string>>(() => new Map())
  const [connected, setConnected] = useState(false)
  const [delegated, setDelegated] = useState(false)
  const [handoffPending, setHandoffPending] = useState(false)
  const [codexNotificationsEnabled, setCodexNotificationsEnabled] = useState(readCodexNotificationsEnabled)
  const [writerConflict, setWriterConflict] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [registeredProjects, setRegisteredProjects] = useState<Project[]>([])
  const [listTruncated, setListTruncated] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)
  const reconnectAttemptRef = useRef(0)
  const openSequenceRef = useRef(0)
  const threadListRequestRef = useRef(0)
  const historySyncInFlightRef = useRef(false)
  const handledRequestedThreadRef = useRef<string | null>(null)
  const lastRequestedThreadRef = useRef<string | null>(null)
  const controlRequestSequenceRef = useRef(0)
  const asyncQuestionReplyCallbacksRef = useRef(new Map<string, (accepted: boolean) => void>())
  const modelListRequestRef = useRef<string | null>(null)
  const handoffRequestRef = useRef<string | null>(null)
  const activeThreadIdRef = useRef<string | null>(null)
  const threadHasTurnsRef = useRef(false)
  const turnsRef = useRef<CodexTurn[]>([])
  const notifiedTurnIdsRef = useRef(new Set<string>())
  const collaborationModeRef = useRef<string | null>(null)
  const planImplementationPendingRef = useRef<string | null>(null)
  const pendingInitialPromptRef = useRef<PendingInitialPrompt | null>(null)
  const pendingPromptRequestRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const scrollToBottomRef = useRef(true)
  const scrollAnchorRef = useRef<{ height: number; top: number } | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const promptHistoryNavigationRef = useRef<{
    threadId: string
    prompts: string[]
    index: number
    draft: string
    selectionStart: number
    selectionEnd: number
  } | null>(null)

  const resolveAsyncQuestionReply = useCallback((requestId: string, accepted: boolean) => {
    const callback = asyncQuestionReplyCallbacksRef.current.get(requestId)
    if (!callback) return
    asyncQuestionReplyCallbacksRef.current.delete(requestId)
    setAsyncQuestionReplyPending(false)
    callback(accepted)
  }, [])

  const clearAsyncQuestionReplies = useCallback(() => {
    for (const callback of asyncQuestionReplyCallbacksRef.current.values()) callback(false)
    asyncQuestionReplyCallbacksRef.current.clear()
    setAsyncQuestionReplyPending(false)
  }, [])

  const recentCommandIds = recentCommandState.project === project ? recentCommandState.ids : []
  const recentCommands = useMemo(
    () => recentCommandIds
      .map((id) => CODEX_COMMANDS.find((command) => command.id === id))
      .filter((command): command is (typeof CODEX_COMMANDS)[number] => command !== undefined),
    [recentCommandIds],
  )
  const skillSuggestions = useMemo(() => {
    if (!skillQuery) return []
    const query = skillQuery.query.toLocaleLowerCase()
    return codexSkills.filter((skill) => skill.status === 'available' && skill.name.toLocaleLowerCase().startsWith(query))
  }, [codexSkills, skillQuery])
  const active = useMemo(() => turnIsActive(turns), [turns])
  const promptHistory = useMemo(
    () => turns.flatMap((turn) => (turn.items ?? [])
      .filter((item) => item.type === 'userMessage')
      .map((item) => (string(item.text) || itemText(item)).trim())
      .filter((text) => Boolean(text) && parseAsyncQuestionReplies(text).length === 0)),
    [turns],
  )
  const asyncQuestionAnswers = useMemo(() => {
    const answers = answeredAsyncQuestions(turns)
    for (const [questionId, answer] of asyncQuestionAcceptedAnswers) {
      if (!answers.has(questionId)) answers.set(questionId, answer)
    }
    return answers
  }, [asyncQuestionAcceptedAnswers, turns])
  const unansweredQuestionIDs = useMemo(
    () => unansweredAsyncQuestionIDs(turns, asyncQuestionAnswers),
    [asyncQuestionAnswers, turns],
  )

  const jumpToFirstUnansweredAsyncQuestion = useCallback(() => {
    const firstQuestionId = unansweredQuestionIDs[0]
    if (!firstQuestionId) return
    const target = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-async-question-id]') ?? [])
      .find((element) => element.dataset.asyncQuestionId === firstQuestionId)
    if (!target) return
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    target.querySelector<HTMLElement>('input[type="radio"]:not(:disabled), textarea:not(:disabled)')?.focus({ preventScroll: true })
  }, [unansweredQuestionIDs])

  useEffect(() => {
    turnsRef.current = turns
  }, [turns])

  useEffect(() => {
    collaborationModeRef.current = collaborationMode
  }, [collaborationMode])

  const sessionStatus = useMemo(() => {
    if (!selectedThread) return null
    if (pendingRequests.some((request) => request.method === 'item/tool/requestUserInput') || hasUnansweredAsyncQuestion(turns, asyncQuestionAnswers)) return 'input'
    if (pendingRequests.length > 0) return 'blocked'
    if (active) return 'active'
    const latestTurn = turns[turns.length - 1]
    return string(latestTurn?.status) || selectedThread.status
  }, [active, asyncQuestionAnswers, pendingRequests, selectedThread, turns])
  const representativeStatus = useMemo(() => {
    const statuses = new Map(threads.map((thread) => [thread.thread_id, thread.status] as const))
    if (selectedThread) statuses.set(selectedThread.thread_id, sessionStatus || selectedThread.status)
    const values = [...statuses.values()]
    // Surface active work and attention states above terminal history entries.
    for (const kind of ['blocked', 'error', 'input', 'working', 'done', 'idle', 'interrupted', 'unknown'] as const) {
      const representative = values.find((status) => codexThreadStatus(status).kind === kind)
      if (representative) return representative
    }
    return null
  }, [selectedThread, sessionStatus, threads])

  useEffect(() => {
    onSessionStatusChange?.(representativeStatus)
  }, [onSessionStatusChange, representativeStatus])

  useEffect(() => {
    setRecentCommandState({ project, ids: readCodexRecentCommandIds(project) })
  }, [project])

  useEffect(() => {
    let current = true
    setCodexSkills([])
    void api.getCodexDiagnostics(project).then((diagnostics) => {
      if (current) setCodexSkills(diagnostics.skills)
    }).catch(() => {
      if (current) setCodexSkills([])
    })
    return () => { current = false }
  }, [project])

  useEffect(() => {
    if (typeof window === 'undefined' || recentCommandState.project !== project) return
    try {
      window.localStorage.setItem(codexRecentCommandsStorageKey(project), JSON.stringify(recentCommandState.ids))
    } catch {
      // Recent commands remain available for the current component lifetime.
    }
  }, [project, recentCommandState])

  const loadThreads = useCallback(async (silent = false) => {
    const requestId = ++threadListRequestRef.current
    if (!silent) {
      setListLoading(true)
      setError(null)
    }
    try {
      const result = await api.listCodexThreads(project)
      if (requestId !== threadListRequestRef.current) return
      setThreads(result.threads)
      setListTruncated(result.truncated)
    } catch (loadError) {
      if (!silent && requestId === threadListRequestRef.current) {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      }
    } finally {
      if (!silent && requestId === threadListRequestRef.current) setListLoading(false)
    }
  }, [project])

  const syncLatestHistory = useCallback(async () => {
    if (!selectedThread || historyLoading || historySyncInFlightRef.current) return
    const threadId = selectedThread.thread_id
    const openSequence = openSequenceRef.current
    const turnsAtRequest = turnsRef.current
    historySyncInFlightRef.current = true
    try {
      const history = await api.getCodexThreadHistory(threadId, { limit: 50 }, project)
      if (openSequenceRef.current !== openSequence || activeThreadIdRef.current !== threadId || turnsRef.current !== turnsAtRequest) return
      const snapshot = history.turns.map((turn) => record(turn) as CodexTurn)
      const merged = mergeHistorySnapshot(turnsAtRequest, snapshot)
      turnsRef.current = merged
      setTurns(merged)
      setSelectedThread(history.thread)
    } catch {
      // Background synchronization is retried by the next interval or when the tab becomes visible.
    } finally {
      historySyncInFlightRef.current = false
    }
  }, [historyLoading, project, selectedThread])

  const removeDeletedThread = useCallback((threadId: string) => {
    dispatchCodexSessionsDeleted(project, [threadId])
    setThreads((current) => current.filter((thread) => thread.thread_id !== threadId))
    if (activeThreadIdRef.current !== threadId) {
      void loadThreads(true)
      return
    }
    clearAsyncQuestionReplies()
    openSequenceRef.current += 1
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current)
    reconnectTimerRef.current = null
    reconnectAttemptRef.current = 0
    setReconnectAttempt(0)
    socketRef.current?.close()
    socketRef.current = null
    activeThreadIdRef.current = null
    threadHasTurnsRef.current = false
    turnsRef.current = []
    collaborationModeRef.current = null
    planImplementationPendingRef.current = null
    pendingInitialPromptRef.current = null
    setSelectedThread(null)
    setPlanPromptTurnId(null)
    setInitialPromptRetryThreadId(null)
    setTurns([])
    setAsyncQuestionAcceptedAnswers(new Map())
    setPendingRequests([])
    onThreadSelected?.(null)
    void loadThreads(true)
  }, [clearAsyncQuestionReplies, loadThreads, onThreadSelected, project])

  useEffect(() => {
    void loadThreads()
  }, [loadThreads])

  useEffect(() => {
    if (!selectedThread) return
    let refreshing = false
    const refresh = () => {
      if (document.hidden || refreshing) return
      refreshing = true
      void Promise.all([loadThreads(true), syncLatestHistory()]).finally(() => { refreshing = false })
    }
    const interval = window.setInterval(refresh, 15000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [loadThreads, selectedThread, syncLatestHistory])

  useEffect(() => {
    let cancelled = false
    void api.listProjects().then((projects) => {
      if (!cancelled) setRegisteredProjects(projects)
    }).catch(() => {
      if (!cancelled) setRegisteredProjects([])
    })
    return () => { cancelled = true }
  }, [project])

  const rewriteCodexLink = useCallback((href: string) => {
    if (href.startsWith('#') || href.startsWith('//')) return href
    const target = codexFileLinkTarget(href, project, registeredProjects)
    if (target) {
      const line = codexFileLinkLine(href)
      const query = line ? `?line=${line}` : ''
      return projectUrlFor(target.project, `/dashboard/files/${encodePath(target.path)}${query}`)
    }
    if (!/^[a-z][a-z\d+.-]*:/i.test(href) || /^(?:file|vscode|vscode-insiders):/i.test(href)) {
      return `#codex-file:${encodeURIComponent(href)}`
    }
    return href
  }, [project, registeredProjects])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const anchor = scrollAnchorRef.current
    if (anchor) {
      element.scrollTop = anchor.top + element.scrollHeight - anchor.height
      scrollAnchorRef.current = null
    } else if (scrollToBottomRef.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [turns, pendingRequests.length])

  const openThread = useCallback(async (thread: CodexThread, automaticReconnect = false, takeBack = false) => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
    if (activeThreadIdRef.current !== thread.thread_id) setAsyncQuestionAcceptedAnswers(new Map())
    if (takeBack) setCodexSessionDelegated(project, thread.thread_id, false)
    clearAsyncQuestionReplies()
    if (!automaticReconnect) {
      reconnectAttemptRef.current = 0
      setReconnectAttempt(0)
      setConversationUnavailable(false)
      setDelegated(false)
      setHandoffPending(false)
      handoffRequestRef.current = null
    }
    const openSequence = ++openSequenceRef.current
    handledRequestedThreadRef.current = thread.thread_id
    activeThreadIdRef.current = thread.thread_id
    pendingPromptRequestRef.current = null
    setSending(false)
    socketRef.current?.close()
    socketRef.current = null
    setCommandPaletteOpen(false)
    setSelectedThread(thread)
    if (!automaticReconnect) {
      setCodexModels([])
      setSelectedModel(thread.model)
      setModelsLoading(false)
      modelListRequestRef.current = null
    }
    planImplementationPendingRef.current = null
    if (!automaticReconnect) {
      setPlanPromptTurnId(null)
      collaborationModeRef.current = null
      turnsRef.current = []
      setTurns([])
      setPendingRequests([])
    }
    setNextCursor(null)
    scrollToBottomRef.current = true
    scrollAnchorRef.current = null
    setConnected(false)
    if (!automaticReconnect) setCollaborationMode(null)
    setGoal(null)
    setGoalDraft('')
    setGoalEditorOpen(false)
    setControlBusy(false)
    setSocketConnecting(false)
    setWriterConflict(false)
    setHistoryLoading(true)
    setRefreshingHistory(false)
    if (!automaticReconnect) setError(null)
    if (!automaticReconnect) threadHasTurnsRef.current = false
    const scheduleReconnect = () => {
      if (isCodexSessionDelegated(project, thread.thread_id)) {
        setDelegated(true)
        setHandoffPending(false)
        setSocketConnecting(false)
        return
      }
      if (reconnectAttemptRef.current >= CODEX_RECONNECT_DELAYS_MS.length) {
        setError('Codexとの接続を自動で復旧できませんでした。接続先を確認して手動で再接続してください。')
        setSocketConnecting(false)
        return
      }
      const attempt = reconnectAttemptRef.current + 1
      reconnectAttemptRef.current = attempt
      setReconnectAttempt(attempt)
      setSocketConnecting(true)
      setError(`Codexとの接続が切れました。自動再接続しています（${attempt}/${CODEX_RECONNECT_DELAYS_MS.length}）。`)
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null
        void openThread(thread, true)
      }, CODEX_RECONNECT_DELAYS_MS[attempt - 1])
    }
    try {
      const history = await api.getCodexThreadHistory(thread.thread_id, { limit: 50 }, project)
      if (openSequenceRef.current !== openSequence) return
      const loadedTurns = history.turns.map((turn) => record(turn) as CodexTurn)
      if (!automaticReconnect || loadedTurns.length > 0) threadHasTurnsRef.current = loadedTurns.length > 0
      if (loadedTurns.length > 0) onThreadSelected?.(thread.thread_id)
      else if (requestedThreadId === thread.thread_id) onThreadSelected?.(null)
      setSelectedThread(history.thread)
      if (!automaticReconnect || loadedTurns.length > 0) {
        turnsRef.current = loadedTurns
        setTurns(loadedTurns)
        if (automaticReconnect && loadedTurns.length > 0) {
          const latestTurnId = loadedTurns[loadedTurns.length - 1].id
          setPlanPromptTurnId((current) => current && current !== latestTurnId ? null : current)
        }
      }
      setNextCursor(history.next_cursor ?? null)
    } catch (loadError) {
      if (openSequenceRef.current !== openSequence) return
      const message = loadError instanceof Error ? loadError.message : String(loadError)
      const isNotFound = loadError instanceof Error
        && 'status' in loadError
        && loadError.status === 404
      if (isNotFound && /codex conversation not found/i.test(message)) {
        setSelectedThread(null)
        activeThreadIdRef.current = null
        onThreadSelected?.(null)
        setConversationUnavailable(true)
        setError('このCodex会話を開けません。会話一覧から選び直すか、新しい会話を作成してください。')
        setHistoryLoading(false)
        void loadThreads(true)
        return
      }
      setError(message)
      setHistoryLoading(false)
      if (automaticReconnect) scheduleReconnect()
      return
    }
    if (openSequenceRef.current !== openSequence) return
    setHistoryLoading(false)
    if (!takeBack && isCodexSessionDelegated(project, thread.thread_id)) {
      setDelegated(true)
      setSocketConnecting(false)
      return
    }
    setSocketConnecting(true)
    const socket = new WebSocket(codexThreadWsUrl(thread.thread_id, project, takeBack))
    socketRef.current = socket
    let connectionReady = false
    let connectionRejected = false
    socket.onopen = () => {
      if (openSequenceRef.current === openSequence) setSocketConnecting(true)
    }
    socket.onclose = (event) => {
      if (openSequenceRef.current !== openSequence) return
      clearAsyncQuestionReplies()
      const pendingInitialPrompt = pendingInitialPromptRef.current
      if (pendingInitialPrompt?.threadId === thread.thread_id) pendingInitialPrompt.inFlight = false
      pendingPromptRequestRef.current = null
      setConnected(false)
      setSocketConnecting(false)
      setControlBusy(false)
      setSending(false)
      if (event?.code === 4001 && event.reason === 'external_handoff') {
        connectionRejected = true
        setCodexSessionDelegated(project, thread.thread_id, true)
        setDelegated(true)
        setHandoffPending(false)
        handoffRequestRef.current = null
        setError(null)
        return
      }
      if (!connectionRejected) {
        scheduleReconnect()
      }
    }
    socket.onerror = () => {
      if (openSequenceRef.current !== openSequence) return
      clearAsyncQuestionReplies()
      const pendingInitialPrompt = pendingInitialPromptRef.current
      if (pendingInitialPrompt?.threadId === thread.thread_id) pendingInitialPrompt.inFlight = false
      pendingPromptRequestRef.current = null
      setConnected(false)
      setSocketConnecting(false)
      setControlBusy(false)
      setSending(false)
      if (!connectionRejected) setError('Codexとの接続に失敗しました。myboxサーバーとapp-serverを確認して再接続してください。')
    }
    socket.onmessage = (event) => {
      if (openSequenceRef.current !== openSequence) return
      let message: JsonObject
      try {
        message = JSON.parse(String(event.data)) as JsonObject
      } catch {
        return
      }
      if (message.type === 'delegated') {
        connectionRejected = true
        setCodexSessionDelegated(project, thread.thread_id, true)
        setDelegated(true)
        setHandoffPending(false)
        handoffRequestRef.current = null
        setConnected(false)
        setSocketConnecting(false)
      } else if (message.type === 'handoff_pending') {
        connectionRejected = true
        setConnected(false)
        setSocketConnecting(false)
        setError(string(message.error) || 'myboxからの接続解除が完了していません。元のタブで解除を再試行してください。')
      } else if (message.type === 'writer_conflict') {
        connectionRejected = true
        setWriterConflict(true)
        setConnected(false)
        setSocketConnecting(false)
      } else if (message.type === 'empty_thread_unavailable') {
        connectionRejected = true
        setConnected(false)
        setSocketConnecting(false)
        if (threadHasTurnsRef.current) {
          setError('Codexの会話を再開できませんでした。履歴を更新して再接続してください。')
        } else {
          setConversationUnavailable(true)
          setError('この空の会話は再開できません。新しい会話を作成する場合は、左側の＋ボタンを押してください。')
        }
      } else if (message.type === 'error') {
        const requestId = string(message.request_id)
        if (requestId && pendingPromptRequestRef.current === requestId) {
          pendingPromptRequestRef.current = null
          setSending(false)
        }
        if (requestId) resolveAsyncQuestionReply(requestId, false)
        const messageError = string(message.error) || 'Codexとの接続でエラーが発生しました。'
        const isModelListRequest = Boolean(requestId) && modelListRequestRef.current === requestId
        if (isModelListRequest) {
          setModelsLoading(false)
          modelListRequestRef.current = null
        }
        setError(messageError)
        if (requestId && handoffRequestRef.current === requestId) {
          handoffRequestRef.current = null
          setHandoffPending(false)
        }
        if (requestId && planImplementationPendingRef.current === requestId) planImplementationPendingRef.current = null
        if (!requestId && planImplementationPendingRef.current === 'prompt') {
          planImplementationPendingRef.current = null
          setControlBusy(false)
        } else if (requestId && !isModelListRequest) {
          setControlBusy(false)
        }
        const pendingInitialPrompt = pendingInitialPromptRef.current
        if (!requestId && pendingInitialPrompt?.threadId === thread.thread_id) pendingInitialPrompt.inFlight = false
        if (!requestId && !connectionReady) {
          connectionRejected = true
          setSocketConnecting(false)
        }
        if (requestId) setBusyRequests((current) => {
          const next = new Set(current)
          next.delete(requestId)
          return next
        })
      } else if (message.type === 'ready') {
        connectionReady = true
        reconnectAttemptRef.current = 0
        setReconnectAttempt(0)
        setSocketConnecting(false)
        setWriterConflict(false)
        setError(null)
        setConnected(true)
        setCodexSessionDelegated(project, thread.thread_id, false)
        setDelegated(false)
        setHandoffPending(false)
        handoffRequestRef.current = null
        const mode = string(record(message.collaboration_mode).mode)
        const nextMode = mode || 'default'
        collaborationModeRef.current = nextMode
        setCollaborationMode(nextMode)
        const model = string(record(record(message.collaboration_mode).settings).model) || thread.model
        setSelectedModel(model)
        setReasoningEffort(codexReasoningEffort(record(record(message.collaboration_mode).settings).reasoning_effort))
        if (model) {
          setSelectedThread((current) => current?.thread_id === thread.thread_id ? { ...current, model } : current)
          setThreads((current) => current.map((entry) => entry.thread_id === thread.thread_id ? { ...entry, model } : entry))
        }
        setApprovalsReviewer(codexApprovalsReviewer(message.approvals_reviewer))
        const modelRequestId = `models-${thread.thread_id}-${Date.now()}`
        modelListRequestRef.current = modelRequestId
        setModelsLoading(true)
        socket.send(JSON.stringify({ type: 'list_models', request_id: modelRequestId }))
        const latestTurn = turnsRef.current[turnsRef.current.length - 1]
        const completedPlan = nextMode === 'plan' && latestTurn?.status === 'completed' && turnHasPlan(latestTurn)
        const dismissedTurnId = readDismissedPlanPromptTurnId(project, thread.thread_id)
        setPlanPromptTurnId(completedPlan && latestTurn.id !== dismissedTurnId ? latestTurn.id : null)
        socket.send(JSON.stringify({ type: 'goal_get', request_id: `goal-get-${thread.thread_id}` }))
        const pendingInitialPrompt = pendingInitialPromptRef.current
        if (pendingInitialPrompt?.threadId === thread.thread_id) {
          if (turnsContainUserPrompt(turnsRef.current, pendingInitialPrompt.text)) {
            pendingInitialPromptRef.current = null
            setInitialPromptRetryThreadId(null)
          } else if (!pendingInitialPrompt.attempted && !turnIsActive(turnsRef.current)) {
            pendingInitialPrompt.attempted = true
            pendingInitialPrompt.inFlight = sendPlanHandoff(socket, pendingInitialPrompt)
            pendingInitialPrompt.exceedsMessageLimit = !pendingInitialPrompt.inFlight
            if (pendingInitialPrompt.inFlight) {
              setSending(true)
              window.setTimeout(() => setSending(false), 500)
            } else {
              setError(CODEX_PLAN_HANDOFF_TOO_LARGE_ERROR)
            }
          } else {
            pendingInitialPrompt.inFlight = false
          }
        }
      } else if (message.type === 'prompt_started') {
        const requestId = string(message.request_id)
        if (requestId && pendingPromptRequestRef.current === requestId) {
          pendingPromptRequestRef.current = null
          setSending(false)
        }
        if (requestId) resolveAsyncQuestionReply(requestId, true)
        if (planImplementationPendingRef.current === 'prompt') {
          planImplementationPendingRef.current = null
          setControlBusy(false)
          setPlanPromptTurnId(null)
        }
        const pendingInitialPrompt = pendingInitialPromptRef.current
        if (pendingInitialPrompt?.threadId === thread.thread_id) {
          pendingInitialPromptRef.current = null
          setInitialPromptRetryThreadId(null)
        }
        if (!threadHasTurnsRef.current) {
          threadHasTurnsRef.current = true
          handledRequestedThreadRef.current = thread.thread_id
          onThreadSelected?.(thread.thread_id)
        }
      } else if (message.type === 'response') {
        const requestId = string(message.request_id)
        setPendingRequests((current) => current.filter((entry) => entry.request_id !== requestId))
        setBusyRequests((current) => {
          const next = new Set(current)
          next.delete(requestId)
          return next
        })
      } else if (message.type === 'control_response') {
        const control = string(message.control)
        const requestId = string(message.request_id)
        const result = record(message.result)
        if (control !== 'list_models') setControlBusy(false)
        if (control === 'list_models') {
          const data = Array.isArray(result.data) ? result.data : []
          if (modelListRequestRef.current === requestId) setCodexModels(data.map((value) => record(value)).filter((value) => value.hidden !== true && Boolean(string(value.model))).map((value) => ({
            model: string(value.model),
            displayName: string(value.displayName) || string(value.model),
            description: string(value.description),
          })))
          if (modelListRequestRef.current === requestId) {
            setModelsLoading(false)
            modelListRequestRef.current = null
          }
        } else if (control === 'set_model') {
          const model = string(result.model)
          if (model) {
            setSelectedModel(model)
            setSelectedThread((current) => current?.thread_id === thread.thread_id ? { ...current, model } : current)
            setThreads((current) => current.map((entry) => entry.thread_id === thread.thread_id ? { ...entry, model } : entry))
          }
        } else if (control === 'set_reasoning_effort') {
          const effort = codexReasoningEffort(result.reasoning_effort)
          if (effort) setReasoningEffort(effort)
        } else if (control === 'set_mode') {
          const nextMode = string(result.mode) || string(record(result.collaboration_mode).mode) || 'default'
          const model = string(record(record(result.collaboration_mode).settings).model)
          const effort = codexReasoningEffort(record(record(result.collaboration_mode).settings).reasoning_effort)
          collaborationModeRef.current = nextMode
          setCollaborationMode(nextMode)
          setReasoningEffort(effort)
          if (model) {
            setSelectedModel(model)
            setSelectedThread((current) => current?.thread_id === thread.thread_id ? { ...current, model } : current)
            setThreads((current) => current.map((entry) => entry.thread_id === thread.thread_id ? { ...entry, model } : entry))
          }
          if (planImplementationPendingRef.current && planImplementationPendingRef.current === requestId) {
            if (socket.readyState === WebSocket.OPEN) {
              planImplementationPendingRef.current = 'prompt'
              setControlBusy(true)
              setSending(true)
              const cwd = workingDirectoryOverridesRef.current[codexWorkingDirectoryStorageKey(project, thread.thread_id)]
                ?? readCodexWorkingDirectoryOverride(project, thread.thread_id)
              socket.send(JSON.stringify({ type: 'prompt', text: 'Implement the plan.', ...(cwd ? { cwd } : {}) }))
              window.setTimeout(() => setSending(false), 500)
            } else {
              planImplementationPendingRef.current = null
              setControlBusy(false)
              setError('Codexとの接続がありません。再接続してから計画を実装してください。')
            }
          }
        } else if (control === 'set_approvals_reviewer') {
          setApprovalsReviewer(codexApprovalsReviewer(result.approvals_reviewer))
        } else if (control === 'goal_clear') {
          setGoal(null)
          setGoalDraft('')
        } else if (control.startsWith('goal_') && Object.prototype.hasOwnProperty.call(result, 'goal')) {
          const nextGoal = record(result.goal)
          setGoal(Object.keys(nextGoal).length > 0 ? nextGoal : null)
          setGoalDraft(string(nextGoal.objective))
        }
      } else if (message.type === 'server_request') {
        const request: ApprovalRequest = {
          request_id: string(message.request_id),
          method: string(message.method),
          params: record(message.params),
        }
        setPendingRequests((current) => current.some((entry) => entry.request_id === request.request_id) ? current : [...current, request])
      } else if (message.type === 'notification') {
        const method = string(message.method)
        const params = record(message.params)
        if (method === 'thread/deleted') {
          const deletedThreadId = string(params.threadId)
          if (deletedThreadId) removeDeletedThread(deletedThreadId)
        } else if (method === 'thread/name/updated' && string(params.threadId) === thread.thread_id) {
          const title = string(params.threadName).trim()
          if (title) {
            setThreads((current) => current.map((entry) => entry.thread_id === thread.thread_id ? { ...entry, title } : entry))
            setSelectedThread((current) => current?.thread_id === thread.thread_id ? { ...current, title } : current)
          }
        } else if (method === 'thread/goal/updated' && string(params.threadId) === thread.thread_id) {
          const updatedGoal = record(params.goal)
          setGoal(Object.keys(updatedGoal).length > 0 ? updatedGoal : null)
          setGoalDraft(string(updatedGoal.objective))
        } else if (method === 'thread/goal/cleared' && string(params.threadId) === thread.thread_id) {
          setGoal(null)
          setGoalDraft('')
        } else if (method === 'thread/settings/updated' && string(params.threadId) === thread.thread_id) {
          const settings = record(params.threadSettings)
          const mode = string(record(settings.collaborationMode).mode)
          const model = string(settings.model)
          const reviewer = string(settings.approvalsReviewer)
          const modeSettings = record(settings.collaborationMode)
          const effort = codexReasoningEffort(record(modeSettings.settings).reasoning_effort)
          if (mode) {
            collaborationModeRef.current = mode
            setCollaborationMode(mode)
          }
          if (effort) setReasoningEffort(effort)
          if (model) {
            setSelectedModel(model)
            setSelectedThread((current) => current?.thread_id === thread.thread_id ? { ...current, model } : current)
            setThreads((current) => current.map((entry) => entry.thread_id === thread.thread_id ? { ...entry, model } : entry))
          }
          if (reviewer === 'user' || reviewer === 'auto_review' || reviewer === 'guardian_subagent') setApprovalsReviewer(reviewer)
        }
        if (method === 'turn/started') {
          const startedTurn = record(params.turn)
          const startedTurnId = string(startedTurn.id) || string(params.turnId)
          setPlanPromptTurnId((current) => current && current !== startedTurnId ? null : current)
        }
        if (method === 'turn/completed') {
          const completedPayload = record(params.turn)
          const completedTurnId = string(completedPayload.id) || string(params.turnId)
          const currentTurn = turnsRef.current.find((candidate) => candidate.id === completedTurnId)
          const completedTurn = {
            ...currentTurn,
            ...completedPayload,
            id: completedTurnId,
            items: Array.isArray(completedPayload.items) && completedPayload.items.length > 0
              ? completedPayload.items as CodexItem[]
              : currentTurn?.items ?? [],
          } as CodexTurn
          const status = string(completedTurn.status) || string(params.status) || 'completed'
          const notificationStatus = codexTurnNotificationStatus(status)
          if (
            notificationStatus
            && completedTurnId
            && !notifiedTurnIdsRef.current.has(completedTurnId)
          ) {
            notifiedTurnIdsRef.current.add(completedTurnId)
            if (
              codexNotificationsEnabled
              && typeof Notification !== 'undefined'
              && Notification.permission === 'granted'
              && document.hidden
            ) {
              const notification = new Notification(
                notificationStatus === 'completed' ? 'Codexの作業が完了しました' : 'Codexの作業が中断されました',
                { body: `${thread.title || 'Codex会話'} · ${project}` },
              )
              notification.onclick = () => {
                window.focus()
                onThreadSelected?.(thread.thread_id)
                notification.close()
              }
            }
          }
          if (completedTurnId && status === 'completed' && collaborationModeRef.current === 'plan' && turnHasPlan(completedTurn)) {
            const dismissedTurnId = readDismissedPlanPromptTurnId(project, thread.thread_id)
            setPlanPromptTurnId(dismissedTurnId === completedTurnId ? null : completedTurnId)
          }
        }
        setTurns((current) => {
          const next = applyNotification(current, method, params)
          turnsRef.current = next
          return next
        })
      }
    }
  }, [clearAsyncQuestionReplies, codexNotificationsEnabled, loadThreads, onThreadSelected, project, removeDeletedThread, requestedThreadId, resolveAsyncQuestionReply, selectedThread?.title])

  useEffect(() => {
    if (!requestedThreadId) {
      lastRequestedThreadRef.current = null
      handledRequestedThreadRef.current = null
      return
    }
    if (listLoading || lastRequestedThreadRef.current === requestedThreadId) return

    lastRequestedThreadRef.current = requestedThreadId
    if (activeThreadIdRef.current === requestedThreadId) return

    handledRequestedThreadRef.current = requestedThreadId
    const thread = threads.find((entry) => entry.thread_id === requestedThreadId) ?? {
      thread_id: requestedThreadId,
      title: 'Codex conversation',
      preview: '',
      created_at: 0,
      updated_at: 0,
      status: 'idle',
      model: '',
    }
    void openThread(thread)
  }, [listLoading, openThread, requestedThreadId, threads])

  useEffect(() => {
    return () => {
      clearAsyncQuestionReplies()
      openSequenceRef.current += 1
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
      socketRef.current?.close()
      socketRef.current = null
    }
  }, [clearAsyncQuestionReplies])

  const createThread = useCallback(async (initialPrompt?: { type: 'plan_handoff'; text: string; cwd?: string }) => {
    if (creating || forkingThread) return
    setCreating(true)
    setError(null)
    setConversationUnavailable(false)
    let initialPromptThreadId: string | null = null
    try {
      const thread = await api.createCodexThread(project)
      if (initialPrompt) {
        initialPromptThreadId = thread.thread_id
        pendingInitialPromptRef.current = { threadId: thread.thread_id, ...initialPrompt, attempted: false, inFlight: false }
        setInitialPromptRetryThreadId(thread.thread_id)
      }
      setThreads((current) => [thread, ...current.filter((entry) => entry.thread_id !== thread.thread_id)])
      await openThread(thread)
    } catch (createError) {
      if (initialPromptThreadId && pendingInitialPromptRef.current?.threadId === initialPromptThreadId) {
        pendingInitialPromptRef.current = null
        setInitialPromptRetryThreadId(null)
      }
      setError(createError instanceof Error ? createError.message : String(createError))
    } finally {
      setCreating(false)
    }
  }, [creating, forkingThread, openThread, project])

  const rememberRecentCommand = useCallback((commandId: string) => {
    if (!CODEX_COMMANDS.some((command) => command.id === commandId)) return
    setRecentCommandState((current) => {
      const currentIds = current.project === project ? current.ids : []
      return {
        project,
        ids: [commandId, ...currentIds.filter((id) => id !== commandId)].slice(0, CODEX_RECENT_COMMAND_LIMIT),
      }
    })
  }, [project])

  const sendText = useCallback((text: string, clearDraft: boolean): boolean => {
    const message = text.trim()
    const socket = socketRef.current
    const requestId = `prompt-${activeThreadIdRef.current ?? 'thread'}-${++controlRequestSequenceRef.current}`
    const payload: { type: string; text: string; images?: string[]; cwd?: string; request_id: string } = {
      type: 'prompt',
      text: message,
      request_id: requestId,
    }
    if (imageAttachments.length > 0) payload.images = imageAttachments.map(({ data }) => data)
    if (workingDirectoryOverride) payload.cwd = workingDirectory
    const messageBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength
    if (messageBytes > CODEX_IMAGE_MESSAGE_LIMIT_BYTES) return false
    if ((!message && imageAttachments.length === 0) || !socket || socket.readyState !== WebSocket.OPEN || sending) return false
    setSending(true)
    pendingPromptRequestRef.current = requestId
    setError(null)
    setPlanPromptTurnId(null)
    promptHistoryNavigationRef.current = null
    const pendingInitialPrompt = pendingInitialPromptRef.current
    if (pendingInitialPrompt?.threadId === activeThreadIdRef.current) {
      pendingInitialPromptRef.current = null
      setInitialPromptRetryThreadId(null)
    }
    try {
      socket.send(JSON.stringify(payload))
    } catch (sendError) {
      pendingPromptRequestRef.current = null
      setSending(false)
      setError(sendError instanceof Error ? sendError.message : String(sendError))
      return false
    }
    if (clearDraft) {
      setDraft('')
      setImageAttachments([])
      requestAnimationFrame(() => composerRef.current?.focus())
    }
    return true
  }, [imageAttachments, sending, workingDirectory, workingDirectoryOverride])

  const changeWorkingDirectory = useCallback(async () => {
    if (!selectedThread) return
    let projectRoot = registeredProjects.find((entry) => entry.name === project)?.path
    try {
      if (!projectRoot) {
        const projects = await api.listProjects()
        setRegisteredProjects(projects)
        projectRoot = projects.find((entry) => entry.name === project)?.path
      }
    } catch {
      // Keep the prompt available for manual input if the project path cannot be loaded.
    }
    const getSuggestions = projectRoot ? async (inputPath: string) => {
      const target = codexWorkingDirectorySuggestionTarget(projectRoot, inputPath)
      if (!target) return []
      const entries = await api.listFiles({
        // An explicit empty path requests only project-root children; omitting it returns the recursive tree.
        path: target.parentPath,
        project,
        showHidden: true,
      })
      const prefix = target.prefix.toLocaleLowerCase()
      const directories = entries.filter((entry) => entry.kind === 'dir')
      const exactDirectory = !target.hasTrailingSlash && target.prefix
        ? directories.find((entry) => entry.name.toLocaleLowerCase() === prefix)
        : undefined
      const candidates = exactDirectory
        ? await api.listFiles({ path: exactDirectory.path, project, showHidden: true })
        : directories.filter((entry) => entry.name.toLocaleLowerCase().startsWith(prefix))
      return candidates
        .filter((entry) => entry.kind === 'dir')
        .map((entry) => absoluteProjectPath(projectRoot, entry.path))
    } : undefined
    const next = await prompt('Codexの作業ディレクトリ（現在のプロジェクト内にある絶対パス。実行中のターンには反映されません）', workingDirectory, getSuggestions)
    const cwd = next?.trim()
    if (!cwd || cwd === workingDirectory) return
    writeCodexWorkingDirectoryOverride(project, selectedThread.thread_id, cwd)
    const nextOverrides = { ...workingDirectoryOverridesRef.current, [selectedThreadStorageKey]: cwd }
    workingDirectoryOverridesRef.current = nextOverrides
    setWorkingDirectoryOverrides(nextOverrides)
    setSelectedThread((current) => current?.thread_id === selectedThread.thread_id ? { ...current, cwd } : current)
    setThreads((current) => current.map((thread) => thread.thread_id === selectedThread.thread_id ? { ...thread, cwd } : thread))
  }, [project, prompt, registeredProjects, selectedThread, selectedThreadStorageKey, workingDirectory])

  const sendAsyncQuestionReplies = useCallback((replies: AsyncQuestionReply[], onResult: (accepted: boolean) => void): boolean => {
    const socket = socketRef.current
    if (replies.length === 0 || !connected || sending || asyncQuestionReplyCallbacksRef.current.size > 0 || !socket || socket.readyState !== WebSocket.OPEN) return false
    const text = asyncQuestionReplyText(replies)
    const requestId = `async-question-${Date.now()}-${++controlRequestSequenceRef.current}`
    const payload = JSON.stringify({ type: 'prompt', text, request_id: requestId, ...(workingDirectoryOverride ? { cwd: workingDirectory } : {}) })
    if (new TextEncoder().encode(payload).byteLength > CODEX_MAX_WS_CLIENT_MESSAGE_BYTES) {
      setError('回答がWebSocketの送信上限（10 MiB）を超えています。短くして再送してください。')
      return false
    }
    asyncQuestionReplyCallbacksRef.current.set(requestId, (accepted) => {
      if (accepted) {
        setAsyncQuestionAcceptedAnswers((current) => {
          const next = new Map(current)
          for (const reply of replies) next.set(reply.questionItemId, reply.answer)
          return next
        })
      }
      onResult(accepted)
    })
    setAsyncQuestionReplyPending(true)
    setSending(true)
    setError(null)
    setPlanPromptTurnId(null)
    try {
      socket.send(payload)
    } catch (sendError) {
      resolveAsyncQuestionReply(requestId, false)
      setError(sendError instanceof Error ? sendError.message : String(sendError))
      setSending(false)
      return false
    }
    window.setTimeout(() => setSending(false), 500)
    return true
  }, [connected, resolveAsyncQuestionReply, sending, workingDirectory, workingDirectoryOverride])

  const sendControl = useCallback((type: string, payload: JsonObject = {}) => {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError('Codexとの接続がありません。再接続してから操作してください。')
      return null
    }
    controlRequestSequenceRef.current += 1
    const requestId = `control-${Date.now()}-${controlRequestSequenceRef.current}`
    setControlBusy(true)
    setError(null)
    socket.send(JSON.stringify({ type, request_id: requestId, ...payload }))
    return requestId
  }, [])

  const changeMode = useCallback((mode: 'plan' | 'default') => {
    if (sendControl('set_mode', { mode })) {
      setPlanPromptTurnId(null)
      setCommandPaletteOpen(false)
    }
  }, [sendControl])

  const changeModel = useCallback((model: string) => {
    if (model && model !== selectedModel) sendControl('set_model', { model })
  }, [selectedModel, sendControl])

  const changeReasoningEffort = useCallback((effort: CodexReasoningEffort) => {
    if (effort && effort !== reasoningEffort) sendControl('set_reasoning_effort', { reasoning_effort: effort })
  }, [reasoningEffort, sendControl])

  const changeApprovalsReviewer = useCallback((reviewer: CodexApprovalsReviewer) => {
    sendControl('set_approvals_reviewer', { approvals_reviewer: reviewer })
  }, [sendControl])

  const toggleCodexNotifications = useCallback(async () => {
    if (codexNotificationsEnabled) {
      setCodexNotificationsEnabled(false)
      writeCodexNotificationsEnabled(false)
      return
    }
    if (typeof Notification === 'undefined') return
    const permission = Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission
    const enabled = permission === 'granted'
    setCodexNotificationsEnabled(enabled)
    writeCodexNotificationsEnabled(enabled)
  }, [codexNotificationsEnabled])

  const handoffToAnotherCodex = useCallback(() => {
    const socket = socketRef.current
    if (!selectedThread || !socket || socket.readyState !== WebSocket.OPEN || handoffPending) return
    const requestId = `handoff-${Date.now()}-${++controlRequestSequenceRef.current}`
    handoffRequestRef.current = requestId
    setHandoffPending(true)
    socket.send(JSON.stringify({ type: 'handoff', request_id: requestId }))
  }, [handoffPending, selectedThread])

  const implementPlan = useCallback((turnId: string) => {
    const latestTurn = turnsRef.current[turnsRef.current.length - 1]
    if (
      planImplementationPendingRef.current
      || (collaborationModeRef.current !== 'plan' && collaborationModeRef.current !== 'default')
      || turnIsActive(turnsRef.current)
      || latestTurn?.id !== turnId
      || latestTurn.status !== 'completed'
    ) return
    if (collaborationModeRef.current === 'plan') {
      planImplementationPendingRef.current = sendControl('set_mode', { mode: 'default' })
      return
    }
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError('Codexとの接続がありません。再接続してから計画を実装してください。')
      return
    }
    planImplementationPendingRef.current = 'prompt'
    setControlBusy(true)
    setError(null)
    setSending(true)
    socket.send(JSON.stringify({
      type: 'prompt',
      text: 'Implement the plan.',
      ...(workingDirectoryOverride ? { cwd: workingDirectory } : {}),
    }))
    window.setTimeout(() => setSending(false), 500)
  }, [sendControl, workingDirectory, workingDirectoryOverride])

  const implementPlanInFreshContext = useCallback((turnId: string) => {
    const latestTurn = turnsRef.current[turnsRef.current.length - 1]
    if (creating || turnIsActive(turnsRef.current) || latestTurn?.id !== turnId || latestTurn.status !== 'completed') return
    const planText = turnPlanText(latestTurn)
    if (!planText) return
    const handoff = {
      type: 'plan_handoff' as const,
      text: `${PLAN_IMPLEMENTATION_CLEAR_CONTEXT_PREFIX}\n\n${planText}`,
      ...(workingDirectoryOverride ? { cwd: workingDirectory } : {}),
    }
    if (planHandoffPayload(handoff) === null) {
      setError(CODEX_PLAN_HANDOFF_TOO_LARGE_ERROR)
      return
    }
    void createThread(handoff)
  }, [createThread, creating, workingDirectory, workingDirectoryOverride])

  const retryInitialPrompt = useCallback(() => {
    const pending = pendingInitialPromptRef.current
    const socket = socketRef.current
    if (
      !pending
      || pending.threadId !== activeThreadIdRef.current
      || pending.inFlight
      || pending.exceedsMessageLimit
      || active
      || !connected
      || !socket
      || socket.readyState !== WebSocket.OPEN
    ) return
    pending.attempted = true
    pending.inFlight = sendPlanHandoff(socket, pending)
    pending.exceedsMessageLimit = !pending.inFlight
    setError(null)
    if (pending.inFlight) {
      setSending(true)
      window.setTimeout(() => setSending(false), 500)
    } else {
      setError(CODEX_PLAN_HANDOFF_TOO_LARGE_ERROR)
    }
  }, [active, connected])

  const openGoalEditor = useCallback(() => {
    setGoalDraft(string(goal?.objective))
    setGoalEditorOpen(true)
    setCommandPaletteOpen(true)
    sendControl('goal_get')
  }, [goal?.objective, sendControl])

  const submitGoal = useCallback(() => {
    if (sendControl('goal_set', { objective: goalDraft })) setCommandPaletteOpen(false)
  }, [goalDraft, sendControl])

  const runSlashCommand = useCallback((text: string): boolean => {
    const command = text.trim()
    if (command === '/plan' || command === '/default') {
      promptHistoryNavigationRef.current = null
      setDraft('')
      changeMode(command.slice(1) as 'plan' | 'default')
      return true
    }
    const goalCommand = command.match(/^\/goal(?:\s+([\s\S]*))?$/)
    if (!goalCommand) return false
    const argument = (goalCommand[1] ?? '').trim()
    promptHistoryNavigationRef.current = null
    setDraft('')
    if (!argument) {
      openGoalEditor()
    } else if (argument === 'pause' || argument === 'resume') {
      sendControl('goal_status', { status: argument === 'pause' ? 'paused' : 'active' })
    } else if (argument === 'clear') {
      sendControl('goal_clear')
    } else {
      sendControl('goal_set', { objective: argument })
    }
    return true
  }, [changeMode, openGoalEditor, sendControl])

  const sendComposer = useCallback(() => {
    if (runSlashCommand(draft)) return
    const sent = sendText(draft, true)
    if (sent) {
      const matchingCommand = CODEX_COMMANDS.find((command) => command.kind === 'prompt' && command.prompt === draft.trim())
      if (matchingCommand) rememberRecentCommand(matchingCommand.id)
    }
  }, [draft, rememberRecentCommand, runSlashCommand, sendText])

  const sendQuickPrompt = useCallback((text: string, commandId: string) => {
    setCommandPaletteOpen(false)
    if (sendText(text, false)) rememberRecentCommand(commandId)
  }, [rememberRecentCommand, sendText])

  const renameSelectedThread = useCallback(async () => {
    if (!selectedThread || renamingThread) return
    const name = await prompt('Codex会話の名前', selectedThread.title)
    if (name === null) return
    const trimmedName = name.trim()
    if (!trimmedName || trimmedName === selectedThread.title) return
    setRenamingThread(true)
    setError(null)
    try {
      await api.renameCodexThread(selectedThread.thread_id, trimmedName, project)
      setThreads((current) => current.map((thread) => thread.thread_id === selectedThread.thread_id ? { ...thread, title: trimmedName } : thread))
      setSelectedThread((current) => current?.thread_id === selectedThread.thread_id ? { ...current, title: trimmedName } : current)
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : String(renameError))
    } finally {
      setRenamingThread(false)
    }
  }, [project, prompt, renamingThread, selectedThread])

  const forkSelectedThread = useCallback(async () => {
    if (!selectedThread || forkingThread || creating || deletingAllThreads) return
    setForkingThread(true)
    setError(null)
    setConversationUnavailable(false)
    try {
      const thread = await api.forkCodexThread(selectedThread.thread_id, workingDirectory || undefined, project)
      setThreads((current) => [thread, ...current.filter((entry) => entry.thread_id !== thread.thread_id)])
      await openThread(thread)
    } catch (forkError) {
      setError(forkError instanceof Error ? forkError.message : String(forkError))
    } finally {
      setForkingThread(false)
    }
  }, [creating, deletingAllThreads, forkingThread, openThread, project, selectedThread, workingDirectory])

  const deleteThread = useCallback(async (thread: CodexThread) => {
    if (deletingThreadId) return
    const accepted = await confirm(
      `「${thread.title || 'New Codex conversation'}」を完全に削除しますか？\nこの操作は取り消せません。派生したCodex会話も削除されます。`,
    )
    if (!accepted) return
    setDeletingThreadId(thread.thread_id)
    setError(null)
    try {
      await api.deleteCodexThread(thread.thread_id, project)
      clearCodexThreadStorage(project, thread.thread_id)
      removeDeletedThread(thread.thread_id)
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : String(deleteError))
    } finally {
      setDeletingThreadId(null)
    }
  }, [confirm, deletingThreadId, project, removeDeletedThread])

  const deleteAllThreads = useCallback(async () => {
    if (deletingAllThreads || deletingThreadId !== null || creating || forkingThread) return
    const accepted = await confirm(
      'このプロジェクトのCodex会話をすべて完全に削除しますか？\nアーカイブ済みと派生会話も対象です。この操作は取り消せません。',
    )
    if (!accepted) return
    setDeletingAllThreads(true)
    setError(null)
    const deletedThreadIds: string[] = []
    try {
      const result = await api.deleteAllCodexThreads(project)
      deletedThreadIds.push(...result.deleted_thread_ids)
      for (const threadId of deletedThreadIds) {
        clearCodexThreadStorage(project, threadId)
      }
      if (result.ok) setThreads([])
      else setError(`${deletedThreadIds.length}件を削除した後、一括削除に失敗しました: ${result.error || '不明なエラー'}`)
    } catch (deleteError) {
      const message = deleteError instanceof Error ? deleteError.message : String(deleteError)
      setError(`一括削除に失敗しました: ${message}`)
    } finally {
      setDeletingAllThreads(false)
      dispatchCodexSessionsDeleted(project, deletedThreadIds)
      await loadThreads(true)
    }
  }, [confirm, creating, deletingAllThreads, deletingThreadId, forkingThread, loadThreads, project])

  const compactThread = useCallback(() => {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN || sending) return
    setCommandPaletteOpen(false)
    setSending(true)
    setError(null)
    socket.send(JSON.stringify({ type: 'compact' }))
    rememberRecentCommand('compact')
    window.setTimeout(() => setSending(false), 500)
  }, [rememberRecentCommand, sending])

  const handleConversationClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (!onFilePathClick || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]')
    if (!anchor || !event.currentTarget.contains(anchor)) return
    const href = anchor.getAttribute('href') ?? ''
    if (href.startsWith('#codex-file:')) {
      event.preventDefault()
      let target: string
      try {
        target = decodeURIComponent(href.slice('#codex-file:'.length))
      } catch {
        setError('このファイルリンクを読み取れませんでした。')
        return
      }
      const openFile = async (projects: Project[]) => {
        const file = codexFileLinkTarget(target, project, projects)
        if (file) {
          onFilePathClick(file.path, codexFileLinkLine(target), file.project)
          return
        }
        const absolutePath = codexFileLinkAbsolutePath(target)
        if (!absolutePath) {
          setError('myboxに登録されたプロジェクト内のファイルだけ開けます。')
          return
        }
        try {
          const worktrees = await api.getGitWorktrees()
          const normalizedPath = normalizeAbsolutePath(absolutePath)
          const matchingWorktrees = worktrees.flatMap((worktree) => {
            const root = normalizeAbsolutePath(worktree.path)
            if (!worktree.exists || worktree.prunable || !root || normalizedPath === root || !normalizedPath?.startsWith(`${root}/`)) return []
            return [{ path: worktree.path, root, relativePath: normalizedPath.slice(root.length + 1) }]
          }).sort((a, b) => b.root.length - a.root.length)
          const worktree = matchingWorktrees[0]
          if (!worktree) {
            setError('ファイルは現在のGitリポジトリのworktree内に見つかりません。')
            return
          }
          let targetProject = projects.find((entry) => normalizeAbsolutePath(entry.path) === worktree.root)
          if (!targetProject) {
            targetProject = await api.createProject(worktree.path)
            setRegisteredProjects((current) => current.some((entry) => entry.name === targetProject?.name)
              ? current
              : [...current, targetProject!])
          }
          onFilePathClick(worktree.relativePath, codexFileLinkLine(target), targetProject.name)
        } catch (openError) {
          setError(openError instanceof Error ? openError.message : String(openError))
        }
      }
      if (registeredProjects.length > 0) {
        void openFile(registeredProjects)
      } else {
        void api.listProjects().then((projects) => {
          setRegisteredProjects(projects)
          void openFile(projects)
        }).catch((loadError) => setError(loadError instanceof Error ? loadError.message : String(loadError)))
      }
      return
    }
    const file = codexFileLinkTarget(href, project, registeredProjects)
    if (!file) return
    event.preventDefault()
    onFilePathClick(file.path, codexFileLinkLine(href), file.project)
  }, [onFilePathClick, project, registeredProjects])

  const interrupt = useCallback(() => {
    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'interrupt' }))
  }, [])

  const respond = useCallback((request: ApprovalRequest, decision: string, answers?: JsonObject) => {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError('Codexとの接続がありません。再接続してから回答してください。')
      return
    }
    setBusyRequests((current) => new Set(current).add(request.request_id))
    socket.send(JSON.stringify({ type: 'respond', request_id: request.request_id, decision, answers }))
  }, [])

  const loadOlder = useCallback(async () => {
    if (!selectedThread || !nextCursor) return
    const openSequence = openSequenceRef.current
    try {
      const history = await api.getCodexThreadHistory(selectedThread.thread_id, { cursor: nextCursor, limit: 50 }, project)
      if (openSequenceRef.current !== openSequence) return
      const element = scrollRef.current
      if (element) scrollAnchorRef.current = { height: element.scrollHeight, top: element.scrollTop }
      const older = history.turns.map((turn) => record(turn) as CodexTurn)
      setTurns((current) => {
        const next = [...older.filter((turn) => !current.some((existing) => existing.id === turn.id)), ...current]
        turnsRef.current = next
        return next
      })
      setNextCursor(history.next_cursor ?? null)
    } catch (loadError) {
      if (openSequenceRef.current !== openSequence) return
      scrollAnchorRef.current = null
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    }
  }, [nextCursor, project, selectedThread])

  const refreshHistory = useCallback(async () => {
    if (!selectedThread || refreshingHistory) return
    const openSequence = openSequenceRef.current
    setRefreshingHistory(true)
    setError(null)
    try {
      const history = await api.getCodexThreadHistory(selectedThread.thread_id, { limit: 50 }, project)
      if (openSequenceRef.current !== openSequence) return
      const refreshedTurns = history.turns.map((turn) => record(turn) as CodexTurn)
      turnsRef.current = refreshedTurns
      setTurns(refreshedTurns)
      setNextCursor(history.next_cursor ?? null)
    } catch (loadError) {
      if (openSequenceRef.current !== openSequence) return
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      if (openSequenceRef.current === openSequence) setRefreshingHistory(false)
    }
  }, [project, refreshingHistory, selectedThread])

  const updateComposerDraft = (value: string, cursor: number) => {
    setDraft(value)
    const beforeCursor = value.slice(0, cursor)
    const match = beforeCursor.match(/(?:^|\s)\$([A-Za-z0-9_-]*)$/)
    if (!match) {
      setSkillQuery(null)
      setSelectedSkillIndex(0)
      return
    }
    const query = match[1]
    const start = cursor - query.length - 1
    setSkillQuery({ start, end: cursor, query })
    setSelectedSkillIndex(0)
  }

  const selectSkillSuggestion = (skill: CodexSkill) => {
    if (!skillQuery) return
    const insertion = `$${skill.name}`
    const nextDraft = `${draft.slice(0, skillQuery.start)}${insertion}${draft.slice(skillQuery.end)}`
    const cursor = skillQuery.start + insertion.length
    setDraft(nextDraft)
    setSkillQuery(null)
    setSelectedSkillIndex(0)
    requestAnimationFrame(() => {
      const composer = composerRef.current
      if (!composer) return
      composer.focus()
      composer.setSelectionRange(cursor, cursor)
    })
  }

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (skillQuery && skillSuggestions.length > 0) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
        setSkillQuery(null)
        setSelectedSkillIndex(0)
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setSelectedSkillIndex((index) => (index + delta + skillSuggestions.length) % skillSuggestions.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        selectSkillSuggestion(skillSuggestions[selectedSkillIndex] ?? skillSuggestions[0])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSkillQuery(null)
        return
      }
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      sendComposer()
      return
    }

    if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return

    const threadId = selectedThread?.thread_id
    if (!threadId) return

    const textarea = event.currentTarget
    const atStart = textarea.selectionStart === 0 && textarea.selectionEnd === 0
    const atEnd = textarea.selectionStart === draft.length && textarea.selectionEnd === draft.length
    let navigation = promptHistoryNavigationRef.current
    if (navigation?.threadId !== threadId) {
      navigation = null
      promptHistoryNavigationRef.current = null
    }

    if (event.key === 'ArrowUp') {
      if (draft && !atStart && !(navigation && atEnd)) return
      if (!navigation) {
        const prompts = [...promptHistory].reverse()
        if (prompts.length === 0) return
        navigation = {
          threadId,
          prompts,
          index: -1,
          draft,
          selectionStart: textarea.selectionStart,
          selectionEnd: textarea.selectionEnd,
        }
        promptHistoryNavigationRef.current = navigation
      }
      event.preventDefault()
      navigation.index = Math.min(navigation.index + 1, navigation.prompts.length - 1)
      const prompt = navigation.prompts[navigation.index]
      setDraft(prompt)
      requestAnimationFrame(() => {
        const composer = composerRef.current
        if (!composer) return
        composer.focus()
        composer.setSelectionRange(prompt.length, prompt.length)
      })
      return
    }

    if (!navigation || !atEnd) return
    event.preventDefault()
    if (navigation.index === 0) {
      const previousDraft = navigation.draft
      const selectionStart = navigation.selectionStart
      const selectionEnd = navigation.selectionEnd
      promptHistoryNavigationRef.current = null
      setDraft(previousDraft)
      requestAnimationFrame(() => {
        const composer = composerRef.current
        if (!composer) return
        composer.focus()
        composer.setSelectionRange(selectionStart, selectionEnd)
      })
      return
    }
    navigation.index -= 1
    const prompt = navigation.prompts[navigation.index]
    setDraft(prompt)
    requestAnimationFrame(() => {
      const composer = composerRef.current
      if (!composer) return
      composer.focus()
      composer.setSelectionRange(prompt.length, prompt.length)
    })
  }

  if (!selectedThread) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="codex-chat-history">
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold">Codex の会話</div>
          </div>
          <Button
            size="icon-xs"
            variant="ghost"
            className="shrink-0 cursor-pointer"
            onClick={() => void toggleCodexNotifications()}
            disabled={typeof Notification === 'undefined' || (!codexNotificationsEnabled && Notification.permission === 'denied')}
            aria-label={codexNotificationsEnabled ? 'デスクトップ通知を無効化' : 'デスクトップ通知を有効化'}
            title={typeof Notification === 'undefined' ? 'このブラウザーはデスクトップ通知に対応していません' : 'Codexのデスクトップ通知'}
          >
            {codexNotificationsEnabled ? <Bell /> : <BellOff />}
          </Button>
          <Button size="xs" className="shrink-0 cursor-pointer" onClick={() => void createThread()} disabled={creating || forkingThread || deletingAllThreads} aria-label="新しいCodex会話">
            {creating ? <Loader2 className="mr-1 size-3 animate-spin" /> : <MessageSquarePlus className="mr-1 size-3" />}
            新規
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="shrink-0 cursor-pointer text-destructive hover:text-destructive"
            onClick={() => void deleteAllThreads()}
            disabled={listLoading || creating || forkingThread || deletingThreadId !== null || deletingAllThreads}
            aria-label="プロジェクトのCodex会話をすべて削除"
            title="アーカイブ済みを含む、このプロジェクトのCodex会話をすべて完全に削除"
          >
            {deletingAllThreads ? <Loader2 className="animate-spin" /> : <Trash2 />}
            {deletingAllThreads ? '削除中…' : '全削除'}
          </Button>
          <Button size="icon-xs" variant="ghost" className="shrink-0 cursor-pointer" onClick={() => void loadThreads()} disabled={listLoading || deletingAllThreads} aria-label="会話履歴を更新">
            <Loader2 className={cn('size-3.5', listLoading && 'animate-spin')} />
          </Button>
        </div>
        {error && <div role="alert" className="m-3 flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
          <span className="min-w-0 flex-1">{error}</span>
          {conversationUnavailable && <Button size="xs" variant="outline" className="shrink-0 cursor-pointer" onClick={() => void createThread()} disabled={creating || forkingThread}>新しい会話を作成</Button>}
        </div>}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {listLoading && threads.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"><Loader2 className="size-4 animate-spin" />会話を読み込み中…</div>
          ) : threads.length === 0 ? (
            <div className="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">Codexの会話履歴はありません。新しい会話を始められます。</div>
          ) : (
            <div className="flex flex-col gap-1">
              {threads.map((thread) => (
                <div key={thread.thread_id} className="group flex min-w-0 items-stretch gap-1 rounded-lg border border-transparent hover:border-border hover:bg-accent/60">
                  <button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 px-3 py-2 text-left" onClick={() => void openThread(thread)}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">{thread.title || 'New Codex conversation'}</span>
                      <CodexThreadStatus status={thread.status} />
                    </span>
                    <span className="line-clamp-2 w-full break-words text-[11px] text-muted-foreground">{thread.preview || 'メッセージなし'}</span>
                    <span className="flex w-full items-center justify-between gap-2 text-[10px] text-muted-foreground">
                      <span>{formatUpdatedAt(thread.updated_at)}</span>
                      <span className="truncate">{thread.model}</span>
                    </span>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="my-1 mr-1 shrink-0 cursor-pointer self-start text-muted-foreground opacity-70 hover:text-destructive sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                    onClick={() => void deleteThread(thread)}
                    disabled={deletingThreadId !== null || deletingAllThreads}
                    aria-label={`会話を削除: ${thread.title || 'New Codex conversation'}`}
                    title="Codex会話を完全に削除"
                  >
                    {deletingThreadId === thread.thread_id ? <Loader2 className="animate-spin" /> : <Trash2 />}
                  </Button>
                </div>
              ))}
            </div>
          )}
          {listTruncated && <p className="px-2 py-3 text-center text-[10px] text-muted-foreground">表示件数の上限に達しました。最近の会話を表示しています。</p>}
        </div>
      </div>
    )
  }

  const sessionThreads = threads.some((thread) => thread.thread_id === selectedThread.thread_id)
    ? threads
    : [selectedThread, ...threads.slice(0, 99)]

  return (
    <div className="codex-chat-conversation flex min-h-0 min-w-0 flex-1 overflow-hidden" data-testid="codex-chat-conversation">
      <aside className="flex w-12 shrink-0 flex-col border-r" aria-label="Codex sessions" data-testid="codex-session-list">
        <div className="flex shrink-0 items-center justify-center gap-0.5 border-b px-1 py-2">
          <div className="flex shrink-0 flex-col items-center gap-0.5">
            <Button size="icon-xs" variant="ghost" className="cursor-pointer" onClick={() => void loadThreads()} disabled={listLoading} aria-label="セッション状態を更新" title="セッション状態を更新">
              <Loader2 className={cn('size-3.5', listLoading && 'animate-spin')} />
            </Button>
            <Button size="icon-xs" variant="ghost" className="cursor-pointer" onClick={() => void createThread()} disabled={creating || forkingThread} aria-label="新しいCodex会話" title="新しいCodex会話">
              {creating ? <Loader2 className="size-3.5 animate-spin" /> : <MessageSquarePlus className="size-3.5" />}
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden p-1">
          {sessionThreads.map((thread) => {
            const status = thread.thread_id === selectedThread.thread_id ? sessionStatus || thread.status : thread.status
            const isSelected = thread.thread_id === selectedThread.thread_id
            return (
              <button
                key={thread.thread_id}
                type="button"
                aria-current={isSelected ? 'true' : undefined}
                className={cn(
                  'mb-1 flex h-10 w-full min-w-0 cursor-pointer items-center justify-center rounded-md p-1 hover:bg-accent/70',
                  isSelected && 'bg-accent text-accent-foreground',
                )}
                title={`${thread.title || 'New Codex conversation'} · ${status}`}
                aria-label={`${thread.title || 'New Codex conversation'} · ${status}`}
                data-testid={`codex-session-${thread.thread_id}`}
                onClick={() => { if (!isSelected) void openThread(thread) }}
              >
                <CodexThreadStatus status={status} compact />
              </button>
            )
          })}
          {sessionThreads.length === 0 && <p className="px-2 py-3 text-center text-[10px] text-muted-foreground">会話なし</p>}
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" onClick={handleConversationClick}>
      <div className="flex shrink-0 items-center gap-2 border-b px-2 py-2">
        <Button size="icon-xs" variant="ghost" className="shrink-0 cursor-pointer" onClick={() => { clearAsyncQuestionReplies(); setAsyncQuestionAcceptedAnswers(new Map()); openSequenceRef.current += 1; if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; reconnectAttemptRef.current = 0; setReconnectAttempt(0); socketRef.current?.close(); socketRef.current = null; setSelectedThread(null); activeThreadIdRef.current = null; onThreadSelected?.(null); void loadThreads() }} aria-label="会話一覧に戻る">
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold" title={selectedThread.title}>{selectedThread.title || 'New Codex conversation'}</div>
          <div className={cn('text-[10px]', connected ? 'text-green-700 dark:text-green-400' : writerConflict ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
            {handoffPending ? 'mybox接続を解除中…'
              : connected ? `接続中${collaborationMode === 'plan' ? ' · Plan mode' : collaborationMode === 'default' ? ' · Default mode' : ''}`
                : delegated ? 'mybox切断済み · 他のCodexへ委譲可能'
                  : writerConflict ? '他のCodexが操作中 · 読み取り専用'
                    : historyLoading ? '履歴を読み込み中…'
                      : socketConnecting && reconnectAttempt > 0 ? `自動再接続中… (${reconnectAttempt}/${CODEX_RECONNECT_DELAYS_MS.length})`
                        : socketConnecting ? '接続中…' : '切断中'}
          </div>
          {workingDirectory && (
            <div className="flex min-w-0 items-center gap-1">
              <div className="truncate text-[10px] text-muted-foreground" title={workingDirectory}>
                作業ディレクトリ: {codexWorkingDirectoryName(workingDirectory)}
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                className="shrink-0 cursor-pointer"
                onClick={() => void changeWorkingDirectory()}
                aria-label="Codexの作業ディレクトリを変更"
                title="Codexの作業ディレクトリを変更"
              >
                <Pencil />
              </Button>
            </div>
          )}
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          className="shrink-0 cursor-pointer"
          onClick={() => void toggleCodexNotifications()}
          disabled={typeof Notification === 'undefined' || (!codexNotificationsEnabled && Notification.permission === 'denied')}
          aria-label={codexNotificationsEnabled ? 'デスクトップ通知を無効化' : 'デスクトップ通知を有効化'}
          title={typeof Notification === 'undefined'
            ? 'このブラウザーはデスクトップ通知に対応していません'
            : Notification.permission === 'denied'
              ? '通知はブラウザーの設定で許可してください'
              : codexNotificationsEnabled ? 'デスクトップ通知を無効化' : 'デスクトップ通知を有効化'}
        >
          {codexNotificationsEnabled ? <Bell /> : <BellOff />}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          className="shrink-0 cursor-pointer"
          onClick={() => void forkSelectedThread()}
          disabled={forkingThread || creating || deletingAllThreads || deletingThreadId !== null}
          aria-label="会話をフォーク"
          title="この会話をフォークして新しい会話を開く"
        >
          {forkingThread ? <Loader2 className="animate-spin" /> : <GitFork />}
        </Button>
        {connected && <Button
          size="icon-xs"
          variant="ghost"
          className="shrink-0 cursor-pointer"
          onClick={handoffToAnotherCodex}
          disabled={handoffPending}
          aria-label="別のCodexへ委譲"
          title="myboxの接続を解放します。進行中のターンは中断しません。"
        >
          {handoffPending ? <Loader2 className="animate-spin" /> : <X />}
        </Button>}
        <Button size="icon-xs" variant="ghost" className="shrink-0 cursor-pointer" onClick={() => void renameSelectedThread()} disabled={renamingThread} aria-label="会話名を変更" title="会話名を変更">
          {renamingThread ? <Loader2 className="animate-spin" /> : <Pencil />}
        </Button>
        {turns.length > 0 && <Button size="icon-xs" variant="ghost" className="shrink-0 cursor-pointer text-muted-foreground hover:text-destructive" onClick={() => void deleteThread(selectedThread)} disabled={deletingThreadId !== null} aria-label="Codex会話を削除" title="Codex会話を完全に削除">
          {deletingThreadId === selectedThread.thread_id ? <Loader2 className="animate-spin" /> : <Trash2 />}
        </Button>}
        {!connected && !historyLoading && !handoffPending && <Button size="icon-xs" variant="ghost" className="shrink-0 cursor-pointer" onClick={() => void openThread(selectedThread, false, true)} aria-label={writerConflict ? 'Codexに再接続（他のCodex終了後）' : delegated ? 'myboxで再接続' : 'Codexに再接続'} title={delegated ? 'myboxでこの会話を再開' : 'Codexに再接続'}><RefreshCw /></Button>}
      </div>
      {delegated && !writerConflict && (
        <div role="status" className="mx-2 mt-2 rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
          myboxの接続を解除しました。この会話を別のCodexアプリから開けます。進行中のターンは中断していません。
        </div>
      )}
      {writerConflict && (
        <div role="status" className="mx-2 mt-2 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
          <p className="min-w-0 flex-1">別のCodexが操作中です。会話履歴は読み取り専用です。元のCodexを終了した後に再接続すると、myboxから操作できます。</p>
          <Button size="xs" variant="outline" className="shrink-0 cursor-pointer" onClick={() => void refreshHistory()} disabled={refreshingHistory}>
            {refreshingHistory ? <Loader2 className="mr-1 size-3 animate-spin" /> : <RefreshCw className="mr-1 size-3" />}
            履歴を更新
          </Button>
        </div>
      )}
      {error && !writerConflict && <div role="alert" className="mx-2 mt-2 flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
        <span className="min-w-0 flex-1">{error}</span>
        {conversationUnavailable && <Button size="xs" variant="outline" className="shrink-0 cursor-pointer" onClick={() => void createThread()} disabled={creating || forkingThread}>新しい会話を作成</Button>}
      </div>}
      <div
        ref={scrollRef}
        className="codex-chat-history min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3"
        onScroll={(event) => {
          const element = event.currentTarget
          scrollToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }}
      >
        {nextCursor && <div className="mb-3 text-center"><Button size="xs" variant="ghost" className="cursor-pointer" onClick={() => void loadOlder()}>以前の会話を読み込む</Button></div>}
        {historyLoading && <div className="py-8 text-center text-xs text-muted-foreground"><Loader2 className="mx-auto mb-2 size-4 animate-spin" />履歴を読み込み中…</div>}
        {!historyLoading && turns.length === 0 && <div className="py-8 text-center text-xs text-muted-foreground">メッセージを入力してCodexとの会話を始めましょう。</div>}
        <div className="flex flex-col gap-4">
          {turns.map((turn) => {
            const items = turn.items ?? []
            return (
              <section key={turn.id} className="flex min-w-0 flex-col gap-3" aria-label="Codex turn">
                {items.map((item, index) => <TurnItem
                  key={item.id || `${turn.id}-${index}`}
                  item={item}
                  transformHref={rewriteCodexLink}
                  answeredQuestions={asyncQuestionAnswers}
                  questionBusy={sending || asyncQuestionReplyPending || !connected}
                  onAnswerQuestions={sendAsyncQuestionReplies}
                />)}
                {Array.isArray(turn.plan) && <TurnPlanProgress plan={turn.plan} explanation={string(turn.planExplanation)} />}
                {activeStatus(turn.status) && <div className="flex items-center gap-2 text-[11px] text-muted-foreground"><Loader2 className="size-3 animate-spin" />Codexが作業中…</div>}
                {(turn.status === 'failed' || turn.status === 'interrupted') && (
                  <div role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
                    <div className="font-medium">{turn.status === 'failed' ? 'Codexの処理が失敗しました' : 'Codexの処理が中断されました'}</div>
                    {turnFailureMessage(turn) && <div className="mt-1 whitespace-pre-wrap break-words">{turnFailureMessage(turn)}</div>}
                  </div>
                )}
                {turn.status === 'completed' && !turnHasVisibleResult(turn) && (
                  <div role="status" className="text-[11px] text-muted-foreground">Codexの処理が完了しました。</div>
                )}
                {turn.id === planPromptTurnId && turn.status === 'completed' && turnHasPlan(turn) && (
                  <div role="group" aria-label="計画の実装" className="rounded-lg border bg-card px-3 py-2.5">
                    <div className="text-xs font-semibold">この計画を実装しますか？</div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="xs" className="cursor-pointer" onClick={() => implementPlan(turn.id)} disabled={!connected || controlBusy || sending || active || creating || turn.id !== turns[turns.length - 1]?.id}>
                        {controlBusy ? <Loader2 className="mr-1 size-3 animate-spin" /> : null}
                        はい、計画を実装
                      </Button>
                      {turnPlanText(turn) && <Button size="xs" variant="outline" className="cursor-pointer" onClick={() => implementPlanInFreshContext(turn.id)} disabled={!connected || controlBusy || sending || active || creating || turn.id !== turns[turns.length - 1]?.id}>
                        {creating ? <Loader2 className="mr-1 size-3 animate-spin" /> : <MessageSquarePlus className="mr-1 size-3" />}
                        新しいコンテキストで実装
                      </Button>}
                      <Button size="xs" variant="outline" className="cursor-pointer" onClick={() => {
                        dismissPlanPrompt(project, selectedThread.thread_id, turn.id)
                        setPlanPromptTurnId(null)
                      }} disabled={controlBusy}>
                        いいえ、Planモードのまま
                      </Button>
                    </div>
                  </div>
                )}
              </section>
            )
          })}
          {initialPromptRetryThreadId === selectedThread.thread_id && (
            <div role="group" aria-label="計画の送信状態" className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2.5 text-xs">
              <span className="min-w-0 flex-1 text-muted-foreground">
                {pendingInitialPromptRef.current?.inFlight || active
                  ? '計画を新しい会話へ送信しています…'
                  : pendingInitialPromptRef.current?.exceedsMessageLimit
                    ? '計画が送信上限を超え、新しい会話へ引き継げませんでした。'
                    : pendingInitialPromptRef.current?.attempted
                      ? '計画を新しい会話へ送信できませんでした。再試行できます。'
                      : '新しい会話へ計画を引き継いでいます…'}
              </span>
              {!pendingInitialPromptRef.current?.exceedsMessageLimit && (
                <Button
                  size="xs"
                  variant="outline"
                  className="cursor-pointer"
                  onClick={retryInitialPrompt}
                  disabled={!connected || active || pendingInitialPromptRef.current?.inFlight || !pendingInitialPromptRef.current?.attempted}
                >
                  {pendingInitialPromptRef.current?.inFlight || (!pendingInitialPromptRef.current?.attempted && creating)
                    ? <Loader2 className="mr-1 size-3 animate-spin" />
                    : null}
                  再試行
                </Button>
              )}
            </div>
          )}
          {pendingRequests.map((request) => <ApprovalRequestView key={request.request_id} request={request} busy={busyRequests.has(request.request_id)} onRespond={respond} />)}
        </div>
      </div>
      {unansweredQuestionIDs.length > 0 && (
        <div role="status" aria-live="polite" className="flex shrink-0 items-center justify-between gap-2 border-t border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <span>{unansweredQuestionIDs.length}件の未回答の質問があります</span>
          <Button size="xs" variant="outline" className="shrink-0 cursor-pointer" onClick={jumpToFirstUnansweredAsyncQuestion}>
            質問を見る
          </Button>
        </div>
      )}
      <div className="shrink-0 border-t px-2 py-1.5">
        <div className="mb-1.5 flex min-w-0 items-center gap-1.5 overflow-x-auto" data-testid="codex-command-strip">
          <label htmlFor="codex-mode-selector" className="sr-only">Codexモード</label>
          <select
            id="codex-mode-selector"
            aria-label="CodexモードまたはGoal管理"
            value={goalEditorOpen ? 'goal' : collaborationMode ?? 'default'}
            onChange={(event) => {
              if (event.target.value === 'goal') openGoalEditor()
              else changeMode(event.target.value === 'plan' ? 'plan' : 'default')
            }}
            disabled={!connected || controlBusy}
            className="h-8 w-24 shrink-0 rounded-md border bg-background px-1.5 text-xs"
            title="Codexモードを切り替え"
          >
            <option value="default">通常</option>
            <option value="plan">Plan</option>
            <option value="goal">Goal</option>
          </select>
          <span className="shrink-0 text-[10px] text-muted-foreground">最近</span>
          {recentCommands.length > 0 ? (
            <div className="codex-recent-command-list flex shrink-0 items-center gap-1" aria-label="最近使ったコマンド">
              {recentCommands.map((command) => (
                <Button
                  key={command.id}
                  size="xs"
                  variant="outline"
                  className="h-8 shrink-0 cursor-pointer px-2 text-[11px]"
                  disabled={!connected || sending || controlBusy}
                  title={command.label}
                  aria-label={`最近使ったコマンド: ${command.label}`}
                  onClick={() => command.kind === 'compact' ? compactThread() : sendQuickPrompt(command.prompt, command.id)}
                >
                  {command.shortLabel}
                </Button>
              ))}
            </div>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">使ったコマンドがここに表示されます</span>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2 rounded-xl border bg-background p-1 focus-within:ring-2 focus-within:ring-ring/30">
          {imageAttachments.length > 0 && <div className="flex flex-wrap gap-2">{imageAttachments.map((image) => <div key={image.id} className="relative"><img src={image.data} alt={image.name} className="h-16 w-16 rounded border object-cover" /><button type="button" aria-label="画像を削除" onClick={() => setImageAttachments((items) => items.filter((item) => item.id !== image.id))} className="absolute -right-1 -top-1 rounded-full bg-background px-1">×</button></div>)}</div>}
          {skillQuery && skillSuggestions.length > 0 && <div role="listbox" aria-label="Agent Skill候補" className="max-h-48 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">{skillSuggestions.map((skill, index) => <button key={`${skill.scope}:${skill.path}`} type="button" role="option" aria-selected={index === selectedSkillIndex} className={cn('flex w-full flex-col items-start rounded px-2 py-1.5 text-left text-xs', index === selectedSkillIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60')} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setSelectedSkillIndex(index)} onClick={() => selectSkillSuggestion(skill)}><span className="font-medium">${skill.name}</span><span className="line-clamp-2 text-muted-foreground">{skill.description}</span></button>)}</div>}
          <div className="flex min-w-0 items-stretch gap-2">
          <textarea
            ref={composerRef}
            value={draft}
            onChange={(event) => updateComposerDraft(event.target.value, event.currentTarget.selectionStart)}
            onClick={(event) => updateComposerDraft(draft, event.currentTarget.selectionStart)}
            onPaste={(event) => {
              setSkillQuery(null)
              const items = Array.from(event.clipboardData.items).filter((item) => item.type.startsWith('image/'))
              if (items.length === 0) return
              event.preventDefault()
              items.forEach((item) => {
                const file = item.getAsFile()
                if (!file) return
                const reader = new FileReader()
                reader.onload = () => { if (typeof reader.result === 'string') setImageAttachments((current) => [...current, { id: crypto.randomUUID(), data: reader.result as string, name: file.name || 'pasted-image' }]) }
                reader.readAsDataURL(file)
              })
            }}
            onKeyDown={onComposerKeyDown}
            placeholder={active ? 'Codexに追加の指示を送信…' : 'Codexにメッセージ…'}
            className="max-h-36 min-h-8 min-w-0 flex-1 resize-y bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
            aria-label="Codexへのメッセージ"
            disabled={!connected}
          />
          <div className="flex shrink-0 flex-col gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              className="shrink-0 cursor-pointer"
              onClick={() => setCommandPaletteOpen(true)}
              aria-label="Codexコマンド"
              title="Codexコマンド"
            >
              <Keyboard />
            </Button>
            {active && <Button size="icon-sm" variant="ghost" className="shrink-0 cursor-pointer text-destructive" onClick={interrupt} disabled={!connected} aria-label="Codexを停止"><Square /></Button>}
              <Button size="icon-sm" className="shrink-0 cursor-pointer" onClick={sendComposer} disabled={(!draft.trim() && imageAttachments.length === 0) || !connected || sending || controlBusy} aria-label={active ? 'Codexに追加指示を送信' : 'Codexに送信'} title={active ? 'Steer' : 'Send'}><Send /></Button>
          </div>
          </div>
        </div>
        {attachmentWarning && <p role="alert" className="mt-1 px-1 text-xs text-destructive">{attachmentWarning}</p>}
      </div>
      <Sheet open={commandPaletteOpen} onOpenChange={(open) => { setCommandPaletteOpen(open); if (!open) setGoalEditorOpen(false) }}>
        <SheetContent side="bottom" className="max-h-[80vh] gap-0 overflow-y-auto p-0" data-testid="codex-command-palette">
          <SheetHeader className="border-b px-4 py-3">
            <SheetTitle>{goalEditorOpen ? 'Codex Goal' : 'Codex コマンド'}</SheetTitle>
            <SheetDescription>{goalEditorOpen ? 'この会話の長期目標を設定・管理します。' : 'モード切替とクイック操作を選べます。'}</SheetDescription>
          </SheetHeader>
          <div className="flex min-w-0 flex-col gap-4 p-4">
            {goalEditorOpen ? (
              <div className="flex flex-col gap-3">
                <label htmlFor="codex-goal-objective" className="text-xs font-semibold">目標</label>
                <textarea
                  id="codex-goal-objective"
                  value={goalDraft}
                  onChange={(event) => setGoalDraft(event.target.value)}
                  placeholder="例: この機能を実装し、必要な確認を終える"
                  maxLength={10000}
                  rows={4}
                  className="min-h-24 resize-y rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                />
                {goal && <p className="text-[11px] text-muted-foreground">状態: {string(goal.status) || 'active'}{typeof goal.tokensUsed === 'number' ? ` · 使用トークン ${goal.tokensUsed}` : ''}</p>}
                <div className="flex flex-wrap justify-end gap-2">
                  {goal && <Button size="xs" variant="outline" className="cursor-pointer" disabled={!connected || controlBusy} onClick={() => sendControl('goal_clear')}>Goalを削除</Button>}
                  {goal && (goal.status === 'active' || goal.status === 'paused') && <Button size="xs" variant="outline" className="cursor-pointer" disabled={!connected || controlBusy} onClick={() => sendControl('goal_status', { status: goal.status === 'paused' ? 'active' : 'paused' })}>{goal.status === 'paused' ? '再開' : '一時停止'}</Button>}
                  <Button size="xs" className="cursor-pointer" disabled={!connected || controlBusy || !goalDraft.trim()} onClick={submitGoal}>{controlBusy ? <Loader2 className="mr-1 size-3 animate-spin" /> : null}{goal ? '目標を更新' : '目標を設定'}</Button>
                </div>
                <Button variant="ghost" size="xs" className="cursor-pointer self-start" onClick={() => setGoalEditorOpen(false)}>コマンド一覧に戻る</Button>
              </div>
            ) : <>
            <div className="flex flex-col gap-2">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">応答設定</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor="codex-model-selector" className="text-xs">モデル</label>
                  <select
                    id="codex-model-selector"
                    aria-label="Codexモデル"
                    value={selectedModel}
                    onChange={(event) => changeModel(event.target.value)}
                    disabled={!connected || controlBusy || modelsLoading || codexModels.length === 0}
                    className="h-8 min-w-0 rounded-md border bg-background px-2 text-xs"
                    title="次のCodex応答に使うモデルを切り替え"
                  >
                    {!selectedModel && <option value="" disabled>{modelsLoading ? 'モデル読込中…' : 'モデルなし'}</option>}
                    {selectedModel && !codexModels.some((model) => model.model === selectedModel) && <option value={selectedModel}>{selectedModel}</option>}
                    {codexModels.map((model) => <option key={model.model} value={model.model} title={model.description}>{model.displayName}</option>)}
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor="codex-reasoning-effort" className="text-xs">Reasoning effort</label>
                  <select
                    id="codex-reasoning-effort"
                    aria-label="Reasoning effort"
                    value={reasoningEffort}
                    onChange={(event) => {
                      if (isCodexReasoningEffort(event.target.value)) changeReasoningEffort(event.target.value)
                    }}
                    disabled={!connected || controlBusy}
                    className="h-8 min-w-0 rounded-md border bg-background px-2 text-xs"
                    title="次のCodex応答で使うReasoning effortを変更"
                  >
                    {!reasoningEffort && <option value="">effort未設定</option>}
                    {reasoningEffort && !isCodexReasoningEffort(reasoningEffort) && <option value={reasoningEffort}>現在値: {reasoningEffort}</option>}
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="xhigh">Extra high</option>
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor="codex-approval-reviewer" className="text-xs">承認モード</label>
                  <select
                    id="codex-approval-reviewer"
                    aria-label="承認モード"
                    value={approvalsReviewer}
                    onChange={(event) => changeApprovalsReviewer(codexApprovalsReviewer(event.target.value))}
                    disabled={!connected || controlBusy}
                    className="h-8 min-w-0 rounded-md border bg-background px-2 text-xs"
                    title="Codexの承認要求を自動レビューするか選択"
                  >
                    <option value="user">手動</option>
                    <option value="auto_review">自動レビュー</option>
                    <option value="guardian_subagent">Guardian</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">会話</p>
              <Button
                variant="outline"
                size="xs"
                className="min-h-8 cursor-pointer justify-start px-2 text-xs"
                disabled={creating || forkingThread}
                onClick={() => {
                  setCommandPaletteOpen(false)
                  void createThread()
                }}
              >
                {creating ? <Loader2 className="mr-2 size-3 animate-spin" /> : <MessageSquarePlus className="mr-2 size-3" />}
                新しい会話
              </Button>
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">モードと目標</p>
              <div className="grid grid-cols-2 gap-1">
                <Button variant={collaborationMode === 'plan' ? 'default' : 'outline'} size="xs" className="min-h-8 cursor-pointer justify-start px-2 text-xs" disabled={!connected || controlBusy} onClick={() => changeMode('plan')}>/plan · 計画</Button>
                <Button variant={collaborationMode === 'default' ? 'default' : 'outline'} size="xs" className="min-h-8 cursor-pointer justify-start px-2 text-xs" disabled={!connected || controlBusy} onClick={() => changeMode('default')}>/default · 通常</Button>
                <Button variant="outline" size="xs" className="min-h-8 cursor-pointer justify-start px-2 text-xs" disabled={!connected || controlBusy} onClick={openGoalEditor}>/goal · 目標を管理</Button>
              </div>
              <p className="text-[10px] text-muted-foreground">承認モードは会話のCodex設定を変更します。入力欄では /goal pause・/goal resume・/goal clear も使えます。</p>
            </div>
            <p className="text-[10px] text-muted-foreground">自動レビューはCodexが承認要求を個別に判断します。サンドボックスの範囲は変わらず、ツールへの回答や入力要求は引き続き表示されます。</p>
            <div className="flex flex-col gap-2">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">クイック操作</p>
              <div className="grid grid-cols-2 gap-1" data-testid="codex-command-palette-prompts">
                {CODEX_COMMANDS.map((command) => (
                  <Button
                    key={command.id}
                    variant="outline"
                    size="xs"
                    className="min-h-8 min-w-0 cursor-pointer justify-start truncate px-2 text-xs"
                    disabled={!connected || sending}
                    title={command.label}
                    onClick={() => command.kind === 'compact' ? compactThread() : sendQuickPrompt(command.prompt, command.id)}
                  >
                    {command.label}
                  </Button>
                ))}
              </div>
            </div>
            </>}
          </div>
        </SheetContent>
      </Sheet>
      </div>
    </div>
  )
}
