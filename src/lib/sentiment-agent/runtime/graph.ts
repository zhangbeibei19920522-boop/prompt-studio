import { Annotation, END, START, StateGraph } from "@langchain/langgraph"
import type { AiProvider } from "@/types/ai"
import { createAnalysisPlan, formatAnalysisPlanForModel } from "@/lib/sentiment-agent/analysis-plan"
import { critiqueFinalAnswer } from "@/lib/sentiment-agent/answer-critic"
import { checkAnswerQuality } from "@/lib/sentiment-agent/answer-quality"
import { normalizeToolQueryParams } from "@/lib/sentiment-agent/planner"
import { classifyTurnContract } from "@/lib/sentiment-agent/planner/turn-contract"
import type {
  NormalizeToolQueryParamsResult,
  PlannerRuntimeContext,
  QueryToolName,
  ResolvedToolInput,
} from "@/lib/sentiment-agent/planner"
import { assembleAnswerContext } from "./answer-context"
import { composeAnswer, redactSensitiveText } from "./answer-composer"
import { parseModelAction } from "./model-action"
import { buildSentimentSystemPrompt } from "./prompt"
import { executeRuntimeToolCalls } from "./tools"
import type {
  ModelAction,
  ModelChatMessage,
  GroundedFact,
  RuntimeEvent,
  RuntimeMessage,
  RuntimeToolCall,
  RuntimeToolResult,
  RuntimePlannerThreadContext,
  RuntimeFocusEntity,
  RuntimeFocusResultSet,
  RunSentimentRuntimeInput,
  SentimentRuntimeResult,
  SentimentRuntimeState,
  AnswerContext,
} from "./types"

interface GraphRuntimeState {
  runtime: SentimentRuntimeState
  action?: ModelAction
}

type PlannerFailureResult = Exclude<
  NormalizeToolQueryParamsResult,
  { status: "ready" | "adjusted"; resolvedInput: ResolvedToolInput; assumptions: string[]; warnings: string[] }
>

type PlannerSuccessResult = {
  status: "ready" | "adjusted"
  resolvedInput: ResolvedToolInput
  assumptions: string[]
  warnings: string[]
}

const GraphAnnotation = Annotation.Root({
  runtime: Annotation<SentimentRuntimeState>(),
  action: Annotation<ModelAction | undefined>(),
})

function eventSequence(state: SentimentRuntimeState): number {
  return state.events.length + 1
}

function createRuntimeEvent(
  state: SentimentRuntimeState,
  event: Omit<RuntimeEvent, "runId" | "threadId" | "sequence" | "createdAt">,
  now?: string
): RuntimeEvent {
  return {
    runId: state.runId,
    threadId: state.threadId,
    sequence: eventSequence(state),
    createdAt: now ?? new Date().toISOString(),
    ...event,
  }
}

function appendEvent(
  state: SentimentRuntimeState,
  event: Omit<RuntimeEvent, "runId" | "threadId" | "sequence" | "createdAt">,
  now?: string
): SentimentRuntimeState {
  return {
    ...state,
    events: [...state.events, createRuntimeEvent(state, event, now)],
  }
}

function extractNaturalSummary(content: string): string | null {
  try {
    const parsed = JSON.parse(content) as { natural_summary?: unknown }
    return typeof parsed.natural_summary === "string" && parsed.natural_summary.trim().length > 0
      ? parsed.natural_summary.trim()
      : null
  } catch {
    return null
  }
}

function toModelMessages(messages: RuntimeMessage[]): ModelChatMessage[] {
  return messages.map((message) => {
    if (message.role === "tool") {
      const naturalSummary = extractNaturalSummary(message.content)
      const header = `Tool result from ${message.toolName ?? "unknown"} (call_id=${message.toolCallId ?? "no-call-id"})`
      const summaryLine = naturalSummary ? `\nKey facts (use these numbers verbatim):\n${naturalSummary}` : ""
      return {
        role: "user",
        content: `${header}${summaryLine}\nFull JSON:\n${message.content}`,
      }
    }

    return {
      role: message.role,
      content: message.content,
    }
  })
}

function createInitialState(input: RunSentimentRuntimeInput): SentimentRuntimeState {
  const effectiveNow = input.now ?? input.dataNow ?? input.wallNow ?? new Date().toISOString()
  const turnContract = classifyTurnContract({
    question: input.userQuestion,
    rawInput: {},
    context: {
      now: effectiveNow,
      timezone: input.timezone ?? "Asia/Shanghai",
      defaultAccount: input.account,
      currentQuestion: input.userQuestion,
      threadContext: input.plannerThreadContext,
    },
  })

  const systemPrompt = buildSentimentSystemPrompt({
    account: input.account,
    availableTools: input.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
    })),
    wallNow: input.wallNow,
    dataNow: input.dataNow ?? input.now,
    now: input.now,
  })

  const initial: SentimentRuntimeState = {
    runId: input.runId,
    threadId: input.threadId,
    account: input.account,
    userQuestion: input.userQuestion,
    messages: [
      { role: "system", content: systemPrompt },
      ...(input.threadContext ? [{ role: "system" as const, content: `Thread context:\n${input.threadContext}` }] : []),
      { role: "user", content: input.userQuestion },
    ],
    iterationCount: 0,
    maxIterations: input.maxIterations ?? 6,
    toolCallCount: 0,
    maxToolCalls: input.maxToolCalls ?? 12,
    lastToolCalls: [],
    toolTrace: [],
    toolStatuses: {},
    events: [],
    resultRefs: [],
    turnContract,
    plannerThreadContext: input.plannerThreadContext,
    abortSignal: input.abortSignal,
  }

  const started = appendEvent(initial, {
    eventType: "run_started",
    label: "Understanding the supervisor question",
    status: "completed",
  }, input.now)

  if (input.plannerThreadContext) {
    return appendEvent(started, {
      eventType: "context_carried",
      label: "Loaded follow-up context from previous turn",
      status: "completed",
      metadata: contextCarriedMetadata(input.plannerThreadContext),
    }, input.now)
  }

  return started
}

function contextCarriedMetadata(context: RuntimePlannerThreadContext): Record<string, unknown> {
  return {
    focusEntityName: context.focusEntity?.displayName ?? context.focusEntity?.name ?? null,
    focusEntityType: context.focusEntity?.type ?? null,
    mentionedEntityCount: context.mentionedEntities?.length ?? 0,
    lastWindowLabel: context.lastWindow?.label ?? null,
    lastQueryType: context.lastQueryType ?? null,
    lastMetricIntent: context.lastMetricIntent ?? null,
  }
}

async function callProvider(provider: AiProvider, state: SentimentRuntimeState): Promise<string> {
  return provider.chat(toModelMessages(state.messages), {
    signal: state.abortSignal,
  })
}

function appendAssistantMessage(state: SentimentRuntimeState, content: string): SentimentRuntimeState {
  return {
    ...state,
    messages: [...state.messages, { role: "assistant", content }],
  }
}

function appendUserMessage(state: SentimentRuntimeState, content: string): SentimentRuntimeState {
  return {
    ...state,
    messages: [...state.messages, { role: "user", content }],
  }
}

function appendToolResultMessages(
  state: SentimentRuntimeState,
  results: Awaited<ReturnType<typeof executeRuntimeToolCalls>>["results"]
): SentimentRuntimeState {
  return {
    ...state,
    messages: [
      ...state.messages,
      ...results.map((result): RuntimeMessage => ({
        role: "tool",
        toolName: result.toolName,
        toolCallId: result.toolCallId,
        content: JSON.stringify({
          tool_call_id: result.toolCallId,
          tool_name: result.toolName,
          status: result.status,
          summary: result.summary,
          natural_summary: result.naturalSummary,
          grounded_facts: result.groundedFacts,
          data: result.data,
          evidence: result.evidence,
          conversation_windows: result.conversationWindows,
          data_freshness: result.dataFreshness,
          limitations: result.limitations,
          next_suggestions: result.nextSuggestions,
          result_ref: result.resultRef,
          missing_data: result.missingData,
          data_request: result.dataRequest,
          user_message: result.userMessage,
          fallback_available: result.fallbackAvailable,
        }),
      })),
    ],
  }
}

function routeAction(state: GraphRuntimeState): "execute_tools" | "final_answer" | "fallback_answer" {
  if (state.action?.type === "tool_call") return "execute_tools"
  if (state.action?.type === "final_answer") return "final_answer"
  return "fallback_answer"
}

function routeAfterCreatePlan(state: GraphRuntimeState): "answer_date_context" | "call_model" {
  return state.runtime.turnContract?.intent === "date_context" ? "answer_date_context" : "call_model"
}

function pendingClarificationQuestion(state: SentimentRuntimeState): string | null {
  if (state.clarificationQuestion) return null
  for (let index = state.toolTrace.length - 1; index >= 0; index -= 1) {
    const result = state.toolTrace[index]?.result
    if (result?.clarificationNeeded && result.userMessage) {
      return result.userMessage
    }
  }
  return null
}

const HARD_FAILURE_REASON_PATTERNS: RegExp[] = [
  /^Invalid model action/i,
  /no model response configured/i,
  /provider error/i,
]

function isHardFailure(reason: string | undefined): boolean {
  if (!reason) return false
  return HARD_FAILURE_REASON_PATTERNS.some((pattern) => pattern.test(reason))
}

function resolveRuntimeStatus(state: SentimentRuntimeState): SentimentRuntimeResult["status"] {
  if (state.clarificationQuestion) return "clarifying"
  if (state.fallbackReason) {
    return isHardFailure(state.fallbackReason) ? "failed" : "partial"
  }
  return "completed"
}

function routeAfterTools(state: GraphRuntimeState): "clarify_user" | "continue_loop" | "fallback_answer" {
  if (pendingClarificationQuestion(state.runtime)) return "clarify_user"
  if (state.runtime.toolCallCount >= state.runtime.maxToolCalls) return "fallback_answer"
  if (state.runtime.iterationCount >= state.runtime.maxIterations) return "fallback_answer"
  return "continue_loop"
}

// final_answer 节点：grounding 失败且要重试时会清空 action 并把反馈塞进 messages，
// 此时路由回 call_model 让 LLM 重答；否则（已写入 finalAnswer）结束。
function routeAfterFinalAnswer(state: GraphRuntimeState): "call_model" | "__end__" {
  if (!state.action && !state.runtime.finalAnswer) return "call_model"
  return "__end__"
}

function datePart(value: string | undefined): string {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[1]}年${Number(match[2])}月${Number(match[3])}日` : "未指定"
}

function timePart(value: string | undefined): string {
  const match = value?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/)
  return match ? `${match[1]} ${match[2]}` : value ?? "未指定"
}

function buildDateContextAnswer(input: RunSentimentRuntimeInput): string {
  const timezone = input.timezone ?? "Asia/Shanghai"
  const wallNow = input.wallNow ?? input.now
  const dataNow = input.dataNow ?? input.now
  const wallDate = datePart(wallNow)
  const dataDate = datePart(dataNow)
  if (!dataNow || wallDate === dataDate) {
    return `今天是 ${wallDate}（${timezone}）。`
  }
  return [
    `真实今天是 ${wallDate}（${timezone}）。`,
    `这个 Demo 的本地样例数据最新到 ${timePart(dataNow)}，所以指标查询里“今天”会按 ${dataDate} 的数据窗口计算。`,
  ].join("\n")
}

function isQueryToolName(name: string): name is QueryToolName {
  return name === "query_metrics" || name === "query_conversations"
}

function isResolvedToolInput(input: Record<string, unknown>): input is ResolvedToolInput & Record<string, unknown> {
  return typeof input.window === "object"
    && input.window !== null
    && typeof input.scope === "object"
    && input.scope !== null
    && typeof input.query_type === "string"
    && Array.isArray(input.metrics)
}

function isPlannerSuccessResult(result: NormalizeToolQueryParamsResult): result is PlannerSuccessResult {
  return result.status === "ready" || result.status === "adjusted"
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" && (record[key] as string).trim().length > 0
    ? (record[key] as string).trim()
    : ""
}

function numericMetrics(record: Record<string, unknown>): Record<string, unknown> {
  const metrics: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "number" && Number.isFinite(value)) metrics[key] = value
  }
  return metrics
}

function entityFromRankingRow(record: Record<string, unknown>, rank: number, type: "agent" | "team"): RuntimeFocusEntity | null {
  const name = type === "agent"
    ? stringField(record, "agent") || stringField(record, "agentName") || stringField(record, "agent_name")
    : stringField(record, "team") || stringField(record, "teamName") || stringField(record, "team_name")
  if (!name) return null

  return {
    type,
    name,
    displayName: name,
    attributes: {
      ...record,
      rank,
    },
    source: "tool_result",
    confidence: rank === 1 ? 0.9 : 0.75,
  }
}

function resultSetFromMetricData(data: unknown): RuntimeFocusResultSet | undefined {
  const record = asRecord(data)
  const agentRanking = asArray(record.agentRanking ?? record.agent_ranking).map(asRecord)
  if (agentRanking.length > 0) {
    return {
      type: "ranking",
      primaryEntityType: "agent",
      items: agentRanking.flatMap((row, index) => {
        const rank = index + 1
        const entity = entityFromRankingRow(row, rank, "agent")
        return entity ? [{ rank, entity, metrics: numericMetrics(row), attributes: row }] : []
      }),
    }
  }

  const teamRanking = asArray(record.teamRanking ?? record.team_ranking).map(asRecord)
  if (teamRanking.length > 0) {
    return {
      type: "ranking",
      primaryEntityType: "team",
      items: teamRanking.flatMap((row, index) => {
        const rank = index + 1
        const entity = entityFromRankingRow(row, rank, "team")
        return entity ? [{ rank, entity, metrics: numericMetrics(row), attributes: row }] : []
      }),
    }
  }

  return undefined
}

function resultSetFromConversationData(data: unknown): RuntimeFocusResultSet | undefined {
  const rows = asArray(data).map(asRecord).filter((row) => Object.keys(row).length > 0)
  if (rows.length === 0) return undefined

  const items = rows.flatMap((row, index) => {
    const conversationId = stringField(row, "conversationId") || stringField(row, "conversation_id")
    if (!conversationId) return []
    const entity: RuntimeFocusEntity = {
      type: "conversation",
      id: conversationId,
      name: conversationId,
      displayName: conversationId,
      attributes: row,
      source: "tool_result",
      confidence: index === 0 ? 0.85 : 0.7,
    }
    return [{ rank: index + 1, entity, attributes: row }]
  })

  return items.length > 0
    ? { type: "conversation_list", primaryEntityType: "conversation", items }
    : undefined
}

function focusMemoryFromTrace(state: SentimentRuntimeState): Pick<RuntimePlannerThreadContext, "focusEntity" | "mentionedEntities" | "lastResultSet"> {
  for (const record of [...state.toolTrace].reverse()) {
    const resultSet = record.result.toolName === "query_metrics"
      ? resultSetFromMetricData(record.result.data)
      : record.result.toolName === "query_conversations"
        ? resultSetFromConversationData(record.result.data)
        : undefined
    if (!resultSet || resultSet.items.length === 0) continue
    return {
      focusEntity: resultSet.items[0]?.entity,
      mentionedEntities: resultSet.items.map((item) => item.entity),
      lastResultSet: resultSet,
    }
  }

  return {}
}

function latestPlannerThreadContext(state: SentimentRuntimeState): RuntimePlannerThreadContext | undefined {
  const latest = [...state.toolTrace]
    .reverse()
    .map((record) => record.toolCall.input)
    .find(isResolvedToolInput)

  const focusMemory = focusMemoryFromTrace(state)
  if (!latest) return Object.keys(focusMemory).length > 0 ? focusMemory : undefined

  return {
    lastWindow: latest.window,
    lastComparisonWindow: latest.comparison_window,
    lastScope: latest.scope,
    lastMetricIntent: latest.metrics.join(","),
    lastQueryType: latest.query_type,
    ...focusMemory,
  }
}

function plannerThreadContextForState(state: SentimentRuntimeState): PlannerRuntimeContext["threadContext"] {
  return latestPlannerThreadContext(state) ?? state.plannerThreadContext
}

function plannerResultForToolCall(
  toolCall: RuntimeToolCall,
  result: PlannerFailureResult
): RuntimeToolResult {
  const clarificationQuestion = result.clarificationQuestion?.trim()
  const userFacingMessage = clarificationQuestion || result.userMessage
  const isClarification = result.status === "needs_clarification" && Boolean(clarificationQuestion)
  return {
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    status: "unavailable",
    summary: result.userMessage,
    data: null,
    limitations: [result.userMessage],
    nextSuggestions: clarificationQuestion ? [clarificationQuestion] : [],
    userMessage: userFacingMessage,
    clarificationNeeded: isClarification,
    fallbackAvailable: !isClarification,
  }
}

const PERCENT_PATTERN = /(-?\d+(?:\.\d+)?)\s*%/g
const NUMBER_PATTERN = /(?<![A-Za-z0-9_])(-?\d+(?:\.\d+)?)(?![%A-Za-z0-9_])/g
const PERCENT_TOLERANCE = 0.5
const NUMBER_TOLERANCE_RATIO = 0.05
const NUMBER_TOLERANCE_MIN = 0.5
const NEUTRAL_NUMBER_THRESHOLD = 1
const MAX_GROUNDING_RETRIES = 2
const MAX_QUALITY_RETRIES = 2
const MAX_CRITIC_RETRIES = 2
const NON_RETRYABLE_GROUNDING_REASONS = new Set(["data_unavailable", "no_final_answer", "empty_answer"])
const TURN_REF_PATTERN = /\bturn:[A-Za-z0-9_.-]+:\d+\b/g
const CONVERSATION_REF_PATTERN = /\bconv-[A-Za-z0-9_-]+\b/g
const SENTENCE_SPLIT_PATTERN = /[。！？!?\n]+/
const RULE_VIOLATION_TERMS = [
  "违规",
  "违反规定",
  "违反规则",
  "违反了",
  "不合规",
]
const RULE_VIOLATION_POSITIVE_CUES = [
  "存在",
  "发现",
  "确认",
  "判定",
  "构成",
  "出现",
  "有",
]
const RULE_VIOLATION_NEGATING_CUES = [
  "未发现",
  "没有发现",
  "没有证据",
  "没有工具返回",
  "没有任何",
  "未确认",
  "没有确认",
  "不能确认",
  "不能判定",
  "不能给出",
  "不能做",
  "无法确认",
  "无法判定",
  "不足以确认",
  "证据不足",
  "证据不足以确认",
  "无",
  "不是",
  "候选",
  "疑似",
  "风险",
  "可能",
  "不代表",
  "没有 status='violation'",
  '没有 status="violation"',
  "insufficient",
  "not confirmed",
]
const AGENT_NAME_TOKEN_PATTERN = String.raw`[A-Z][A-Za-z'’.-]*[a-z][A-Za-z'’.-]*`
const LEADING_AGENT_NAME_PATTERN = new RegExp(
  String.raw`^${AGENT_NAME_TOKEN_PATTERN}(?:\s+${AGENT_NAME_TOKEN_PATTERN})+\b`
)
const SCOPED_AGENT_CLAIM_TERMS = [
  "坐席",
  "负面率",
  "首响",
  "超时率",
  "接线量",
  "会话",
  "平均",
  "排名",
  "agent",
  "negative rate",
  "conversation",
  "frt",
]

function factsByKind(facts: GroundedFact[], kind: GroundedFact["kind"]): number[] {
  return facts
    .filter((fact) => fact.kind === kind)
    .map((fact) => typeof fact.value === "number" ? fact.value : Number(fact.value))
    .filter((value) => Number.isFinite(value))
}

function percentMatchesFact(value: number, facts: number[]): boolean {
  return facts.some((fact) => {
    const factPercent = Math.abs(fact) <= 1 ? fact * 100 : fact
    return Math.abs(value - factPercent) <= PERCENT_TOLERANCE
  })
}

function numberMatchesFact(value: number, facts: number[]): boolean {
  return facts.some((fact) => {
    const tolerance = Math.max(NUMBER_TOLERANCE_MIN, Math.abs(fact) * NUMBER_TOLERANCE_RATIO)
    return Math.abs(value - fact) <= tolerance
  })
}

function unverifiedPercents(content: string, facts: GroundedFact[], extraPercents: number[]): string[] {
  const factValues = [...factsByKind(facts, "percent"), ...extraPercents]
  const findings: string[] = []
  for (const match of content.matchAll(PERCENT_PATTERN)) {
    const value = Number(match[1])
    if (!Number.isFinite(value)) continue
    if (!percentMatchesFact(value, factValues)) findings.push(`${match[0]}`)
  }
  return findings
}

function unverifiedNumbers(content: string, facts: GroundedFact[], extraNumbers: number[]): string[] {
  const factValues = [...factsByKind(facts, "number"), ...extraNumbers]
  const findings: string[] = []
  for (const match of content.matchAll(NUMBER_PATTERN)) {
    const value = Number(match[1])
    if (!Number.isFinite(value)) continue
    if (isStructuralNumberToken(content, match.index ?? -1, match[1] ?? "")) continue
    if (Math.abs(value) <= NEUTRAL_NUMBER_THRESHOLD) continue
    if (!numberMatchesFact(value, factValues)) findings.push(match[1])
  }
  return findings
}

function isStructuralNumberToken(content: string, index: number, token: string): boolean {
  if (index < 0 || !token) return false

  const lineStart = content.lastIndexOf("\n", index) + 1
  const beforeOnLine = content.slice(lineStart, index)
  const after = content.slice(index + token.length, index + token.length + 8)
  if (/^\s*$/.test(beforeOnLine) && /^\s*[\).、．]\s*/.test(after)) return true

  const before = content.slice(Math.max(0, index - 4), index)
  return /第\s*$/.test(before) && /^\s*(点|条|项|部分|步|段)/.test(after)
}

// 工具的 naturalSummary 是工具自己陈述的、已背书的文字。其中出现的数字/百分比
// 视为已 grounded —— 否则 LLM 照抄 natural_summary 反而会被判幻觉。
function numbersFromSummaries(summaries: string[] | undefined): { percents: number[]; numbers: number[] } {
  const percents: number[] = []
  const numbers: number[] = []
  for (const summary of summaries ?? []) {
    for (const match of summary.matchAll(PERCENT_PATTERN)) {
      const v = Number(match[1])
      if (Number.isFinite(v)) percents.push(v)
    }
    for (const match of summary.matchAll(NUMBER_PATTERN)) {
      const v = Number(match[1])
      if (Number.isFinite(v)) numbers.push(v)
    }
  }
  return { percents, numbers }
}

function maskResultRefsForGrounding(content: string, resultRefs: string[]): string {
  return resultRefs.reduce((current, resultRef) => {
    const ref = resultRef.trim()
    return ref ? current.split(ref).join("[result_ref]") : current
  }, content)
}

function stringArrayField(record: Record<string, unknown>, key: string): string[] {
  return Array.isArray(record[key])
    ? record[key].filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
}

function ruleCheckStatus(value: unknown): string {
  const record = asRecord(value)
  return stringField(record, "status")
}

function addGroundedEvidenceRef(
  refs: Set<string>,
  conversations: Set<string>,
  value: string
): void {
  const ref = value.trim()
  if (!ref) return
  refs.add(ref)
  if (ref.startsWith("conv-")) conversations.add(ref)
  for (const match of ref.matchAll(CONVERSATION_REF_PATTERN)) {
    conversations.add(match[0])
  }
}

function collectGroundedEvidenceRefs(context: AnswerContext): { refs: string[]; conversations: string[] } {
  const refs = new Set<string>()
  const conversations = new Set<string>()

  for (const ref of context.evidenceRefs) addGroundedEvidenceRef(refs, conversations, ref)

  for (const item of context.evidenceSet.map(asRecord)) {
    for (const key of ["id", "evidenceId", "evidence_id", "turnId", "turn_id", "conversationId", "conversation_id"]) {
      const value = stringField(item, key)
      if (value) addGroundedEvidenceRef(refs, conversations, value)
    }
  }

  for (const item of context.knowledgeMatches.map(asRecord)) {
    for (const ref of stringArrayField(item, "evidenceRefs")) addGroundedEvidenceRef(refs, conversations, ref)
  }

  for (const item of context.knowledgeEvidenceLinks.map(asRecord)) {
    const evidenceId = stringField(item, "evidenceId")
    if (evidenceId) addGroundedEvidenceRef(refs, conversations, evidenceId)
  }

  for (const item of (context.candidateConversationWindows ?? []).map(asRecord)) {
    for (const key of ["windowId", "conversationId"]) {
      const value = stringField(item, key)
      if (value) addGroundedEvidenceRef(refs, conversations, value)
    }
  }

  for (const item of (context.ruleChecks ?? []).map(asRecord)) {
    const conversationId = stringField(item, "conversationId")
    if (conversationId) addGroundedEvidenceRef(refs, conversations, conversationId)
    for (const ref of stringArrayField(item, "evidenceRefs")) addGroundedEvidenceRef(refs, conversations, ref)
  }

  return {
    refs: Array.from(refs),
    conversations: Array.from(conversations),
  }
}

function unverifiedEvidenceRefs(content: string, context: AnswerContext): string[] {
  const grounded = collectGroundedEvidenceRefs(context)
  const validRefs = new Set(grounded.refs)
  const validConversations = new Set(grounded.conversations)
  const findings: string[] = []

  for (const match of content.matchAll(TURN_REF_PATTERN)) {
    if (!validRefs.has(match[0])) findings.push(match[0])
  }

  for (const match of content.matchAll(CONVERSATION_REF_PATTERN)) {
    if (!validConversations.has(match[0]) && !validRefs.has(match[0])) findings.push(match[0])
  }

  return Array.from(new Set(findings))
}

function normalizeAgentName(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase()
}

function agentNamesFromStructuredFilters(filters: Record<string, unknown>): string[] {
  return asArray(filters.agents)
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim())
}

function agentNamesFromResolvedQuery(value: unknown): string[] {
  const record = asRecord(value)
  const names: string[] = []
  const scope = asRecord(record.scope)
  const scopedAgent = stringField(scope, "agent")
  if (scopedAgent) names.push(scopedAgent)

  const topLevelAgent = stringField(record, "agent")
  if (topLevelAgent) names.push(topLevelAgent)

  const structuredFilters = asRecord(record.structured_filters)
  names.push(...agentNamesFromStructuredFilters(structuredFilters))

  return names
}

function uniqueAgentNames(names: string[]): string[] {
  const byNormalizedName = new Map<string, string>()
  for (const name of names) {
    const normalized = normalizeAgentName(name)
    if (normalized && !byNormalizedName.has(normalized)) byNormalizedName.set(normalized, name.trim())
  }
  return Array.from(byNormalizedName.values())
}

function scopedAgentNames(context: AnswerContext): string[] {
  const names: string[] = []
  names.push(...agentNamesFromResolvedQuery(context.resolvedQuery))
  for (const query of context.resolvedQueries ?? []) {
    names.push(...agentNamesFromResolvedQuery(query))
  }
  return uniqueAgentNames(names)
}

function groundedAgentNames(context: AnswerContext): string[] {
  return uniqueAgentNames(
    context.groundedFacts
      .filter((fact) => fact.kind === "entity")
      .filter((fact) => fact.label.toLowerCase().includes("agent"))
      .map((fact) => typeof fact.value === "string" ? fact.value.trim() : "")
      .filter(Boolean)
  )
}

function stripListMarker(segment: string): string {
  return segment
    .trim()
    .replace(/^[>*\-\s]+/, "")
    .replace(/^\d+[\).、．]\s*/, "")
}

function isScopedAgentClaimSegment(segment: string): boolean {
  const normalized = segment.toLowerCase()
  return SCOPED_AGENT_CLAIM_TERMS.some((term) => normalized.includes(term.toLowerCase()))
}

function mentionedAgentNames(content: string): string[] {
  return uniqueAgentNames(
    content
      .split(SENTENCE_SPLIT_PATTERN)
      .filter(isScopedAgentClaimSegment)
      .map(stripListMarker)
      .map((segment) => segment.match(LEADING_AGENT_NAME_PATTERN)?.[0] ?? "")
      .filter(Boolean)
  )
}

function unverifiedScopedAgentClaims(content: string, context: AnswerContext): string[] {
  const scopedAgents = scopedAgentNames(context)
  if (scopedAgents.length !== 1) return []

  const allowedAgents = new Set(
    [...scopedAgents, ...groundedAgentNames(context)].map(normalizeAgentName)
  )

  return mentionedAgentNames(content)
    .filter((name) => !allowedAgents.has(normalizeAgentName(name)))
}

function hasConfirmedRuleViolation(context: AnswerContext): boolean {
  const ruleChecks = context.ruleChecks ?? []
  if (ruleChecks.length > 0) return ruleChecks.some((check) => ruleCheckStatus(check) === "violation")
  return context.knowledgeMatches.some((match) => Object.keys(asRecord(match)).length > 0)
}

function isNegatedRuleViolationSentence(sentence: string): boolean {
  const normalized = sentence.toLowerCase()
  return RULE_VIOLATION_NEGATING_CUES.some((cue) => normalized.includes(cue.toLowerCase()))
}

function isPositiveRuleViolationSentence(sentence: string): boolean {
  if (!RULE_VIOLATION_TERMS.some((term) => sentence.includes(term))) return false
  if (isNegatedRuleViolationSentence(sentence)) return false
  return RULE_VIOLATION_POSITIVE_CUES.some((cue) => sentence.includes(cue))
}

function unconfirmedRuleViolationClaims(content: string, context: AnswerContext): string[] {
  if ((context.ruleChecks ?? []).length === 0) return []
  if (hasConfirmedRuleViolation(context)) return []

  return content
    .split(SENTENCE_SPLIT_PATTERN)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .filter(isPositiveRuleViolationSentence)
    .slice(0, 5)
}

function appendGroundingEvent(
  state: SentimentRuntimeState,
  outcome: "passed" | "rejected",
  reason: string,
  metadata: Record<string, unknown>,
  now?: string
): SentimentRuntimeState {
  return appendEvent(state, {
    eventType: "answer_grounding_checked",
    label: outcome === "passed"
      ? "Model final answer passed grounding check"
      : `Model final answer rejected: ${reason}`,
    status: outcome === "passed" ? "completed" : "failed",
    metadata: { groundingOutcome: outcome, reason, ...metadata },
  }, now)
}

function appendQualityEvent(
  state: SentimentRuntimeState,
  outcome: "passed" | "rejected",
  reason: string,
  metadata: Record<string, unknown>,
  now?: string
): SentimentRuntimeState {
  return appendEvent(state, {
    eventType: "answer_quality_checked",
    label: outcome === "passed"
      ? "Model final answer passed quality check"
      : `Model final answer rejected by quality gate: ${reason}`,
    status: outcome === "passed" ? "completed" : "failed",
    metadata: { qualityOutcome: outcome, reason, ...metadata },
  }, now)
}

function appendCriticEvent(
  state: SentimentRuntimeState,
  outcome: "passed" | "rejected",
  reason: string,
  metadata: Record<string, unknown>,
  now?: string
): SentimentRuntimeState {
  return appendEvent(state, {
    eventType: "answer_critic_checked",
    label: outcome === "passed"
      ? "Model final answer passed critic check"
      : `Model final answer rejected by critic: ${reason}`,
    status: outcome === "passed" ? "completed" : "failed",
    metadata: { criticOutcome: outcome, reason, ...metadata },
  }, now)
}

interface GroundingCheckResult {
  passed: boolean
  reason?: string
  /** 给 LLM 看的中文纠错反馈：哪个数字/来源没依据 + 工具里的真实值。用于回环重答。 */
  feedback?: string
  metadata: Record<string, unknown>
}

function describeFactsForFeedback(facts: GroundedFact[]): string {
  const lines = facts
    .filter((fact) => fact.kind === "percent" || fact.kind === "number")
    .slice(0, 12)
    .map((fact) => {
      const raw = typeof fact.value === "number" ? fact.value : Number(fact.value)
      if (!Number.isFinite(raw)) return ""
      const label = redactSensitiveText(fact.label)
      if (fact.kind === "percent") {
        const pct = Math.abs(raw) <= 1 ? raw * 100 : raw
        return `- ${label}: ${Math.round(pct)}%`
      }
      return `- ${label}: ${raw}`
    })
    .filter(Boolean)
  return lines.join("\n")
}

function buildGroundingFeedback(
  reason: string,
  offending: string[],
  context: AnswerContext
): string {
  if (reason === "missing_result_ref") {
    const refs = context.resultRefs.join("、")
    return [
      "你的回答缺少来源标识（result_ref）。最终回答必须逐字包含至少一个工具返回的来源标识。",
      `可用的来源标识：${refs}`,
      "请在回答中原样写入其中至少一个，然后重写回答。",
    ].join("\n")
  }
  if (reason === "unconfirmed_rule_violation_claim") {
    return [
      "你把候选窗口或证据不足的 RuleCheck 写成了已确认违规，但工具没有返回任何 status='violation' 的 ruleChecks。",
      "请重写回答：只能说“候选风险窗口”“证据不足以确认违规”或“需要进一步抽查”，不能写成“存在违规/发现违规/违反规定”。",
      `可用的来源标识：${context.resultRefs.join("、")}`,
    ].join("\n")
  }
  if (reason === "unverified_evidence_ref") {
    const grounded = collectGroundedEvidenceRefs(context)
    const available = grounded.refs.length > 0
      ? grounded.refs.slice(0, 12).join("、")
      : "（工具没有返回可引用的 evidence ref。）"
    return [
      `你的回答引用了工具没有返回的证据标识：${offending.join("、")}。`,
      `可用的证据标识：${available}`,
      "请只引用上面列出的 turn / conversation 标识；如果没有可用标识，就不要写具体会话或 turn。",
    ].join("\n")
  }
  if (reason === "scoped_entity_mismatch") {
    const scoped = scopedAgentNames(context).join("、") || "（未识别）"
    return [
      `你的回答把当前 scoped 指标归因到了不匹配的坐席：${offending.join("、")}。`,
      `本轮工具查询的坐席对象是：${scoped}。`,
      "请重写回答：这些指标数字只能归因到本轮工具查询的坐席；如果要回答其他坐席，必须先重新查询对应坐席的数据。",
    ].join("\n")
  }
  const offendingText = offending.length > 0 ? offending.join("、") : "（部分数值）"
  const factText = describeFactsForFeedback(context.groundedFacts)
  return [
    `系统无法把你回答里的这些数值核对到工具数据：${offendingText}。`,
    "可能是你算错了，也可能这个数（比如证据条数）确实来自工具结果但没被登记为可核对的事实。",
    "工具返回、可直接引用的数值有：",
    factText || "（工具没有返回可核对的数值。）",
    "请这样处理后重写：能用上面列出的数值就用；如果某个数字（如“X 次”）是你从证据条目里数出来的，改成定性描述或直接引用具体证据，不要写不可核对的精确数字；拿不准的就不写。",
  ].join("\n")
}

function checkGrounding(action: ModelAction | undefined, context: AnswerContext): GroundingCheckResult {
  if (action?.type !== "final_answer") {
    return { passed: false, reason: "no_final_answer", metadata: {} }
  }
  const content = action.content.trim()
  if (!content) return { passed: false, reason: "empty_answer", metadata: {} }

  if (
    context.metricStatus === "unavailable"
    || context.dataStatus === "unavailable"
    || context.metricStatus === "sync_failed"
    || context.dataStatus === "sync_failed"
  ) {
    return { passed: false, reason: "data_unavailable", metadata: {} }
  }

  if (
    context.resultRefs.length > 0
    && !context.resultRefs.some((resultRef) => content.includes(resultRef))
  ) {
    return {
      passed: false,
      reason: "missing_result_ref",
      feedback: buildGroundingFeedback("missing_result_ref", [], context),
      metadata: { availableRefs: context.resultRefs },
    }
  }

  const ruleViolationClaims = unconfirmedRuleViolationClaims(content, context)
  if (ruleViolationClaims.length > 0) {
    return {
      passed: false,
      reason: "unconfirmed_rule_violation_claim",
      feedback: buildGroundingFeedback("unconfirmed_rule_violation_claim", ruleViolationClaims, context),
      metadata: { offending: ruleViolationClaims },
    }
  }

  const badEvidenceRefs = unverifiedEvidenceRefs(content, context)
  if (badEvidenceRefs.length > 0) {
    return {
      passed: false,
      reason: "unverified_evidence_ref",
      feedback: buildGroundingFeedback("unverified_evidence_ref", badEvidenceRefs, context),
      metadata: { offending: badEvidenceRefs.slice(0, 5) },
    }
  }

  const badScopedAgents = unverifiedScopedAgentClaims(content, context)
  if (badScopedAgents.length > 0) {
    return {
      passed: false,
      reason: "scoped_entity_mismatch",
      feedback: buildGroundingFeedback("scoped_entity_mismatch", badScopedAgents, context),
      metadata: {
        offending: badScopedAgents.slice(0, 5),
        scopedAgents: scopedAgentNames(context),
      },
    }
  }

  if (context.groundedFacts.length === 0) {
    return { passed: true, metadata: { mode: "loose" } }
  }

  const claimContent = maskResultRefsForGrounding(content, context.resultRefs)
  const summaryNumbers = numbersFromSummaries(context.naturalSummaries)

  const badPercents = unverifiedPercents(claimContent, context.groundedFacts, summaryNumbers.percents)
  if (badPercents.length > 0) {
    return {
      passed: false,
      reason: "unverified_percent",
      feedback: buildGroundingFeedback("unverified_percent", badPercents, context),
      metadata: { offending: badPercents.slice(0, 5) },
    }
  }

  const badNumbers = unverifiedNumbers(claimContent, context.groundedFacts, summaryNumbers.numbers)
  if (badNumbers.length > 0) {
    return {
      passed: false,
      reason: "unverified_number",
      feedback: buildGroundingFeedback("unverified_number", badNumbers, context),
      metadata: { offending: badNumbers.slice(0, 5) },
    }
  }

  return { passed: true, metadata: {} }
}

function prepareToolCallsForExecution(input: {
  state: SentimentRuntimeState
  toolCalls: RuntimeToolCall[]
  now: string
  timezone: string
}): {
  toolCalls: RuntimeToolCall[]
  preparedResults: Map<string, RuntimeToolResult>
} {
  const preparedResults = new Map<string, RuntimeToolResult>()
  const plannerContext: PlannerRuntimeContext = {
    now: input.now,
    timezone: input.timezone,
    defaultAccount: input.state.account,
    currentQuestion: input.state.userQuestion,
    threadContext: plannerThreadContextForState(input.state),
  }

  const toolCalls = input.toolCalls.map((toolCall) => {
    if (!isQueryToolName(toolCall.name)) return toolCall

    const plannerResult = normalizeToolQueryParams({
      toolName: toolCall.name,
      rawInput: toolCall.input,
      runtimeContext: plannerContext,
    })

    if (!isPlannerSuccessResult(plannerResult)) {
      preparedResults.set(toolCall.id, plannerResultForToolCall(toolCall, plannerResult))
      return toolCall
    }

    return {
      ...toolCall,
      input: { ...plannerResult.resolvedInput },
    }
  })

  return { toolCalls, preparedResults }
}

export async function runSentimentRuntime(input: RunSentimentRuntimeInput): Promise<SentimentRuntimeResult> {
  let emittedEventCount = 0

  function emitNewEvents(runtime: SentimentRuntimeState): void {
    if (!input.onEvent) {
      emittedEventCount = runtime.events.length
      return
    }

    for (const event of runtime.events.slice(emittedEventCount)) {
      input.onEvent(event)
    }
    emittedEventCount = runtime.events.length
  }

  const createPlan = async (state: typeof GraphAnnotation.State) => {
    if (!input.analysisPlanProvider) return state

    const plan = await createAnalysisPlan({
      provider: input.analysisPlanProvider,
      userQuestion: state.runtime.userQuestion,
      account: state.runtime.account,
      threadContext: input.threadContext,
      availableTools: input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
      })),
      abortSignal: state.runtime.abortSignal,
    }).catch(() => null)
    if (!plan) return state

    const runtime: SentimentRuntimeState = appendEvent({
      ...state.runtime,
      analysisPlan: {
        steps: plan.steps,
        toolStrategy: plan.toolStrategy,
        successCriteria: plan.successCriteria,
      },
      messages: [
        ...state.runtime.messages,
        {
          role: "system",
          content: formatAnalysisPlanForModel(plan),
        },
      ],
    }, {
      eventType: "analysis_plan_created",
      label: "Created internal analysis plan",
      status: "completed",
      metadata: {
        stepCount: plan.steps.length,
        toolStrategy: plan.toolStrategy,
        successCriteriaCount: plan.successCriteria.length,
      },
    }, input.now)
    emitNewEvents(runtime)
    return { runtime, action: state.action }
  }

  const callModel = async (state: typeof GraphAnnotation.State) => {
    let runtime = appendEvent(state.runtime, {
      eventType: "model_thinking",
      label: "Planning the next analysis step",
      status: "running",
    }, input.now)
    emitNewEvents(runtime)

    runtime = {
      ...runtime,
      iterationCount: runtime.iterationCount + 1,
    }

    const raw = await callProvider(input.provider, runtime)
    const action = parseModelAction(raw)
    runtime = appendAssistantMessage(runtime, raw)

    if (action.type === "error") {
      runtime = {
        ...runtime,
        fallbackReason: action.message,
      }
    }

    return { runtime, action }
  }

  const answerDateContext = async (state: typeof GraphAnnotation.State) => {
    let runtime = appendEvent(state.runtime, {
      eventType: "answer_started",
      label: "Composing supervisor-facing answer",
      status: "running",
    }, input.now)
    const answer = buildDateContextAnswer(input)
    runtime = {
      ...runtime,
      finalAnswer: answer,
    }
    const answerContext = assembleAnswerContext({ state: runtime })
    runtime = {
      ...runtime,
      answerContext,
    }
    runtime = appendEvent(runtime, {
      eventType: "run_completed",
      label: "Analysis completed",
      status: "completed",
    }, input.now)
    emitNewEvents(runtime)
    return { runtime, action: undefined }
  }

  const executeTools = async (state: typeof GraphAnnotation.State) => {
    if (state.action?.type !== "tool_call") return state
    const prepared = prepareToolCallsForExecution({
      state: state.runtime,
      toolCalls: state.action.toolCalls,
      now: input.now ?? new Date().toISOString(),
      timezone: input.timezone ?? "Asia/Shanghai",
    })

    const execution = await executeRuntimeToolCalls({
      state: state.runtime,
      tools: input.tools,
      toolCalls: prepared.toolCalls,
      preparedResults: prepared.preparedResults,
      now: input.now,
    })

    const toolStatuses = { ...state.runtime.toolStatuses }
    for (const result of execution.results) {
      toolStatuses[result.toolName] = result.status
    }

    const resultRefs = execution.results
      .map((result) => result.resultRef)
      .filter((value): value is string => Boolean(value))

    let runtime: SentimentRuntimeState = {
      ...state.runtime,
      lastToolCalls: prepared.toolCalls,
      toolCallCount: state.runtime.toolCallCount + state.action.toolCalls.length,
      toolTrace: [...state.runtime.toolTrace, ...execution.trace],
      toolStatuses,
      events: [...state.runtime.events, ...execution.events],
      resultRefs: [...state.runtime.resultRefs, ...resultRefs],
    }
    emitNewEvents(runtime)

    if (runtime.toolCallCount >= runtime.maxToolCalls) {
      runtime = {
        ...runtime,
        fallbackReason: "max tool calls reached",
      }
    } else if (runtime.iterationCount >= runtime.maxIterations) {
      runtime = {
        ...runtime,
        fallbackReason: "max iterations reached",
      }
    }

    runtime = appendToolResultMessages(runtime, execution.results)
    return { runtime, action: undefined }
  }

  const continueLoop = async (state: typeof GraphAnnotation.State) => {
    const runtime = appendEvent(state.runtime, {
      eventType: "loop_continued",
      label: "Continuing analysis with the tool results",
      status: "completed",
    }, input.now)
    emitNewEvents(runtime)
    return {
      runtime,
      action: undefined,
    }
  }

  const finalAnswer = async (state: typeof GraphAnnotation.State) => {
    let runtime = appendEvent(state.runtime, {
      eventType: "answer_started",
      label: "Composing supervisor-facing answer",
      status: "running",
    }, input.now)
    emitNewEvents(runtime)

    const answerContext = assembleAnswerContext({ state: runtime })
    const groundingCheck = checkGrounding(state.action, answerContext)
    runtime = appendGroundingEvent(
      runtime,
      groundingCheck.passed ? "passed" : "rejected",
      groundingCheck.reason ?? "ok",
      groundingCheck.metadata,
      input.now
    )
    emitNewEvents(runtime)

    // grounding 通过后继续检查回答是否真正答够；grounding 只防编造，quality 防浅答/答偏。
    if (groundingCheck.passed && state.action?.type === "final_answer") {
      const qualityCheck = checkAnswerQuality(state.action, answerContext)
      runtime = appendQualityEvent(
        runtime,
        qualityCheck.passed ? "passed" : "rejected",
        qualityCheck.reason ?? "ok",
        qualityCheck.metadata,
        input.now
      )
      emitNewEvents(runtime)

      if (!qualityCheck.passed) {
        const qualityRetryCount = runtime.qualityRetryCount ?? 0
        const canRetryQuality =
          Boolean(qualityCheck.feedback)
          && qualityRetryCount < MAX_QUALITY_RETRIES
          && runtime.iterationCount < runtime.maxIterations
          && runtime.toolCallCount < runtime.maxToolCalls

        if (canRetryQuality) {
          runtime = appendUserMessage(runtime, qualityCheck.feedback as string)
          runtime = {
            ...runtime,
            qualityRetryCount: qualityRetryCount + 1,
          }
          runtime = appendEvent(runtime, {
            eventType: "loop_continued",
            label: "Continuing analysis after answer quality feedback",
            status: "completed",
            metadata: { qualityRetry: qualityRetryCount + 1, reason: qualityCheck.reason },
          }, input.now)
          emitNewEvents(runtime)
          return { runtime, action: undefined }
        }

        const exhaustedReason =
          runtime.fallbackReason
          ?? (qualityRetryCount >= MAX_QUALITY_RETRIES ? "answer quality retries exhausted" : qualityCheck.reason)
        runtime = { ...runtime, fallbackReason: exhaustedReason }
        const fallbackContext = assembleAnswerContext({ state: runtime })
        runtime = {
          ...runtime,
          finalAnswer: composeAnswer(fallbackContext),
          answerContext: fallbackContext,
        }
        runtime = appendEvent(runtime, {
          eventType: "run_fallback",
          label: "Generated partial answer after quality gate fallback",
          status: "completed",
          metadata: {
            fallbackReason: exhaustedReason,
            qualityReason: qualityCheck.reason,
          },
        }, input.now)
        emitNewEvents(runtime)
        return { runtime, action: state.action }
      }

      const criticCheck = input.answerCriticProvider
        ? await critiqueFinalAnswer({
            provider: input.answerCriticProvider,
            userQuestion: runtime.userQuestion,
            finalAnswer: state.action.content.trim(),
            turnIntent: runtime.turnContract?.intent,
            answerContext,
            analysisPlan: runtime.analysisPlan,
            abortSignal: runtime.abortSignal,
          })
        : null
      if (criticCheck) {
        runtime = appendCriticEvent(
          runtime,
          criticCheck.passed ? "passed" : "rejected",
          criticCheck.reason,
          criticCheck.metadata,
          input.now
        )
        emitNewEvents(runtime)
      }

      if (criticCheck && !criticCheck.passed) {
        const criticRetryCount = runtime.criticRetryCount ?? 0
        const canRetryCritic =
          Boolean(criticCheck.feedback)
          && criticRetryCount < MAX_CRITIC_RETRIES
          && runtime.iterationCount < runtime.maxIterations
          && runtime.toolCallCount < runtime.maxToolCalls

        if (canRetryCritic) {
          runtime = appendUserMessage(runtime, criticCheck.feedback as string)
          runtime = {
            ...runtime,
            criticRetryCount: criticRetryCount + 1,
          }
          runtime = appendEvent(runtime, {
            eventType: "loop_continued",
            label: "Continuing analysis after answer critic feedback",
            status: "completed",
            metadata: {
              criticRetry: criticRetryCount + 1,
              verdict: criticCheck.verdict,
              reason: criticCheck.reason,
            },
          }, input.now)
          emitNewEvents(runtime)
          return { runtime, action: undefined }
        }

        const exhaustedReason =
          runtime.fallbackReason
          ?? (criticRetryCount >= MAX_CRITIC_RETRIES ? "answer critic retries exhausted" : criticCheck.reason)
        runtime = { ...runtime, fallbackReason: exhaustedReason }
        const fallbackContext = assembleAnswerContext({ state: runtime })
        runtime = {
          ...runtime,
          finalAnswer: composeAnswer(fallbackContext),
          answerContext: fallbackContext,
        }
        runtime = appendEvent(runtime, {
          eventType: "run_fallback",
          label: "Generated partial answer after critic fallback",
          status: "completed",
          metadata: {
            fallbackReason: exhaustedReason,
            criticReason: criticCheck.reason,
            criticVerdict: criticCheck.verdict,
          },
        }, input.now)
        emitNewEvents(runtime)
        return { runtime, action: state.action }
      }

      runtime = {
        ...runtime,
        finalAnswer: state.action.content.trim(),
        answerContext,
        // 监控提议只在采纳了 LLM 答案（过 grounding+quality+critic）时带出；
        // 任何兜底/重答路径都不附带。
        monitorProposal: state.action.monitorProposal,
      }
      runtime = appendEvent(runtime, {
        eventType: "run_completed",
        label: "Analysis completed",
        status: "completed",
      }, input.now)
      emitNewEvents(runtime)
      return { runtime, action: state.action }
    }

    // 未通过但还有重试预算且可纠正 → 把错误反馈塞回去，回环让 LLM 重答
    const retryCount = runtime.groundingRetryCount ?? 0
    const canRetry =
      Boolean(groundingCheck.feedback)
      && !NON_RETRYABLE_GROUNDING_REASONS.has(groundingCheck.reason ?? "")
      && retryCount < MAX_GROUNDING_RETRIES
      // 回环会经 call_model（iterationCount+1）。已到迭代上限就别再回，直接兜底，
      // 避免多打一次 provider。
      && runtime.iterationCount < runtime.maxIterations
    if (canRetry) {
      runtime = appendUserMessage(runtime, groundingCheck.feedback as string)
      runtime = {
        ...runtime,
        groundingRetryCount: retryCount + 1,
      }
      runtime = appendEvent(runtime, {
        eventType: "loop_continued",
        label: "Regenerating answer after grounding feedback",
        status: "completed",
        metadata: { groundingRetry: retryCount + 1, reason: groundingCheck.reason },
      }, input.now)
      emitNewEvents(runtime)
      // action 清空 → routeAfterFinalAnswer 路由回 call_model
      return { runtime, action: undefined }
    }

    // 重试耗尽 / 不可纠正（如缺数据）→ 纯兜底事实清单
    const exhaustedReason =
      runtime.fallbackReason
      ?? (retryCount >= MAX_GROUNDING_RETRIES ? "grounding retries exhausted" : undefined)
    runtime = { ...runtime, fallbackReason: exhaustedReason }
    // fallbackReason 设好后再组装 context，确保兜底文案与 answerContext 都带上原因
    const fallbackContext = assembleAnswerContext({ state: runtime })
    runtime = {
      ...runtime,
      finalAnswer: composeAnswer(fallbackContext),
      answerContext: fallbackContext,
    }
    runtime = appendEvent(runtime, {
      eventType: "answer_grounding_checked",
      label: "Generated fallback answer from grounded facts",
      status: "completed",
      metadata: {
        groundingOutcome: "fallback",
        reason: groundingCheck.reason ?? "fallback_answer",
      },
    }, input.now)
    emitNewEvents(runtime)
    runtime = appendEvent(runtime, {
      eventType: "run_completed",
      label: "Analysis completed",
      status: "completed",
    }, input.now)
    emitNewEvents(runtime)
    return { runtime, action: state.action }
  }

  const fallbackAnswer = async (state: typeof GraphAnnotation.State) => {
    const fallbackReason = state.runtime.fallbackReason
      ?? (state.runtime.iterationCount >= state.runtime.maxIterations ? "max iterations reached" : "runtime fallback")
    let runtime: SentimentRuntimeState = {
      ...state.runtime,
      fallbackReason,
    }
    const answerContext = assembleAnswerContext({ state: runtime })
    runtime = {
      ...runtime,
      finalAnswer: composeAnswer(answerContext),
      answerContext,
    }
    runtime = appendEvent(runtime, {
      eventType: "run_fallback",
      label: "Generated partial answer with available data",
      status: "completed",
      metadata: { fallbackReason },
    }, input.now)
    emitNewEvents(runtime)
    return { runtime, action: state.action }
  }

  const clarifyUser = async (state: typeof GraphAnnotation.State) => {
    const question = pendingClarificationQuestion(state.runtime) ?? "请补充更具体的时间窗口或分析对象。"
    let runtime: SentimentRuntimeState = {
      ...state.runtime,
      clarificationQuestion: question,
    }
    const answerContext = assembleAnswerContext({ state: runtime })
    runtime = {
      ...runtime,
      finalAnswer: question,
      answerContext,
    }
    runtime = appendEvent(runtime, {
      eventType: "clarification_requested",
      label: "Asking the supervisor to clarify before continuing",
      status: "completed",
      metadata: { question },
    }, input.now)
    emitNewEvents(runtime)
    return { runtime, action: undefined }
  }

  const graph = new StateGraph(GraphAnnotation)
    .addNode("create_plan", createPlan)
    .addNode("answer_date_context", answerDateContext)
    .addNode("call_model", callModel)
    .addNode("execute_tools", executeTools)
    .addNode("continue_loop", continueLoop)
    .addNode("clarify_user", clarifyUser)
    .addNode("final_answer", finalAnswer)
    .addNode("fallback_answer", fallbackAnswer)
    .addEdge(START, "create_plan")
    .addConditionalEdges("create_plan", routeAfterCreatePlan)
    .addEdge("answer_date_context", END)
    .addConditionalEdges("call_model", routeAction)
    .addConditionalEdges("execute_tools", routeAfterTools)
    .addEdge("continue_loop", "call_model")
    .addEdge("clarify_user", END)
    .addConditionalEdges("final_answer", routeAfterFinalAnswer, {
      call_model: "call_model",
      __end__: END,
    })
    .addEdge("fallback_answer", END)
    .compile()

  const initialState = createInitialState(input)
  emitNewEvents(initialState)
  const output = await graph.invoke({ runtime: initialState, action: undefined })
  const runtime = output.runtime
  const answerContext = runtime.answerContext ?? assembleAnswerContext({ state: runtime })
  const status = resolveRuntimeStatus(runtime)
  const plannerThreadContext = latestPlannerThreadContext(runtime) ?? runtime.plannerThreadContext

  return {
    runId: runtime.runId,
    threadId: runtime.threadId,
    status,
    finalAnswer: runtime.finalAnswer ?? "",
    answerContext,
    events: runtime.events,
    toolTrace: runtime.toolTrace,
    messages: runtime.messages,
    plannerThreadContext,
    turnContract: runtime.turnContract,
    monitorProposal: runtime.monitorProposal,
  }
}
