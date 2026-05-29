import type { ModelAction, RuntimeToolCall } from "./types"

function extractJsonCandidate(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  if (fenced?.[1]) return fenced[1].trim()

  const trimmed = text.trim()
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed
  return null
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
    }
  }

  return {
    type: "error",
    message: `Invalid model action: unsupported type ${parsed.type}`,
    rawText,
  }
}
