import { createHash } from "crypto"
import { nanoid } from "nanoid"
import type Database from "better-sqlite3"

import { getDb } from "@/lib/db"
import type { DataMetricsStoreProvider, ToolLayerInput, ToolLayerProviderContext } from "@/lib/sentiment-agent/tool-layer"
import { aggregateAgentCompliance } from "./rule-evaluations-store"
import { normalizeSentimentConversation, normalizeSentimentDetail } from "./normalizers"
import { createInMemorySentimentDataStore, createSentimentDataStoreProvider } from "./store"
import type {
  InMemorySentimentDataStore,
  NormalizedSentimentConversation,
  NormalizedSentimentDetail,
  RawSentimentConversation,
  RawSentimentDetail,
  SentimentFrtReportInput,
  SentimentRawIngestMeta,
  SentimentRawReportInput,
} from "./types"

interface SentimentConversationRow {
  account: string
  conversation_id: string
  title: string
  event_time_raw: string
  event_time_local_ms: number | null
  local_date: string
  agent: string
  team: string
  duration_seconds: number | null
  first_response_time_seconds: number | null
  legacy_sentiment_label: string
  legacy_sentiment_score: number | null
  legacy_quality_score: number | null
  legacy_performance_score: number | null
  category_json: string
}

interface SentimentTurnRow {
  account: string
  conversation_id: string
  turn_index: number
  role: string
  text: string
  time_raw: string
  legacy_sentiment_label: string
  legacy_sentiment_score: number | null
  label_sub_words_json: string
}

interface SentimentFrtReportRow {
  account: string
  window_start: string
  window_end: string
  sla_compliance_rate: number | null
  avg_response_time_seconds: number | null
  sla_breaches: number | null
}

export interface SqliteSentimentDataStore extends InMemorySentimentDataStore {
  db: Database.Database
  ingestRawReport(input: SentimentRawReportInput): void
}

function nowIso(): string {
  return new Date().toISOString()
}

function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? {})).digest("hex")
}

function jsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

function createFetchRecord(
  db: Database.Database,
  meta: SentimentRawIngestMeta,
  itemCount: number
): string {
  const id = nanoid()
  db.prepare(`
    INSERT INTO sentiment_raw_fetches (
      id,
      source,
      account,
      window_start,
      window_end,
      timezone,
      request_params_json,
      status,
      item_count,
      fetched_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, 'success', ?, ?)
  `).run(
    id,
    meta.source,
    meta.account,
    meta.windowStart,
    meta.windowEnd,
    meta.timezone ?? "UTC",
    JSON.stringify(meta.requestParams ?? {}),
    itemCount,
    meta.fetchedAt ?? nowIso()
  )
  return id
}

function insertRawReport(
  db: Database.Database,
  input: SentimentRawReportInput
): void {
  const hash = requestHash({
    source: input.source,
    account: input.account,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    requestParams: input.requestParams ?? {},
  })
  const fetchId = createFetchRecord(db, {
    source: input.source,
    account: input.account,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    timezone: input.timezone,
    requestParams: {
      ...(input.requestParams ?? {}),
      requestHash: hash,
    },
    fetchedAt: input.fetchedAt,
  }, 1)

  db.prepare(`
    INSERT INTO sentiment_raw_reports (
      id,
      fetch_id,
      source,
      account,
      window_start,
      window_end,
      request_hash,
      raw_json,
      fetched_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, account, window_start, window_end, request_hash) DO UPDATE SET
      fetch_id = excluded.fetch_id,
      raw_json = excluded.raw_json,
      fetched_at = excluded.fetched_at
  `).run(
    nanoid(),
    fetchId,
    input.source,
    input.account,
    input.windowStart,
    input.windowEnd,
    hash,
    JSON.stringify(input.raw ?? null),
    input.fetchedAt ?? nowIso()
  )
}

function defaultMeta(source: string, rows: Array<RawSentimentConversation | RawSentimentDetail>): SentimentRawIngestMeta {
  const first = rows[0] ?? {}
  const account = typeof first.account === "string" ? first.account : ""
  return {
    source,
    account,
    windowStart: "",
    windowEnd: "",
    timezone: "UTC",
  }
}

function insertConversation(
  db: Database.Database,
  conversation: NormalizedSentimentConversation
): void {
  db.prepare(`
    INSERT INTO sentiment_conversations (
      id,
      account,
      conversation_id,
      title,
      event_time_raw,
      event_time_local_ms,
      local_date,
      agent,
      agent_normalized,
      team,
      team_normalized,
      phone_masked,
      phone_hash,
      areas,
      duration_seconds,
      first_response_time_seconds,
      legacy_sentiment_label,
      legacy_sentiment_score,
      legacy_quality_score,
      legacy_performance_score,
      category_json,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account, conversation_id) DO UPDATE SET
      title = excluded.title,
      event_time_raw = excluded.event_time_raw,
      event_time_local_ms = excluded.event_time_local_ms,
      local_date = excluded.local_date,
      agent = excluded.agent,
      agent_normalized = excluded.agent_normalized,
      team = excluded.team,
      team_normalized = excluded.team_normalized,
      phone_masked = excluded.phone_masked,
      phone_hash = excluded.phone_hash,
      areas = excluded.areas,
      duration_seconds = excluded.duration_seconds,
      first_response_time_seconds = excluded.first_response_time_seconds,
      legacy_sentiment_label = excluded.legacy_sentiment_label,
      legacy_sentiment_score = excluded.legacy_sentiment_score,
      legacy_quality_score = excluded.legacy_quality_score,
      legacy_performance_score = excluded.legacy_performance_score,
      category_json = excluded.category_json,
      updated_at = excluded.updated_at
  `).run(
    `${conversation.account}:${conversation.conversationId}`,
    conversation.account,
    conversation.conversationId,
    conversation.title,
    conversation.eventTimeRaw,
    conversation.eventTimeLocalMs,
    conversation.localDate,
    conversation.agent,
    conversation.agentNormalized,
    conversation.team,
    conversation.teamNormalized,
    conversation.phoneMasked,
    conversation.phoneHash,
    conversation.areas,
    conversation.durationSeconds,
    conversation.firstResponseTimeSeconds,
    conversation.legacySentimentLabel,
    conversation.legacySentimentScore,
    conversation.legacyQualityScore,
    conversation.legacyPerformanceScore,
    JSON.stringify(conversation.category),
    nowIso()
  )
}

function insertDetail(db: Database.Database, detail: NormalizedSentimentDetail): void {
  const insert = db.prepare(`
    INSERT INTO sentiment_turns (
      id,
      account,
      conversation_id,
      turn_index,
      role,
      text,
      text_masked,
      time_raw,
      time_offset_seconds,
      legacy_sentiment_label,
      legacy_sentiment_score,
      label_sub_words_json,
      updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account, conversation_id, turn_index) DO UPDATE SET
      role = excluded.role,
      text = excluded.text,
      text_masked = excluded.text_masked,
      time_raw = excluded.time_raw,
      time_offset_seconds = excluded.time_offset_seconds,
      legacy_sentiment_label = excluded.legacy_sentiment_label,
      legacy_sentiment_score = excluded.legacy_sentiment_score,
      label_sub_words_json = excluded.label_sub_words_json,
      updated_at = excluded.updated_at
  `)

  const replaceTurns = db.transaction(() => {
    db.prepare("DELETE FROM sentiment_turns WHERE account = ? AND conversation_id = ?")
      .run(detail.account, detail.conversationId)
    for (const turn of detail.turns) {
      insert.run(
        `${detail.account}:${detail.conversationId}:${turn.turnIndex}`,
        detail.account,
        detail.conversationId,
        turn.turnIndex,
        turn.role,
        turn.text,
        turn.textMasked,
        turn.timeRaw,
        turn.timeOffsetSeconds,
        turn.legacySentimentLabel,
        turn.legacySentimentScore,
        JSON.stringify(turn.labelSubWords),
        nowIso()
      )
    }
  })

  replaceTurns()
}

function loadMemoryStore(db: Database.Database): InMemorySentimentDataStore {
  const memory = createInMemorySentimentDataStore()
  const conversationRows = db
    .prepare("SELECT * FROM sentiment_conversations ORDER BY event_time_local_ms ASC")
    .all() as SentimentConversationRow[]
  memory.ingestConversations(conversationRows.map((row): RawSentimentConversation => ({
    conversation_id: row.conversation_id,
    account: row.account,
    conversation_title: row.title,
    date: row.event_time_raw,
    agent: row.agent,
    team: row.team,
    duration: row.duration_seconds,
    sentiment: row.legacy_sentiment_label,
    score: row.legacy_sentiment_score,
    category: jsonArray(row.category_json),
    frt: row.first_response_time_seconds,
    agent_quality_score: row.legacy_quality_score,
    agent_performance_score: row.legacy_performance_score,
  })))

  const turnRows = db
    .prepare("SELECT * FROM sentiment_turns ORDER BY account ASC, conversation_id ASC, turn_index ASC")
    .all() as SentimentTurnRow[]
  const groupedTurns = new Map<string, SentimentTurnRow[]>()
  for (const row of turnRows) {
    const key = `${row.account}:${row.conversation_id}`
    groupedTurns.set(key, [...(groupedTurns.get(key) ?? []), row])
  }
  memory.ingestDetails(Array.from(groupedTurns.values()).map((rows): RawSentimentDetail => ({
    account: rows[0]?.account ?? "",
    conversation_id: rows[0]?.conversation_id ?? "",
    message: rows.map((row) => ({
      event: row.role,
      text: row.text,
      time: row.time_raw,
      label: row.legacy_sentiment_label,
      score: row.legacy_sentiment_score,
      label_sub_words: jsonArray(row.label_sub_words_json),
    })),
  })))

  const frtRows = db
    .prepare("SELECT * FROM sentiment_frt_reports ORDER BY window_start ASC")
    .all() as SentimentFrtReportRow[]
  for (const row of frtRows) {
    memory.ingestFrtReport({
      account: row.account,
      windowStart: row.window_start,
      windowEnd: row.window_end,
      raw: {
        sla_compliance_rate: row.sla_compliance_rate,
        agv_response_time: row.avg_response_time_seconds,
        sla_breaches: row.sla_breaches,
      },
    })
  }

  return memory
}

const COMPLIANCE_METRIC_IDS = new Set([
  "agent_overall_compliance_rate",
  "agent_rule_compliance_rate",
])

// 当查询请求合规率指标时，从 sentiment_rule_evaluations 聚合每个坐席的
// 整体合规率并注入到内存 store，使排名/排序可用真实评估数据。
function applyComplianceLookup(
  store: InMemorySentimentDataStore,
  input: ToolLayerInput,
  context: ToolLayerProviderContext
): void {
  if (!store.setComplianceLookup) return
  const query = input as {
    metrics?: string[]
    sort?: { metric?: string }
    scope?: { account?: string | null }
    window?: { start?: string; end?: string }
  }
  const requested = [...(query.metrics ?? []), query.sort?.metric ?? ""]
  if (!requested.some((id) => COMPLIANCE_METRIC_IDS.has(id))) return

  const account = query.scope?.account ?? context.account ?? ""
  const windowStart = query.window?.start ?? ""
  const windowEnd = query.window?.end ?? ""
  if (!account || !windowStart || !windowEnd) return

  const aggregates = aggregateAgentCompliance(account, windowStart, windowEnd)
  store.setComplianceLookup(
    aggregates.map((a) => ({ agent: a.agent, overallComplianceRate: a.overallComplianceRate }))
  )
}

export function createSqliteSentimentDataStore(database: Database.Database = getDb()): SqliteSentimentDataStore {
  return {
    db: database,
    ingestConversations(rows: RawSentimentConversation[], meta?: SentimentRawIngestMeta): void {
      const ingestMeta = meta ?? defaultMeta("sentimentSearch", rows)
      const fetchId = createFetchRecord(database, ingestMeta, rows.length)
      const ingest = database.transaction(() => {
        for (const row of rows) {
          const normalized = normalizeSentimentConversation({ ...row, account: ingestMeta.account || row.account })
          database.prepare(`
            INSERT INTO sentiment_raw_conversations (
              id,
              fetch_id,
              source,
              account,
              conversation_id,
              window_start,
              window_end,
              raw_json,
              fetched_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source, account, conversation_id) DO UPDATE SET
              fetch_id = excluded.fetch_id,
              window_start = excluded.window_start,
              window_end = excluded.window_end,
              raw_json = excluded.raw_json,
              fetched_at = excluded.fetched_at
          `).run(
            nanoid(),
            fetchId,
            ingestMeta.source,
            normalized.account || ingestMeta.account,
            normalized.conversationId,
            ingestMeta.windowStart,
            ingestMeta.windowEnd,
            JSON.stringify(row),
            ingestMeta.fetchedAt ?? nowIso()
          )
          insertConversation(database, normalized)
        }
      })
      ingest()
    },
    ingestDetails(rows: RawSentimentDetail[], meta?: SentimentRawIngestMeta): void {
      const ingestMeta = meta ?? defaultMeta("sentimentDetail", rows)
      const fetchId = createFetchRecord(database, ingestMeta, rows.length)
      const ingest = database.transaction(() => {
        for (const row of rows) {
          const normalized = normalizeSentimentDetail({ ...row, account: ingestMeta.account || row.account })
          database.prepare(`
            INSERT INTO sentiment_raw_details (
              id,
              fetch_id,
              source,
              account,
              conversation_id,
              window_start,
              window_end,
              raw_json,
              fetched_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source, account, conversation_id) DO UPDATE SET
              fetch_id = excluded.fetch_id,
              window_start = excluded.window_start,
              window_end = excluded.window_end,
              raw_json = excluded.raw_json,
              fetched_at = excluded.fetched_at
          `).run(
            nanoid(),
            fetchId,
            ingestMeta.source,
            normalized.account || ingestMeta.account,
            normalized.conversationId,
            ingestMeta.windowStart,
            ingestMeta.windowEnd,
            JSON.stringify(row),
            ingestMeta.fetchedAt ?? nowIso()
          )
          insertDetail(database, normalized)
        }
      })
      ingest()
    },
    ingestFrtReport(input: SentimentFrtReportInput): void {
      insertRawReport(database, {
        source: "sentiment_frt_report",
        account: input.account,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        raw: input.raw,
      })
      database.prepare(`
        INSERT INTO sentiment_frt_reports (
          id,
          account,
          window_start,
          window_end,
          sla_compliance_rate,
          avg_response_time_seconds,
          sla_breaches,
          raw_json,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account, window_start, window_end) DO UPDATE SET
          sla_compliance_rate = excluded.sla_compliance_rate,
          avg_response_time_seconds = excluded.avg_response_time_seconds,
          sla_breaches = excluded.sla_breaches,
          raw_json = excluded.raw_json,
          updated_at = excluded.updated_at
      `).run(
        `${input.account}:${input.windowStart}:${input.windowEnd}`,
        input.account,
        input.windowStart,
        input.windowEnd,
        input.raw.sla_compliance_rate,
        input.raw.agv_response_time,
        input.raw.sla_breaches,
        JSON.stringify(input.raw),
        nowIso()
      )
    },
    ingestRawReport(input: SentimentRawReportInput): void {
      insertRawReport(database, input)
    },
    queryMetrics(input, context) {
      const store = loadMemoryStore(database)
      applyComplianceLookup(store, input, context)
      return store.queryMetrics(input, context)
    },
    queryConversations(input, context) {
      return loadMemoryStore(database).queryConversations(input, context)
    },
    createProvider(): DataMetricsStoreProvider {
      const store = loadMemoryStore(database)
      const provider = createSentimentDataStoreProvider(store)
      return {
        queryMetrics(input, context) {
          applyComplianceLookup(store, input, context)
          return provider.queryMetrics(input, context)
        },
        queryConversations: provider.queryConversations,
      }
    },
  }
}
