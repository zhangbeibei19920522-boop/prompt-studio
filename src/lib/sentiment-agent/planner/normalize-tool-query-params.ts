import { resolveComparisonWindow } from "./resolve-comparison-window"
import { resolveMetricIntent } from "./resolve-metric-intent"
import { resolveScope } from "./resolve-scope"
import { resolveTimeWindow } from "./resolve-time-window"
import type {
  NormalizeToolQueryParamsInput,
  NormalizeToolQueryParamsResult,
  ResolvedToolInput,
  SemanticToolInput,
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

export function normalizeToolQueryParams(
  input: NormalizeToolQueryParamsInput
): NormalizeToolQueryParamsResult {
  const time = resolveTimeWindow(input.rawInput, input.runtimeContext)
  if (time.status !== "ready") {
    return {
      status: "needs_clarification",
      reason: time.reason,
      clarificationQuestion: time.clarificationQuestion,
      userMessage: time.userMessage,
    }
  }

  const scope = resolveScope(input.rawInput, input.runtimeContext)
  if (scope.status !== "ready") return scope

  const comparisonWindow = resolveComparisonWindow(input.rawInput, input.runtimeContext, time.window)
  const metricIntent = resolveMetricIntent(input.toolName, input.rawInput, scope.scope, Boolean(comparisonWindow))
  if (metricIntent.status !== "ready") {
    return {
      status: "unsupported",
      reason: metricIntent.reason,
      userMessage: metricIntent.userMessage,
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
      group_by: input.rawInput.group_by,
      filters: input.rawInput.filters,
      freshness: resolveFreshness(input.rawInput, time.window.label),
      limit: metricIntent.limit,
    },
    assumptions: [...time.assumptions, ...scope.assumptions],
    warnings: time.warnings,
  }
}
