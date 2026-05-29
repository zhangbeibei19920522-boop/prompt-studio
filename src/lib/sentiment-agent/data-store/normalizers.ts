import { createHash } from "crypto"
import type {
  NormalizedSentimentConversation,
  NormalizedSentimentDetail,
  NormalizedSentimentTurn,
  RawSentimentConversation,
  RawSentimentDetail,
  RawSentimentTurn,
  SentimentRole,
} from "./types"

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim()
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim())
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(asString).filter(Boolean)
  const text = asString(value)
  return text ? [text] : []
}

export function parseDurationSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  const text = asString(value)
  if (!text) return null
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  const parts = text.split(":").map((part) => Number(part))
  if (parts.some((part) => !Number.isFinite(part))) return null
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return null
}

export function parseLocalDateTimeMs(value: unknown): number | null {
  const text = asString(value)
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (!match) return null
  const [, year, month, day, hour = "00", minute = "00", second = "00"] = match
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second))
}

export function localDateFromRaw(value: unknown): string {
  const text = asString(value)
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/)
  if (match?.[1]) return match[1]
  const parsed = parseLocalDateTimeMs(value)
  return parsed === null ? "" : new Date(parsed).toISOString().slice(0, 10)
}

function normalizeName(value: unknown): string {
  return asString(value).replace(/\s+/g, " ")
}

function normalizedKey(value: string): string {
  return value.toLowerCase()
}

export function maskPhone(value: unknown): string {
  const raw = asString(value)
  const digits = raw.replace(/\D/g, "")
  if (digits.length < 4) return ""
  const prefix = raw.trim().startsWith("+") && digits.length > 0 ? `+${digits.slice(0, 1)}` : ""
  return `${prefix}******${digits.slice(-2)}`
}

export function hashPhone(value: unknown): string {
  const digits = asString(value).replace(/\D/g, "")
  return createHash("sha256").update(digits).digest("hex")
}

export function maskSensitiveText(value: unknown): string {
  return asString(value).replace(/\d{6,}/g, (match) => `${"*".repeat(match.length - 2)}${match.slice(-2)}`)
}

function normalizeRole(value: unknown): SentimentRole {
  const role = asString(value).toLowerCase()
  if (role === "user" || role === "customer" || role === "0") return "user"
  if (role === "agent" || role === "assistant" || role === "1") return "agent"
  if (role === "system") return "system"
  return "unknown"
}

export function normalizeSentimentConversation(raw: RawSentimentConversation): NormalizedSentimentConversation {
  const agent = normalizeName(raw.agent)
  const team = normalizeName(raw.team)
  const eventTimeRaw = asString(raw.date)
  const score = raw.score ?? raw.sentiment_score
  const sanitizedRaw = { ...raw, phone: maskPhone(raw.phone) }

  return {
    conversationId: asString(raw.conversation_id),
    account: asString(raw.account),
    title: asString(raw.conversation_title),
    eventTimeRaw,
    eventTimeLocalMs: parseLocalDateTimeMs(eventTimeRaw),
    localDate: localDateFromRaw(eventTimeRaw),
    agent,
    agentNormalized: normalizedKey(agent),
    team,
    teamNormalized: normalizedKey(team),
    phoneMasked: maskPhone(raw.phone),
    phoneHash: hashPhone(raw.phone),
    areas: asString(raw.areas),
    durationSeconds: parseDurationSeconds(raw.duration),
    firstResponseTimeSeconds: asNumber(raw.frt),
    legacySentimentLabel: asString(raw.sentiment).toLowerCase(),
    legacySentimentScore: asNumber(score),
    legacyQualityScore: asNumber(raw.agent_quality_score),
    legacyPerformanceScore: asNumber(raw.agent_performance_score),
    category: asStringArray(raw.category),
    raw: sanitizedRaw,
  }
}

export function normalizeSentimentDetail(raw: RawSentimentDetail): NormalizedSentimentDetail {
  const conversationId = asString(raw.conversation_id)
  const account = asString(raw.account)
  const messages = Array.isArray(raw.message) ? raw.message as RawSentimentTurn[] : []

  const turns: NormalizedSentimentTurn[] = messages.map((message, index) => {
    const text = asString(message.text)
    return {
      id: `${conversationId}:${index}`,
      conversationId,
      account,
      turnIndex: index,
      role: normalizeRole(message.event),
      text,
      textMasked: maskSensitiveText(text),
      timeRaw: asString(message.time),
      timeOffsetSeconds: parseDurationSeconds(message.time),
      legacySentimentLabel: asString(message.label).toLowerCase(),
      legacySentimentScore: asNumber(message.score),
      labelSubWords: asStringArray(message.label_sub_words),
    }
  })

  return {
    conversationId,
    account,
    turns,
    raw,
  }
}
