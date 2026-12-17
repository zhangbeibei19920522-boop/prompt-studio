import { getDb } from "@/lib/db"

export interface AgentTurn {
  conversationId: string
  turnId: string
  turnIndex: number
  role: string
  text: string
  textMasked: string
  timeRaw: string
}

export interface AgentTurnConversation {
  conversationId: string
  eventTimeRaw: string
  turns: AgentTurn[]
}

export interface QueryAgentTurnsInput {
  account: string
  agent: string
  windowStartMs?: number | null
  windowEndMs?: number | null
  /** Max conversations returned (most recent first). */
  conversationLimit?: number
}

interface JoinedTurnRow {
  conversation_id: string
  event_time_raw: string
  event_time_local_ms: number | null
  id: string
  turn_index: number
  role: string
  text: string
  text_masked: string
  time_raw: string
}

/**
 * Fetch an agent's conversation turns within a time window, grouped by
 * conversation. Turns from sentiment_turns are joined to sentiment_conversations
 * (which carries the agent + event time). Used by the offline rule-evaluation
 * job to judge whether an agent's utterances violate a training rule.
 *
 * This is the turn-level evidence interface reserved in the diagnosis plan; it
 * is intentionally not wired into the interactive agent chain (turn-by-turn LLM
 * judging over the full corpus would be too slow for a live request).
 */
export function queryAgentTurns(input: QueryAgentTurnsInput): AgentTurnConversation[] {
  const db = getDb()
  const clauses = ["c.account = ?", "c.agent = ?"]
  const params: (string | number)[] = [input.account, input.agent]

  if (typeof input.windowStartMs === "number") {
    clauses.push("c.event_time_local_ms >= ?")
    params.push(input.windowStartMs)
  }
  if (typeof input.windowEndMs === "number") {
    clauses.push("c.event_time_local_ms <= ?")
    params.push(input.windowEndMs)
  }

  const rows = db
    .prepare(`
      SELECT
        c.conversation_id AS conversation_id,
        c.event_time_raw AS event_time_raw,
        c.event_time_local_ms AS event_time_local_ms,
        t.id AS id,
        t.turn_index AS turn_index,
        t.role AS role,
        t.text AS text,
        t.text_masked AS text_masked,
        t.time_raw AS time_raw
      FROM sentiment_turns t
      JOIN sentiment_conversations c
        ON c.account = t.account AND c.conversation_id = t.conversation_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY c.event_time_local_ms DESC, c.conversation_id ASC, t.turn_index ASC
    `)
    .all(...params) as JoinedTurnRow[]

  const grouped = new Map<string, AgentTurnConversation>()
  const order: string[] = []
  for (const row of rows) {
    let group = grouped.get(row.conversation_id)
    if (!group) {
      group = { conversationId: row.conversation_id, eventTimeRaw: row.event_time_raw, turns: [] }
      grouped.set(row.conversation_id, group)
      order.push(row.conversation_id)
    }
    group.turns.push({
      conversationId: row.conversation_id,
      turnId: row.id,
      turnIndex: row.turn_index,
      role: row.role,
      text: row.text,
      textMasked: row.text_masked,
      timeRaw: row.time_raw,
    })
  }

  const conversations = order.map((id) => grouped.get(id)!)
  return typeof input.conversationLimit === "number"
    ? conversations.slice(0, input.conversationLimit)
    : conversations
}

/** Distinct agents that have at least one conversation in the window. */
export function listAgentsInWindow(
  account: string,
  windowStartMs?: number | null,
  windowEndMs?: number | null
): string[] {
  const db = getDb()
  const clauses = ["account = ?", "agent != ''"]
  const params: (string | number)[] = [account]
  if (typeof windowStartMs === "number") {
    clauses.push("event_time_local_ms >= ?")
    params.push(windowStartMs)
  }
  if (typeof windowEndMs === "number") {
    clauses.push("event_time_local_ms <= ?")
    params.push(windowEndMs)
  }
  const rows = db
    .prepare(`SELECT DISTINCT agent FROM sentiment_conversations WHERE ${clauses.join(" AND ")} ORDER BY agent`)
    .all(...params) as { agent: string }[]
  return rows.map((row) => row.agent)
}
