import { NextResponse } from "next/server"

import {
  findSentimentAgentMessagesBySession,
  findSentimentAgentSessionById,
} from "@/lib/sentiment-agent/session-store"

export const runtime = "nodejs"

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const session = findSentimentAgentSessionById(id)

    if (!session) {
      return NextResponse.json(
        { success: false, data: null, error: "Session not found" },
        { status: 404 }
      )
    }

    return NextResponse.json({
      success: true,
      data: {
        session,
        messages: findSentimentAgentMessagesBySession(id),
      },
      error: null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to fetch sentiment agent messages"
    return NextResponse.json(
      { success: false, data: null, error: message },
      { status: 500 }
    )
  }
}
