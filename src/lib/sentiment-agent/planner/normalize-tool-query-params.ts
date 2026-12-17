import { isKnownMetricId, listQueryOverridesFor, metricPolarity } from "@/lib/sentiment-agent/metric-catalog"
import { resolveComparisonWindow } from "./resolve-comparison-window"
import { resolveMetricIntent } from "./resolve-metric-intent"
import { resolveScope } from "./resolve-scope"
import { resolveTimeWindow } from "./resolve-time-window"
import { applyTurnContractToRawInput, classifyTurnContract } from "./turn-contract"
import type {
  NormalizeToolQueryParamsInput,
  NormalizeToolQueryParamsResult,
  QueryToolName,
  ResolvedToolInput,
  SemanticToolInput,
  SortClause,
  StructuredFilters,
} from "./schemas"

function resolveFreshness(rawInput: SemanticToolInput, windowLabel: string): ResolvedToolInput["freshness"] {
  if (rawInput.freshness) return rawInput.freshness
  if (["today", "this_week", "this_month"].includes(windowLabel)) return "realtime"
  if (["yesterday", "last_week", "last_month"].includes(windowLabel)) return "historical"
  return "cache_first"
}

function adjustedStatus(usedDefaultAccount: boolean): "ready" | "adjusted" {
  return usedDefaultAccount ? "adjusted" : "ready"
}

function defaultSortDirection(metricId: string): "asc" | "desc" {
  // higher_is_better → desc 默认是"最高在前"; lower_is_better → desc 默认也是"最差在前"。
  // 这里只是 fallback，LLM 应当显式给方向。
  return metricPolarity(metricId) === "higher_is_better" ? "desc" : "desc"
}

type RankingPreference = "literal_high" | "literal_low" | "business_best" | "business_worst"

function rankingPreferenceFromQuestion(question: string | undefined): RankingPreference | undefined {
  const text = question?.trim()
  if (!text) return undefined

  if (/最(好|优)|最佳|最健康|表现最好|质量最好|服务最好/.test(text)) return "business_best"
  if (/最(差|坏)|最不健康|表现最差|质量最差|服务最差|风险最高|最需要关注|问题最多/.test(text)) return "business_worst"
  if (/最(少|低|短|快)|最低|最小|最快|最短|低值|少的|短的|快的/.test(text)) return "literal_low"
  if (/最(多|高|长|慢)|最高|最大|最长|最慢|高值|多的|长的|慢的/.test(text)) return "literal_high"

  return undefined
}

function preferredSortDirection(metricId: string, preference: RankingPreference): "asc" | "desc" {
  if (preference === "literal_high") return "desc"
  if (preference === "literal_low") return "asc"

  const polarity = metricPolarity(metricId)
  if (polarity === "higher_is_better") {
    return preference === "business_best" ? "desc" : "asc"
  }
  if (polarity === "lower_is_better") {
    return preference === "business_best" ? "asc" : "desc"
  }
  return preference === "business_best" ? "desc" : "asc"
}

function normalizeSortWithQuestion(
  sort: SortClause,
  question: string | undefined
): { sort: SortClause; warning?: string } {
  const preference = rankingPreferenceFromQuestion(question)
  if (!preference) return { sort }

  const direction = preferredSortDirection(sort.metric, preference)
  if (direction === sort.direction) return { sort }

  return {
    sort: { ...sort, direction },
    warning: `已根据用户问题中的排序意图和 metric polarity 修正 sort.direction：${sort.metric} ${sort.direction} -> ${direction}`,
  }
}

function resolveSort(
  rawInput: SemanticToolInput,
  metrics: string[],
  queryType: ResolvedToolInput["query_type"],
  toolName: QueryToolName,
  question?: string
): { sort?: SortClause; error?: string; warning?: string } {
  // query_conversations 的取数固定按风险分（compareRiskSeverity）排序，不消费 sort。
  // LLM 为「找最慢的一通」常会带上 sort.metric（如 first_response_time_seconds，会话级字段，
  // 不在聚合指标目录里）——这对对话查询是多余参数，静默忽略，不能拿聚合指标目录去误拦。
  if (toolName === "query_conversations") {
    if (rawInput.sort?.metric) {
      return { warning: `query_conversations 按风险分排序，已忽略多余的 sort.metric：${rawInput.sort.metric}` }
    }
    return {}
  }
  if (rawInput.sort) {
    const { metric, direction } = rawInput.sort
    if (!metric || typeof metric !== "string") {
      return { error: "sort.metric 必填且必须是字符串" }
    }
    if (!isKnownMetricId(metric)) {
      return { error: `sort.metric 不在指标目录中：${metric}` }
    }
    if (direction !== "asc" && direction !== "desc") {
      return { error: `sort.direction 只能是 asc 或 desc，收到：${direction}` }
    }
    return normalizeSortWithQuestion({ metric, direction }, question)
  }
  if (queryType === "ranking" && metrics.length > 0) {
    return normalizeSortWithQuestion(
      { metric: metrics[0], direction: defaultSortDirection(metrics[0]) },
      question
    )
  }
  return {}
}

function validateStructuredFilters(filters?: StructuredFilters): string | null {
  if (!filters?.thresholds) return null
  for (const threshold of filters.thresholds) {
    if (!isKnownMetricId(threshold.metric)) {
      return `structured_filters.thresholds 中包含未知 metric id：${threshold.metric}`
    }
    if (!["gt", "gte", "lt", "lte", "eq"].includes(threshold.op)) {
      return `structured_filters.thresholds.op 只能是 gt/gte/lt/lte/eq，收到：${threshold.op}`
    }
    if (typeof threshold.value !== "number" || !Number.isFinite(threshold.value)) {
      return `structured_filters.thresholds.value 必须是有限数值`
    }
  }
  return null
}

function singleValue(values: string[] | undefined): string | undefined {
  if (!values || values.length !== 1) return undefined
  const value = values[0]?.trim()
  return value || undefined
}

function withoutCanonicalAgentFilter(filters: StructuredFilters | undefined): StructuredFilters | undefined {
  if (!filters?.agents || filters.agents.length !== 1) return filters
  const next = { ...filters, agents: undefined }
  return Object.values(next).some((value) => value !== undefined) ? next : undefined
}

function rawExplicitAgent(rawInput: SemanticToolInput): string | undefined {
  const scope = rawInput.scope
  if (typeof scope === "object" && scope !== null && !Array.isArray(scope)) {
    const agent = typeof scope.agent === "string" ? scope.agent.trim() : ""
    if (agent) return agent
  }
  const topLevelAgent = (rawInput as Record<string, unknown>).agent
  if (typeof topLevelAgent === "string" && topLevelAgent.trim()) return topLevelAgent.trim()
  const filterAgent = rawInput.filters?.agent
  if (typeof filterAgent === "string" && filterAgent.trim()) return filterAgent.trim()
  return undefined
}

function canonicalizeAgentInput(
  rawInput: SemanticToolInput
): { rawInput?: SemanticToolInput; assumption?: string; error?: string } {
  const filterAgents = rawInput.structured_filters?.agents
  if (!filterAgents || filterAgents.length === 0) return { rawInput }

  const explicitAgent = rawExplicitAgent(rawInput)
  const filterAgent = singleValue(filterAgents)
  if (!filterAgent || (explicitAgent && explicitAgent !== filterAgent)) {
    return {
      error: `scope.agent=${explicitAgent ?? "未指定"} 与 structured_filters.agents=${filterAgents.join(", ")} 冲突。请只保留一个坐席对象后重试。`,
    }
  }

  return {
    rawInput: {
      ...rawInput,
      scope: {
        ...(typeof rawInput.scope === "object" && rawInput.scope !== null && !Array.isArray(rawInput.scope)
          ? rawInput.scope
          : {}),
        agent: filterAgent,
      },
      structured_filters: withoutCanonicalAgentFilter(rawInput.structured_filters),
    },
    assumption: `已将 structured_filters.agents[0] 归一为 canonical agent scope: ${filterAgent}`,
  }
}

function validateQueryOverrides(
  overrides: Record<string, unknown> | undefined,
  metrics: string[]
): { error?: string; resolved?: Record<string, number> } {
  if (!overrides) return {}
  const allowed = listQueryOverridesFor(metrics)
  const allowedKeys = Object.keys(allowed)
  const resolved: Record<string, number> = {}
  for (const [key, raw] of Object.entries(overrides)) {
    const spec = allowed[key]
    if (!spec) {
      return { error: `query_overrides.${key} 不被当前 metrics 支持。可覆盖的参数：${allowedKeys.join("、") || "（无）"}` }
    }
    if (spec.type === "number") {
      const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN
      if (!Number.isFinite(value)) {
        return { error: `query_overrides.${key} 必须是数值，收到：${JSON.stringify(raw)}` }
      }
      if (spec.min !== undefined && value < spec.min) {
        return { error: `query_overrides.${key} 不能小于 ${spec.min}（默认 ${spec.defaultValue}），收到：${value}` }
      }
      if (spec.max !== undefined && value > spec.max) {
        return { error: `query_overrides.${key} 不能大于 ${spec.max}（默认 ${spec.defaultValue}），收到：${value}` }
      }
      resolved[key] = value
    }
  }
  return { resolved }
}

export function normalizeToolQueryParams(
  input: NormalizeToolQueryParamsInput
): NormalizeToolQueryParamsResult {
  const contract = classifyTurnContract({
    question: input.runtimeContext.currentQuestion,
    rawInput: input.rawInput,
    context: input.runtimeContext,
  })
  const contractedRawInput = applyTurnContractToRawInput(input.rawInput, contract)
  const canonicalAgentInput = canonicalizeAgentInput(contractedRawInput)
  if (canonicalAgentInput.error) {
    return {
      status: "invalid",
      reason: "conflicting_agent_scope",
      userMessage: `查询对象冲突：${canonicalAgentInput.error}`,
    }
  }
  const rawInput = canonicalAgentInput.rawInput ?? contractedRawInput
  const time = resolveTimeWindow(rawInput, input.runtimeContext)
  if (time.status !== "ready") {
    return {
      status: "needs_clarification",
      reason: time.reason,
      clarificationQuestion: time.clarificationQuestion,
      userMessage: time.userMessage,
    }
  }

  const scope = resolveScope(rawInput, input.runtimeContext)
  if (scope.status !== "ready") return scope

  const comparisonWindow = resolveComparisonWindow(rawInput, input.runtimeContext, time.window)
  const metricIntent = resolveMetricIntent(
    input.toolName,
    rawInput,
    scope.scope,
    Boolean(comparisonWindow)
  )
  if (metricIntent.status !== "ready") {
    return {
      status: "unsupported",
      reason: metricIntent.reason,
      userMessage: metricIntent.userMessage,
    }
  }

  const filterError = validateStructuredFilters(rawInput.structured_filters)
  if (filterError) {
    return {
      status: "unsupported",
      reason: "invalid_filters",
      userMessage: filterError,
    }
  }

  const sortResult = resolveSort(
    rawInput,
    metricIntent.metrics,
    metricIntent.queryType,
    input.toolName,
    input.runtimeContext.currentQuestion
  )
  if (sortResult.error) {
    return {
      status: "unsupported",
      reason: "invalid_sort",
      userMessage: sortResult.error,
    }
  }

  const overrideResult = validateQueryOverrides(rawInput.query_overrides, metricIntent.metrics)
  if (overrideResult.error) {
    return {
      status: "unsupported",
      reason: "invalid_query_overrides",
      userMessage: overrideResult.error,
    }
  }

  return {
    status: adjustedStatus(scope.usedDefaultAccount),
    resolvedInput: {
      window: {
        ...time.window,
        granularity: metricIntent.queryType === "timeseries" && time.window.granularity === "none"
          ? "hour"
          : time.window.granularity,
      },
      comparison_window: comparisonWindow,
      scope: scope.scope,
      query_type: metricIntent.queryType,
      metrics: metricIntent.metrics,
      group_by: rawInput.group_by,
      filters: rawInput.filters,
      structured_filters: rawInput.structured_filters,
      sort: sortResult.sort,
      freshness: resolveFreshness(input.rawInput, time.window.label),
      limit: metricIntent.limit,
      offset: rawInput.offset,
      query_overrides: overrideResult.resolved,
    },
    assumptions: [
      ...contract.assumptions,
      ...time.assumptions,
      ...scope.assumptions,
      ...(canonicalAgentInput.assumption ? [canonicalAgentInput.assumption] : []),
    ],
    warnings: sortResult.warning ? [...time.warnings, sortResult.warning] : time.warnings,
  }
}
