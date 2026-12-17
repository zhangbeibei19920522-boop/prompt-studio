export type QueryToolName = "query_metrics" | "query_conversations"

export type ResolvedWindow = {
  label: string
  start: string
  end: string
  timezone: string
  granularity: "none" | "hour" | "day" | "week"
}

export type ResolvedScope = {
  account?: string
  team?: string | null
  agent?: string | null
}

export type FocusEntity = {
  type: string
  id?: string | null
  name?: string
  displayName?: string
  attributes?: Record<string, unknown>
  source?: string
  confidence?: number
}

export type FocusResultSetItem = {
  rank?: number
  entity: FocusEntity
  metrics?: Record<string, unknown>
  attributes?: Record<string, unknown>
}

export type FocusResultSet = {
  type: string
  primaryEntityType?: string
  items: FocusResultSetItem[]
}

export type SortDirection = "asc" | "desc"

export type SortClause = {
  metric: string
  direction: SortDirection
}

export type ComparisonOperator = "gt" | "gte" | "lt" | "lte" | "eq"

export type MetricThresholdFilter = {
  metric: string
  op: ComparisonOperator
  value: number
}

export type StructuredFilters = {
  agents?: string[]
  exclude_agents?: string[]
  teams?: string[]
  exclude_teams?: string[]
  sentiment?: ("positive" | "neutral" | "negative")[]
  resolution_status?: ("resolved" | "unresolved" | "pending")[]
  risk_tags?: string[]
  thresholds?: MetricThresholdFilter[]
}

export type SemanticToolInput = {
  window?: Partial<ResolvedWindow> | null
  time_expression?: string
  comparison_expression?: string
  scope?: Partial<ResolvedScope> | null
  scope_expression?: string
  metric_intent?: string
  query_type?: string
  metrics?: string[]
  group_by?: string[]
  filters?: Record<string, unknown>
  structured_filters?: StructuredFilters
  sort?: SortClause
  limit?: number
  offset?: number
  freshness?: "realtime" | "cache_first" | "historical"
  topic_reset?: boolean
  query_overrides?: Record<string, unknown>
}

export type ResolvedQueryType = "overview" | "ranking" | "breakdown" | "timeseries" | "comparison" | "diagnosis"

export type ResolvedToolInput = {
  window: ResolvedWindow
  comparison_window?: ResolvedWindow
  scope: ResolvedScope
  query_type: ResolvedQueryType
  metrics: string[]
  group_by?: string[]
  filters?: Record<string, unknown>
  structured_filters?: StructuredFilters
  sort?: SortClause
  freshness: "realtime" | "cache_first" | "historical"
  limit?: number
  offset?: number
  query_overrides?: Record<string, number>
}

export type PlannerRuntimeContext = {
  now: string
  timezone: string
  defaultAccount?: string
  currentQuestion?: string
  threadContext?: {
    lastWindow?: ResolvedWindow
    lastComparisonWindow?: ResolvedWindow
    lastScope?: ResolvedScope
    lastMetricIntent?: string
    lastQueryType?: string
    focusEntity?: FocusEntity
    mentionedEntities?: FocusEntity[]
    lastResultSet?: FocusResultSet
  }
}

export type NormalizeToolQueryParamsInput = {
  toolName: QueryToolName
  rawInput: SemanticToolInput
  runtimeContext: PlannerRuntimeContext
}

export type NormalizeToolQueryParamsResult =
  | {
      status: "ready" | "adjusted"
      resolvedInput: ResolvedToolInput
      assumptions: string[]
      warnings: string[]
    }
  | {
      status: "needs_clarification" | "invalid" | "unsupported"
      reason: string
      missingFields?: string[]
      clarificationQuestion?: string
      userMessage: string
    }
