import { NextRequest, NextResponse } from "next/server"

import { runLocalSentimentAgent } from "@/lib/sentiment-agent/local-runtime"
import {
  createSentimentAgentMessage,
  createSentimentAgentSession,
  endSentimentAgentSession,
  findSentimentAgentMessagesBySession,
  findSentimentAgentSessionById,
  updateSentimentAgentSessionActivity,
  type SentimentAgentMessage,
  type SentimentAgentSession,
} from "@/lib/sentiment-agent/session-store"

export const runtime = "nodejs"

const IDLE_TIMEOUT_MS = 5 * 60 * 1000
const MAX_CONTEXT_MESSAGES = 8

function normalizedSessionId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function compactContent(content: string, maxLength = 1400): string {
  const normalized = content.replace(/\s+/g, " ").trim()
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength)}...`
}

function threadContextFromMessages(messages: SentimentAgentMessage[]): string | undefined {
  if (messages.length === 0) return undefined
  const context = messages
    .slice(-MAX_CONTEXT_MESSAGES)
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${compactContent(message.content)}`)
    .join("\n")

  return context || undefined
}

function isSessionExpired(session: SentimentAgentSession, now: string): boolean {
  if (session.status !== "active") return true

  const lastActivityTime = Date.parse(session.lastActivityAt)
  const nowTime = Date.parse(now)
  return Number.isFinite(lastActivityTime)
    && Number.isFinite(nowTime)
    && nowTime - lastActivityTime > IDLE_TIMEOUT_MS
}

function resolveSession(data: {
  requestedSessionId?: string
  projectName?: string
  account?: string
  now: string
}): { session: SentimentAgentSession; resetThreadContext: boolean } {
  let session = data.requestedSessionId
    ? findSentimentAgentSessionById(data.requestedSessionId)
    : null
  let reusableRequestedId = data.requestedSessionId
  let resetThreadContext = false

  if (session && isSessionExpired(session, data.now)) {
    endSentimentAgentSession(session.id, data.now)
    session = null
    reusableRequestedId = undefined
    resetThreadContext = true
  }

  if (session) return { session, resetThreadContext }

  return {
    session: createSentimentAgentSession({
      id: reusableRequestedId,
      projectName: data.projectName,
      account: data.account,
      now: data.now,
    }),
    resetThreadContext,
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as {
      content?: string
      account?: string
      projectName?: string
      sessionId?: string
      threadContext?: string
    }

    if (!body.content || typeof body.content !== "string" || body.content.trim().length === 0) {
      return NextResponse.json(
        { success: false, data: null, error: "content is required" },
        { status: 400 }
      )
    }

    const requestedSessionId = normalizedSessionId(body.sessionId)
    const now = new Date().toISOString()
    const resolvedSession = resolveSession({
      requestedSessionId,
      projectName: body.projectName,
      account: body.account,
      now,
    })
    const session = resolvedSession.session
    const persistedMessages = findSentimentAgentMessagesBySession(session.id)
    const clientThreadContext = typeof body.threadContext === "string" && body.threadContext.trim().length > 0
      ? body.threadContext.trim()
      : undefined
    const threadContext = !resolvedSession.resetThreadContext && clientThreadContext
      ? clientThreadContext
      : threadContextFromMessages(persistedMessages)

    const content = body.content.trim()
    createSentimentAgentMessage({
      sessionId: session.id,
      role: "user",
      content,
      now,
    })

    const result = await runLocalSentimentAgent({
      content,
      account: body.account,
      projectName: body.projectName,
      sessionId: session.id,
      threadContext,
      plannerThreadContext: session?.plannerThreadContext,
    })

    const completedAt = new Date().toISOString()
    createSentimentAgentMessage({
      sessionId: session.id,
      role: "assistant",
      content: result.finalAnswer,
      runtimeResult: result,
      now: completedAt,
    })
    updateSentimentAgentSessionActivity({
      id: session.id,
      plannerThreadContext: result.plannerThreadContext,
      now: completedAt,
    })

    return NextResponse.json({
      success: true,
      data: result,
      error: null,
      sessionId: session.id,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error"
    return NextResponse.json(
      { success: false, data: null, error: message },
      { status: 500 }
    )
  }
}
