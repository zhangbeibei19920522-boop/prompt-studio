import type { AiProvider, ChatMessage } from "@/types/ai"
import type { TurnContract } from "@/lib/sentiment-agent/planner/turn-contract"

export type ToolResultStatus = "ready" | "partial" | "unavailable" | "sync_failed"

export type RuntimeEventType =
  | "run_started"
  | "analysis_plan_created"
  | "model_thinking"
  | "tool_call_started"
  | "tool_call_completed"
  | "tool_call_failed"
  | "loop_continued"
  | "context_carried"
  | "answer_started"
  | "answer_grounding_checked"
  | "answer_quality_checked"
  | "answer_critic_checked"
  | "clarification_requested"
  | "run_completed"
  | "run_fallback"

export interface RuntimeToolDescriptor {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
}

export interface RuntimeToolCall {
  id: string
  name: string
  input: Record<string, unknown>
}

export interface RuntimeToolResult {
  toolCallId: string
  toolName: string
  status: ToolResultStatus
  summary: string
  data: unknown
  /**
   * Pre-computed Chinese summary of the result so the model does not need to
   * recompute numbers. Composer and grounded final-answer validation also
   * read this field.
   */
  naturalSummary?: string
  /**
   * Flat snake_case extraction of headline numbers (e.g. negative_rate,
   * conversation_count). Used by grounded final-answer validation to confirm
   * any numbers in the model's answer come from real tool data.
   */
  groundedFacts?: GroundedFact[]
  evidence?: unknown[]
  conversationWindows?: unknown[]
  dataFreshness?: DataFreshnessSummary
  limitations: string[]
  nextSuggestions: string[]
  resultRef?: string
  missingData?: string[]
  dataRequest?: ToolDataRequest
  userMessage?: string
  /**
   * If true, the runtime should ask the supervisor a clarifying question
   * (using userMessage) rather than running the answer composer. Used by the
   * planner when it cannot resolve the user's time window / scope / metric.
   */
  clarificationNeeded?: boolean
  fallbackAvailable?: boolean
}

/**
 * One verifiable fact emitted by a tool. The grounded answer validator checks
 * that any number/percentage/entity name in the model's final answer can be
 * traced back to one of these.
 */
export interface GroundedFact {
  kind: "number" | "percent" | "entity"
  value: number | string
  /** snake_case label that explains what the fact represents. */
  label: string
}

export interface RuntimeTool {
  name: string
  description: string
  execute(input: Record<string, unknown>, context: RuntimeToolContext): Promise<RuntimeToolResult>
}

export interface RuntimeToolContext {
  runId: string
  threadId: string
  account?: string
  toolCall: RuntimeToolCall
  abortSignal?: AbortSignal
}

export interface RuntimeEvent {
  runId: string
  threadId: string
  sequence: number
  eventType: RuntimeEventType
  label: string
  status: "running" | "completed" | "failed"
  toolName?: string
  metadata?: Record<string, unknown>
  createdAt: string
}

export interface ToolTraceRecord {
  sequence: number
  toolCall: RuntimeToolCall
  result: RuntimeToolResult
  durationMs: number
}

export interface DataFreshnessSummary {
  source?: string
  updatedAt?: string
  windowStart?: string
  windowEnd?: string
  coverage?: string
}

export interface ToolDataRequest {
  neededData: string[]
  sendTo: string
  note?: string
}

export interface RuntimeResolvedWindow {
  label: string
  start: string
  end: string
  timezone: string
  granularity: "none" | "hour" | "day" | "week"
}

export interface RuntimeResolvedScope {
  account?: string
  team?: string | null
  agent?: string | null
}

export interface RuntimeFocusEntity {
  type: string
  id?: string | null
  name?: string
  displayName?: string
  attributes?: Record<string, unknown>
  source?: string
  confidence?: number
}

export interface RuntimeFocusResultSetItem {
  rank?: number
  entity: RuntimeFocusEntity
  metrics?: Record<string, unknown>
  attributes?: Record<string, unknown>
}

export interface RuntimeFocusResultSet {
  type: string
  primaryEntityType?: string
  items: RuntimeFocusResultSetItem[]
}

export interface RuntimePlannerThreadContext {
  lastWindow?: RuntimeResolvedWindow
  lastComparisonWindow?: RuntimeResolvedWindow
  lastScope?: RuntimeResolvedScope
  lastMetricIntent?: string
  lastQueryType?: string
  focusEntity?: RuntimeFocusEntity
  mentionedEntities?: RuntimeFocusEntity[]
  lastResultSet?: RuntimeFocusResultSet
}

export interface AnswerContext {
  userQuestion: string
  threadContext?: string
  resolvedQuery?: unknown
  /**
   * Per-tool-call resolved inputs in execution order. Each entry corresponds to
   * one query_metrics / query_conversations call. Used by the composer to
   * render multi-segment ranking answers (e.g. "最多 + 最少" composite questions).
   */
  resolvedQueries?: unknown[]
  /**
   * Grouped metric results, one group per query_metrics call, paired with the
   * tool input that produced them. Composer renders one ranking segment per
   * group.
   */
  metricResultGroups?: { input: unknown; data: unknown[] }[]
  dataStatus?: ToolResultStatus
  metricStatus?: ToolResultStatus
  evidenceStatus?: ToolResultStatus
  knowledgeStatus?: ToolResultStatus
  guidanceStatus?: ToolResultStatus
  dataFreshness?: DataFreshnessSummary
  metricResults: unknown[]
  /** Per-tool naturalSummary strings, in execution order. Used by the fallback composer. */
  naturalSummaries?: string[]
  evidenceSet: unknown[]
  evidenceRefs: string[]
  knowledgeHits: unknown[]
  knowledgeMatches: unknown[]
  knowledgeEvidenceLinks: unknown[]
  candidateConversationWindows?: unknown[]
  ruleChecks?: unknown[]
  supervisorGuidance: unknown[]
  citations: unknown[]
  resultRefs: string[]
  groundedFacts: GroundedFact[]
  limitations: string[]
  missingRequirements: string[]
  missingData: string[]
  dataRequest?: {
    message: string
    email: string
    neededData?: string[]
    sendTo?: string
    note?: string
  }
  fallbackReason?: string
}

export type ModelAction =
  | {
      type: "tool_call"
      toolCalls: RuntimeToolCall[]
      rawText: string
    }
  | {
      type: "final_answer"
      content: string
      rawText: string
      /** 可选：LLM 判断「这事值得持续盯」时附带的监控提议；不值得则缺省。主管确认后才落库。 */
      monitorProposal?: MonitorProposal
    }
  | {
      type: "error"
      message: string
      rawText: string
    }

/** LLM 在 final_answer 时附带的监控提议（提议-确认循环：LLM 建议，主管拍板）。 */
export interface MonitorProposal {
  /** 盯的对象类型。 */
  targetType: "agent" | "team"
  /** 盯的对象名（坐席名/团队名）。必须来自工具结果，不能凭空造。 */
  targetName: string
  /** 盯的指标 id（catalog 内的 metric id）。 */
  metric: string
  /** 指标的中文可读名，用于卡片展示。 */
  metricLabel: string
  /** 当前基线值（来自本次诊断的真实值）。 */
  baselineValue: number | null
  /** 为什么这事值得持续盯——给主管看的理由。 */
  reason: string
  /** LLM 建议的复查周期；主管可在确认卡片改。 */
  period: "daily" | "weekly" | "biweekly"
}

export interface RuntimeMessage {
  role: "system" | "user" | "assistant" | "tool"
  content: string
  toolName?: string
  toolCallId?: string
}

export interface SentimentRuntimeState {
  runId: string
  threadId: string
  account?: string
  userQuestion: string
  messages: RuntimeMessage[]
  iterationCount: number
  maxIterations: number
  toolCallCount: number
  maxToolCalls: number
  lastToolCalls: RuntimeToolCall[]
  toolTrace: ToolTraceRecord[]
  toolStatuses: Record<string, ToolResultStatus>
  events: RuntimeEvent[]
  resultRefs: string[]
  turnContract?: TurnContract
  plannerThreadContext?: RuntimePlannerThreadContext
  analysisPlan?: {
    steps: string[]
    toolStrategy: string[]
    successCriteria: string[]
  }
  answerContext?: AnswerContext
  finalAnswer?: string
  /** 仅在 grounding 通过、采纳了 LLM 答案时附带；兜底/澄清路径不带。 */
  monitorProposal?: MonitorProposal
  fallbackReason?: string
  clarificationQuestion?: string
  /** 已用掉的 grounding 重试次数。final_answer 失败时反馈给 LLM 重答，达上限才兜底。 */
  groundingRetryCount?: number
  /** 已用掉的回答质量重试次数。final_answer 答得不够时反馈给 LLM 补查，达上限才兜底。 */
  qualityRetryCount?: number
  /** 已用掉的 LLM critic 重试次数。critic 认为答得不够时反馈给 LLM 补查或重写。 */
  criticRetryCount?: number
  abortSignal?: AbortSignal
}

export interface RunSentimentRuntimeInput {
  runId: string
  threadId: string
  account?: string
  userQuestion: string
  threadContext?: string
  plannerThreadContext?: RuntimePlannerThreadContext
  provider: AiProvider
  analysisPlanProvider?: AiProvider
  answerCriticProvider?: AiProvider
  tools: RuntimeTool[]
  /** Real clock time for product/date-context answers. */
  wallNow?: string
  /** Latest demo/sample data timestamp. Defaults to now. */
  dataNow?: string
  now?: string
  timezone?: string
  maxIterations?: number
  maxToolCalls?: number
  abortSignal?: AbortSignal
  onEvent?: (event: RuntimeEvent) => void
}

export interface SentimentRuntimeResult {
  runId: string
  threadId: string
  status: "completed" | "partial" | "clarifying" | "failed"
  finalAnswer: string
  answerContext: AnswerContext
  events: RuntimeEvent[]
  toolTrace: ToolTraceRecord[]
  messages: RuntimeMessage[]
  plannerThreadContext?: RuntimePlannerThreadContext
  turnContract?: TurnContract
  /** 可选：LLM 在通过 grounding 的 final_answer 上附带的监控提议；主管确认后才落库。 */
  monitorProposal?: MonitorProposal
}

export type ModelChatMessage = ChatMessage
