import type { AiProvider, ChatMessage } from "@/types/ai"
import type { RuntimeToolDescriptor } from "./runtime/types"

export interface RuntimeAnalysisPlan {
  steps: string[]
  toolStrategy: string[]
  successCriteria: string[]
  rawText: string
}

export interface CreateAnalysisPlanInput {
  provider?: AiProvider
  userQuestion: string
  account?: string
  availableTools: RuntimeToolDescriptor[]
  threadContext?: string
  abortSignal?: AbortSignal
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : []
}

function extractJsonPayload(text: string): string {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced?.[1]) return fenced[1].trim()
  const first = trimmed.indexOf("{")
  const last = trimmed.lastIndexOf("}")
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1)
  return trimmed
}

function buildPlanMessages(input: CreateAnalysisPlanInput): ChatMessage[] {
  const toolList = input.availableTools
    .map((tool) => `- ${tool.name}: ${tool.description}`)
    .join("\n")

  return [
    {
      role: "system",
      content: [
        "You are the planning node for a customer-service supervisor analytics agent.",
        "Create a short operational plan for the next agent turn before tools are selected.",
        "Do not solve the supervisor question directly.",
        "Do not invent data. Plan only from the question, thread context, and available tools.",
        "Separate root-cause analysis from rule/compliance diagnosis.",
        "For root-cause or 'why did this metric get worse' questions, prefer metrics -> conversation evidence -> business explanation. Use knowledge only when the question explicitly asks for SOP, compliance, policy, training, or service-rule interpretation.",
        "For diagnosis, training, compliance, policy, or coaching questions, prefer a path from evidence to knowledge to semantic rule check to supervisor guidance when those tools are available.",
        "Do not treat keyword or grep knowledge matches alone as final diagnosis; plan semantic rule check before final answer when the user asks for rule, compliance, training, policy, or service-quality judgment.",
        "Return ONLY valid JSON, no markdown.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Account: ${input.account ?? "unknown"}`,
        `Supervisor question: ${input.userQuestion}`,
        input.threadContext ? `Thread context:\n${input.threadContext}` : "",
        "",
        "Available tools:",
        toolList || "(none)",
        "",
        "Return JSON with this exact shape:",
        "{",
        '  "steps": ["short step 1", "short step 2"],',
        '  "tool_strategy": ["tool_name_to_consider"],',
        '  "success_criteria": ["what must be true before final_answer"]',
        "}",
      ].filter(Boolean).join("\n"),
    },
  ]
}

function parsePlan(response: string): RuntimeAnalysisPlan | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJsonPayload(response))
  } catch {
    return null
  }

  if (!isRecord(parsed)) return null

  const steps = stringArray(parsed.steps).slice(0, 6)
  const toolStrategy = stringArray(parsed.tool_strategy ?? parsed.toolStrategy).slice(0, 8)
  const successCriteria = stringArray(parsed.success_criteria ?? parsed.successCriteria).slice(0, 6)
  if (steps.length === 0 && toolStrategy.length === 0 && successCriteria.length === 0) return null

  return {
    steps,
    toolStrategy,
    successCriteria,
    rawText: response,
  }
}

export function formatAnalysisPlanForModel(plan: RuntimeAnalysisPlan): string {
  const lines = ["Internal analysis plan for this turn:"]
  if (plan.steps.length > 0) {
    lines.push("Steps:")
    plan.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`))
  }
  if (plan.toolStrategy.length > 0) {
    lines.push(`Tool strategy: ${plan.toolStrategy.join(" -> ")}`)
  }
  if (plan.successCriteria.length > 0) {
    lines.push("success criteria:")
    plan.successCriteria.forEach((criterion) => lines.push(`- ${criterion}`))
  }
  lines.push("Use this plan to decide tool calls. Revise it implicitly if tool results show a better path.")
  return lines.join("\n")
}

export async function createAnalysisPlan(input: CreateAnalysisPlanInput): Promise<RuntimeAnalysisPlan | null> {
  if (!input.provider) return null

  const response = await input.provider.chat(buildPlanMessages(input), {
    signal: input.abortSignal,
    maxTokens: 700,
  })
  return parsePlan(response)
}
