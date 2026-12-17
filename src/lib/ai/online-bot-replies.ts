import type { LokiLogRecord } from '@/lib/loki/query'

const ONLINE_BOT_STREAM_QUIET_MS = 5_000
export interface OnlineBotTurnResult {
  reply: string
  messageId?: string
  stageName?: string
  sceneName?: string
  masterQuestion?: string
}

export function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStringProperty(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' ? value : null
}

function extractReplyFragment(payload: unknown): string | null {
  if (typeof payload === 'string') {
    return payload
  }

  if (Array.isArray(payload)) {
    const fragments = payload
      .map((item) => extractReplyFragment(item))
      .filter((item): item is string => item !== null)
    return fragments.length > 0 ? fragments.join('') : null
  }

  if (!isPlainRecord(payload)) {
    return null
  }

  for (const key of ['text', 'content', 'answer', 'output']) {
    const value = readStringProperty(payload, key)
    if (value !== null) {
      return value
    }
  }

  const choices = payload.choices
  if (Array.isArray(choices)) {
    const fragments = choices
      .map((choice) => {
        if (!isPlainRecord(choice)) {
          return null
        }

        const directText = readStringProperty(choice, 'text') ?? readStringProperty(choice, 'content')
        if (directText !== null) {
          return directText
        }

        return extractReplyFragment(choice.delta) ?? extractReplyFragment(choice.message)
      })
      .filter((item): item is string => item !== null)

    if (fragments.length > 0) {
      return fragments.join('')
    }
  }

  for (const key of ['data', 'result', 'payload', 'message']) {
    const value = payload[key]
    if (isPlainRecord(value) || Array.isArray(value)) {
      const nestedText = extractReplyFragment(value)
      if (nestedText !== null) {
        return nestedText
      }
    }
  }

  return null
}

function parseEventStreamReply(rawBody: string): string | null {
  const fragments: string[] = []
  let hasDataLine = false

  for (const line of rawBody.split(/\r?\n/)) {
    const normalizedLine = line.trimStart()
    if (!normalizedLine.startsWith('data:')) {
      continue
    }

    hasDataLine = true
    const data = normalizedLine.slice('data:'.length).trim()
    if (!data || data === '[DONE]') {
      continue
    }

    try {
      const fragment = extractReplyFragment(JSON.parse(data) as unknown)
      if (fragment !== null) {
        fragments.push(fragment)
      }
    } catch {
      fragments.push(data)
    }
  }

  if (!hasDataLine || fragments.length === 0) {
    return null
  }

  return fragments.join('')
}

function parseJsonReply(rawBody: string): string | null {
  try {
    return extractReplyFragment(JSON.parse(rawBody) as unknown)
  } catch {
    return null
  }
}

export function parseOnlineBotRawReply(rawBody: string): string {
  return parseJsonReply(rawBody) ?? parseEventStreamReply(rawBody) ?? rawBody
}

export function timestampNsToMs(value: string): number {
  try {
    return Number(BigInt(value) / BigInt(1_000_000))
  } catch {
    return 0
  }
}

function readRecordField(record: LokiLogRecord, key: string): string {
  return readString(Reflect.get(record.record, key))
}

function readRecordRawStringField(record: LokiLogRecord, key: string): string {
  const value = Reflect.get(record.record, key)
  return typeof value === 'string' ? value : ''
}

function readRecordEventName(record: LokiLogRecord): string {
  return readRecordField(record, 'event_name') || readRecordField(record, 'event')
}

function readObjectStringField(value: unknown, key: string): string {
  if (!value || typeof value !== 'object') {
    return ''
  }
  return readString(Reflect.get(value, key))
}

function readRequestSpeechResult(record: LokiLogRecord): string {
  const params = Reflect.get(record.record, 'params')
  if (params && typeof params === 'object') {
    return readObjectStringField(params, 'SpeechResult')
      || readObjectStringField(params, 'speech_result')
  }
  if (typeof params === 'string') {
    try {
      const parsed = JSON.parse(params) as unknown
      return readObjectStringField(parsed, 'SpeechResult')
        || readObjectStringField(parsed, 'speech_result')
    } catch {
      // Ignore malformed structured params and fall back to top-level fields.
    }
  }

  return readRecordField(record, 'SpeechResult') || readRecordField(record, 'speech_result')
}

function isRecordAtOrAfter(record: LokiLogRecord, timestampMs: number): boolean {
  const recordMs = timestampNsToMs(record.timestampNs)
  return recordMs > 0 && recordMs >= timestampMs
}

function extractFullReplyFromLogLine(record: LokiLogRecord, callSid: string): string {
  const message = readRecordField(record, 'message')
  const marker = `${callSid} bot_chuck_reply_all:`
  const markerIndex = message.indexOf(marker)
  if (markerIndex < 0) {
    return ''
  }

  const suffixIndex = message.lastIndexOf(', [root]')
  const replyEnd = suffixIndex > markerIndex ? suffixIndex : message.length
  return message.slice(markerIndex + marker.length, replyEnd).replace(/,\s*$/, '').trim()
}

export function findCurrentRequestTimestampMs(
  records: LokiLogRecord[],
  callSid: string,
  speechResult: string,
  minTimestampMs: number,
): number | null {
  for (const record of records) {
    if (!isRecordAtOrAfter(record, minTimestampMs)) {
      continue
    }
    if (readRecordEventName(record) !== 'cdm4o.cdm_webhook.request_received') {
      continue
    }
    if (readRecordField(record, 'session_id') !== callSid) {
      continue
    }
    if (readRequestSpeechResult(record) !== speechResult) {
      continue
    }

    const timestampMs = timestampNsToMs(record.timestampNs)
    if (timestampMs > 0) {
      return timestampMs
    }
  }

  return null
}

function hasRequestReceivedRecord(
  records: LokiLogRecord[],
  callSid: string,
  minTimestampMs: number,
): boolean {
  return records.some((record) =>
    isRecordAtOrAfter(record, minTimestampMs) &&
    readRecordEventName(record) === 'cdm4o.cdm_webhook.request_received' &&
    readRecordField(record, 'session_id') === callSid
  )
}

function findCurrentRequestMessageId(
  records: LokiLogRecord[],
  callSid: string,
  currentRequestTimestampMs: number,
): string {
  for (const record of records) {
    if (!isRecordAtOrAfter(record, currentRequestTimestampMs)) {
      continue
    }
    if (readRecordEventName(record) !== 'cdm4o.cdm_webhook.request_completed') {
      continue
    }
    if (readRecordField(record, 'session_id') !== callSid) {
      continue
    }
    const currentMessageId = readRecordField(record, 'message_id')
    if (currentMessageId) {
      return currentMessageId
    }
  }

  return ''
}

function isOnlineBotChunkRecord(record: LokiLogRecord, callSid: string, messageId: string): boolean {
  if (readRecordField(record, 'session_id') !== callSid) {
    return false
  }
  const eventName = readRecordEventName(record)
  if (eventName !== 'cdm4o.answer.chunk_emitted' && eventName !== 'cdm4o.answer.final_chunk_emitted') {
    return false
  }
  return !messageId || readRecordField(record, 'message_id') === messageId
}

function hasOnlineBotStreamFinished(
  records: LokiLogRecord[],
  callSid: string,
  messageId: string,
  minTimestampMs: number,
): boolean {
  return records.some((record) => {
    if (!isRecordAtOrAfter(record, minTimestampMs)) {
      return false
    }

    const eventName = readRecordEventName(record)
    if (
      eventName === 'cdm4o.answer.final_chunk_emitted'
      && readRecordField(record, 'session_id') === callSid
      && (!messageId || readRecordField(record, 'message_id') === messageId)
    ) {
      return true
    }

    const message = readRecordField(record, 'message')
    if (!message.includes(`${callSid}, finish stream_llm_result thread`)) {
      return false
    }
    return !messageId || message.includes(messageId)
  })
}

function findLatestOnlineBotChunkTimestampMs(
  records: LokiLogRecord[],
  callSid: string,
  messageId: string,
  minTimestampMs: number,
): number {
  let latestTimestampMs = 0
  for (const record of records) {
    if (!isRecordAtOrAfter(record, minTimestampMs)) {
      continue
    }
    if (!isOnlineBotChunkRecord(record, callSid, messageId)) {
      continue
    }
    if (!readRecordRawStringField(record, 'chunk')) {
      continue
    }
    latestTimestampMs = Math.max(latestTimestampMs, timestampNsToMs(record.timestampNs))
  }
  return latestTimestampMs
}

function composeStageName(stage: string, scene: string): string {
  if (stage && scene && !stage.includes(scene)) {
    return `${stage}-${scene}`
  }
  return stage || scene
}

function extractMasterQuestionFromMessage(message: string, messageId: string): string {
  if (!message || (messageId && !message.includes(messageId))) {
    return ''
  }
  const match = message.match(/\bmaster_q:\s*([^,\[]+)/i)
  return match?.[1]?.trim() ?? ''
}

export function resolveTurnMetadataFromRecords(
  sortedRecords: LokiLogRecord[],
  callSid: string,
  speechResult: string,
  minTimestampMs: number,
): Omit<OnlineBotTurnResult, 'reply'> {
  const currentRequestTimestampMs = findCurrentRequestTimestampMs(sortedRecords, callSid, speechResult, minTimestampMs)
  if (currentRequestTimestampMs === null) {
    return {}
  }
  const replyMinTimestampMs = currentRequestTimestampMs ?? minTimestampMs
  const messageId = findCurrentRequestMessageId(sortedRecords, callSid, replyMinTimestampMs)
  let stageName = ''
  let sceneName = ''
  let masterQuestion = ''

  for (const record of sortedRecords) {
    if (!isRecordAtOrAfter(record, replyMinTimestampMs)) {
      continue
    }

    const message = readRecordField(record, 'message')
    const parsedMasterQuestion = extractMasterQuestionFromMessage(message, messageId)
    if (parsedMasterQuestion && !masterQuestion) {
      masterQuestion = parsedMasterQuestion
    }

    if (readRecordField(record, 'session_id') !== callSid) {
      continue
    }

    const recordMessageId = readRecordField(record, 'message_id')
    if (messageId && recordMessageId && recordMessageId !== messageId) {
      continue
    }

    const eventName = readRecordEventName(record)
    if (eventName === 'cdm4o.stage.llm_completed') {
      stageName = readRecordField(record, 'stage') || stageName
    } else if (eventName === 'cdm4o.stage.scene_completed') {
      const stage = readRecordField(record, 'stage')
      const scene = readRecordField(record, 'scene')
      sceneName = scene || sceneName
      if (!stageName) {
        stageName = composeStageName(stage, scene)
      }
    }

    const directMasterQuestion =
      readRecordField(record, 'master_q') ||
      readRecordField(record, 'master_question') ||
      readRecordField(record, 'Master_Question')
    if (directMasterQuestion && !masterQuestion) {
      masterQuestion = directMasterQuestion
    }
  }

  return {
    ...(messageId ? { messageId } : {}),
    ...(stageName ? { stageName } : {}),
    ...(sceneName ? { sceneName } : {}),
    ...(masterQuestion ? { masterQuestion } : {}),
  }
}

export function resolveCompletedReplyFromRecords(
  records: LokiLogRecord[],
  callSid: string,
  speechResult: string,
  minTimestampMs: number,
): string {
  const sortedRecords = [...records].sort((left, right) => timestampNsToMs(left.timestampNs) - timestampNsToMs(right.timestampNs))
  const currentRequestTimestampMs = findCurrentRequestTimestampMs(sortedRecords, callSid, speechResult, minTimestampMs)
  if (currentRequestTimestampMs === null && hasRequestReceivedRecord(sortedRecords, callSid, minTimestampMs)) {
    return ''
  }
  const replyMinTimestampMs = currentRequestTimestampMs ?? minTimestampMs
  let fullReply = ''

  for (const record of sortedRecords) {
    if (!isRecordAtOrAfter(record, replyMinTimestampMs)) {
      continue
    }
    const currentReply = extractFullReplyFromLogLine(record, callSid)
    if (currentReply) {
      fullReply = currentReply
    }
  }

  const messageId = findCurrentRequestMessageId(sortedRecords, callSid, replyMinTimestampMs)
  const chunks = sortedRecords
    .filter((record) => isRecordAtOrAfter(record, replyMinTimestampMs))
    .filter((record) => isOnlineBotChunkRecord(record, callSid, messageId))
    .map((record) => readRecordRawStringField(record, 'chunk'))
    .filter(Boolean)

  if (chunks.length > 0) {
    if (hasOnlineBotStreamFinished(sortedRecords, callSid, messageId, replyMinTimestampMs)) {
      return chunks.join('').trim()
    }
    const latestChunkTimestampMs = findLatestOnlineBotChunkTimestampMs(
      sortedRecords,
      callSid,
      messageId,
      replyMinTimestampMs,
    )
    if (latestChunkTimestampMs > 0 && Date.now() - latestChunkTimestampMs >= ONLINE_BOT_STREAM_QUIET_MS) {
      return chunks.join('').trim()
    }
    return ''
  }

  if (fullReply) {
    return fullReply
  }

  return ''
}
