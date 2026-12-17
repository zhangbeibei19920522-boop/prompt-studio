import type { AiProvider, ChatMessage } from "@/types/ai"
import type { AnswerContext } from "./runtime/types"

export type AnswerCriticVerdict = "sufficient" | "needs_more_tools" | "rewrite_answer"

export interface AnswerCriticResult {
  passed: boolean
  verdict: AnswerCriticVerdict
  reason: string
  feedback?: string
  metadata: Record<string, unknown>
}

export interface CritiqueFinalAnswerInput {
  provider?: AiProvider
  userQuestion: string
  finalAnswer: string
  turnIntent?: string
  answerContext: AnswerContext
  analysisPlan?: {
    steps: string[]
    toolStrategy: string[]
    successCriteria: string[]
  }
  abortSignal?: AbortSignal
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key].trim() : ""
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

function safeContextSummary(context: AnswerContext): Record<string, unknown> {
  return {
    result_refs: context.resultRefs,
    metric_status: context.metricStatus,
    evidence_status: context.evidenceStatus,
    knowledge_status: context.knowledgeStatus,
    guidance_status: context.guidanceStatus,
    metric_result_count: context.metricResults.length,
    evidence_count: context.evidenceSet.length,
    knowledge_hit_count: context.knowledgeHits.length,
    knowledge_match_count: context.knowledgeMatches.length,
    rule_check_count: context.ruleChecks?.length ?? 0,
    guidance_count: context.supervisorGuidance.length,
    natural_summaries: (context.naturalSummaries ?? []).slice(0, 6),
    limitations: context.limitations.slice(0, 8),
    missing_data: context.missingData.slice(0, 8),
  }
}

function safeAnalysisPlanSummary(plan: CritiqueFinalAnswerInput["analysisPlan"]): Record<string, unknown> | null {
  if (!plan) return null
  return {
    steps: plan.steps.slice(0, 6),
    tool_strategy: plan.toolStrategy.slice(0, 8),
    success_criteria: plan.successCriteria.slice(0, 6),
  }
}

function plannedToolSet(plan: CritiqueFinalAnswerInput["analysisPlan"]): Set<string> {
  return new Set((plan?.toolStrategy ?? []).map((tool) => tool.trim()).filter(Boolean))
}

function hasSemanticRuleResult(context: AnswerContext): boolean {
  return (context.ruleChecks?.length ?? 0) > 0
    || context.knowledgeMatches.length > 0
    || context.knowledgeEvidenceLinks.length > 0
    || (context.candidateConversationWindows?.length ?? 0) > 0
}

function plannedToolCoverageCheck(input: CritiqueFinalAnswerInput): AnswerCriticResult | null {
  const tools = plannedToolSet(input.analysisPlan)
  const semanticRuleRequired = input.turnIntent
    ? ["compliance_review", "training_review", "service_rule_review"].includes(input.turnIntent)
    : /合规|违规|违反|培训|服务规范|sop|规则|rule/i.test(input.userQuestion)
  if (semanticRuleRequired && tools.has("analyze_knowledge_match") && !hasSemanticRuleResult(input.answerContext)) {
    return {
      passed: false,
      verdict: "needs_more_tools",
      reason: "missing_planned_semantic_rule_check",
      feedback: [
        "当前内部计划要求执行 analyze_knowledge_match，但 answer context 里还没有语义规则判定结果。",
        "请先确保已有会话证据和知识规则，再调用 analyze_knowledge_match 获取 ruleChecks / knowledge matches。",
        "拿到语义判定后再回答：说明是已确认问题、候选风险、合规还是证据不足。",
      ].join("\n"),
      metadata: {
        plannedTool: "analyze_knowledge_match",
        ruleCheckCount: input.answerContext.ruleChecks?.length ?? 0,
        knowledgeMatchCount: input.answerContext.knowledgeMatches.length,
      },
    }
  }

  if (tools.has("generate_supervisor_guidance") && input.answerContext.supervisorGuidance.length === 0) {
    return {
      passed: false,
      verdict: "needs_more_tools",
      reason: "missing_planned_supervisor_guidance",
      feedback: [
        "当前内部计划要求执行 generate_supervisor_guidance，但 answer context 里还没有主管辅导建议结果。",
        "请在已有指标、证据、知识或语义判定的基础上调用 generate_supervisor_guidance。",
        "拿到建议结果后再回答主管动作、培训主题和后续抽查建议。",
      ].join("\n"),
      metadata: {
        plannedTool: "generate_supervisor_guidance",
        guidanceCount: input.answerContext.supervisorGuidance.length,
      },
    }
  }

  return null
}

function buildCriticMessages(input: CritiqueFinalAnswerInput): ChatMessage[] {
  const planSummary = safeAnalysisPlanSummary(input.analysisPlan)
  return [
    {
      role: "system",
      content: [
        "You are an answer quality critic for a customer-service supervisor analytics agent.",
        "Judge whether the draft answer actually answers the supervisor's question with enough available evidence.",
        "Use the planned success criteria as a checklist when available.",
        "Do not require impossible data. If the draft is answerable with current context, return sufficient.",
        "If the draft is shallow, off-topic, or lacks available evidence that should be fetched, return needs_more_tools with concrete feedback for the agent.",
        "If the draft only needs rewriting from existing context, return rewrite_answer.",
        "Return ONLY valid JSON, no markdown.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Supervisor question: ${input.userQuestion}`,
        "",
        "Draft answer:",
        input.finalAnswer,
        "",
        "Available answer context summary:",
        JSON.stringify(safeContextSummary(input.answerContext), null, 2),
        planSummary ? [
          "",
          "Planned success criteria and tool strategy:",
          JSON.stringify(planSummary, null, 2),
        ].join("\n") : "",
        "",
        "Return JSON with this exact shape:",
        "{",
        '  "verdict": "sufficient | needs_more_tools | rewrite_answer",',
        '  "reason": "<short reason>",',
        '  "feedback": "<what the agent should do next; required unless verdict is sufficient>"',
        "}",
      ].join("\n"),
    },
  ]
}

function parseCriticResult(response: string): AnswerCriticResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJsonPayload(response))
  } catch {
    return {
      passed: true,
      verdict: "sufficient",
      reason: "critic_parse_failed",
      metadata: { parseFailed: true },
    }
  }

  if (!isRecord(parsed)) {
    return {
      passed: true,
      verdict: "sufficient",
      reason: "critic_parse_failed",
      metadata: { parseFailed: true },
    }
  }

  const rawVerdict = stringField(parsed, "verdict")
  const verdict: AnswerCriticVerdict =
    rawVerdict === "needs_more_tools" || rawVerdict === "rewrite_answer"
      ? rawVerdict
      : "sufficient"
  const reason = stringField(parsed, "reason") || verdict
  const feedback = stringField(parsed, "feedback")

  return {
    passed: verdict === "sufficient",
    verdict,
    reason,
    feedback: verdict === "sufficient" ? undefined : feedback,
    metadata: {
      verdict,
      reason,
      hasFeedback: Boolean(feedback),
    },
  }
}

export async function critiqueFinalAnswer(input: CritiqueFinalAnswerInput): Promise<AnswerCriticResult> {
  const plannedCoverage = plannedToolCoverageCheck(input)
  if (plannedCoverage) return plannedCoverage

  if (!input.provider) {
    return {
      passed: true,
      verdict: "sufficient",
      reason: "critic_not_configured",
      metadata: { skipped: true },
    }
  }

  const response = await input.provider.chat(buildCriticMessages(input), {
    signal: input.abortSignal,
    maxTokens: 700,
  })
  const result = parseCriticResult(response)
  if (!result.passed && !result.feedback) {
    return {
      passed: true,
      verdict: "sufficient",
      reason: "critic_feedback_missing",
      metadata: { skipped: true, originalVerdict: result.verdict, originalReason: result.reason },
    }
  }
  return result
}
