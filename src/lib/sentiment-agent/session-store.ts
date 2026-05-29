import { nanoid } from "nanoid"

import { getDb } from "@/lib/db"
import type {
  RuntimePlannerThreadContext,
  SentimentRuntimeResult,
} from "@/lib/sentiment-agent/runtime"

export type SentimentAgentSessionStatus = "active" | "ended"
export type SentimentAgentMessageRole = "user" | "assistant"

export interface SentimentAgentSession {
  id: string
  projectName: string
  account: string
  title: string
  status: SentimentAgentSessionStatus
  plannerThreadContext?: RuntimePlannerThreadContext
  lastActivityAt: string
  endedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface SentimentAgentMessage {
  id: string
  sessionId: string
  role: SentimentAgentMessageRole
  content: string
  runtimeResult: Partial<SentimentRuntimeResult> | null
  createdAt: string
}

export interface SentimentAgentSessionSummary extends SentimentAgentSession {
  messageCount: number
  lastMessagePreview: string
}

interface SentimentAgentSessionRow {
  id: string
  project_name: string
  account: string
  title: string
  status: SentimentAgentSessionStatus
  planner_context_json: string | null
  last_activity_at: string
  ended_at: string | null
  created_at: string
  updated_at: string
}

interface SentimentAgentMessageRow {
  id: string
  session_id: string
  role: SentimentAgentMessageRole
  content: string
  runtime_result_json: string | null
  created_at: string
}

interface SentimentAgentSessionSummaryRow extends SentimentAgentSessionRow {
  message_count: number
  last_message_content: string | null
}

function nowIso(): string {
  return new Date().toISOString()
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null

  try {
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

function serializeJson(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

function compactPreview(content: string, maxLength = 80): string {
  const normalized = content.replace(/\s+/g, " ").trim()
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength)}...`
}

function mapSessionRow(row: SentimentAgentSessionRow): SentimentAgentSession {
  const plannerThreadContext = parseJson<RuntimePlannerThreadContext>(row.planner_context_json)
  return {
    id: row.id,
    projectName: row.project_name,
    account: row.account,
    title: row.title,
    status: row.status,
    plannerThreadContext: plannerThreadContext ?? undefined,
    lastActivityAt: row.last_activity_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapSessionSummaryRow(row: SentimentAgentSessionSummaryRow): SentimentAgentSessionSummary {
  return {
    ...mapSessionRow(row),
    messageCount: row.message_count,
    lastMessagePreview: compactPreview(row.last_message_content ?? ""),
  }
}

function mapMessageRow(row: SentimentAgentMessageRow): SentimentAgentMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    runtimeResult: parseJson<Partial<SentimentRuntimeResult>>(row.runtime_result_json),
    createdAt: row.created_at,
  }
}

export function findSentimentAgentSessionById(id: string): SentimentAgentSession | null {
  const row = getDb()
    .prepare("SELECT * FROM sentiment_agent_sessions WHERE id = ?")
    .get(id) as SentimentAgentSessionRow | undefined

  return row ? mapSessionRow(row) : null
}

export function listSentimentAgentSessions(data: {
  account?: string
  limit?: number
} = {}): SentimentAgentSessionSummary[] {
  const limit = Math.min(Math.max(data.limit ?? 30, 1), 100)
  const filters: string[] = []
  const params: unknown[] = []

  if (data.account && data.account.trim().length > 0) {
    filters.push("s.account = ?")
    params.push(data.account.trim())
  }

  params.push(limit)
  const rows = getDb()
    .prepare(`
      SELECT
        s.*,
        (
          SELECT COUNT(*)
          FROM sentiment_agent_messages m
          WHERE m.session_id = s.id
        ) AS message_count,
        (
          SELECT m.content
          FROM sentiment_agent_messages m
          WHERE m.session_id = s.id
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 1
        ) AS last_message_content
      FROM sentiment_agent_sessions s
      ${filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : ""}
      ORDER BY s.last_activity_at DESC, s.created_at DESC
      LIMIT ?
    `)
    .all(...params) as SentimentAgentSessionSummaryRow[]

  return rows.map(mapSessionSummaryRow)
}

export function createSentimentAgentSession(data: {
  id?: string
  projectName?: string
  account?: string
  title?: string
  plannerThreadContext?: RuntimePlannerThreadContext
  now?: string
}): SentimentAgentSession {
  const id = data.id ?? nanoid()
  const now = data.now ?? nowIso()
  getDb()
    .prepare(`
      INSERT INTO sentiment_agent_sessions (
        id,
        project_name,
        account,
        title,
        status,
        planner_context_json,
        last_activity_at,
        ended_at,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, 'active', ?, ?, NULL, ?, ?)
    `)
    .run(
      id,
      data.projectName ?? "",
      data.account ?? "",
      data.title ?? "Sentiment Agent 对话",
      serializeJson(data.plannerThreadContext),
      now,
      now,
      now
    )

  const session = findSentimentAgentSessionById(id)
  if (!session) {
    throw new Error(`Failed to create sentiment agent session: ${id}`)
  }
  return session
}

export function updateSentimentAgentSessionActivity(data: {
  id: string
  plannerThreadContext?: RuntimePlannerThreadContext
  now?: string
}): SentimentAgentSession | null {
  const now = data.now ?? nowIso()
  getDb()
    .prepare(`
      UPDATE sentiment_agent_sessions
      SET
        status = 'active',
        planner_context_json = COALESCE(?, planner_context_json),
        last_activity_at = ?,
        ended_at = NULL,
        updated_at = ?
      WHERE id = ?
    `)
    .run(serializeJson(data.plannerThreadContext), now, now, data.id)

  return findSentimentAgentSessionById(data.id)
}

export function endSentimentAgentSession(
  id: string,
  now = nowIso()
): SentimentAgentSession | null {
  getDb()
    .prepare(`
      UPDATE sentiment_agent_sessions
      SET status = 'ended', ended_at = ?, updated_at = ?
      WHERE id = ?
    `)
    .run(now, now, id)

  return findSentimentAgentSessionById(id)
}

export function createSentimentAgentMessage(data: {
  id?: string
  sessionId: string
  role: SentimentAgentMessageRole
  content: string
  runtimeResult?: Partial<SentimentRuntimeResult>
  now?: string
}): SentimentAgentMessage {
  const id = data.id ?? nanoid()
  const now = data.now ?? nowIso()
  getDb()
    .prepare(`
      INSERT INTO sentiment_agent_messages (
        id,
        session_id,
        role,
        content,
        runtime_result_json,
        created_at
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      data.sessionId,
      data.role,
      data.content,
      serializeJson(data.runtimeResult),
      now
    )

  const row = getDb()
    .prepare("SELECT * FROM sentiment_agent_messages WHERE id = ?")
    .get(id) as SentimentAgentMessageRow | undefined
  if (!row) {
    throw new Error(`Failed to create sentiment agent message: ${id}`)
  }
  return mapMessageRow(row)
}

export function findSentimentAgentMessagesBySession(sessionId: string): SentimentAgentMessage[] {
  const rows = getDb()
    .prepare(`
      SELECT *
      FROM sentiment_agent_messages
      WHERE session_id = ?
      ORDER BY created_at ASC, id ASC
    `)
    .all(sessionId) as SentimentAgentMessageRow[]

  return rows.map(mapMessageRow)
}
