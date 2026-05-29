import { metricBundle } from "@/lib/sentiment-agent/metric-catalog"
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

function normalizeText(value?: string): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ")
}

function normalizeQueryType(value?: string): ResolvedQueryType | undefined {
  const text = normalizeText(value)
  if (!text) return undefined
  if (text === "agent_ranking" || text === "team_ranking") return "ranking"
  if (["overview", "ranking", "breakdown", "timeseries", "comparison"].includes(text)) {
    return text as ResolvedQueryType
  }
  return undefined
}

export function resolveMetricIntent(
  toolName: QueryToolName,
  rawInput: SemanticToolInput,
  scope: ResolvedScope,
  hasComparisonWindow: boolean
): MetricIntentResolution {
  const intent = normalizeText(rawInput.metric_intent)
  const queryType = hasComparisonWindow
    ? "comparison"
    : normalizeQueryType(rawInput.query_type)

  if (toolName === "query_conversations") {
    return {
      status: "ready",
      queryType: queryType ?? "breakdown",
      metrics: rawInput.metrics?.length ? rawInput.metrics : metricBundle("conversationDefaults"),
      limit: rawInput.limit ?? 10,
    }
  }

  if (intent.includes("agent risk") || intent.includes("坐席风险") || rawInput.query_type === "agent_ranking") {
    return {
      status: "ready",
      queryType: queryType ?? "ranking",
      metrics: metricBundle("agentRisk"),
      limit: rawInput.limit ?? 20,
    }
  }

  if (intent.includes("team") || intent.includes("团队") || rawInput.query_type === "team_ranking") {
    return {
      status: "ready",
      queryType: queryType ?? "ranking",
      metrics: metricBundle("teamRisk"),
      limit: rawInput.limit ?? 20,
    }
  }

  if (intent.includes("why") || intent.includes("为什么") || intent.includes("原因") || intent.includes("root cause")) {
    return {
      status: "ready",
      queryType: queryType ?? "breakdown",
      metrics: scope.agent ? metricBundle("agentRootCause") : metricBundle("globalRootCause"),
      limit: rawInput.limit ?? 20,
    }
  }

  if (intent.includes("trend") || intent.includes("趋势") || queryType === "timeseries") {
    return {
      status: "ready",
      queryType: queryType ?? "timeseries",
      metrics: metricBundle("trend"),
      limit: rawInput.limit,
    }
  }

  if (intent.includes("overview") || intent.includes("整体") || intent.includes("总览") || !intent) {
    return {
      status: "ready",
      queryType: queryType ?? "overview",
      metrics: rawInput.metrics?.length ? rawInput.metrics : metricBundle("overview"),
      limit: rawInput.limit,
    }
  }

  return {
    status: "unsupported",
    reason: "unsupported_metric_intent",
    userMessage: `当前暂不支持该指标意图：${rawInput.metric_intent}`,
  }
}

