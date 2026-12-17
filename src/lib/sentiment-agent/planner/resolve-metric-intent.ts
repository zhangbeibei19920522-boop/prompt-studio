import { SENTIMENT_METRIC_BUNDLES, isKnownMetricId, metricBundle } from "@/lib/sentiment-agent/metric-catalog"
import type { QueryToolName, ResolvedQueryType, ResolvedScope, SemanticToolInput } from "./schemas"

export type MetricIntentResolution =
  | {
      status: "ready"
      queryType: ResolvedQueryType
      metrics: string[]
      limit: number | undefined
    }
  | {
      status: "unsupported"
      reason: string
      userMessage: string
    }

function normalizeQueryType(value?: string): ResolvedQueryType | undefined {
  const text = (value ?? "").trim().toLowerCase()
  if (!text) return undefined
  if (text === "agent_ranking" || text === "team_ranking") return "ranking"
  if (["overview", "ranking", "breakdown", "timeseries", "comparison", "diagnosis"].includes(text)) {
    return text as ResolvedQueryType
  }
  return undefined
}

function defaultMetricsForQueryType(
  queryType: ResolvedQueryType | undefined,
  scope: ResolvedScope
): string[] {
  switch (queryType) {
    case "ranking":
      return metricBundle("agentRisk")
    case "diagnosis":
      // 诊断取证据会话用风险维度筛选；指标只是辅助，核心是知识匹配
      return scope.agent ? metricBundle("agentRootCause") : metricBundle("agentRisk")
    case "breakdown":
      return scope.agent ? metricBundle("agentRootCause") : metricBundle("globalRootCause")
    case "timeseries":
      return metricBundle("trend")
    case "comparison":
      return metricBundle("overview")
    case "overview":
    default:
      return metricBundle("overview")
  }
}

function defaultLimitForQueryType(queryType: ResolvedQueryType | undefined): number | undefined {
  if (queryType === "ranking" || queryType === "breakdown") return 20
  return undefined
}

export function resolveMetricIntent(
  toolName: QueryToolName,
  rawInput: SemanticToolInput,
  scope: ResolvedScope,
  hasComparisonWindow: boolean
): MetricIntentResolution {
  const queryType = hasComparisonWindow
    ? "comparison"
    : normalizeQueryType(rawInput.query_type)

  if (toolName === "query_conversations") {
    const metrics = rawInput.metrics?.length ? rawInput.metrics : metricBundle("conversationDefaults")
    const unknown = metrics.filter((id) => !isKnownMetricId(id))
    if (unknown.length > 0) {
      return {
        status: "unsupported",
        reason: "unknown_metric_ids",
        userMessage: `未识别的指标 id: ${unknown.join("、")}。请从指标目录中选择。`,
      }
    }
    return {
      status: "ready",
      queryType: queryType ?? "breakdown",
      metrics,
      limit: rawInput.limit ?? 10,
    }
  }

  const metricsFromInput = rawInput.metrics?.length ? rawInput.metrics : undefined
  const metrics = metricsFromInput ?? defaultMetricsForQueryType(queryType, scope)
  const unknown = metrics.filter((id) => !isKnownMetricId(id))
  if (unknown.length > 0) {
    return {
      status: "unsupported",
      reason: "unknown_metric_ids",
      userMessage: `未识别的指标 id: ${unknown.join("、")}。请从指标目录中选择，可用 bundle: ${Object.keys(SENTIMENT_METRIC_BUNDLES).join("、")}。`,
    }
  }

  return {
    status: "ready",
    queryType: queryType ?? "overview",
    metrics,
    limit: rawInput.limit ?? defaultLimitForQueryType(queryType),
  }
}
