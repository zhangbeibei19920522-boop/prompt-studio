import { createAiProvider } from "@/lib/ai/provider"
import { getSettings } from "@/lib/db/repositories/settings"
import { createSqliteSentimentDataStore } from "@/lib/sentiment-agent/data-store"
import type { SqliteSentimentDataStore } from "@/lib/sentiment-agent/data-store/sqlite-store"
import { createKnowledgeEvidenceEngineProvider } from "@/lib/sentiment-agent/knowledge-engine"
import { runSentimentRuntime } from "@/lib/sentiment-agent/runtime"
import type { RuntimePlannerThreadContext, SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"
import { formatWithOffset } from "@/lib/sentiment-agent/planner/date-utils"
import { createSentimentToolLayer } from "./tool-layer"

const DEFAULT_LOCAL_ACCOUNT = "hisensesentimentanalysis"
const DEFAULT_TIMEZONE = "Asia/Shanghai"
/**
 * 问答段末刻。Demo 数据分两段：问答段 5/11-26、监控段 5/27-6/10。
 * 不带时间的问答默认窗口（过去 15 天）以此为锚 → 落问答段 5/11-26，
 * 而不是跟着「全库最新数据」漂到监控段。监控复查走独立路径、另设 now。
 */
const QA_NOW = "2026-05-26T23:59:59+08:00"
const DEEP_REASONING_PATTERNS = [
  /为什么|原因|根因|哪里不好|表现不好|服务质量低|分低/,
  /培训|培训材料|辅导|提升哪些|怎么提升|建议|主管动作/,
  /合规|违规|违反|违规发言|说了什么|说了些什么|证据/,
]

interface RunLocalSentimentAgentInput {
  content: string
  account?: string
  projectName?: string
  sessionId?: string
  threadContext?: string
  plannerThreadContext?: RuntimePlannerThreadContext
  abortSignal?: AbortSignal
  onEvent?: (event: import("@/lib/sentiment-agent/runtime").RuntimeEvent) => void
}

interface ResolveLocalRuntimeNowInput {
  dataStore: Pick<SqliteSentimentDataStore, "db">
  account: string
  timezone?: string
  fallbackNow?: string
}

interface LatestConversationTimestampRow {
  event_time_raw: string | null
  event_time_local_ms: number | null
}

function offsetMinutesForTimezone(timezone: string): number {
  return timezone === DEFAULT_TIMEZONE ? 8 * 60 : 0
}

function offsetSuffixForTimezone(timezone: string): string {
  const offsetMinutes = offsetMinutesForTimezone(timezone)
  const sign = offsetMinutes < 0 ? "-" : "+"
  const absolute = Math.abs(offsetMinutes)
  const hour = String(Math.floor(absolute / 60)).padStart(2, "0")
  const minute = String(absolute % 60).padStart(2, "0")
  return `${sign}${hour}:${minute}`
}

function formatRawLocalTimestamp(value: string | null | undefined, timezone: string): string | null {
  const text = value?.trim()
  if (!text) return null
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (!match) return null
  const [, year, month, day, hour = "00", minute = "00", second = "00"] = match
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${offsetSuffixForTimezone(timezone)}`
}

function runtimeNow(timezone = DEFAULT_TIMEZONE): string {
  const offsetMinutes = offsetMinutesForTimezone(timezone)
  return formatWithOffset(new Date(), offsetMinutes)
}

export function shouldUseDeepReasoningForQuestion(question: string): boolean {
  const normalized = question.trim()
  if (!normalized) return false
  return DEEP_REASONING_PATTERNS.some((pattern) => pattern.test(normalized))
}

export function resolveLocalRuntimeNow(input: ResolveLocalRuntimeNowInput): string {
  const timezone = input.timezone ?? DEFAULT_TIMEZONE
  const fallbackNow = input.fallbackNow ?? runtimeNow(timezone)
  const latest = input.dataStore.db
    .prepare(`
      SELECT event_time_raw, event_time_local_ms
      FROM sentiment_conversations
      WHERE account = ?
        AND event_time_local_ms IS NOT NULL
      ORDER BY event_time_local_ms DESC
      LIMIT 1
    `)
    .get(input.account) as LatestConversationTimestampRow | undefined

  const rawLocalNow = formatRawLocalTimestamp(latest?.event_time_raw, timezone)
  if (rawLocalNow) return rawLocalNow

  if (typeof latest?.event_time_local_ms === "number") {
    return formatWithOffset(
      new Date(latest.event_time_local_ms),
      0
    ).replace(
      "+00:00",
      offsetSuffixForTimezone(timezone)
    )
  }

  return fallbackNow
}

export async function runLocalSentimentAgent(
  input: RunLocalSentimentAgentInput
): Promise<SentimentRuntimeResult> {
  const settings = getSettings()
  const provider = createAiProvider(settings)
  const dataStore = createSqliteSentimentDataStore()
  const knowledgeEngine = createKnowledgeEvidenceEngineProvider({
    ruleCheckProvider: provider,
  })
  const account = input.account ?? DEFAULT_LOCAL_ACCOUNT
  const wallNow = runtimeNow(DEFAULT_TIMEZONE)
  // 问答路径锚定在问答段末刻（QA_NOW），让默认窗口落 5/11-26，不随监控段数据漂移。
  // wallNow 保持真实时钟（6/10），用于"今天几号"类问题及"样例数据最新到 X"提示。
  const now = QA_NOW
  const threadContext = [
    input.projectName ? `Current project: ${input.projectName}` : undefined,
    input.threadContext ? `Previous conversation:\n${input.threadContext}` : undefined,
  ].filter((value): value is string => Boolean(value)).join("\n\n")
  const deepReasoning = shouldUseDeepReasoningForQuestion(input.content)

  return runSentimentRuntime({
    runId: `sentiment-local-${Date.now()}`,
    threadId: input.sessionId
      ? `sentiment-local-thread-${input.sessionId}`
      : `sentiment-local-thread-${Date.now()}`,
    account,
    userQuestion: input.content,
    threadContext: threadContext || undefined,
    plannerThreadContext: input.plannerThreadContext,
    provider,
    analysisPlanProvider: deepReasoning ? provider : undefined,
    answerCriticProvider: deepReasoning ? provider : undefined,
    tools: createSentimentToolLayer({
      dataStore: dataStore.createProvider(),
      knowledgeEngine,
    }),
    wallNow,
    dataNow: now,
    now,
    timezone: DEFAULT_TIMEZONE,
    maxIterations: 6,
    maxToolCalls: 12,
    abortSignal: input.abortSignal,
    onEvent: input.onEvent,
  })
}
