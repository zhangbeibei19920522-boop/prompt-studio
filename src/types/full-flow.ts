export type ConversationSourceEnvironment = 'stg' | 'prod'
export type OnlineBotRuntime = 'cdm4o-webhook' | 'livekit-cloud'
export type OnlineBotEnvironment = 'stg' | 'prod'

export interface OnlineBotTurn {
  role: 'user' | 'assistant'
  content: string
  initialMessage?: boolean
  sessionId?: string
  messageId?: string
  turnId?: string
  executionStatus?: string
  httpStatus?: number
  attempt?: number
  latencyMs?: number
  warnings?: string[]
  roomName?: string
  dispatchId?: string
  toolCalls?: OnlineBotToolCall[]
  stageName?: string
  sceneName?: string
  masterQuestion?: string
  ragRecall?: OnlineBotTurnRagRecall | null
}

export interface OnlineBotToolCall {
  callId?: string
  toolName?: string
  toolType?: string
  transport?: string
  status?: string
  phases?: string[]
  arguments?: Record<string, unknown>
  request?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: string
  durationMs?: number
}

export interface OnlineBotRagRecallPreview {
  title: string
  answer: string
}

export interface OnlineBotTurnRagRecall {
  cid: string
  messageId: string
  customer: string
  query?: string | null
  previews: OnlineBotRagRecallPreview[]
  matchedEventCount: number
  expectedQuestion?: string
  recallMatched?: boolean | null
  hydratedAt: string
  error?: string
}
