import type {
  DataMetricsStoreProvider,
  ToolLayerInput,
  ToolLayerProviderContext,
  ToolLayerProviderResult,
} from "@/lib/sentiment-agent/tool-layer"
import { normalizeSentimentConversation, normalizeSentimentDetail, parseLocalDateTimeMs } from "./normalizers"
import { collectGroundedFactsFromData } from "./grounded-facts"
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

// FRT 超时阈值（秒）。Demo 默认 30s；真实部署应从客户线 SLA 配置或 sentiment_frt_reports.slaThresholdSeconds 读取。
export const DEFAULT_FRT_BREACH_SECONDS = 30

interface StoredFrtReport {
  account: string
  windowStart: string
  windowEnd: string
  slaComplianceRate: number | null
  avgResponseTimeSeconds: number | null
  slaBreaches: number | null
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

function isFrtBreach(conversation: NormalizedSentimentConversation, thresholdSeconds: number = DEFAULT_FRT_BREACH_SECONDS): boolean {
  return (conversation.firstResponseTimeSeconds ?? 0) > thresholdSeconds
}

function buildRiskTags(conversation: NormalizedSentimentConversation, frtBreachThreshold: number = DEFAULT_FRT_BREACH_SECONDS): string[] {
  const tags: string[] = []
  if (isNegative(conversation)) tags.push("negative_emotion")
  if (isFrtBreach(conversation, frtBreachThreshold)) tags.push("frt_breach")
  return tags
}

/**
 * 风险样本排序：越「该被主管先看」越靠前。
 * 截断（slice）前必须先按此排序，否则 slice 取到的是底层时间序最早的几条，
 * 而非风险最突出的几条——会漏掉真正最慢/最负面的会话。
 *
 * 用连续 risk score 而非「标签个数」排序：标签计数太粗，会让一通 35s 的负面会话
 * 压过一通 140s 的长尾慢会话。score 把首响超时严重度与负面放到同一把尺子上：
 *   - 首响超过阈值的部分，每秒计 1 分（越慢分越高）
 *   - 负面情感加一个固定权重，确保强负面也能浮顶
 * 同分再按首响降序兜底（null 垫底）。
 */
const NEGATIVE_RISK_WEIGHT = 60

function riskScore(
  conversation: NormalizedSentimentConversation,
  frtBreachThreshold: number = DEFAULT_FRT_BREACH_SECONDS
): number {
  const frt = conversation.firstResponseTimeSeconds
  const frtExcess = typeof frt === "number" && frt > frtBreachThreshold ? frt - frtBreachThreshold : 0
  const negativeScore = isNegative(conversation) ? NEGATIVE_RISK_WEIGHT : 0
  return frtExcess + negativeScore
}

function compareRiskSeverity(
  a: NormalizedSentimentConversation,
  b: NormalizedSentimentConversation,
  frtBreachThreshold: number = DEFAULT_FRT_BREACH_SECONDS
): number {
  const scoreDelta = riskScore(b, frtBreachThreshold) - riskScore(a, frtBreachThreshold)
  if (scoreDelta !== 0) return scoreDelta
  const frtA = a.firstResponseTimeSeconds ?? -Infinity
  const frtB = b.firstResponseTimeSeconds ?? -Infinity
  return frtB - frtA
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
  scopedConversations: NormalizedSentimentConversation[] = conversations,
  frtBreachThreshold: number = DEFAULT_FRT_BREACH_SECONDS
) {
  const negativeCount = conversations.filter(isNegative).length
  const qualityAvg = average(conversations.map((conversation) => conversation.legacyQualityScore))
  const activeAgentCount = knownAgentCount(conversations)

  // 当用户传入了非默认的 FRT 阈值时，按本次阈值重算 SLA 数；否则优先用 frtReport（reflects 已落地报表口径）。
  const overrideFrtBreaches = frtBreachThreshold !== DEFAULT_FRT_BREACH_SECONDS
  const frtSlaBreaches = overrideFrtBreaches
    ? conversations.filter((c) => isFrtBreach(c, frtBreachThreshold)).length
    : frtReport?.slaBreaches ?? conversations.filter((c) => isFrtBreach(c, frtBreachThreshold)).length
  const frtSlaComplianceRate = overrideFrtBreaches && conversations.length > 0
    ? round(1 - frtSlaBreaches / conversations.length)
    : frtReport?.slaComplianceRate ?? null

  return {
    conversationCount: conversations.length,
    activeAgentCount,
    knownAgentCount: knownAgentCount(scopedConversations),
    negativeRate: conversations.length ? round(negativeCount / conversations.length) : 0,
    serviceQualityAvg: qualityAvg,
    frtSlaComplianceRate,
    frtAvgResponseTimeSeconds: frtReport?.avgResponseTimeSeconds ?? average(conversations.map((conversation) => conversation.firstResponseTimeSeconds)),
    frtSlaBreaches,
  }
}

export type AgentRankingRow = {
  agent: string
  team: string | null
  teamRaw?: string
  teamStatus?: string
  teamExplanation?: string
  conversationCount: number
  negativeRate: number
  serviceQualityAvg: number | null
  frtBreachRate: number
  avgFirstResponseTimeSeconds: number | null
  riskConversationCount: number
  overallComplianceRate?: number | null
  ruleComplianceRate?: number | null
}

export const METRIC_FIELD_ACCESSORS: Record<string, (row: AgentRankingRow) => number | null> = {
  conversation_count: (row) => row.conversationCount,
  active_agent_count: (row) => row.conversationCount,
  negative_rate: (row) => row.negativeRate,
  agent_negative_rate: (row) => row.negativeRate,
  service_quality_avg: (row) => row.serviceQualityAvg,
  agent_service_quality_avg: (row) => row.serviceQualityAvg,
  frt_avg_response_time_seconds: (row) => row.avgFirstResponseTimeSeconds,
  agent_frt_breach_rate: (row) => row.frtBreachRate,
  frt_sla_compliance_rate: (row) => row.frtBreachRate === null ? null : 1 - row.frtBreachRate,
  agent_unresolved_rate: (row) => row.riskConversationCount === 0 ? 0 : row.riskConversationCount / Math.max(row.conversationCount, 1),
  agent_overall_compliance_rate: (row) => row.overallComplianceRate ?? null,
  agent_rule_compliance_rate: (row) => row.ruleComplianceRate ?? null,
}

export function rowMetricValue(row: AgentRankingRow, metricId: string): number | null {
  const accessor = METRIC_FIELD_ACCESSORS[metricId]
  return accessor ? accessor(row) : null
}

function compareNumbers(a: number | null, b: number | null, direction: "asc" | "desc"): number {
  // null 总是排到末尾，无论 asc/desc
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return direction === "asc" ? a - b : b - a
}

function sortRowsByMetric(rows: AgentRankingRow[], metricId: string, direction: "asc" | "desc"): AgentRankingRow[] {
  return [...rows].sort((a, b) => {
    const primary = compareNumbers(rowMetricValue(a, metricId), rowMetricValue(b, metricId), direction)
    if (primary !== 0) return primary
    // 次级排序：会话数降序（越大的越稳定），避免噪声
    if (b.conversationCount !== a.conversationCount) return b.conversationCount - a.conversationCount
    return a.agent.localeCompare(b.agent)
  })
}

function passesThresholds(
  row: AgentRankingRow,
  thresholds: { metric: string; op: "gt" | "gte" | "lt" | "lte" | "eq"; value: number }[] | undefined
): boolean {
  if (!thresholds || thresholds.length === 0) return true
  for (const threshold of thresholds) {
    const value = rowMetricValue(row, threshold.metric)
    if (value === null) return false
    switch (threshold.op) {
      case "gt": if (!(value > threshold.value)) return false; break
      case "gte": if (!(value >= threshold.value)) return false; break
      case "lt": if (!(value < threshold.value)) return false; break
      case "lte": if (!(value <= threshold.value)) return false; break
      case "eq": if (!(value === threshold.value)) return false; break
    }
  }
  return true
}

type RankingOptions = {
  limit: number
  sort?: { metric: string; direction: "asc" | "desc" }
  metrics?: string[]
  filters?: {
    agents?: string[]
    exclude_agents?: string[]
    teams?: string[]
    exclude_teams?: string[]
    thresholds?: { metric: string; op: "gt" | "gte" | "lt" | "lte" | "eq"; value: number }[]
  }
  frtBreachThreshold?: number
  complianceByAgent?: Map<string, number>
}

function defaultRankingSort(metrics?: string[]): { metric: string; direction: "asc" | "desc" } {
  // legacy fallback：metrics[0] 决定排序锚点，方向按 polarity 推（lower_is_better → desc=最差在前）
  const firstKnown = (metrics ?? []).find((id) => METRIC_FIELD_ACCESSORS[id])
  const metricId = firstKnown ?? "negative_rate"
  return { metric: metricId, direction: "desc" }
}

function summarizeAgentRanking(
  conversations: NormalizedSentimentConversation[],
  options: RankingOptions
) {
  const grouped = new Map<string, NormalizedSentimentConversation[]>()
  for (const conversation of conversations) {
    const agent = conversation.agent || "Unknown"
    grouped.set(agent, [...(grouped.get(agent) ?? []), conversation])
  }

  const filterAgents = options.filters?.agents
  const excludeAgents = options.filters?.exclude_agents
  const filterTeams = options.filters?.teams
  const excludeTeams = options.filters?.exclude_teams
  const frtBreachThreshold = options.frtBreachThreshold ?? DEFAULT_FRT_BREACH_SECONDS

  const rows: AgentRankingRow[] = Array.from(grouped.entries())
    .filter(([agent]) => {
      if (filterAgents && filterAgents.length > 0 && !filterAgents.includes(agent)) return false
      if (excludeAgents && excludeAgents.includes(agent)) return false
      return true
    })
    .map(([agent, agentRows]) => {
      const team = teamFields(agentRows.find((row) => row.team)?.team)
      const compliance = options.complianceByAgent?.get(agent)
      return {
        agent,
        ...team,
        conversationCount: agentRows.length,
        negativeRate: round(agentRows.filter(isNegative).length / agentRows.length),
        serviceQualityAvg: average(agentRows.map((row) => row.legacyQualityScore)),
        frtBreachRate: round(agentRows.filter((row) => isFrtBreach(row, frtBreachThreshold)).length / agentRows.length),
        avgFirstResponseTimeSeconds: average(agentRows.map((row) => row.firstResponseTimeSeconds)),
        riskConversationCount: agentRows.filter((row) => buildRiskTags(row, frtBreachThreshold).length > 0).length,
        overallComplianceRate: compliance ?? null,
        ruleComplianceRate: compliance ?? null,
      } satisfies AgentRankingRow
    })
    .filter((row) => {
      if (filterTeams && filterTeams.length > 0 && (!row.team || !filterTeams.includes(row.team))) return false
      if (excludeTeams && excludeTeams.length > 0 && row.team && excludeTeams.includes(row.team)) return false
      return passesThresholds(row, options.filters?.thresholds)
    })

  const sort = options.sort ?? defaultRankingSort(options.metrics)
  return sortRowsByMetric(rows, sort.metric, sort.direction).slice(0, options.limit)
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


function buildMetricsNaturalSummary(
  query: SentimentMetricQuery,
  overview: ReturnType<typeof summarizeOverview>,
  ranking: ReturnType<typeof summarizeAgentRanking>,
  frtBreachThreshold: number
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
  const isOverridden = frtBreachThreshold !== DEFAULT_FRT_BREACH_SECONDS
  const thresholdSuffix = isOverridden
    ? `（用户本次配置；默认阈值为 ${DEFAULT_FRT_BREACH_SECONDS} 秒）`
    : `（demo 默认阈值，可由客户线 SLA 配置覆盖）`
  lines.push(`- FRT 超时定义：首响 > ${frtBreachThreshold} 秒判为超时${thresholdSuffix}。`)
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
  rows: NormalizedSentimentConversation[],
  data: unknown
): import("@/lib/sentiment-agent/runtime").GroundedFact[] {
  // 派生计数（rows.length）不在 data 字段里，显式登记；其余 entity / 数值由自动抽取覆盖。
  return [
    { kind: "number", value: rows.length, label: "risk_conversation_count" },
    ...collectGroundedFactsFromData(data),
  ]
}

function firstEvidenceTurn(turns: NormalizedSentimentTurn[]): NormalizedSentimentTurn | undefined {
  return turns.find((turn) => turn.role === "user" && turn.legacySentimentLabel === "negative")
    ?? turns.find((turn) => turn.role === "user")
}

function speakerFromRole(role: NormalizedSentimentTurn["role"]): "customer" | "agent" | "system" | "unknown" {
  if (role === "user") return "customer"
  if (role === "agent") return "agent"
  if (role === "system") return "system"
  return "unknown"
}

class MemorySentimentDataStore implements InMemorySentimentDataStore {
  private conversations = new Map<string, NormalizedSentimentConversation>()
  private details = new Map<string, NormalizedSentimentDetail>()
  private frtReports: StoredFrtReport[] = []
  private complianceByAgent = new Map<string, number>()

  setComplianceLookup(entries: { agent: string; overallComplianceRate: number }[]): void {
    this.complianceByAgent = new Map(entries.map((e) => [e.agent, e.overallComplianceRate]))
  }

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
    const frtBreachThreshold = query.query_overrides?.frt_breach_threshold_seconds ?? DEFAULT_FRT_BREACH_SECONDS
    const overview = summarizeOverview(rows, frtReport, scopedRows, frtBreachThreshold)
    const ranking = summarizeAgentRanking(rows, {
      limit: query.limit ?? 20,
      sort: query.sort,
      metrics: query.metrics,
      filters: query.structured_filters,
      frtBreachThreshold,
      complianceByAgent: this.complianceByAgent.size > 0 ? this.complianceByAgent : undefined,
    })

    const metricsData = {
      account,
      window: query.window,
      queryType,
      overview,
      agentRanking: ranking,
    }

    return {
      status: "ready",
      summary: `Cleaned sentiment metrics are ready for ${rows.length} conversations.`,
      naturalSummary: buildMetricsNaturalSummary(query, overview, ranking, frtBreachThreshold),
      groundedFacts: collectGroundedFactsFromData(metricsData),
      data: metricsData,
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
      .sort((a, b) => compareRiskSeverity(a, b))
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
    const conversationWindows = rows.flatMap((conversation) => {
      const detail = this.details.get(`${conversation.account}:${conversation.conversationId}`)
      if (!detail || detail.turns.length === 0) return []
      return [{
        conversationId: conversation.conversationId,
        agent: conversation.agent,
        turns: detail.turns.map((turn) => ({
          turnIndex: turn.turnIndex,
          speaker: speakerFromRole(turn.role),
          textMasked: turn.textMasked,
          timestamp: turn.timeRaw || undefined,
        })),
      }]
    })

    return {
      status: evidence.length > 0 || conversationWindows.length > 0 ? "ready" : "partial",
      summary: `Found ${rows.length} cleaned risk conversations for this window.`,
      naturalSummary: buildConversationsNaturalSummary(query, rows, evidence.length),
      groundedFacts: buildConversationsGroundedFacts(rows, data),
      data,
      evidence,
      conversationWindows,
      missingData: evidence.length > 0 || conversationWindows.length > 0 ? [] : ["conversation_detail", "evidence_snippets"],
      limitations: evidence.length > 0 || conversationWindows.length > 0 ? [] : ["Conversation rows are available, but detail turns are missing."],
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
