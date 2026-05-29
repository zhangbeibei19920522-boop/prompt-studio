import { NextResponse } from "next/server"

import { listSentimentAgentSessions } from "@/lib/sentiment-agent/session-store"

export const runtime = "nodejs"

function parseLimit(value: string | null): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const account = url.searchParams.get("account")?.trim() || undefined
    const limit = parseLimit(url.searchParams.get("limit"))
    const data = listSentimentAgentSessions({ account, limit })

    return NextResponse.json({ success: true, data, error: null })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to fetch sentiment agent sessions"
    return NextResponse.json(
      { success: false, data: null, error: message },
      { status: 500 }
    )
  }
}
