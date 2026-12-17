import type { OnlineConversation, OnlineConversationSender, OnlineConversationTurn } from './types'

interface RawConversationRecord {
  conversation_id?: unknown
  customer?: unknown
  start_time?: unknown
  end_time?: unknown
  channel?: unknown
  conversation_content?: unknown
  turns?: unknown
  messages?: unknown
  prechat?: unknown
  prechatLine?: unknown
  prechat_line?: unknown
  line?: unknown
  is_transfer?: unknown
  transfer_type?: unknown
  knowledge_hit?: unknown
  unknown?: unknown
  greet?: unknown
  case_number?: unknown
  survey_outcome?: unknown
  repeat_call?: unknown
  durations?: unknown
  user_num?: unknown
  answer_num?: unknown
  bot_num?: unknown
  prechat_data?: unknown
}

const USER_LABELS = new Set(['\u5ba2\u6237', '\u7528\u6237', 'user', 'customer'])
const HUMAN_AGENT_LABELS = new Set([
  '\u4eba\u5de5',
  '\u4eba\u5de5\u5ba2\u670d',
  '\u4eba\u5de5\u670d\u52a1',
  '\u4eba\u5de5\u5750\u5e2d',
  '\u771f\u4eba\u5ba2\u670d',
  '\u5ba2\u670d',
  '\u5ba2\u670d\u4ee3\u8868',
  '\u5ba2\u670d\u4eba\u5458',
  '\u5750\u5e2d',
  '\u5ea7\u5e2d',
  'agent',
  'customer service',
  'customer service representative',
  'customer_service',
  'human',
  'human agent',
  'live agent',
  'operator',
  'representative',
  'service representative',
  'staff',
  'support agent',
])
const BOT_LABELS = new Set([
  'ai',
  'ai assistant',
  'assistant',
  'bot',
  'virtual assistant',
  '\u865a\u62df\u5ba2\u670d',
  '\u673a\u5668\u4eba',
])

const BOT_TRANSFER_BOUNDARY_PATTERNS = [
  /\/llm_transfer\b/,
  /\b(?:going to|will|please stay connected while i|i(?:'m| am))\s+(?:connect(?:ing)?|transfer(?:ring)?)\s+you\s+(?:with|to)\s+(?:our\s+)?(?:a\s+|an\s+)?(?:live\s+|human\s+)?agent\b/,
  /\b(?:connect(?:ing)?|transfer(?:ring)?)\s+you\s+(?:with|to)\s+(?:our\s+)?(?:a\s+|an\s+)?(?:live\s+|human\s+)?agent\b/,
  /\bstill\s+connecting\s+you\s+to\s+(?:our\s+)?(?:a\s+|an\s+)?(?:live\s+|human\s+)?agent\b/,
  /\u4e3a\u4f60.*\u8f6c.*\u4eba\u5de5/,
  /\u8f6c\u63a5.*\u4eba\u5de5/,
  /\u63a5\u5165.*\u4eba\u5de5/,
  /\u8f6c.*\u4eba\u5de5\u5ba2\u670d/,
]

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalString(value: unknown): string | undefined {
  const text = stringValue(value)
  return text || undefined
}

function firstOptionalString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = optionalString(value)
    if (text) return text
  }
  return undefined
}

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string' && value.trim()) {
    return ['1', 'true', 'yes', 'y'].includes(value.trim().toLowerCase())
  }
  return undefined
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function timeToIso(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value > 10_000_000_000 ? value : value * 1000
    return new Date(milliseconds).toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) {
      return timeToIso(numeric)
    }
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }
  return null
}

function senderFromLabel(label: string): OnlineConversationSender | null {
  const normalized = label.trim().toLowerCase()
  if (USER_LABELS.has(normalized)) return 'user'
  if (HUMAN_AGENT_LABELS.has(normalized)) return null
  if (BOT_LABELS.has(normalized)) return 'bot'
  return null
}

function isIgnoredSenderLabel(label: string): boolean {
  return HUMAN_AGENT_LABELS.has(label.trim().toLowerCase())
}

function isBotTransferBoundaryTurn(turn: OnlineConversationTurn): boolean {
  if (turn.sender !== 'bot') return false
  const normalized = turn.message.trim().toLowerCase().replace(/\s+/g, ' ')
  return BOT_TRANSFER_BOUNDARY_PATTERNS.some((pattern) => pattern.test(normalized))
}

function keepBotDiagnosisTurns(turns: OnlineConversationTurn[]): OnlineConversationTurn[] {
  const diagnosisTurns: OnlineConversationTurn[] = []
  for (const turn of turns) {
    diagnosisTurns.push(turn)
    if (isBotTransferBoundaryTurn(turn)) break
  }
  return diagnosisTurns
}

function appendTurn(turns: OnlineConversationTurn[], sender: OnlineConversationSender, message: string): void {
  const trimmed = message.trim()
  if (!trimmed) return
  turns.push({ sender, message: trimmed })
}

function parseTranscriptTurns(value: unknown): OnlineConversationTurn[] {
  const text = typeof value === 'string' ? value : ''
  if (!text.trim()) return []

  const turns: OnlineConversationTurn[] = []
  let currentSender: OnlineConversationSender | null = null
  let currentMessage: string[] = []

  function flush() {
    if (!currentSender) return
    appendTurn(turns, currentSender, currentMessage.join('\n'))
    currentMessage = []
  }

  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([^:\uFF1A]{1,24})\s*[:\uFF1A]\s*(.*)$/.exec(line)
    const sender = match ? senderFromLabel(match[1] ?? '') : null
    if (sender) {
      flush()
      currentSender = sender
      currentMessage = [match?.[2] ?? '']
      continue
    }
    if (match && isIgnoredSenderLabel(match[1] ?? '')) {
      flush()
      currentSender = null
      currentMessage = []
      continue
    }

    if (currentSender) {
      currentMessage.push(line)
    }
  }

  flush()
  return turns
}

function parseStructuredTurns(value: unknown): OnlineConversationTurn[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const record = asRecord(entry)
    const rawSender = stringValue(record.sender ?? record.role ?? record.message_sender ?? record.event)
    const sender = senderFromLabel(rawSender) ?? senderFromTurnType(record.turn_type)
    const message = stringValue(record.message ?? record.content ?? record.text ?? record.utterance)
    if (!sender || !message) return []
    const turn: OnlineConversationTurn = { sender, message }
    const timestamp = optionalString(record.timestamp ?? record.created_at ?? record.time)
    if (timestamp) turn.timestamp = timestamp
    return [turn]
  })
}

function senderFromTurnType(value: unknown): OnlineConversationSender | null {
  const normalized = stringValue(value).toUpperCase()
  if (normalized === 'USER_UTTER') return 'user'
  if (normalized.startsWith('BOT_')) return 'bot'
  return null
}

function mapConversation(record: RawConversationRecord, index: number): OnlineConversation {
  const structuredTurns = parseStructuredTurns(record.turns).concat(parseStructuredTurns(record.messages))
  const transcriptTurns = parseTranscriptTurns(record.conversation_content)
  const turns = keepBotDiagnosisTurns(structuredTurns.length > 0 ? structuredTurns : transcriptTurns)
  const prechat = asRecord(record.prechat)
  const prechatData = asRecord(record.prechat_data)
  return {
    conversationId: stringValue(record.conversation_id) || `conversation-${index + 1}`,
    customer: stringValue(record.customer),
    channel: stringValue(record.channel),
    startedAt: timeToIso(record.start_time),
    endedAt: timeToIso(record.end_time),
    turns,
    metadata: {
      isTransfer: booleanValue(record.is_transfer),
      transferType: optionalString(record.transfer_type),
      knowledgeHit: booleanValue(record.knowledge_hit),
      unknown: booleanValue(record.unknown),
      greet: booleanValue(record.greet),
      caseNumber: optionalString(record.case_number),
      surveyOutcome: optionalString(record.survey_outcome),
      repeatCall: booleanValue(record.repeat_call),
      durations: numberValue(record.durations),
      userCount: numberValue(record.user_num),
      botCount: numberValue(record.answer_num) ?? numberValue(record.bot_num),
      prechatLine: firstOptionalString(
        record.prechatLine,
        record.prechat_line,
        record.line,
        prechat.line,
        prechat.prechatLine,
        prechat.prechat_line,
        prechatData.line,
        prechatData.prechatLine,
        prechatData.prechat_line,
      ),
    },
  }
}

export function normalizeConversationResponse(payload: unknown): OnlineConversation[] {
  return readTopLevelConversationRecords(payload).map(mapConversation)
}

export function readTopLevelConversationRecords(payload: unknown): RawConversationRecord[] {
  const root = asRecord(payload)
  const records = Array.isArray(payload)
    ? payload
    : Array.isArray(root.data)
      ? root.data
      : Array.isArray(root.conversations)
        ? root.conversations
        : []

  return records.filter((item): item is RawConversationRecord => (
    Boolean(item && typeof item === 'object' && !Array.isArray(item))
  ))
}

export function conversationToTranscript(conversation: OnlineConversation): string {
  const timeLabel = [conversation.startedAt, conversation.endedAt].filter(Boolean).join(' - ')
  const header = [
    `Conversation title: ${conversation.conversationId || 'Untitled conversation'}`,
    `Conversation id: ${conversation.conversationId || 'unknown'}`,
    `Time: ${timeLabel || 'unknown'}`,
  ]

  return header.concat(conversation.turns
    .map((turn) => `${turn.sender === 'user' ? 'User' : 'Assistant'}: ${turn.message}`)
  ).join('\n')
}
