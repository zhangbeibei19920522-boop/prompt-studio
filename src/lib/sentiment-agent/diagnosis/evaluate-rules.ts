import type { AiProvider, ChatMessage } from "@/types/ai"

import { queryAgentTurns, listAgentsInWindow, type AgentTurnConversation } from "../data-store/agent-turns-query"
import { listTrainingRules, type TrainingRuleRecord } from "../data-store/training-rules-store"
import {
  getRuleEvaluation,
  upsertRuleEvaluation,
  type RuleEvaluationRecord,
  type RuleEvaluationSampleEvidence,
} from "../data-store/rule-evaluations-store"

export interface EvaluateRulesInput {
  account: string
  windowStart: string
  windowEnd: string
  windowStartMs?: number | null
  windowEndMs?: number | null
  provider: AiProvider
  /** Limit to these rule categories (e.g. ["compliance"]). Empty = all. */
  categories?: string[]
  /** Limit to these agents. Empty = all agents in the window. */
  agents?: string[]
  /** Max conversations per agent fed to the judge. */
  conversationLimit?: number
  /** Re-evaluate even if a cached result exists for the window. */
  force?: boolean
  evaluator?: string
}

export interface EvaluateRulesResult {
  evaluated: number
  cached: number
  skippedNoTurns: number
  evaluations: RuleEvaluationRecord[]
}

interface JudgeVerdict {
  violationCount: number
  evaluatedTurnCount: number
  confidence: number
  samples: RuleEvaluationSampleEvidence[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : ""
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

function buildAgentTranscript(conversations: AgentTurnConversation[]): {
  transcript: string
  agentTurnCount: number
} {
  const lines: string[] = []
  let agentTurnCount = 0
  for (const conv of conversations) {
    lines.push(`# conversation ${conv.conversationId}`)
    for (const turn of conv.turns) {
      const speaker = turn.role === "agent" ? "AGENT" : turn.role === "user" ? "CUSTOMER" : turn.role.toUpperCase()
      const text = turn.textMasked || turn.text
      if (!text) continue
      if (turn.role === "agent") agentTurnCount += 1
      lines.push(`[${conv.conversationId}#${turn.turnIndex}] ${speaker}: ${text}`)
    }
    lines.push("")
  }
  return { transcript: lines.join("\n"), agentTurnCount }
}

export function buildRuleJudgeMessages(rule: TrainingRuleRecord, transcript: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You are a QA evaluator checking whether a customer-service AGENT violated a specific training rule.",
        "Only judge the AGENT's own turns. Ignore the customer's turns except as context.",
        "A violation means the agent did something the rule says to avoid, or failed to do something the rule requires when the situation clearly called for it.",
        "Be conservative: if the transcript does not clearly show a violation, do not count it. Do not invent quotes.",
        "Return ONLY valid JSON, no markdown.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Rule title: ${rule.title}`,
        `Rule: ${rule.ruleText || rule.title}`,
        rule.doActions.length > 0 ? `Must do: ${rule.doActions.join("; ")}` : "",
        rule.avoidActions.length > 0 ? `Must avoid: ${rule.avoidActions.join("; ")}` : "",
        "",
        "Return JSON with this exact shape:",
        "{",
        '  "evaluated_turn_count": <number of AGENT turns you considered>,',
        '  "violation_count": <number of AGENT turns that violate the rule>,',
        '  "confidence": <0..1 how confident overall>,',
        '  "violations": [',
        '    { "conversation_id": "...", "turn_id": "<conversation>#<index>", "quote": "<short agent quote>", "reason": "<why it violates>" }',
        "  ]",
        "}",
        "",
        "Transcript (agent and customer turns):",
        transcript,
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ]
}

export function parseJudgeVerdict(responseText: string): JudgeVerdict {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJsonPayload(responseText))
  } catch {
    return { violationCount: 0, evaluatedTurnCount: 0, confidence: 0, samples: [] }
  }
  if (!isRecord(parsed)) {
    return { violationCount: 0, evaluatedTurnCount: 0, confidence: 0, samples: [] }
  }
  const violationsRaw = Array.isArray(parsed.violations) ? parsed.violations : []
  const samples: RuleEvaluationSampleEvidence[] = violationsRaw
    .filter(isRecord)
    .map((v) => ({
      conversationId: asString(v.conversation_id),
      turnId: asString(v.turn_id) || undefined,
      quote: asString(v.quote),
      reason: asString(v.reason),
    }))
    .filter((s) => s.conversationId || s.quote)
    .slice(0, 5)

  const violationCount = Math.max(asNumber(parsed.violation_count), samples.length === 0 ? 0 : asNumber(parsed.violation_count, samples.length))
  return {
    violationCount: Math.max(0, Math.round(violationCount)),
    evaluatedTurnCount: Math.max(0, Math.round(asNumber(parsed.evaluated_turn_count))),
    confidence: Math.min(1, Math.max(0, asNumber(parsed.confidence))),
    samples,
  }
}

/**
 * Offline job: for each rule × agent, judge whether the agent's turns violate
 * the rule and write the result to sentiment_rule_evaluations. Cached by window
 * key (UNIQUE constraint), so re-runs skip already-evaluated pairs unless force.
 */
export async function evaluateRules(input: EvaluateRulesInput): Promise<EvaluateRulesResult> {
  const rules = listTrainingRules().filter(
    (rule) => !input.categories?.length || input.categories.includes(rule.category)
  )
  const agents =
    input.agents?.length
      ? input.agents
      : listAgentsInWindow(input.account, input.windowStartMs, input.windowEndMs)

  const result: EvaluateRulesResult = { evaluated: 0, cached: 0, skippedNoTurns: 0, evaluations: [] }

  for (const agent of agents) {
    const conversations = queryAgentTurns({
      account: input.account,
      agent,
      windowStartMs: input.windowStartMs,
      windowEndMs: input.windowEndMs,
      conversationLimit: input.conversationLimit ?? 20,
    })
    const { transcript, agentTurnCount } = buildAgentTranscript(conversations)
    if (agentTurnCount === 0) {
      result.skippedNoTurns += 1
      continue
    }

    for (const rule of rules) {
      if (!input.force) {
        const cached = getRuleEvaluation(rule.id, input.account, agent, input.windowStart, input.windowEnd)
        if (cached) {
          result.cached += 1
          result.evaluations.push(cached)
          continue
        }
      }

      const messages = buildRuleJudgeMessages(rule, transcript)
      const response = await input.provider.chat(messages, { temperature: 0, maxTokens: 1200 })
      const verdict = parseJudgeVerdict(response)
      const evaluatedTurns = verdict.evaluatedTurnCount > 0 ? verdict.evaluatedTurnCount : agentTurnCount
      const violationRate = evaluatedTurns > 0 ? verdict.violationCount / evaluatedTurns : 0

      upsertRuleEvaluation({
        ruleId: rule.id,
        knowledgeId: rule.knowledgeId,
        account: input.account,
        agent,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        evaluatedTurnCount: evaluatedTurns,
        violationCount: verdict.violationCount,
        violationRate,
        confidence: verdict.confidence,
        sampleEvidence: verdict.samples,
        evaluator: input.evaluator ?? "llm",
      })
      const saved = getRuleEvaluation(rule.id, input.account, agent, input.windowStart, input.windowEnd)
      if (saved) result.evaluations.push(saved)
      result.evaluated += 1
    }
  }

  return result
}
