import type {
  DataMetricsStoreProvider,
  ToolLayerInput,
  ToolLayerProviderContext,
  ToolLayerProviderResult,
} from "@/lib/sentiment-agent/tool-layer"
import { normalizeSentimentConversation, normalizeSentimentDetail, parseLocalDateTimeMs } from "./normalizers"
import type {
  InMemorySentimentDataStore,
  NormalizedSentimentConversation,
  NormalizedSentimentDetail,
  NormalizedSentimentTurn,
  RawSentimentConversation,
  RawSentimentDetail,
  SentimentConversationQuery,
  SentimentFrtReportInput,
  SentimentMetricQuery,
} from "./types"

const DEFAULT_FRT_BREACH_SECONDS = 30

interface StoredFrtReport {
  account: string
  windowStart: string
  windowEnd: string
  slaComplianceRate: number | null
  avgResponseTimeSeconds: number | null
  slaBreaches: number | null
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function round(value: number, decimals = 3): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

function average(values: Array<number | null>): number | null {
  const usable = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
  if (usable.length === 0) return null
  return round(usable.reduce((sum, value) => sum + value, 0) / usable.length)
}

function queryWindowMs(query: SentimentMetricQuery | SentimentConversationQuery): { start: number | null; end: number | null } {
  return {
    start: parseLocalDateTimeMs(query.window?.start),
    end: parseLocalDateTimeMs(query.window?.end),
  }
}

function inWindow(conversation: NormalizedSentimentConversation, query: SentimentMetricQuery | SentimentConversationQuery): boolean {
  const { start, end } = queryWindowMs(query)
  if (conversation.eventTimeLocalMs === null) return false
  if (start !== null && conversation.eventTimeLocalMs < start) return false
  if (end !== null && conversation.eventTimeLocalMs >= end) return false
  return true
}

function inScope(conversation: NormalizedSentimentConversation, query: SentimentMetricQuery | SentimentConversationQuery, fallbackAccount?: string): boolean {
  const scope = query.scope ?? {}
  const account = scope.account ?? fallbackAccount
  if (account && conversation.account !== account) return false
  if (scope.team && conversation.team !== scope.team) return false
  if (scope.agent && conversation.agent !== scope.agent) return false
  return true
}

function isNegative(conversation: NormalizedSentimentConversation): boolean {
  return conversation.legacySentimentLabel === "negative"
}

function isFrtBreach(conversation: NormalizedSentimentConversation): boolean {
  return (conversation.firstResponseTimeSeconds ?? 0) > DEFAULT_FRT_BREACH_SECONDS
}

function buildRiskTags(conversation: NormalizedSentimentConversation): string[] {
  const tags: string[] = []
  if (isNegative(conversation)) tags.push("negative_emotion")
  if (isFrtBreach(conversation)) tags.push("frt_breach")
  return tags
}

function isUnresolvedTeam(value: string | null | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase()
  return !normalized || normalized === "unassigned" || normalized === "unknown" || normalized === "n/a" || normalized === "na"
}

function teamFields(rawTeam: string | null | undefined): {
  team: string | null
  teamRaw: string
  teamStatus: "resolved" | "unresolved"
  teamExplanation?: string
} {
  const teamRaw = (rawTeam ?? "").trim()
  if (isUnresolvedTeam(teamRaw)) {
    return {
      team: null,
      teamRaw: teamRaw || "Unassigned",
      teamStatus: "unresolved",
      teamExplanation: "上游会话和坐席报表返回未分配团队值，不能视为正式团队名称。",
    }
  }

  return {
    team: teamRaw,
    teamRaw,
    teamStatus: "resolved",
  }
}

function knownAgentCount(conversations: NormalizedSentimentConversation[]): number {
  return new Set(conversations.map((conversation) => conversation.agent).filter(Boolean)).size
}

function summarizeOverview(
  conversations: NormalizedSentimentConversation[],
  frtReport?: StoredFrtReport,
  scopedConversations: NormalizedSentimentConversation[] = conversations
) {
  const negativeCount = conversations.filter(isNegative).length
  const qualityAvg = average(conversations.map((conversation) => conversation.legacyQualityScore))
  const activeAgentCount = knownAgentCount(conversations)

  return {
    conversationCount: conversations.length,
    activeAgentCount,
    knownAgentCount: knownAgentCount(scopedConversations),
    negativeRate: conversations.length ? round(negativeCount / conversations.length) : 0,
    serviceQualityAvg: qualityAvg,
    frtSlaComplianceRate: frtReport?.slaComplianceRate ?? null,
    frtAvgResponseTimeSeconds: frtReport?.avgResponseTimeSeconds ?? average(conversations.map((conversation) => conversation.firstResponseTimeSeconds)),
    frtSlaBreaches: frtReport?.slaBreaches ?? conversations.filter(isFrtBreach).length,
  }
}

type AgentRankingSortMetric = "negative_rate" | "frt_breach_rate" | "service_quality_avg" | "risk_score"

function rankingSortMetric(metrics: string[] | undefined): AgentRankingSortMetric {
  const metricSet = new Set(metrics ?? [])
  if (metricSet.has("negative_rate") || metricSet.has("agent_negative_rate")) return "negative_rate"
  if (metricSet.has("frt_breach_rate") || metricSet.has("agent_frt_breach_rate") || metricSet.has("frt_sla_compliance_rate")) {
    return "frt_breach_rate"
  }
  if (metricSet.has("service_quality_avg") || metricSet.has("agent_service_quality_avg")) return "service_quality_avg"
  return "risk_score"
}

function summarizeAgentRanking(conversations: NormalizedSentimentConversation[], limit: number, metrics?: string[]) {
  const grouped = new Map<string, NormalizedSentimentConversation[]>()
  for (const conversation of conversations) {
    const agent = conversation.agent || "Unknown"
    grouped.set(agent, [...(grouped.get(agent) ?? []), conversation])
  }

  const sortMetric = rankingSortMetric(metrics)
  return Array.from(grouped.entries())
    .map(([agent, rows]) => {
      const team = teamFields(rows.find((row) => row.team)?.team)
      return {
        agent,
        ...team,
        conversationCount: rows.length,
        negativeRate: round(rows.filter(isNegative).length / rows.length),
        serviceQualityAvg: average(rows.map((row) => row.legacyQualityScore)),
        frtBreachRate: round(rows.filter(isFrtBreach).length / rows.length),
        avgFirstResponseTimeSeconds: average(rows.map((row) => row.firstResponseTimeSeconds)),
        riskConversationCount: rows.filter((row) => buildRiskTags(row).length > 0).length,
      }
    })
    .sort((a, b) => {
      if (sortMetric === "negative_rate") {
        const delta = b.negativeRate - a.negativeRate
        if (delta !== 0) return delta
      } else if (sortMetric === "frt_breach_rate") {
        const delta = b.frtBreachRate - a.frtBreachRate
        if (delta !== 0) return delta
      } else if (sortMetric === "service_quality_avg") {
        const delta = (a.serviceQualityAvg ?? Number.POSITIVE_INFINITY) - (b.serviceQualityAvg ?? Number.POSITIVE_INFINITY)
        if (delta !== 0) return delta
      }
      const riskDelta = b.negativeRate + b.frtBreachRate - (a.negativeRate + a.frtBreachRate)
      if (riskDelta !== 0) return riskDelta
      const volumeDelta = b.conversationCount - a.conversationCount
      if (volumeDelta !== 0) return volumeDelta
      return a.agent.localeCompare(b.agent)
    })
    .slice(0, limit)
}

function wantsKnownAgentCount(query: SentimentMetricQuery): boolean {
  return (query.metrics ?? []).includes("known_agent_count")
}

function windowRef(query: SentimentMetricQuery): string {
  if (query.window?.label === "all_available") return "all_available"
  return `${query.window?.start ?? "unknown"}:${query.window?.end ?? "unknown"}`
}

function windowPhrase(query: SentimentMetricQuery | SentimentConversationQuery): string {
  const label = query.window?.label
  if (label === "today") return "今天"
  if (label === "yesterday") return "昨天"
  if (label === "this_week") return "本周"
  if (label === "last_week") return "上周"
  if (label === "this_month") return "本月"
  if (label === "last_month") return "上月"
  if (label === "all_available") return "当前清洗数据资产"
  if (typeof label === "string") {
    const recent = label.match(/^last_(\d+)_days$/)
    if (recent) return `过去 ${recent[1]} 天`
  }
  return "当前窗口"
}

function percentString(value: number | null): string {
  if (value === null) return "暂无"
  const normalized = Math.abs(value) <= 1 ? value * 100 : value
  return `${(Math.round(normalized * 10) / 10).toString()}%`
}

function buildOverviewGroundedFacts(
  overview: ReturnType<typeof summarizeOverview>
): import("@/lib/sentiment-agent/runtime").GroundedFact[] {
  const facts: import("@/lib/sentiment-agent/runtime").GroundedFact[] = []
  facts.push({ kind: "number", value: overview.conversationCount, label: "conversation_count" })
  facts.push({ kind: "number", value: overview.activeAgentCount, label: "active_agent_count" })
  facts.push({ kind: "number", value: overview.knownAgentCount, label: "known_agent_count" })
  if (typeof overview.negativeRate === "number") {
    facts.push({ kind: "percent", value: overview.negativeRate, label: "negative_rate" })
  }
  if (typeof overview.serviceQualityAvg === "number") {
    facts.push({ kind: "number", value: overview.serviceQualityAvg, label: "service_quality_avg" })
  }
  if (typeof overview.frtSlaComplianceRate === "number") {
    facts.push({ kind: "percent", value: overview.frtSlaComplianceRate, label: "frt_sla_compliance_rate" })
  }
  if (typeof overview.frtAvgResponseTimeSeconds === "number") {
    facts.push({ kind: "number", value: overview.frtAvgResponseTimeSeconds, label: "frt_avg_response_time_seconds" })
  }
  if (typeof overview.frtSlaBreaches === "number") {
    facts.push({ kind: "number", value: overview.frtSlaBreaches, label: "frt_sla_breaches" })
  }
  return facts
}

function buildAgentRankingGroundedFacts(
  ranking: ReturnType<typeof summarizeAgentRanking>
): import("@/lib/sentiment-agent/runtime").GroundedFact[] {
  return ranking.flatMap((row) => {
    const facts: import("@/lib/sentiment-agent/runtime").GroundedFact[] = []
    if (row.agent) facts.push({ kind: "entity", value: row.agent, label: "agent" })
    if (row.team) facts.push({ kind: "entity", value: row.team, label: "team" })
    facts.push({ kind: "percent", value: row.negativeRate, label: `${row.agent}.negative_rate` })
    facts.push({ kind: "percent", value: row.frtBreachRate, label: `${row.agent}.frt_breach_rate` })
    facts.push({ kind: "number", value: row.conversationCount, label: `${row.agent}.conversation_count` })
    if (typeof row.serviceQualityAvg === "number") {
      facts.push({ kind: "number", value: row.serviceQualityAvg, label: `${row.agent}.service_quality_avg` })
    }
    return facts
  })
}

function buildMetricsNaturalSummary(
  query: SentimentMetricQuery,
  overview: ReturnType<typeof summarizeOverview>,
  ranking: ReturnType<typeof summarizeAgentRanking>
): string {
  const period = windowPhrase(query)
  const lines: string[] = []
  lines.push(
    `- 范围：${period}，共 ${overview.conversationCount} 通会话、${overview.activeAgentCount} 个有对话坐席（清洗资产合计 ${overview.knownAgentCount} 人）。`
  )
  const overviewParts = [
    `负面率 ${percentString(overview.negativeRate)}`,
    overview.serviceQualityAvg !== null
      ? `服务质量均分 ${(Math.round(overview.serviceQualityAvg * 10) / 10).toString()}`
      : null,
    overview.frtSlaComplianceRate !== null
      ? `FRT 达标率 ${percentString(overview.frtSlaComplianceRate)}`
      : null,
    overview.frtAvgResponseTimeSeconds !== null
      ? `平均首响 ${(Math.round(overview.frtAvgResponseTimeSeconds * 10) / 10).toString()} 秒`
      : null,
  ].filter(Boolean) as string[]
  if (overviewParts.length > 0) lines.push(`- 整体：${overviewParts.join("，")}。`)

  const top = ranking.slice(0, 3)
  if (top.length > 0) {
    const rendered = top.map((row, index) => (
      `${index + 1}. ${row.agent || "未知坐席"}（负面率 ${percentString(row.negativeRate)}，FRT 超时率 ${percentString(row.frtBreachRate)}，会话 ${row.conversationCount}）`
    )).join("；")
    lines.push(`- TopN：${rendered}。`)
  }
  return lines.join("\n")
}

function buildConversationsNaturalSummary(
  query: SentimentConversationQuery,
  rows: NormalizedSentimentConversation[],
  evidenceCount: number
): string {
  const period = windowPhrase(query)
  const agents = Array.from(new Set(rows.map((row) => row.agent).filter(Boolean))).slice(0, 5).join("、") || "相关坐席"
  const tail = rows.length > 5 ? ` 等 ${rows.length} 通` : ""
  const evidenceLine = evidenceCount > 0
    ? `，已脱敏可引用片段 ${evidenceCount} 条`
    : "，暂无可引用发言片段"
  return `- ${period}找到 ${rows.length} 通风险会话，涉及 ${agents}${tail}${evidenceLine}。`
}

function buildConversationsGroundedFacts(
  rows: NormalizedSentimentConversation[]
): import("@/lib/sentiment-agent/runtime").GroundedFact[] {
  const facts: import("@/lib/sentiment-agent/runtime").GroundedFact[] = []
  facts.push({ kind: "number", value: rows.length, label: "risk_conversation_count" })
  for (const row of rows) {
    if (row.agent) facts.push({ kind: "entity", value: row.agent, label: "agent" })
    if (row.team) facts.push({ kind: "entity", value: row.team, label: "team" })
    if (row.conversationId) facts.push({ kind: "entity", value: row.conversationId, label: "conversation_id" })
  }
  return facts
}

function firstEvidenceTurn(turns: NormalizedSentimentTurn[]): NormalizedSentimentTurn | undefined {
  return turns.find((turn) => turn.role === "user" && turn.legacySentimentLabel === "negative")
    ?? turns.find((turn) => turn.role === "user")
}

class MemorySentimentDataStore implements InMemorySentimentDataStore {
  private conversations = new Map<string, NormalizedSentimentConversation>()
  private details = new Map<string, NormalizedSentimentDetail>()
  private frtReports: StoredFrtReport[] = []

  ingestConversations(rows: RawSentimentConversation[]): void {
    for (const row of rows) {
      const normalized = normalizeSentimentConversation(row)
      if (normalized.conversationId) {
        this.conversations.set(`${normalized.account}:${normalized.conversationId}`, normalized)
      }
    }
  }

  ingestDetails(rows: RawSentimentDetail[]): void {
    for (const row of rows) {
      const normalized = normalizeSentimentDetail(row)
      if (normalized.conversationId) {
        this.details.set(`${normalized.account}:${normalized.conversationId}`, normalized)
      }
    }
  }

  ingestFrtReport(input: SentimentFrtReportInput): void {
    this.frtReports.push({
      account: input.account,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      slaComplianceRate: toNumber(input.raw.sla_compliance_rate),
      avgResponseTimeSeconds: toNumber(input.raw.agv_response_time),
      slaBreaches: toNumber(input.raw.sla_breaches),
    })
  }

  createProvider(): DataMetricsStoreProvider {
    return createSentimentDataStoreProvider(this)
  }

  async queryMetrics(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult> {
    const query = input as SentimentMetricQuery
    const scopedRows = Array.from(this.conversations.values()).filter((conversation) => (
      inScope(conversation, query, context.account)
    ))
    const rows = scopedRows.filter((conversation) => inWindow(conversation, query))

    if (rows.length === 0 && !(wantsKnownAgentCount(query) && scopedRows.length > 0)) {
      return {
        status: "unavailable",
        summary: "No cleaned sentiment conversations are available for this window.",
        data: null,
        missingData: ["conversation_metrics", "conversation_list"],
        limitations: ["The requested window has not been ingested or cleaned."],
        nextSuggestions: [],
        fallbackAvailable: false,
      }
    }

    const account = query.scope?.account ?? context.account ?? rows[0]?.account ?? ""
    const frtReport = this.frtReports.find((report) => (
      report.account === account
      && report.windowStart === query.window?.start
      && report.windowEnd === query.window?.end
    ))
    const queryType = query.query_type ?? "overview"
    const overview = summarizeOverview(rows, frtReport, scopedRows)
    const ranking = summarizeAgentRanking(rows, query.limit ?? 20, query.metrics)

    return {
      status: "ready",
      summary: `Cleaned sentiment metrics are ready for ${rows.length} conversations.`,
      naturalSummary: buildMetricsNaturalSummary(query, overview, ranking),
      groundedFacts: [
        ...buildOverviewGroundedFacts(overview),
        ...buildAgentRankingGroundedFacts(ranking),
      ],
      data: {
        account,
        window: query.window,
        queryType,
        overview,
        agentRanking: ranking,
      },
      dataFreshness: {
        source: "sentiment_data_store",
        windowStart: query.window?.start,
        windowEnd: query.window?.end,
        coverage: "cleaned local data",
      },
      limitations: [],
      nextSuggestions: ["query_conversations"],
      resultRef: `metric:${account}:${windowRef(query)}:${queryType}`,
    }
  }

  async queryConversations(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult> {
    const query = input as SentimentConversationQuery
    const rows = Array.from(this.conversations.values())
      .filter((conversation) => inWindow(conversation, query) && inScope(conversation, query, context.account))
      .filter((conversation) => buildRiskTags(conversation).length > 0)
      .slice(0, query.limit ?? 5)

    if (rows.length === 0) {
      return {
        status: "unavailable",
        summary: "No cleaned risk conversations are available for this window.",
        data: null,
        missingData: ["conversation_detail", "evidence_snippets"],
        limitations: ["The requested window has no cleaned conversation detail or risk evidence."],
        nextSuggestions: [],
        fallbackAvailable: false,
      }
    }

    const data = rows.map((conversation) => ({
      conversationId: conversation.conversationId,
      agent: conversation.agent,
      ...teamFields(conversation.team),
      date: conversation.eventTimeRaw,
      riskTags: buildRiskTags(conversation),
      sentiment: conversation.legacySentimentLabel,
      firstResponseTimeSeconds: conversation.firstResponseTimeSeconds,
    }))

    const evidence = rows.flatMap((conversation) => {
      const detail = this.details.get(`${conversation.account}:${conversation.conversationId}`)
      const turn = detail ? firstEvidenceTurn(detail.turns) : undefined
      if (!turn) return []
      return [{
        id: `ev:${conversation.conversationId}:${turn.turnIndex}`,
        conversationId: conversation.conversationId,
        turnIndex: turn.turnIndex,
        agent: conversation.agent,
        text: turn.textMasked,
        evidenceType: turn.legacySentimentLabel === "negative" ? "negative_sentiment" : "conversation_context",
      }]
    })

    return {
      status: evidence.length > 0 ? "ready" : "partial",
      summary: `Found ${rows.length} cleaned risk conversations for this window.`,
      naturalSummary: buildConversationsNaturalSummary(query, rows, evidence.length),
      groundedFacts: buildConversationsGroundedFacts(rows),
      data,
      evidence,
      missingData: evidence.length > 0 ? [] : ["conversation_detail", "evidence_snippets"],
      limitations: evidence.length > 0 ? [] : ["Conversation rows are available, but detail turns are missing."],
      nextSuggestions: ["search_knowledge"],
      resultRef: `evidence:${query.scope?.account ?? context.account ?? "unknown"}:${query.window?.start ?? "unknown"}:${query.window?.end ?? "unknown"}`,
    }
  }
}

export function createInMemorySentimentDataStore(): InMemorySentimentDataStore {
  return new MemorySentimentDataStore()
}

export function createSentimentDataStoreProvider(store: Pick<MemorySentimentDataStore, "queryMetrics" | "queryConversations">): DataMetricsStoreProvider {
  return {
    queryMetrics(input, context) {
      return store.queryMetrics(input, context)
    },
    queryConversations(input, context) {
      return store.queryConversations(input, context)
    },
  }
}
