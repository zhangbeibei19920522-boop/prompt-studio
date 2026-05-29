import { NextResponse } from "next/server"

import {
  buildPastDaysWindow,
  createMonorepoSentimentConnector,
  createSqliteSentimentDataStore,
  ingestMonorepoSentimentWindow,
} from "@/lib/sentiment-agent/data-store"

export const runtime = "nodejs"

interface IngestRequestBody {
  account?: unknown
  days?: unknown
  now?: unknown
  timezone?: unknown
  pageSize?: unknown
  maxPages?: unknown
  conversationDetailLimit?: unknown
  frtThresholdSeconds?: unknown
  filters?: unknown
}

function envValue(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name]
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim()
    }
  }
  return ""
}

function positiveInteger(value: unknown, fallback: number, max: number): number {
  const numeric = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback
  return Math.min(Math.floor(numeric), max)
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? "+" : "-"
  const absolute = Math.abs(offsetMinutes)
  return `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
}

function dateParts(date: Date, timezone: string): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    hour12: false,
  })
  const parts = Object.fromEntries(
    formatter.formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)])
  )

  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  }
}

function nowInTimezone(date: Date, timezone: string): string {
  const parts = dateParts(date, timezone)
  const localAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  )
  const offsetMinutes = Math.round((localAsUtcMs - date.getTime()) / 60_000)

  return [
    `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    `T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`,
    formatOffset(offsetMinutes),
  ].join("")
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as IngestRequestBody
    const baseUrl = envValue("SENTIMENT_MONOREPO_BASE_URL", "SENTIMENT_PORTAL_BASE_URL", "CUSTOMER_PORTAL_BASE_URL")
    const token = envValue("SENTIMENT_MONOREPO_TOKEN", "SENTIMENT_PORTAL_TOKEN", "CUSTOMER_PORTAL_TOKEN")
    const sessionId = envValue("SENTIMENT_MONOREPO_SESSIONID", "SENTIMENT_PORTAL_SESSIONID", "CUSTOMER_PORTAL_SESSIONID")
    const missingEnv = [
      !baseUrl ? "SENTIMENT_MONOREPO_BASE_URL" : null,
      !token ? "SENTIMENT_MONOREPO_TOKEN" : null,
      !sessionId ? "SENTIMENT_MONOREPO_SESSIONID" : null,
    ].filter(Boolean)

    if (missingEnv.length > 0) {
      return NextResponse.json(
        { success: false, data: null, error: "missing sentiment portal credentials", missingEnv },
        { status: 400 }
      )
    }

    const account = typeof body.account === "string" && body.account.trim().length > 0
      ? body.account.trim()
      : "hisensesentimentanalysis"
    const timezone = typeof body.timezone === "string" && body.timezone.trim().length > 0
      ? body.timezone.trim()
      : "Asia/Shanghai"
    const now = typeof body.now === "string" && body.now.trim().length > 0
      ? body.now.trim()
      : nowInTimezone(new Date(), timezone)
    const window = buildPastDaysWindow({
      now,
      days: positiveInteger(body.days, 15, 90),
      timezone,
    })

    const connector = createMonorepoSentimentConnector({ baseUrl, token, sessionId })
    const store = createSqliteSentimentDataStore()
    const summary = await ingestMonorepoSentimentWindow({
      connector,
      store,
      account,
      window,
      pageSize: positiveInteger(body.pageSize, 100, 500),
      maxPages: positiveInteger(body.maxPages, 1000, 5000),
      conversationDetailLimit: positiveInteger(body.conversationDetailLimit, 50, 1000),
      frtThresholdSeconds: positiveInteger(body.frtThresholdSeconds, 30, 24 * 60 * 60),
      filters: objectRecord(body.filters),
    })

    return NextResponse.json({
      success: true,
      data: {
        summary,
        window,
      },
      error: null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error"
    return NextResponse.json(
      { success: false, data: null, error: message },
      { status: 500 }
    )
  }
}
