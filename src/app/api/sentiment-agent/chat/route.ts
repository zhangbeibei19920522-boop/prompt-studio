import { NextRequest, NextResponse } from "next/server"

import { runLocalSentimentAgent } from "@/lib/sentiment-agent/local-runtime"
import type { RuntimeEvent, SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"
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
const STREAM_HEARTBEAT_INTERVAL_MS = 15 * 1000
const STREAM_RUN_TIMEOUT_MS = 5 * 60 * 1000

interface SentimentAgentChatRequestBody {
  content?: string
  account?: string
  projectName?: string
  sessionId?: string
  threadContext?: string
  stream?: boolean
}

interface ExecuteSentimentChatInput {
  body: SentimentAgentChatRequestBody
  onEvent?: (event: RuntimeEvent) => void
  abortSignal?: AbortSignal
}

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

async function executeSentimentChat(input: ExecuteSentimentChatInput) {
  const body = input.body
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

  const content = body.content!.trim()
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
    abortSignal: input.abortSignal,
    ...(input.onEvent ? { onEvent: input.onEvent } : {}),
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

  return { result, sessionId: session.id }
}

function sseData(value: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`)
}

function sseComment(value: string): Uint8Array {
  return new TextEncoder().encode(`: ${value}\n\n`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function compactRuleCheck(value: unknown): unknown {
  if (!isRecord(value)) return value

  return {
    ruleId: value.ruleId,
    conversationId: value.conversationId,
    status: value.status,
    evidenceRefs: Array.isArray(value.evidenceRefs) ? value.evidenceRefs.slice(0, 4) : [],
  }
}

function compactStreamingAnswerContext(
  context: SentimentRuntimeResult["answerContext"]
): SentimentRuntimeResult["answerContext"] {
  const candidateWindowCount = Array.isArray(context.candidateConversationWindows)
    ? context.candidateConversationWindows.length
    : 0
  const ruleChecks = Array.isArray(context.ruleChecks) ? context.ruleChecks : []
  const groundedFacts = Array.isArray(context.groundedFacts) ? context.groundedFacts : []

  return {
    ...context,
    metricResults: [],
    metricResultGroups: undefined,
    evidenceSet: [],
    knowledgeHits: [],
    knowledgeMatches: [],
    knowledgeEvidenceLinks: [],
    candidateConversationWindows: Array.from(
      { length: candidateWindowCount },
      (_value, index) => ({ windowIndex: index + 1 })
    ),
    ruleChecks: ruleChecks.slice(0, 4).map(compactRuleCheck),
    supervisorGuidance: [],
    citations: [],
    groundedFacts: groundedFacts.slice(0, 50),
  }
}

function compactStreamingResult(result: SentimentRuntimeResult): SentimentRuntimeResult {
  return {
    ...result,
    answerContext: compactStreamingAnswerContext(result.answerContext),
    toolTrace: [],
    messages: [],
  }
}

function createStreamingResponse(body: SentimentAgentChatRequestBody): Response {
  const stream = new ReadableStream({
    async start(controller) {
      const abortController = new AbortController()
      const timeout = setTimeout(() => {
        abortController.abort(new Error("Sentiment Agent analysis timed out"))
      }, STREAM_RUN_TIMEOUT_MS)
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(sseComment("heartbeat"))
        } catch {
          clearInterval(heartbeat)
        }
      }, STREAM_HEARTBEAT_INTERVAL_MS)

      try {
        const { result, sessionId } = await executeSentimentChat({
          body,
          abortSignal: abortController.signal,
          onEvent(event) {
            controller.enqueue(sseData({ type: "runtime-event", event }))
          },
        })
        controller.enqueue(sseData({
          type: "done",
          data: compactStreamingResult(result),
          sessionId,
        }))
      } catch (error) {
        const message = error instanceof Error ? error.message : "Internal server error"
        controller.enqueue(sseData({ type: "error", message }))
      } finally {
        clearTimeout(timeout)
        clearInterval(heartbeat)
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  })
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as SentimentAgentChatRequestBody

    if (!body.content || typeof body.content !== "string" || body.content.trim().length === 0) {
      return NextResponse.json(
        { success: false, data: null, error: "content is required" },
        { status: 400 }
      )
    }

    if (body.stream === true) return createStreamingResponse(body)

    const { result, sessionId } = await executeSentimentChat({ body })

    return NextResponse.json({
      success: true,
      data: result,
      error: null,
      sessionId,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error"
    return NextResponse.json(
      { success: false, data: null, error: message },
      { status: 500 }
    )
  }
}
