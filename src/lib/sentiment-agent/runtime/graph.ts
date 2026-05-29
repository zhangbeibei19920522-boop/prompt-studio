import { Annotation, END, START, StateGraph } from "@langchain/langgraph"
import type { AiProvider } from "@/types/ai"
import { normalizeToolQueryParams } from "@/lib/sentiment-agent/planner"
import type {
  NormalizeToolQueryParamsResult,
  PlannerRuntimeContext,
  QueryToolName,
  ResolvedToolInput,
} from "@/lib/sentiment-agent/planner"
import { assembleAnswerContext } from "./answer-context"
import { composeAnswer } from "./answer-composer"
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
  const systemPrompt = buildSentimentSystemPrompt({
    account: input.account,
    availableTools: input.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
    })),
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

function factsByKind(facts: GroundedFact[], kind: GroundedFact["kind"]): number[] {
  return facts
    .filter((fact) => fact.kind === kind)
    .map((fact) => typeof fact.value === "number" ? fact.value : Number(fact.value))
    .filter((value) => Number.isFinite(value))
}

function entityFacts(facts: GroundedFact[]): string[] {
  return facts
    .filter((fact) => fact.kind === "entity")
    .map((fact) => String(fact.value).trim().toLowerCase())
    .filter(Boolean)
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

function unverifiedPercents(content: string, facts: GroundedFact[]): string[] {
  const factValues = factsByKind(facts, "percent")
  const findings: string[] = []
  for (const match of content.matchAll(PERCENT_PATTERN)) {
    const value = Number(match[1])
    if (!Number.isFinite(value)) continue
    if (!percentMatchesFact(value, factValues)) findings.push(`${match[0]}`)
  }
  return findings
}

function unverifiedNumbers(content: string, facts: GroundedFact[]): string[] {
  const factValues = factsByKind(facts, "number")
  const findings: string[] = []
  for (const match of content.matchAll(NUMBER_PATTERN)) {
    const value = Number(match[1])
    if (!Number.isFinite(value)) continue
    if (Math.abs(value) <= NEUTRAL_NUMBER_THRESHOLD) continue
    if (!numberMatchesFact(value, factValues)) findings.push(match[1])
  }
  return findings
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

interface GroundingCheckResult {
  passed: boolean
  reason?: string
  metadata: Record<string, unknown>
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
    return { passed: false, reason: "missing_result_ref", metadata: { availableRefs: context.resultRefs } }
  }

  if (context.groundedFacts.length === 0) {
    return { passed: true, metadata: { mode: "loose" } }
  }

  const badPercents = unverifiedPercents(content, context.groundedFacts)
  if (badPercents.length > 0) {
    return {
      passed: false,
      reason: "unverified_percent",
      metadata: { offending: badPercents.slice(0, 5) },
    }
  }

  const badNumbers = unverifiedNumbers(content, context.groundedFacts)
  if (badNumbers.length > 0) {
    return {
      passed: false,
      reason: "unverified_number",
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
  const callModel = async (state: typeof GraphAnnotation.State) => {
    let runtime = appendEvent(state.runtime, {
      eventType: "model_thinking",
      label: "Planning the next analysis step",
      status: "running",
    }, input.now)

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
    return {
      runtime: appendEvent(state.runtime, {
        eventType: "loop_continued",
        label: "Continuing analysis with the tool results",
        status: "completed",
      }, input.now),
      action: undefined,
    }
  }

  const finalAnswer = async (state: typeof GraphAnnotation.State) => {
    let runtime = appendEvent(state.runtime, {
      eventType: "answer_started",
      label: "Composing supervisor-facing answer",
      status: "running",
    }, input.now)

    const answerContext = assembleAnswerContext({ state: runtime })
    const groundingCheck = checkGrounding(state.action, answerContext)
    runtime = appendGroundingEvent(
      runtime,
      groundingCheck.passed ? "passed" : "rejected",
      groundingCheck.reason ?? "ok",
      groundingCheck.metadata,
      input.now
    )
    const content = groundingCheck.passed && state.action?.type === "final_answer"
      ? state.action.content.trim()
      : composeAnswer(answerContext)
    runtime = {
      ...runtime,
      finalAnswer: content,
      answerContext,
    }

    runtime = appendEvent(runtime, {
      eventType: "run_completed",
      label: "Analysis completed",
      status: "completed",
    }, input.now)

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
    return { runtime, action: undefined }
  }

  const graph = new StateGraph(GraphAnnotation)
    .addNode("call_model", callModel)
    .addNode("execute_tools", executeTools)
    .addNode("continue_loop", continueLoop)
    .addNode("clarify_user", clarifyUser)
    .addNode("final_answer", finalAnswer)
    .addNode("fallback_answer", fallbackAnswer)
    .addEdge(START, "call_model")
    .addConditionalEdges("call_model", routeAction)
    .addConditionalEdges("execute_tools", routeAfterTools)
    .addEdge("continue_loop", "call_model")
    .addEdge("clarify_user", END)
    .addEdge("final_answer", END)
    .addEdge("fallback_answer", END)
    .compile()

  const initialState = createInitialState(input)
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
  }
}
