import type { AiProvider, ChatMessage } from "@/types/ai"

export type ToolResultStatus = "ready" | "partial" | "unavailable" | "sync_failed"

export type RuntimeEventType =
  | "run_started"
  | "model_thinking"
  | "tool_call_started"
  | "tool_call_completed"
  | "tool_call_failed"
  | "loop_continued"
  | "context_carried"
  | "answer_started"
  | "answer_grounding_checked"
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
  dataStatus?: ToolResultStatus
  metricStatus?: ToolResultStatus
  evidenceStatus?: ToolResultStatus
  knowledgeStatus?: ToolResultStatus
  guidanceStatus?: ToolResultStatus
  dataFreshness?: DataFreshnessSummary
  metricResults: unknown[]
  evidenceSet: unknown[]
  evidenceRefs: string[]
  knowledgeHits: unknown[]
  knowledgeMatches: unknown[]
  knowledgeEvidenceLinks: unknown[]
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
    }
  | {
      type: "error"
      message: string
      rawText: string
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
  plannerThreadContext?: RuntimePlannerThreadContext
  answerContext?: AnswerContext
  finalAnswer?: string
  fallbackReason?: string
  clarificationQuestion?: string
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
  tools: RuntimeTool[]
  now?: string
  timezone?: string
  maxIterations?: number
  maxToolCalls?: number
  abortSignal?: AbortSignal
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
}

export type ModelChatMessage = ChatMessage
