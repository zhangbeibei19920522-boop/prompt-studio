import { createAiProvider } from "@/lib/ai/provider"
import { getSettings } from "@/lib/db/repositories/settings"
import { createSqliteSentimentDataStore } from "@/lib/sentiment-agent/data-store"
import { createKnowledgeEvidenceEngineProvider } from "@/lib/sentiment-agent/knowledge-engine"
import { runSentimentRuntime } from "@/lib/sentiment-agent/runtime"
import type { RuntimePlannerThreadContext, SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"
import { formatWithOffset } from "@/lib/sentiment-agent/planner/date-utils"
import { createSentimentToolLayer } from "./tool-layer"

interface RunLocalSentimentAgentInput {
  content: string
  account?: string
  projectName?: string
  sessionId?: string
  threadContext?: string
  plannerThreadContext?: RuntimePlannerThreadContext
}

function runtimeNow(timezone = "Asia/Shanghai"): string {
  const offsetMinutes = timezone === "Asia/Shanghai" ? 8 * 60 : 0
  return formatWithOffset(new Date(), offsetMinutes)
}

export async function runLocalSentimentAgent(
  input: RunLocalSentimentAgentInput
): Promise<SentimentRuntimeResult> {
  const settings = getSettings()
  const provider = createAiProvider(settings)
  const dataStore = createSqliteSentimentDataStore()
  const knowledgeEngine = createKnowledgeEvidenceEngineProvider()
  const now = runtimeNow()
  const threadContext = [
    input.projectName ? `Current project: ${input.projectName}` : undefined,
    input.threadContext ? `Previous conversation:\n${input.threadContext}` : undefined,
  ].filter((value): value is string => Boolean(value)).join("\n\n")

  return runSentimentRuntime({
    runId: `sentiment-local-${Date.now()}`,
    threadId: input.sessionId
      ? `sentiment-local-thread-${input.sessionId}`
      : `sentiment-local-thread-${Date.now()}`,
    account: input.account ?? "hisensesentimentanalysis",
    userQuestion: input.content,
    threadContext: threadContext || undefined,
    plannerThreadContext: input.plannerThreadContext,
    provider,
    tools: createSentimentToolLayer({
      dataStore: dataStore.createProvider(),
      knowledgeEngine,
    }),
    now,
    timezone: "Asia/Shanghai",
    maxIterations: 6,
    maxToolCalls: 12,
  })
}
