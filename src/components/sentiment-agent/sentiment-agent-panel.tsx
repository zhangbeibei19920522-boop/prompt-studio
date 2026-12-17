"use client"

import * as React from "react"
import {
  Bot,
  Bug,
  Check,
  Loader2,
  MessageSquareText,
  Plus,
  Radar,
  Send,
  UserRound,
  X,
} from "lucide-react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import type { AnswerContext, MonitorProposal, RuntimeEvent, SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"
import { streamSentimentAgentChat } from "@/lib/utils/sse-client"

interface SentimentAgentPanelProps {
  projectName: string
  apiBasePath?: string
  demoToken?: string
  notice?: React.ReactNode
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
  runtimeEvents?: RuntimeEvent[]
  error?: string
  pending?: boolean
  /** 主动复查回写消息的趋势标记，用于色标区分；普通回答不带。 */
  reviewTrend?: "improved" | "worsened" | "flat" | "unknown"
}

interface SentimentDebugDrawerProps {
  open: boolean
  turn: SentimentChatTurn | null
  onClose: () => void
}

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

function AssistantMarkdown({ content }: { content: string }): React.ReactElement {
  return (
    <div className="space-y-3">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          p: ({ children }) => <p className="my-0">{children}</p>,
          h2: ({ children }) => <h2 className="mt-4 text-base font-semibold leading-6 text-zinc-950 first:mt-0">{children}</h2>,
          h3: ({ children }) => <h3 className="mt-3 text-sm font-semibold leading-6 text-zinc-900 first:mt-0">{children}</h3>,
          strong: ({ children }) => <strong className="font-semibold text-zinc-950">{children}</strong>,
          ul: ({ children }) => <ul className="my-1 list-disc space-y-1 pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="my-1 list-decimal space-y-2 pl-5">{children}</ol>,
          li: ({ children }) => <li className="pl-1">{children}</li>,
          a: ({ children, href }) => (
            <a
              className="font-medium text-zinc-950 underline underline-offset-2"
              href={href}
              rel="noreferrer"
              target="_blank"
            >
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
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
    case "analysis_plan_created":
      return "分析计划"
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
    case "answer_quality_checked":
      return "质量自检"
    case "answer_critic_checked":
      return "模型复核"
    case "clarification_requested":
      return "请求澄清"
    case "run_completed":
      return "完成"
    case "run_fallback":
      return "兜底"
  }
}

type ProgressItemStatus = "running" | "completed" | "failed" | "pending"

interface ProgressItem {
  key: string
  label: string
  detail?: string
  status: ProgressItemStatus
}

const VALIDATION_EVENT_TYPES = new Set<RuntimeEvent["eventType"]>([
  "answer_grounding_checked",
  "answer_quality_checked",
  "answer_critic_checked",
])

const PENDING_PROGRESS_ITEMS: ProgressItem[] = [
  { key: "understand", label: "理解问题", status: "running" },
  { key: "metrics", label: "查询指标", status: "pending" },
  { key: "evidence", label: "查找证据", status: "pending" },
  { key: "answer", label: "组织回答", status: "pending" },
]

function toolProgressLabel(toolName: string | undefined): string | null {
  switch (toolName) {
    case "query_metrics":
      return "查询指标"
    case "query_conversations":
      return "查找证据"
    case "search_knowledge":
      return "检索知识"
    case "analyze_knowledge_match":
      return "匹配知识"
    case "generate_supervisor_guidance":
      return "生成建议"
    default:
      return null
  }
}

function eventProgressLabel(event: RuntimeEvent): string | null {
  if (event.toolName) return toolProgressLabel(event.toolName)

  switch (event.eventType) {
    case "run_started":
      return "理解问题"
    case "analysis_plan_created":
      return "分析计划"
    case "model_thinking":
      return "规划路径"
    case "context_carried":
      return "携带上下文"
    case "answer_started":
      return "组织回答"
    case "answer_grounding_checked":
      return "校验回答"
    case "answer_quality_checked":
      return "质量自检"
    case "answer_critic_checked":
      return "模型复核"
    case "clarification_requested":
      return "请求澄清"
    case "run_completed":
      return "完成分析"
    case "run_fallback":
      return "生成部分结论"
    default:
      return null
  }
}

function eventProgressKey(event: RuntimeEvent): string | null {
  if (event.toolName) return `tool:${event.toolName}`
  switch (event.eventType) {
    case "run_started":
      return "understand"
    case "analysis_plan_created":
      return "analysis_plan"
    case "model_thinking":
      return "planning"
    case "context_carried":
      return "context"
    case "answer_started":
      return "answer"
    case "answer_grounding_checked":
      return "answer_grounding"
    case "answer_quality_checked":
      return "answer_quality"
    case "answer_critic_checked":
      return "answer_critic"
    case "clarification_requested":
      return "clarify"
    case "run_completed":
      return "complete"
    case "run_fallback":
      return "fallback"
    default:
      return null
  }
}

function progressStatusFromEvent(event: RuntimeEvent): ProgressItemStatus {
  if (VALIDATION_EVENT_TYPES.has(event.eventType) && event.status === "failed") return "running"
  if (event.status === "failed") return "failed"
  if (event.status === "running") return "running"
  return "completed"
}

function progressStatusLabel(status: ProgressItemStatus): string {
  switch (status) {
    case "running":
      return "进行中"
    case "completed":
      return "完成"
    case "failed":
      return "失败"
    case "pending":
      return "等待"
  }
}

function buildProgressItemsFromEvents(events: RuntimeEvent[]): ProgressItem[] {
  const byKey = new Map<string, ProgressItem>()
  for (const event of events) {
    const label = eventProgressLabel(event)
    const key = eventProgressKey(event)
    if (!label || !key) continue
    byKey.set(key, {
      key,
      label,
      status: progressStatusFromEvent(event),
    })
  }
  return Array.from(byKey.values()).slice(-12)
}

function buildRuntimeProgressItems(result: SentimentRuntimeResult): ProgressItem[] {
  return buildProgressItemsFromEvents(result.events).map((item) => ({
    ...item,
    status: item.status === "running" ? "completed" : item.status,
  }))
}

function SentimentProgressSummary({ turn }: { turn: SentimentChatTurn }) {
  if (turn.role !== "assistant") return null

  const items = turn.result
    ? buildRuntimeProgressItems(turn.result)
    : turn.runtimeEvents && turn.runtimeEvents.length > 0
      ? buildProgressItemsFromEvents(turn.runtimeEvents)
    : turn.pending
      ? PENDING_PROGRESS_ITEMS
      : []

  if (items.length === 0) return null

  return (
    <div className="mt-3 border-t border-zinc-200 pt-3">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-zinc-500">分析进度</span>
        {turn.result ? (
          <span className="text-zinc-400">{turn.result.status}</span>
        ) : null}
      </div>
      <ol className="grid gap-1.5">
        {items.map((item) => (
          <li key={item.key} className="flex items-center gap-2 text-xs text-zinc-600">
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                item.status === "failed"
                  ? "bg-rose-500"
                  : item.status === "completed"
                    ? "bg-emerald-500"
                    : item.status === "running"
                      ? "bg-blue-500"
                      : "bg-zinc-300"
              )}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.label}</span>
              {item.detail ? (
                <span className="block truncate text-[11px] text-zinc-400">{item.detail}</span>
              ) : null}
            </span>
            <span className="shrink-0 text-zinc-400">{progressStatusLabel(item.status)}</span>
          </li>
        ))}
      </ol>
    </div>
  )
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

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function stringField(value: Record<string, unknown>, key: string): string {
  return typeof value[key] === "string" ? value[key] : ""
}

function stringArrayField(value: Record<string, unknown>, key: string): string[] {
  return Array.isArray(value[key])
    ? value[key].filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
}

function ruleCheckStatusLabel(status: string): string {
  if (status === "violation") return "Violation"
  if (status === "compliant") return "Compliant"
  if (status === "not_applicable") return "Not applicable"
  if (status === "insufficient_evidence") return "Insufficient evidence"
  return status || "Unknown"
}

function ruleCheckStatusClass(status: string): string {
  if (status === "violation") return "border-rose-200 bg-rose-50 text-rose-700"
  if (status === "compliant") return "border-emerald-200 bg-emerald-50 text-emerald-700"
  if (status === "not_applicable") return "border-zinc-200 bg-zinc-50 text-zinc-600"
  if (status === "insufficient_evidence") return "border-amber-200 bg-amber-50 text-amber-700"
  return "border-zinc-200 bg-zinc-50 text-zinc-600"
}

function AnswerContextRuleChecks({ context }: { context: AnswerContext }) {
  const ruleChecks = asArray(context.ruleChecks).map(asRecord).filter((item) => Object.keys(item).length > 0)
  const candidateWindowCount = asArray(context.candidateConversationWindows).length
  if (ruleChecks.length === 0 && candidateWindowCount === 0) return null

  return (
    <div className="rounded-md bg-zinc-50 px-3 py-2">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="font-medium text-zinc-500">Rule checks</div>
        <div className="text-[11px] text-zinc-500">Candidate windows · {candidateWindowCount}</div>
      </div>
      {ruleChecks.length > 0 ? (
        <div className="space-y-2">
          {ruleChecks.slice(0, 4).map((check, index) => {
            const status = stringField(check, "status")
            const evidenceRefs = stringArrayField(check, "evidenceRefs")
            const ruleId = stringField(check, "ruleId")
            const conversationId = stringField(check, "conversationId")
            return (
              <div key={`${ruleId}-${conversationId}-${index}`} className="rounded-md border border-zinc-200 bg-white px-2.5 py-2">
                <div className="flex items-start gap-2">
                  <span className={cn(
                    "shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium",
                    ruleCheckStatusClass(status)
                  )}>
                    {ruleCheckStatusLabel(status)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-zinc-700">{ruleId || "unknown rule"}</div>
                    <div className="truncate text-zinc-500">{conversationId || "unknown conversation"}</div>
                  </div>
                </div>
                {evidenceRefs.length > 0 ? (
                  <div className="mt-1 truncate text-[11px] text-zinc-500">
                    {evidenceRefs.slice(0, 3).join(" · ")}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="text-zinc-500">No rule checks returned.</div>
      )}
    </div>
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
      <AnswerContextRuleChecks context={context} />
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

const MONITOR_PERIOD_OPTIONS: { value: MonitorProposal["period"]; label: string }[] = [
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "biweekly", label: "每两周" },
]

function periodLabel(period: MonitorProposal["period"]): string {
  return MONITOR_PERIOD_OPTIONS.find((option) => option.value === period)?.label ?? "每周"
}

function formatNextCheck(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })
}

type ReviewTrend = "improved" | "worsened" | "flat" | "unknown"

/** 复查回写消息的趋势色标——honest：好坏都有醒目但中性的视觉，不偏袒。 */
const REVIEW_TREND_STYLE: Record<ReviewTrend, { bubble: string; label: string; badge: string }> = {
  improved: { bubble: "border-emerald-300 bg-emerald-50/60", label: "改善", badge: "bg-emerald-100 text-emerald-800" },
  worsened: { bubble: "border-amber-300 bg-amber-50/60", label: "恶化", badge: "bg-amber-100 text-amber-800" },
  flat: { bubble: "border-zinc-300 bg-zinc-50", label: "基本持平", badge: "bg-zinc-200 text-zinc-700" },
  unknown: { bubble: "border-zinc-200 bg-white", label: "复查", badge: "bg-zinc-100 text-zinc-600" },
}

interface MonitorProposalCardProps {
  proposal: MonitorProposal
  result: SentimentRuntimeResult
  apiBasePath?: string
  demoToken?: string
  /** 复查完成后把回写消息插入对话流。 */
  onReviewComplete?: (message: string, trend: "improved" | "worsened" | "flat" | "unknown") => void
}

type MonitorCardStatus = "idle" | "submitting" | "created" | "dismissed" | "error"

/**
 * 主动监控的确认卡片：LLM 提议「这个指标值得持续盯」时，在回答下方渲染。
 * 主管可改复查周期，确认后 POST 落库成 watch；忽略则本地隐藏。决策权始终在人。
 */
function MonitorProposalCard({
  proposal,
  result,
  apiBasePath,
  demoToken,
  onReviewComplete,
}: MonitorProposalCardProps): React.ReactElement | null {
  const [status, setStatus] = React.useState<MonitorCardStatus>("idle")
  const [period, setPeriod] = React.useState<MonitorProposal["period"]>(proposal.period)
  const [nextCheckAt, setNextCheckAt] = React.useState<string>("")
  const [errorMessage, setErrorMessage] = React.useState<string>("")
  const [watchId, setWatchId] = React.useState<string>("")
  const [reviewing, setReviewing] = React.useState(false)
  const [reviewed, setReviewed] = React.useState(false)

  if (status === "dismissed") return null

  const baselineWindow = result.plannerThreadContext?.lastWindow
  const watchesUrl = joinApiPath(apiBasePath ?? "/api/sentiment-agent", "watches")

  async function handleConfirm(): Promise<void> {
    setStatus("submitting")
    setErrorMessage("")
    try {
      const response = await fetch(watchesUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...demoAuthHeaders(demoToken),
        },
        body: JSON.stringify({
          account: "hisensesentimentanalysis",
          targetType: proposal.targetType,
          targetName: proposal.targetName,
          metric: proposal.metric,
          metricLabel: proposal.metricLabel,
          baselineValue: proposal.baselineValue,
          baselineWindowStart: baselineWindow?.start ?? "",
          baselineWindowEnd: baselineWindow?.end ?? "",
          period,
          reason: proposal.reason,
          createdFromRunId: result.runId,
          threadId: result.threadId,
        }),
      })
      const json = await response.json() as {
        success: boolean
        data: { id?: string; nextCheckAt?: string } | null
        error: string | null
      }
      if (!response.ok || !json.success) {
        throw new Error(json.error || "创建监控失败")
      }
      setWatchId(json.data?.id ?? "")
      setNextCheckAt(json.data?.nextCheckAt ?? "")
      setStatus("created")
    } catch (caught) {
      setErrorMessage(caught instanceof Error ? caught.message : "创建监控失败")
      setStatus("error")
    }
  }

  async function handleReview(): Promise<void> {
    if (!watchId || reviewing) return
    setReviewing(true)
    setErrorMessage("")
    try {
      const reviewUrl = joinApiPath(watchesUrl, `${watchId}/review`)
      const response = await fetch(reviewUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...demoAuthHeaders(demoToken) },
      })
      const json = await response.json() as {
        success: boolean
        data: { message?: string; trend?: "improved" | "worsened" | "flat" | "unknown" } | null
        error: string | null
      }
      if (!response.ok || !json.success || !json.data?.message) {
        throw new Error(json.error || "复查失败")
      }
      onReviewComplete?.(json.data.message, json.data.trend ?? "unknown")
      setReviewed(true)
    } catch (caught) {
      setErrorMessage(caught instanceof Error ? caught.message : "复查失败")
    } finally {
      setReviewing(false)
    }
  }

  if (status === "created") {
    return (
      <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-3 text-sm">
        <div className="flex items-start gap-2.5">
          <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" />
          <div className="min-w-0 text-emerald-900">
            已加入监控：<span className="font-medium">{proposal.targetName}</span> 的{proposal.metricLabel}，
            {periodLabel(period)}复查。
            {nextCheckAt ? <>下次复查 {formatNextCheck(nextCheckAt)}。</> : null}
          </div>
        </div>
        <div className="mt-2.5 flex items-center gap-2 pl-6">
          <button
            type="button"
            onClick={handleReview}
            disabled={reviewing || !watchId}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-50"
          >
            {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : <Radar className="size-3.5" />}
            {reviewed ? "再次复查" : "立即复查"}
          </button>
          {errorMessage ? <span className="text-xs text-rose-600">{errorMessage}</span> : null}
        </div>
        <p className="mt-2 pl-6 text-xs leading-5 text-emerald-700/80">
          复查对比基线期（05-11~26）与监控期（05-27~06-10）的真实历史会话数据。
        </p>
      </div>
    )
  }

  const submitting = status === "submitting"

  return (
    <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50/60 px-3.5 py-3">
      <div className="flex items-center gap-2 text-sm font-medium text-sky-900">
        <Radar className="size-4 text-sky-600" />
        要我持续盯这个指标吗？
      </div>
      <div className="mt-2 space-y-1.5 text-sm leading-6 text-zinc-700">
        <div>
          监控对象：<span className="font-medium text-zinc-900">{proposal.targetName}</span>
          <span className="text-zinc-400"> · </span>
          {proposal.metricLabel}
          {proposal.baselineValue !== null ? (
            <>
              <span className="text-zinc-400"> · </span>
              基线 <span className="font-medium text-zinc-900">{proposal.baselineValue}</span>
            </>
          ) : null}
        </div>
        {proposal.reason ? <p className="text-zinc-600">{proposal.reason}</p> : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-zinc-500">
          复查周期
          <select
            value={period}
            disabled={submitting}
            onChange={(event) => setPeriod(event.target.value as MonitorProposal["period"])}
            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
          >
            {MONITOR_PERIOD_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setStatus("dismissed")}
            disabled={submitting}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-50"
          >
            忽略
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-sky-700 disabled:opacity-60"
          >
            {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <Radar className="size-3.5" />}
            持续监控
          </button>
        </div>
      </div>

      {status === "error" && errorMessage ? (
        <div className="mt-2 text-xs text-rose-600">{errorMessage}</div>
      ) : null}
    </div>
  )
}

interface SentimentTurnViewProps {
  turn: SentimentChatTurn
  onDebug: (turn: SentimentChatTurn) => void
  apiBasePath?: string
  demoToken?: string
  onReviewComplete?: (message: string, trend: "improved" | "worsened" | "flat" | "unknown") => void
}

export const SentimentTurnView = React.forwardRef<HTMLElement, SentimentTurnViewProps>(function SentimentTurnView({
  turn,
  onDebug,
  apiBasePath,
  demoToken,
  onReviewComplete,
}, ref) {
  const isAssistant = turn.role === "assistant"

  return (
    <article ref={ref} className={cn("flex scroll-mt-32 gap-3", isAssistant ? "justify-start" : "justify-end")}>
      {isAssistant ? (
        <div className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-md bg-zinc-950 text-white">
          <Bot className="size-4" />
        </div>
      ) : null}

      <div className={cn("min-w-0 max-w-[min(760px,88%)]", isAssistant ? "order-none" : "order-first")}>
        <div className={cn(
          "overflow-hidden rounded-lg px-4 py-3",
          isAssistant
            ? turn.reviewTrend
              ? cn("border", REVIEW_TREND_STYLE[turn.reviewTrend].bubble)
              : "border border-zinc-200 bg-white"
            : "bg-zinc-950 text-white"
        )}>
          <div className="mb-2 flex items-center gap-2">
            <span className={cn("text-xs font-medium", isAssistant ? "text-zinc-500" : "text-zinc-300")}>
              {isAssistant ? "Agent" : "You"}
            </span>
            {turn.reviewTrend ? (
              <span className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium",
                REVIEW_TREND_STYLE[turn.reviewTrend].badge
              )}>
                <Radar className="size-3" />
                主动复查 · {REVIEW_TREND_STYLE[turn.reviewTrend].label}
              </span>
            ) : null}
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
            "break-words [overflow-wrap:anywhere] text-sm leading-7",
            !isAssistant && "whitespace-pre-wrap",
            isAssistant ? "text-zinc-800" : "text-white"
          )}>
            {turn.pending ? (
              <span className="inline-flex items-center gap-2 text-zinc-500">
                <Loader2 className="size-4 animate-spin" />
                正在分析...
              </span>
            ) : isAssistant ? (
              <AssistantMarkdown content={turn.content} />
            ) : turn.content}
          </div>
          <SentimentProgressSummary turn={turn} />
          {turn.error ? (
            <div className="mt-2 text-xs text-rose-600">{turn.error}</div>
          ) : null}
          {isAssistant && !turn.pending && turn.result?.monitorProposal ? (
            <MonitorProposalCard
              proposal={turn.result.monitorProposal}
              result={turn.result}
              apiBasePath={apiBasePath}
              demoToken={demoToken}
              onReviewComplete={onReviewComplete}
            />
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
})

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

function joinApiPath(basePath: string, path: string): string {
  const joined = `${basePath.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`
  // 用纯净 origin 解析成绝对 URL：当前页面 URL 若含 Basic Auth 凭证
  // （demo 链接 user:pass@host），相对路径会被浏览器带上凭证，
  // 而 fetch/Request 规范禁止 URL 含凭证 → 直接抛错。origin 不含凭证，规避此问题。
  if (typeof window !== "undefined" && window.location?.origin) {
    return new URL(joined, window.location.origin).toString()
  }
  return joined
}

function demoAuthHeaders(demoToken: string | undefined): Record<string, string> {
  return demoToken ? { "X-Sentiment-Demo-Token": demoToken } : {}
}

export function SentimentAgentPanel({
  projectName,
  apiBasePath = "/api/sentiment-agent",
  demoToken,
  notice,
}: SentimentAgentPanelProps) {
  const [sessionId, setSessionId] = React.useState(createSessionId)
  const [query, setQuery] = React.useState("")
  const [turns, setTurns] = React.useState<SentimentChatTurn[]>([])
  const [debugTurnId, setDebugTurnId] = React.useState<string | null>(null)
  const [running, setRunning] = React.useState(false)
  const [sessions, setSessions] = React.useState<SentimentAgentSessionSummary[]>([])
  const [sessionsLoading, setSessionsLoading] = React.useState(false)
  const [historyDrawerOpen, setHistoryDrawerOpen] = React.useState(false)
  const turnAnchorsRef = React.useRef(new Map<string, HTMLElement>())
  const pendingTopTurnIdRef = React.useRef<string | null>(null)

  const selectedDebugTurn = React.useMemo(
    () => turns.find((turn) => turn.id === debugTurnId && turn.role === "assistant") ?? null,
    [debugTurnId, turns]
  )

  const registerTurnAnchor = React.useCallback((turnId: string) => (node: HTMLElement | null) => {
    if (node) {
      turnAnchorsRef.current.set(turnId, node)
    } else {
      turnAnchorsRef.current.delete(turnId)
    }
  }, [])

  React.useEffect(() => {
    const turnId = pendingTopTurnIdRef.current
    if (!turnId) return

    const node = turnAnchorsRef.current.get(turnId)
    if (!node) return

    pendingTopTurnIdRef.current = null
    const frame = window.requestAnimationFrame(() => {
      node.scrollIntoView({ block: "start", inline: "nearest", behavior: "smooth" })
    })

    return () => window.cancelAnimationFrame(frame)
  }, [turns.length])

  const refreshSessions = React.useCallback(async () => {
    setSessionsLoading(true)
    try {
      const response = await fetch(
        `${joinApiPath(apiBasePath, "sessions")}?account=hisensesentimentanalysis`,
        { headers: demoAuthHeaders(demoToken) }
      )
      const json = await response.json() as SentimentAgentSessionListApiResponse
      if (json.success && json.data) {
        setSessions(json.data)
      }
    } finally {
      setSessionsLoading(false)
    }
  }, [apiBasePath, demoToken])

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

    const response = await fetch(
      joinApiPath(apiBasePath, `sessions/${encodeURIComponent(sessionIdToLoad)}/messages`),
      { headers: demoAuthHeaders(demoToken) }
    )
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

    pendingTopTurnIdRef.current = userTurn.id
    setTurns([...priorTurns, userTurn, assistantTurn])
    setQuery("")
    setRunning(true)

    try {
      const requestSessionId = sessionId
      let responseSessionId = requestSessionId
      let completedData: SentimentRuntimeResult | null = null

      for await (const event of streamSentimentAgentChat({
        apiBasePath,
        sessionId: requestSessionId,
        content,
        account: "hisensesentimentanalysis",
        projectName,
        threadContext: buildThreadContext(priorTurns),
        headers: demoAuthHeaders(demoToken),
      })) {
        if (event.type === "runtime-event") {
          setTurns((current) => current.map((turn) => {
            if (turn.id !== assistantTurn.id) return turn
            return {
              ...turn,
              runtimeEvents: [...(turn.runtimeEvents ?? []), event.event],
            }
          }))
          continue
        }

        if (event.type === "error") {
          throw new Error(event.message)
        }

        completedData = event.data
        responseSessionId = event.sessionId?.trim() || requestSessionId
      }

      if (!completedData) {
        throw new Error("Sentiment analysis stream ended without a final result")
      }

      const sessionChanged = responseSessionId !== requestSessionId
      if (sessionChanged) {
        setSessionId(responseSessionId)
        setDebugTurnId(null)
      }

      const completedAssistantTurn: SentimentChatTurn = {
        ...assistantTurn,
        content: completedData.finalAnswer,
        result: completedData,
        runtimeEvents: completedData.events,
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

  /** 复查完成回调：把回写消息作为一条主动复查 assistant turn 追加到对话流。 */
  const handleReviewComplete = React.useCallback(
    (message: string, trend: "improved" | "worsened" | "flat" | "unknown") => {
      const reviewTurn: SentimentChatTurn = {
        id: `review-${Date.now()}`,
        role: "assistant",
        content: message,
        createdAt: formatTurnTime(),
        reviewTrend: trend,
      }
      setTurns((current) => [...current, reviewTurn])
    },
    []
  )

  return (
    <div className="mx-auto flex min-h-[calc(100vh-92px)] w-full max-w-6xl flex-col gap-7">
      <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/70 bg-stone-50/95 px-1 pb-5 pt-3 backdrop-blur">
        <div className="max-w-3xl">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-zinc-950 text-white">
              <Bot className="size-4" />
            </div>
            <h1 className="text-2xl font-semibold text-zinc-950">Sentiment analysis Agent</h1>
          </div>
          <p className="mt-2.5 text-sm leading-6 text-zinc-600">
            面向客服主管的对话式质量诊断 Agent：用大白话提问坐席与团队的情绪、首响、服务质量，它实时查询真实会话数据、检索知识库给出有据可循的诊断；还能盯住你关心的指标，定期主动复查、如实回报是改善还是恶化。
          </p>
          <div className="mt-2.5 flex flex-col gap-1.5 text-xs leading-5 text-zinc-500 sm:flex-row sm:flex-wrap sm:gap-x-5">
            <span className="flex items-center gap-1.5">
              <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600">数据范围</span>
              问答 2026-05-11~05-26 · 监控复查 05-27~06-10
              <span className="text-zinc-400">（演示数据 · 系统当前模拟“今天”为 05-26）</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-600">响应速度</span>
              单次约 30 秒到 1 分钟
            </span>
          </div>
          {notice ? (
            <p className="mt-2 text-sm leading-6 text-zinc-600">{notice}</p>
          ) : null}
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

      <main className="flex min-h-0 flex-1 pt-1">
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
                    ref={registerTurnAnchor(turn.id)}
                    turn={turn}
                    onDebug={(nextTurn) => setDebugTurnId(nextTurn.id)}
                    apiBasePath={apiBasePath}
                    demoToken={demoToken}
                    onReviewComplete={handleReviewComplete}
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
            className="sticky bottom-0 z-20 bg-stone-50/95 px-1 pb-2 pt-4 backdrop-blur"
          >
            <div className="mx-auto w-full max-w-3xl rounded-[28px] border border-zinc-200 bg-white px-4 py-2 shadow-[0_10px_32px_rgba(15,23,42,0.10)]">
              <div className="flex items-center gap-3">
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
                  className="min-h-10 max-h-40 resize-none border-0 bg-transparent px-0 py-0 text-sm leading-10 shadow-none focus-visible:ring-0"
                  disabled={running}
                />
                <Button
                  type="submit"
                  aria-label="发送消息"
                  disabled={running || query.trim().length === 0}
                  className="flex size-9 shrink-0 rounded-full bg-zinc-950 p-0 text-white hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400"
                >
                  {running ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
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
