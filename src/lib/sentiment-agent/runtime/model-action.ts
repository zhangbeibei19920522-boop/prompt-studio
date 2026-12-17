import type { ModelAction, MonitorProposal, RuntimeToolCall } from "./types"

function scanFirstBalancedObject(source: string, startIndex: number): string | null {
  let depth = 0
  let inString = false
  let escape = false
  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i]
    if (inString) {
      if (escape) {
        escape = false
        continue
      }
      if (ch === "\\") {
        escape = true
        continue
      }
      if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === "{") {
      depth += 1
      continue
    }
    if (ch === "}") {
      depth -= 1
      if (depth === 0) {
        return source.slice(startIndex, i + 1)
      }
    }
  }
  return null
}

function extractJsonCandidate(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  if (fenced?.[1]) {
    const fencedTrimmed = fenced[1].trim()
    if (fencedTrimmed.startsWith("{")) {
      const balanced = scanFirstBalancedObject(fencedTrimmed, 0)
      if (balanced) return balanced
    }
    return fencedTrimmed
  }

  const trimmed = text.trim()
  const firstBrace = trimmed.indexOf("{")
  if (firstBrace === -1) return null
  const balanced = scanFirstBalancedObject(trimmed, firstBrace)
  return balanced
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseToolCalls(value: unknown): RuntimeToolCall[] | null {
  if (!Array.isArray(value)) return null

  const calls: RuntimeToolCall[] = []
  for (const item of value) {
    if (!isRecord(item)) return null
    if (typeof item.id !== "string" || typeof item.name !== "string") return null
    if (!isRecord(item.input)) return null
    calls.push({
      id: item.id,
      name: item.name,
      input: item.input,
    })
  }

  return calls
}

function parseMonitorProposal(value: unknown): MonitorProposal | undefined {
  if (!isRecord(value)) return undefined
  const targetName = typeof value.target_name === "string" ? value.target_name.trim() : ""
  const metric = typeof value.metric === "string" ? value.metric.trim() : ""
  // 对象名和指标缺一不可——没有这两样，提议无法落库，整条提议丢弃（不影响主答案）。
  if (!targetName || !metric) return undefined

  const targetType = value.target_type === "team" ? "team" : "agent"
  const period = value.period === "daily" || value.period === "biweekly" ? value.period : "weekly"
  const baselineRaw = typeof value.baseline_value === "number" && Number.isFinite(value.baseline_value)
    ? value.baseline_value
    : null

  return {
    targetType,
    targetName,
    metric,
    metricLabel: typeof value.metric_label === "string" ? value.metric_label.trim() : metric,
    baselineValue: baselineRaw,
    reason: typeof value.reason === "string" ? value.reason.trim() : "",
    period,
  }
}

export function parseModelAction(text: string): ModelAction {
  const rawText = text
  const candidate = extractJsonCandidate(text)

  if (!candidate) {
    return {
      type: "final_answer",
      content: text.trim(),
      rawText,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch (error) {
    return {
      type: "error",
      message: `Invalid model action JSON: ${error instanceof Error ? error.message : "parse failed"}`,
      rawText,
    }
  }

  if (!isRecord(parsed) || typeof parsed.type !== "string") {
    return {
      type: "error",
      message: "Invalid model action: missing type",
      rawText,
    }
  }

  if (parsed.type === "tool_call") {
    const toolCalls = parseToolCalls(parsed.tool_calls)
    if (!toolCalls || toolCalls.length === 0) {
      return {
        type: "error",
        message: "Invalid model action: tool_call requires non-empty tool_calls",
        rawText,
      }
    }
    return {
      type: "tool_call",
      toolCalls,
      rawText,
    }
  }

  if (parsed.type === "final_answer" && typeof parsed.content === "string") {
    return {
      type: "final_answer",
      content: parsed.content,
      rawText,
      monitorProposal: parseMonitorProposal(parsed.monitor_proposal),
    }
  }

  return {
    type: "error",
    message: `Invalid model action: unsupported type ${parsed.type}`,
    rawText,
  }
}
