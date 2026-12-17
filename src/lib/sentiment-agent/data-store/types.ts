import type {
  DataMetricsStoreProvider,
  ToolLayerInput,
  ToolLayerProviderContext,
  ToolLayerProviderResult,
} from "@/lib/sentiment-agent/tool-layer"

export type SentimentRole = "user" | "agent" | "system" | "unknown"

export interface RawSentimentConversation {
  conversation_id?: unknown
  account?: unknown
  conversation_title?: unknown
  date?: unknown
  agent?: unknown
  team?: unknown
  phone?: unknown
  areas?: unknown
  duration?: unknown
  sentiment?: unknown
  score?: unknown
  sentiment_score?: unknown
  category?: unknown
  frt?: unknown
  agent_quality_score?: unknown
  agent_performance_score?: unknown
}

export interface RawSentimentTurn {
  event?: unknown
  text?: unknown
  time?: unknown
  label?: unknown
  score?: unknown
  label_sub_words?: unknown
}

export interface RawSentimentDetail extends RawSentimentConversation {
  message?: unknown
}

export interface NormalizedSentimentConversation {
  conversationId: string
  account: string
  title: string
  eventTimeRaw: string
  eventTimeLocalMs: number | null
  localDate: string
  agent: string
  agentNormalized: string
  team: string
  teamNormalized: string
  phoneMasked: string
  phoneHash: string
  areas: string
  durationSeconds: number | null
  firstResponseTimeSeconds: number | null
  legacySentimentLabel: string
  legacySentimentScore: number | null
  legacyQualityScore: number | null
  legacyPerformanceScore: number | null
  category: string[]
  raw: RawSentimentConversation
}

export interface NormalizedSentimentTurn {
  id: string
  conversationId: string
  account: string
  turnIndex: number
  role: SentimentRole
  text: string
  textMasked: string
  timeRaw: string
  timeOffsetSeconds: number | null
  legacySentimentLabel: string
  legacySentimentScore: number | null
  labelSubWords: string[]
}

export interface NormalizedSentimentDetail {
  conversationId: string
  account: string
  turns: NormalizedSentimentTurn[]
  raw: RawSentimentDetail
}

export interface ResolvedSentimentWindow {
  label?: string
  start: string
  end: string
  timezone?: string
  granularity?: string
}

export interface ResolvedSentimentScope {
  account?: string | null
  team?: string | null
  agent?: string | null
}

export interface SentimentMetricQuery {
  window?: ResolvedSentimentWindow
  comparison_window?: ResolvedSentimentWindow
  scope?: ResolvedSentimentScope
  query_type?: string
  metrics?: string[]
  limit?: number
  sort?: { metric: string; direction: "asc" | "desc" }
  structured_filters?: {
    agents?: string[]
    exclude_agents?: string[]
    teams?: string[]
    exclude_teams?: string[]
    sentiment?: ("positive" | "neutral" | "negative")[]
    resolution_status?: ("resolved" | "unresolved" | "pending")[]
    risk_tags?: string[]
    thresholds?: { metric: string; op: "gt" | "gte" | "lt" | "lte" | "eq"; value: number }[]
  }
  query_overrides?: Record<string, number>
}

export interface SentimentConversationQuery {
  window?: ResolvedSentimentWindow
  scope?: ResolvedSentimentScope
  mode?: string
  filters?: Record<string, unknown>
  limit?: number
}

export interface SentimentFrtReportInput {
  account: string
  windowStart: string
  windowEnd: string
  raw: {
    sla_compliance_rate?: unknown
    agv_response_time?: unknown
    sla_breaches?: unknown
  }
}

export interface SentimentRawReportInput {
  source: string
  account: string
  windowStart: string
  windowEnd: string
  timezone?: string
  raw: unknown
  requestParams?: Record<string, unknown>
  fetchedAt?: string
}

export interface AgentComplianceLookupEntry {
  agent: string
  overallComplianceRate: number
}

export interface InMemorySentimentDataStore {
  ingestConversations(rows: RawSentimentConversation[], meta?: SentimentRawIngestMeta): void
  ingestDetails(rows: RawSentimentDetail[], meta?: SentimentRawIngestMeta): void
  ingestFrtReport(input: SentimentFrtReportInput): void
  ingestRawReport?(input: SentimentRawReportInput): void
  /**
   * Optional per-agent compliance values keyed by agent name, sourced from
   * sentiment_rule_evaluations. When set, the agent ranking can sort/score by
   * agent_overall_compliance_rate / agent_rule_compliance_rate.
   */
  setComplianceLookup?(entries: AgentComplianceLookupEntry[]): void
  queryMetrics(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
  queryConversations(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
  createProvider(): DataMetricsStoreProvider
}

export interface SentimentRawIngestMeta {
  source: string
  account: string
  windowStart: string
  windowEnd: string
  timezone?: string
  requestParams?: Record<string, unknown>
  fetchedAt?: string
}

export interface MonorepoSentimentConnectorConfig {
  baseUrl: string
  token: string
  sessionId: string
  fetcher?: (url: string | URL | Request, init?: RequestInit) => Promise<Response>
}

export interface MonorepoWindowRequest {
  account: string
  windowStart: string
  windowEnd: string
  timezone?: string
}

export interface SearchConversationsRequest extends MonorepoWindowRequest {
  page?: number
  pageSize?: number
  filters?: Record<string, unknown>
}

export interface ConversationDetailRequest {
  account: string
  conversationId: string
  debugMode?: "ON" | "OFF"
}

export interface FrtReportRequest extends MonorepoWindowRequest {
  frtThresholdSeconds?: number
  filters?: Record<string, unknown>
}

export interface MonorepoSentimentConnector {
  searchConversations(input: SearchConversationsRequest): Promise<{ code: number; data: { list: unknown[]; count: number } }>
  getConversationDetail(input: ConversationDetailRequest): Promise<{ code: number; data: unknown }>
  getAgentPerformance(input: MonorepoWindowRequest): Promise<{ code: number; data: unknown }>
  getTeamPerformance(input: MonorepoWindowRequest): Promise<{ code: number; data: unknown }>
  getFrtReport(input: FrtReportRequest): Promise<{ code: number; data: unknown }>
  getAgentFrtReport(input: FrtReportRequest): Promise<{ code: number; data: unknown }>
}
