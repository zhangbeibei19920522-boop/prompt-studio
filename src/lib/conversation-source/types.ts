export type OnlineConversationSender = 'user' | 'bot'

export const PRECHAT_LINE_OPTIONS = [
  'hisensetv',
  'appliance',
  'refrigerator',
  'hisensesoundbar',
  'lasertv',
] as const

export type PrechatLine = typeof PRECHAT_LINE_OPTIONS[number]

export interface OnlineConversationTurn {
  sender: OnlineConversationSender
  message: string
  timestamp?: string
}

export interface OnlineConversation {
  conversationId: string
  customer: string
  channel: string
  startedAt: string | null
  endedAt: string | null
  turns: OnlineConversationTurn[]
  metadata: {
    isTransfer?: boolean
    transferType?: string
    knowledgeHit?: boolean
    unknown?: boolean
    greet?: boolean
    caseNumber?: string
    surveyOutcome?: string
    repeatCall?: boolean
    durations?: number
    userCount?: number
    botCount?: number
    prechatLine?: string
  }
}

export interface FetchOnlineConversationsInput {
  apiUrl: string
  customer: string
  sourceEnvironment?: 'prod' | 'stg'
  isProductionConversation?: boolean
  startTime: string | number | Date
  endTime: string | number | Date
  timezone?: string
  limit?: number
  prechatLine?: string
}

export interface FetchOnlineConversationInfoInput {
  apiUrl: string
  conversationId: string
}
