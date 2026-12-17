import type { PlannerRuntimeContext, SemanticToolInput } from "./schemas"

export type TurnIntent =
  | "metric_overview"
  | "metric_ranking"
  | "agent_attribute"
  | "cause_analysis"
  | "compliance_review"
  | "date_context"
  | "unknown"

export type TurnScopeMode = "global" | "inherit_focus" | "explicit" | "none"
export type TurnTimeMode = "data_now" | "explicit" | "inherited" | "default"
export type TurnEvidenceMode = "metrics_only" | "conversation_evidence" | "semantic_rule_check" | "none"

export interface TurnContract {
  intent: TurnIntent
  scopeMode: TurnScopeMode
  timeMode: TurnTimeMode
  evidenceMode: TurnEvidenceMode
  assumptions: string[]
}

export interface ClassifyTurnContractInput {
  question?: string
  rawInput: SemanticToolInput
  context: PlannerRuntimeContext
}

function normalizeText(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? ""
}

function combinedText(input: ClassifyTurnContractInput): string {
  return [
    input.question,
    input.context.currentQuestion,
    input.rawInput.scope_expression,
    input.rawInput.metric_intent,
    input.rawInput.query_type,
    input.rawInput.metrics?.join(" "),
  ].filter(Boolean).join(" ").toLowerCase()
}

function hasExplicitScope(rawInput: SemanticToolInput): boolean {
  const scope = rawInput.scope
  const structuredAgents = rawInput.structured_filters?.agents ?? []
  const structuredTeams = rawInput.structured_filters?.teams ?? []
  return Boolean(
    rawInput.scope_expression?.trim()
      || (typeof scope === "object" && scope !== null && !Array.isArray(scope) && (
        typeof scope.agent === "string" && scope.agent.trim().length > 0
        || typeof scope.team === "string" && scope.team.trim().length > 0
      ))
      || typeof (rawInput as Record<string, unknown>).agent === "string"
      || typeof (rawInput as Record<string, unknown>).team === "string"
      || structuredAgents.length === 1
      || structuredTeams.length === 1
  )
}

function hasPronounReference(text: string): boolean {
  return [
    "他",
    "她",
    "它",
    "这个",
    "那个",
    "这位",
    "该坐席",
    "这个坐席",
    "上面",
    "第一名",
    "第一个",
  ].some((token) => text.includes(token))
    || /\b(top 1|first|this|that)\b/.test(text)
}

function isGlobalScopeQuestion(text: string): boolean {
  return /哪些坐席|所有坐席|全部坐席|全体坐席|客服整体|整体客服|整体坐席|整体团队|整体会话|整体接线|全局|一共|总共|多少坐席|有多少对话|多少对话|有哪些坐席|接线量最多|接线量最|top\s*\d*/i.test(text)
}

function classifyIntent(text: string, rawInput: SemanticToolInput): TurnIntent {
  if (/今天是哪天|今天几号|当前日期|现在是哪天|demo.*日期|数据.*日期/.test(text)) return "date_context"
  if (/违规|合规|违反|违规发言|禁止话术|红线|sop|培训材料|服务规范/.test(text)) return "compliance_review"
  if (/为什么|原因|根因|为何|怎么会|哪里导致|负面率.*高|比较高/.test(text)) return "cause_analysis"
  if (/属于哪个\s*team|哪个\s*team|团队归属|team\s*归属|属于哪个组|哪个组/.test(text)) return "agent_attribute"
  if (rawInput.query_type === "ranking" || /最多|最少|最高|最低|最长|最短|top/.test(text)) return "metric_ranking"
  if (rawInput.query_type === "overview" || /多少|几个|有哪些|整体|一共|总共/.test(text)) return "metric_overview"
  return "unknown"
}

function evidenceModeFor(intent: TurnIntent): TurnEvidenceMode {
  if (intent === "compliance_review") return "semantic_rule_check"
  if (intent === "cause_analysis") return "conversation_evidence"
  if (intent === "date_context") return "none"
  return "metrics_only"
}

function timeModeFor(text: string, rawInput: SemanticToolInput, context: PlannerRuntimeContext): TurnTimeMode {
  const time = normalizeText(rawInput.time_expression)
  if (time || rawInput.window) return "explicit"
  if (/今天|今日|当前|现在/.test(text)) return "data_now"
  if (context.threadContext?.lastWindow) return "inherited"
  return "default"
}

function scopeModeFor(
  text: string,
  rawInput: SemanticToolInput,
  context: PlannerRuntimeContext,
  intent: TurnIntent
): TurnScopeMode {
  if (hasPronounReference(text)) return "inherit_focus"
  if (isGlobalScopeQuestion(text)) return "global"
  if (hasExplicitScope(rawInput)) return "explicit"
  if (context.threadContext?.lastScope?.agent && /复盘|怎么样|表现|情况/.test(text)) return "inherit_focus"
  if ((intent === "cause_analysis" || intent === "agent_attribute") && context.threadContext?.lastScope?.agent) {
    return "inherit_focus"
  }
  return "global"
}

export function classifyTurnContract(input: ClassifyTurnContractInput): TurnContract {
  const text = combinedText(input)
  const intent = classifyIntent(text, input.rawInput)
  const scopeMode = intent === "date_context" ? "none" : scopeModeFor(text, input.rawInput, input.context, intent)
  return {
    intent,
    scopeMode,
    timeMode: timeModeFor(text, input.rawInput, input.context),
    evidenceMode: evidenceModeFor(intent),
    assumptions: [`Turn Contract: intent=${intent}, scope=${scopeMode}`],
  }
}

export function applyTurnContractToRawInput(
  rawInput: SemanticToolInput,
  contract: TurnContract
): SemanticToolInput {
  if (contract.scopeMode !== "global") return rawInput
  return {
    ...rawInput,
    topic_reset: true,
    scope: {
      ...rawInput.scope,
      team: null,
      agent: null,
    },
    structured_filters: rawInput.structured_filters
      ? {
          ...rawInput.structured_filters,
          agents: undefined,
          teams: rawInput.structured_filters.teams,
        }
      : rawInput.structured_filters,
  }
}
