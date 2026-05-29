"use client"

import * as React from "react"
import {
  Bot,
  Bug,
  Loader2,
  MessageSquareText,
  Plus,
  Send,
  UserRound,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import type { AnswerContext, RuntimeEvent, SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"

interface SentimentAgentPanelProps {
  projectName: string
}

interface SentimentAgentApiResponse {
  success: boolean
  data: SentimentRuntimeResult | null
  error: string | null
  sessionId?: string
}

interface SentimentAgentSessionSummary {
  id: string
  projectName: string
  account: string
  title: string
  status: "active" | "ended"
  lastActivityAt: string
  endedAt: string | null
  createdAt: string
  updatedAt: string
  messageCount: number
  lastMessagePreview: string
}

interface SentimentAgentSessionListApiResponse {
  success: boolean
  data: SentimentAgentSessionSummary[] | null
  error: string | null
}

interface SentimentAgentStoredMessage {
  id: string
  sessionId: string
  role: "user" | "assistant"
  content: string
  runtimeResult: Partial<SentimentRuntimeResult> | null
  createdAt: string
}

interface SentimentAgentSessionMessagesApiResponse {
  success: boolean
  data: {
    session: SentimentAgentSessionSummary
    messages: SentimentAgentStoredMessage[]
  } | null
  error: string | null
}

export interface SentimentChatTurn {
  id: string
  role: "user" | "assistant"
  content: string
  createdAt: string
  result?: SentimentRuntimeResult
  error?: string
  pending?: boolean
}

interface SentimentDebugDrawerProps {
  open: boolean
  turn: SentimentChatTurn | null
  onClose: () => void
}

const EXAMPLE_QUERIES = [
  "今天哪些坐席需要关注？",
  "Bob 为什么负面率偏高？",
  "和昨天比，FRT 有什么变化？",
  "给我一组主管辅导建议。",
]

function asJsonPreview(value: unknown): string {
  return JSON.stringify(value ?? null, null, 2)
}

function formatTurnTime(date = new Date()): string {
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

function formatStoredTurnTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : formatTurnTime(date)
}

function formatSessionTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

function compactContent(content: string, maxLength = 1400): string {
  const normalized = content.replace(/\s+/g, " ").trim()
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength)}...`
}

function buildThreadContext(turns: SentimentChatTurn[]): string | undefined {
  const context = turns
    .filter((turn) => !turn.pending && turn.content.trim().length > 0)
    .slice(-8)
    .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${compactContent(turn.content)}`)
    .join("\n")

  return context.length > 0 ? context : undefined
}

function createSessionId(): string {
  const randomId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `sentiment-ui-${randomId}`
}

function storedMessageToTurn(message: SentimentAgentStoredMessage): SentimentChatTurn {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: formatStoredTurnTime(message.createdAt),
    result: message.role === "assistant" && message.runtimeResult
      ? message.runtimeResult as SentimentRuntimeResult
      : undefined,
  }
}

function getEventLabel(event: RuntimeEvent): string {
  switch (event.eventType) {
    case "run_started":
      return "开始"
    case "model_thinking":
      return "规划"
    case "tool_call_started":
      return "调用"
    case "tool_call_completed":
      return "完成"
    case "tool_call_failed":
      return "失败"
    case "loop_continued":
      return "继续"
    case "context_carried":
      return "携带上下文"
    case "answer_started":
      return "回答"
    case "answer_grounding_checked":
      return "回答校验"
    case "clarification_requested":
      return "请求澄清"
    case "run_completed":
      return "完成"
    case "run_fallback":
      return "兜底"
  }
}

function DebugJsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded-md bg-zinc-950 p-3 text-xs leading-5 text-zinc-100">
      {asJsonPreview(value)}
    </pre>
  )
}

function DebugSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="border-b border-zinc-200 px-4 py-4 last:border-b-0">
      <h3 className="mb-3 text-xs font-semibold uppercase text-zinc-500">{title}</h3>
      {children}
    </section>
  )
}

function AnswerContextSummary({ context }: { context: AnswerContext }) {
  return (
    <div className="grid gap-2 text-xs text-zinc-700">
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md bg-zinc-50 px-3 py-2">
          <div className="font-medium text-zinc-500">Data</div>
          <div>{context.dataStatus ?? "unknown"}</div>
        </div>
        <div className="rounded-md bg-zinc-50 px-3 py-2">
          <div className="font-medium text-zinc-500">Metrics</div>
          <div>{context.metricStatus ?? "unknown"}</div>
        </div>
        <div className="rounded-md bg-zinc-50 px-3 py-2">
          <div className="font-medium text-zinc-500">Evidence</div>
          <div>{context.evidenceStatus ?? "unknown"}</div>
        </div>
        <div className="rounded-md bg-zinc-50 px-3 py-2">
          <div className="font-medium text-zinc-500">Knowledge</div>
          <div>{context.knowledgeStatus ?? "unknown"}</div>
        </div>
      </div>
      <DebugJsonBlock value={context} />
    </div>
  )
}

export function SentimentDebugDrawer({
  open,
  turn,
  onClose,
}: SentimentDebugDrawerProps) {
  const result = turn?.result

  return (
    <>
      <div
        className={cn(
          "fixed inset-0 z-40 bg-black/10 transition-opacity",
          open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        )}
        onClick={onClose}
      />
      <aside
        aria-label="Debug drawer"
        className={cn(
          "fixed right-0 top-0 bottom-0 z-50 flex w-[min(560px,100vw)] flex-col border-l border-zinc-200 bg-white shadow-2xl transition-transform duration-200",
          open ? "translate-x-0" : "translate-x-full"
        )}
      >
        <div className="flex min-h-14 items-center border-b border-zinc-200 px-4">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-zinc-950">Debug drawer</p>
            <p className="text-xs text-zinc-500">
              {turn ? `${turn.createdAt} · ${turn.result?.status ?? "pending"}` : "No agent turn selected"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-2 flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
            aria-label="关闭 Debug drawer"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {!turn ? (
            <div className="px-4 py-6 text-sm text-zinc-500">选择一条 Agent 回复查看调用内容。</div>
          ) : null}

          {turn && !result ? (
            <div className="px-4 py-6 text-sm text-zinc-500">
              这条回复还没有 Runtime 结果。
            </div>
          ) : null}

          {result ? (
            <>
              <DebugSection title="Tool Calls">
                {result.toolTrace.length > 0 ? (
                  <div className="space-y-3">
                    {result.toolTrace.map((trace) => (
                      <div key={`${trace.sequence}-${trace.toolCall.id}`} className="rounded-md border border-zinc-200">
                        <div className="flex items-center justify-between border-b border-zinc-200 px-3 py-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-zinc-950">
                              {trace.toolCall.name}
                            </div>
                            <div className="text-xs text-zinc-500">
                              {trace.result.status} · {trace.durationMs}ms
                            </div>
                          </div>
                          <span className="rounded bg-zinc-100 px-2 py-1 text-[11px] text-zinc-600">
                            #{trace.sequence}
                          </span>
                        </div>
                        <div className="space-y-2 p-3">
                          <p className="text-xs leading-5 text-zinc-700">{trace.result.summary}</p>
                          <DebugJsonBlock
                            value={{
                              input: trace.toolCall.input,
                              result: trace.result,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-zinc-500">No tool calls for this turn.</p>
                )}
              </DebugSection>

              <DebugSection title="Runtime Events">
                {result.events.length > 0 ? (
                  <div className="space-y-2">
                    {result.events.map((event) => (
                      <div key={`${event.sequence}-${event.eventType}`} className="flex gap-2 rounded-md bg-zinc-50 px-3 py-2">
                        <span className="mt-0.5 rounded bg-white px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">
                          {getEventLabel(event)}
                        </span>
                        <span className="min-w-0 flex-1 text-xs leading-5 text-zinc-700">
                          {event.toolName ? `${event.toolName} · ` : ""}{event.label}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-zinc-500">No runtime events for this turn.</p>
                )}
              </DebugSection>

              <DebugSection title="AnswerContext">
                <AnswerContextSummary context={result.answerContext} />
              </DebugSection>

              <DebugSection title="Raw Messages">
                <DebugJsonBlock value={result.messages} />
              </DebugSection>
            </>
          ) : null}
        </div>
      </aside>
    </>
  )
}

function SentimentTurnView({
  turn,
  onDebug,
}: {
  turn: SentimentChatTurn
  onDebug: (turn: SentimentChatTurn) => void
}) {
  const isAssistant = turn.role === "assistant"

  return (
    <article className={cn("flex gap-3", isAssistant ? "justify-start" : "justify-end")}>
      {isAssistant ? (
        <div className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-md bg-zinc-950 text-white">
          <Bot className="size-4" />
        </div>
      ) : null}

      <div className={cn("min-w-0 max-w-[min(760px,88%)]", isAssistant ? "order-none" : "order-first")}>
        <div className={cn(
          "rounded-lg px-4 py-3",
          isAssistant
            ? "border border-zinc-200 bg-white"
            : "bg-zinc-950 text-white"
        )}>
          <div className="mb-2 flex items-center gap-2">
            <span className={cn("text-xs font-medium", isAssistant ? "text-zinc-500" : "text-zinc-300")}>
              {isAssistant ? "Agent" : "You"}
            </span>
            <span className={cn("text-xs", isAssistant ? "text-zinc-400" : "text-zinc-400")}>
              {turn.createdAt}
            </span>
            {isAssistant ? (
              <button
                type="button"
                onClick={() => onDebug(turn)}
                disabled={!turn.result}
                title="查看本轮调用内容"
                aria-label="打开 Agent 回复调试抽屉"
                className="ml-auto flex size-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Bug className="size-4" />
              </button>
            ) : null}
          </div>
          <div className={cn(
            "whitespace-pre-wrap text-sm leading-7",
            isAssistant ? "text-zinc-800" : "text-white"
          )}>
            {turn.pending ? (
              <span className="inline-flex items-center gap-2 text-zinc-500">
                <Loader2 className="size-4 animate-spin" />
                正在分析...
              </span>
            ) : turn.content}
          </div>
          {turn.error ? (
            <div className="mt-2 text-xs text-rose-600">{turn.error}</div>
          ) : null}
        </div>
      </div>

      {!isAssistant ? (
        <div className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-zinc-700">
          <UserRound className="size-4" />
        </div>
      ) : null}
    </article>
  )
}

function SentimentSessionDrawer({
  open,
  sessions,
  activeSessionId,
  loading,
  onNewSession,
  onSelectSession,
  onClose,
}: {
  open: boolean
  sessions: SentimentAgentSessionSummary[]
  activeSessionId: string
  loading: boolean
  onNewSession: () => void
  onSelectSession: (sessionId: string) => void
  onClose: () => void
}) {
  return (
    <>
      <div
        className={cn(
          "fixed inset-0 z-40 bg-black/10 transition-opacity",
          open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        )}
        onClick={onClose}
      />
      <aside
        aria-label="历史会话抽屉"
        className={cn(
          "fixed right-0 top-0 bottom-0 z-50 flex w-[min(420px,100vw)] flex-col border-l border-zinc-200 bg-white shadow-2xl transition-transform duration-200",
          open ? "translate-x-0" : "translate-x-full"
        )}
      >
        <div className="flex min-h-14 items-center border-b border-zinc-200 px-4">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-zinc-950">历史会话</p>
            <p className="text-xs text-zinc-500">选择一条会话恢复上下文和 Debug 数据</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-2 flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
            aria-label="关闭历史会话抽屉"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-700">
            <MessageSquareText className="size-4" />
            <span>会话卡片</span>
          </div>
          <button
            type="button"
            onClick={onNewSession}
            className="flex h-8 items-center gap-1.5 rounded-md bg-zinc-950 px-3 text-xs font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
          >
            <Plus className="size-3.5" />
            新建对话
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-zinc-50 px-4 py-4">
          {loading && sessions.length === 0 ? (
            <div className="rounded-md bg-white px-3 py-3 text-sm text-zinc-500 shadow-sm">加载中...</div>
          ) : null}

          {!loading && sessions.length === 0 ? (
            <div className="rounded-md bg-white px-3 py-3 text-sm leading-6 text-zinc-500 shadow-sm">
              暂无历史对话。
            </div>
          ) : null}

          <div className="space-y-3">
            {sessions.map((session) => {
              const active = session.id === activeSessionId
              const title = session.lastMessagePreview || session.title || "Sentiment Agent 对话"
              return (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => onSelectSession(session.id)}
                  className={cn(
                    "flex w-full flex-col rounded-md border bg-white px-4 py-3 text-left shadow-sm transition-colors",
                    active
                      ? "border-zinc-950 text-zinc-950"
                      : "border-zinc-200 text-zinc-700 hover:border-zinc-300 hover:text-zinc-950"
                  )}
                >
                  <span className="line-clamp-2 text-sm font-medium leading-5">{title}</span>
                  <span className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
                    <span>{formatSessionTime(session.lastActivityAt)}</span>
                    <span>{session.messageCount} 条消息</span>
                    {session.status === "ended" ? <span>已结束</span> : null}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </aside>
    </>
  )
}

export function SentimentAgentPanel({ projectName }: SentimentAgentPanelProps) {
  const [sessionId, setSessionId] = React.useState(createSessionId)
  const [query, setQuery] = React.useState("")
  const [turns, setTurns] = React.useState<SentimentChatTurn[]>([])
  const [debugTurnId, setDebugTurnId] = React.useState<string | null>(null)
  const [running, setRunning] = React.useState(false)
  const [sessions, setSessions] = React.useState<SentimentAgentSessionSummary[]>([])
  const [sessionsLoading, setSessionsLoading] = React.useState(false)
  const [historyDrawerOpen, setHistoryDrawerOpen] = React.useState(false)

  const selectedDebugTurn = React.useMemo(
    () => turns.find((turn) => turn.id === debugTurnId && turn.role === "assistant") ?? null,
    [debugTurnId, turns]
  )

  const refreshSessions = React.useCallback(async () => {
    setSessionsLoading(true)
    try {
      const response = await fetch("/api/sentiment-agent/sessions?account=hisensesentimentanalysis")
      const json = await response.json() as SentimentAgentSessionListApiResponse
      if (json.success && json.data) {
        setSessions(json.data)
      }
    } finally {
      setSessionsLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void refreshSessions()
  }, [refreshSessions])

  function startNewSession() {
    setSessionId(createSessionId())
    setTurns([])
    setDebugTurnId(null)
    setQuery("")
    setHistoryDrawerOpen(false)
  }

  async function loadSession(sessionIdToLoad: string) {
    if (running) return

    const response = await fetch(`/api/sentiment-agent/sessions/${encodeURIComponent(sessionIdToLoad)}/messages`)
    const json = await response.json() as SentimentAgentSessionMessagesApiResponse
    if (!json.success || !json.data) return

    setSessionId(json.data.session.id)
    setTurns(json.data.messages.map(storedMessageToTurn))
    setDebugTurnId(null)
    setQuery("")
    setHistoryDrawerOpen(false)
  }

  async function runAnalysis(nextQuery = query) {
    const content = nextQuery.trim()
    if (!content || running) return

    const createdAt = formatTurnTime()
    const userTurn: SentimentChatTurn = {
      id: `user-${Date.now()}`,
      role: "user",
      content,
      createdAt,
    }
    const assistantTurn: SentimentChatTurn = {
      id: `assistant-${Date.now()}`,
      role: "assistant",
      content: "",
      createdAt,
      pending: true,
    }
    const priorTurns = turns

    setTurns([...priorTurns, userTurn, assistantTurn])
    setQuery("")
    setRunning(true)

    try {
      const requestSessionId = sessionId
      const response = await fetch("/api/sentiment-agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: requestSessionId,
          content,
          account: "hisensesentimentanalysis",
          projectName,
          threadContext: buildThreadContext(priorTurns),
        }),
      })
      const json = await response.json() as SentimentAgentApiResponse
      if (!json.success || !json.data) {
        throw new Error(json.error ?? "Sentiment analysis failed")
      }

      const responseSessionId = json.sessionId?.trim() || requestSessionId
      const sessionChanged = responseSessionId !== requestSessionId
      if (sessionChanged) {
        setSessionId(responseSessionId)
        setDebugTurnId(null)
      }

      const completedAssistantTurn: SentimentChatTurn = {
        ...assistantTurn,
        content: json.data.finalAnswer,
        result: json.data,
        pending: false,
      }
      setTurns((current) => {
        if (sessionChanged) return [userTurn, completedAssistantTurn]
        return current.map((turn) => turn.id === assistantTurn.id ? completedAssistantTurn : turn)
      })
      void refreshSessions()
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Sentiment analysis failed"
      setTurns((current) => current.map((turn) => {
        if (turn.id !== assistantTurn.id) return turn
        return {
          ...turn,
          content: "分析失败，未生成可用结果。",
          error: message,
          pending: false,
        }
      }))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="mx-auto flex min-h-[calc(100vh-92px)] w-full max-w-6xl flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase text-zinc-500">
            <Bot className="size-4" />
            <span>{projectName}</span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold text-zinc-950">Sentiment analysis Agent</h1>
        </div>
        <button
          type="button"
          onClick={() => setHistoryDrawerOpen(true)}
          className="flex h-9 items-center gap-2 rounded-md border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
          aria-label="打开历史会话抽屉"
        >
          <MessageSquareText className="size-4 text-zinc-500" />
          历史会话
        </button>
      </header>

      <main className="flex min-h-0 flex-1">
        <section className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col">
          <div className="min-h-[420px] flex-1 px-1 py-5">
            {turns.length === 0 ? (
              <div className="flex min-h-[420px] items-center justify-center text-sm text-zinc-500">
                从底部发送一个问题开始。
              </div>
            ) : (
              <div className="space-y-4">
                {turns.map((turn) => (
                  <SentimentTurnView
                    key={turn.id}
                    turn={turn}
                    onDebug={(nextTurn) => setDebugTurnId(nextTurn.id)}
                  />
                ))}
              </div>
            )}
          </div>

          <form
            aria-label="Sentiment Agent 消息发送框"
            onSubmit={(event) => {
              event.preventDefault()
              void runAnalysis()
            }}
            className="sticky bottom-0 z-20 bg-stone-50/95 px-1 pb-1 pt-3 backdrop-blur"
          >
            <div className="mx-auto w-full max-w-3xl rounded-2xl border border-zinc-200 bg-white p-3 shadow-[0_18px_50px_rgba(15,23,42,0.16)]">
              <div className="mb-2 flex flex-wrap gap-1.5">
                {EXAMPLE_QUERIES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setQuery(item)}
                    className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
                  >
                    {item}
                  </button>
                ))}
              </div>
              <div className="flex items-end gap-2">
                <Textarea
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault()
                      void runAnalysis()
                    }
                  }}
                  placeholder="输入问题，支持连续追问"
                  className="min-h-14 max-h-36 resize-none border-0 bg-zinc-50 text-sm shadow-none focus-visible:ring-2 focus-visible:ring-zinc-300"
                  disabled={running}
                />
                <Button
                  type="submit"
                  disabled={running || query.trim().length === 0}
                  className="h-10 rounded-md bg-zinc-950 px-4 text-white hover:bg-zinc-800"
                >
                  {running ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                  发送
                </Button>
              </div>
            </div>
          </form>
        </section>
      </main>

      <SentimentSessionDrawer
        open={historyDrawerOpen}
        sessions={sessions}
        activeSessionId={sessionId}
        loading={sessionsLoading}
        onNewSession={startNewSession}
        onSelectSession={(nextSessionId) => void loadSession(nextSessionId)}
        onClose={() => setHistoryDrawerOpen(false)}
      />
      <SentimentDebugDrawer
        open={Boolean(selectedDebugTurn)}
        turn={selectedDebugTurn}
        onClose={() => setDebugTurnId(null)}
      />
    </div>
  )
}
