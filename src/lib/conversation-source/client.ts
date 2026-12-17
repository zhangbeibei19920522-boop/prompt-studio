import { normalizeConversationResponse } from './adapter'
import type {
  FetchOnlineConversationInfoInput,
  FetchOnlineConversationsInput,
  OnlineConversation,
} from './types'
import { readPositiveInteger, withTimeout } from '@/lib/timeouts'

const DEFAULT_CONVERSATION_FETCH_TIMEOUT_MS = 60_000

function timezoneOffsetMinutes(timezone: string): number | null {
  switch (timezone) {
    case 'Asia/Shanghai':
    case 'Asia/Chongqing':
    case 'Asia/Hong_Kong':
      return 8 * 60
    case 'UTC':
    case 'Etc/UTC':
      return 0
    default:
      return null
  }
}

export function toUnixSeconds(value: string | number | Date, timezone = 'Asia/Shanghai'): number {
  if (value instanceof Date) {
    return Math.floor(value.getTime() / 1000)
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.floor(value > 10_000_000_000 ? value / 1000 : value)
  }
  const text = String(value ?? '').trim()
  if (!text) {
    throw new Error('Conversation time value is required')
  }
  if (/^\d+$/.test(text)) {
    return toUnixSeconds(Number(text), timezone)
  }
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
    const parsed = Date.parse(text)
    if (!Number.isFinite(parsed)) throw new Error(`Invalid conversation time value: ${text}`)
    return Math.floor(parsed / 1000)
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  const offsetMinutes = timezoneOffsetMinutes(timezone)
  if (match && offsetMinutes !== null) {
    const [, year, month, day, hour, minute, second] = match
    const utcMs = Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second ?? '0'),
    ) - offsetMinutes * 60 * 1000
    return Math.floor(utcMs / 1000)
  }

  const parsed = Date.parse(text)
  if (!Number.isFinite(parsed)) throw new Error(`Invalid conversation time value: ${text}`)
  return Math.floor(parsed / 1000)
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return {}
  }
}

function upstreamError(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback
  const msg = Reflect.get(payload, 'msg')
  if (typeof msg === 'string' && msg.trim()) return msg
  const detail = Reflect.get(payload, 'detail')
  if (typeof detail === 'string' && detail.trim()) return detail
  const error = Reflect.get(payload, 'error')
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

function assertSuccessfulPayload(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return
  const code = Reflect.get(payload, 'code')
  if (code === undefined || code === null || code === 1 || code === '1') return
  throw new Error(upstreamError(payload, 'Conversation API returned an error'))
}

function conversationLimit(limit: FetchOnlineConversationsInput['limit']): number {
  return limit && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
}

function matchesPrechatLine(conversation: OnlineConversation, prechatLine: string): boolean {
  const actual = conversation.metadata.prechatLine?.trim()
  if (!actual) return true
  return actual.toLowerCase() === prechatLine.trim().toLowerCase()
}

export interface FetchConversationSourcePayloadOptions {
  fetchImpl?: typeof fetch
}

export async function fetchConversationSourcePayload(
  input: FetchOnlineConversationsInput,
  options: FetchConversationSourcePayloadOptions = {},
): Promise<unknown> {
  const apiUrl = input.apiUrl.trim()
  const customer = input.customer.trim()
  const timezone = input.timezone?.trim() || 'Asia/Shanghai'
  const startTime = toUnixSeconds(input.startTime, timezone)
  const endTime = toUnixSeconds(input.endTime, timezone)
  const limit = conversationLimit(input.limit)
  const prechatLine = input.prechatLine?.trim()
  const isProductionConversation = typeof input.isProductionConversation === 'boolean'
    ? input.isProductionConversation
    : input.sourceEnvironment === 'stg'
      ? false
      : true
  const timeoutMs = readPositiveInteger(
    process.env.PROMPT_OPTIMIZER_CONVERSATION_FETCH_TIMEOUT_MS,
    DEFAULT_CONVERSATION_FETCH_TIMEOUT_MS,
  )
  if (!apiUrl) throw new Error('conversationApiUrl is required')
  if (!customer) throw new Error('sourceCustomer is required for online conversation fetch')

  const response = await withTimeout(
    (options.fetchImpl ?? fetch)(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer,
        start_time: startTime,
        end_time: endTime,
        start_date__gte: startTime,
        start_date__lte: endTime,
        is_production_conversation: isProductionConversation,
        ...(prechatLine ? { prechat_line: prechatLine } : {}),
        ...(limit > 0 ? { limit } : {}),
        timezone,
      }),
    }),
    timeoutMs,
    'Conversation API request',
  )
  const payload = await readJson(response)
  if (!response.ok) {
    throw new Error(upstreamError(payload, `Conversation API request failed: HTTP ${response.status}`))
  }
  assertSuccessfulPayload(payload)
  return payload
}

export async function fetchOnlineConversations(input: FetchOnlineConversationsInput): Promise<OnlineConversation[]> {
  const payload = await fetchConversationSourcePayload(input)
  const prechatLine = input.prechatLine?.trim()
  const conversations = normalizeConversationResponse(payload)
  const filteredConversations = prechatLine
    ? conversations.filter((conversation) => matchesPrechatLine(conversation, prechatLine))
    : conversations
  const limit = conversationLimit(input.limit)
  return limit > 0 ? filteredConversations.slice(0, limit) : filteredConversations
}

export async function fetchOnlineConversationInfo(
  input: FetchOnlineConversationInfoInput,
): Promise<OnlineConversation> {
  const apiUrl = input.apiUrl.trim()
  const conversationId = input.conversationId.trim()
  const timeoutMs = readPositiveInteger(
    process.env.PROMPT_OPTIMIZER_CONVERSATION_FETCH_TIMEOUT_MS,
    DEFAULT_CONVERSATION_FETCH_TIMEOUT_MS,
  )
  if (!apiUrl) throw new Error('conversationInfoApiUrl is required')
  if (!conversationId) throw new Error('conversationId is required')

  const response = await withTimeout(
    fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: conversationId }),
    }),
    timeoutMs,
    'Conversation info API request',
  )
  const payload = await readJson(response)
  if (!response.ok) {
    throw new Error(upstreamError(payload, `Conversation info API request failed: HTTP ${response.status}`))
  }
  assertSuccessfulPayload(payload)

  const conversations = normalizeConversationResponse(payload)
  const conversation = conversations.find((item) => item.conversationId === conversationId) ?? conversations[0]
  if (!conversation) {
    throw new Error(`Conversation not found: ${conversationId}`)
  }
  return conversation
}
