import type { RuntimeTool, RuntimeToolContext, RuntimeToolResult, ToolDataRequest } from "@/lib/sentiment-agent/runtime"
import { formatMetricCatalogForPrompt } from "@/lib/sentiment-agent/metric-catalog"
import { buildDataRequest, buildUnavailableUserMessage } from "./fallback"
import type {
  CreateSentimentToolLayerInput,
  ToolLayerInput,
  ToolLayerProviderContext,
  ToolLayerProviderResult,
} from "./types"

export { createDemoSentimentToolProviders } from "./demo-providers"
export type {
  CreateSentimentToolLayerInput,
  DataMetricsStoreProvider,
  KnowledgeEvidenceEngineProvider,
  ToolLayerInput,
  ToolLayerProviderContext,
  ToolLayerProviderResult,
} from "./types"

type ProviderExecutor = (
  input: ToolLayerInput,
  context: ToolLayerProviderContext
) => Promise<ToolLayerProviderResult>

interface ToolDefinition {
  name: string
  description: string
  execute: ProviderExecutor
}

function normalizeDataRequest(result: ToolLayerProviderResult): ToolDataRequest | undefined {
  if (result.dataRequest) return result.dataRequest
  if (result.status === "ready") return undefined
  return buildDataRequest(result.missingData)
}

function toRuntimeResult(
  toolName: string,
  providerResult: ToolLayerProviderResult,
  context: RuntimeToolContext
): RuntimeToolResult {
  const dataRequest = normalizeDataRequest(providerResult)
  const userMessage = providerResult.userMessage
    ?? (dataRequest && providerResult.status !== "ready" ? buildUnavailableUserMessage(dataRequest) : undefined)

  return {
    toolCallId: context.toolCall.id,
    toolName,
    status: providerResult.status,
    summary: providerResult.summary,
    naturalSummary: providerResult.naturalSummary,
    groundedFacts: providerResult.groundedFacts,
    data: providerResult.data,
    evidence: providerResult.evidence,
    conversationWindows: providerResult.conversationWindows,
    dataFreshness: providerResult.dataFreshness,
    limitations: providerResult.limitations ?? [],
    nextSuggestions: providerResult.nextSuggestions ?? [],
    resultRef: providerResult.resultRef,
    missingData: providerResult.missingData,
    dataRequest,
    userMessage,
    fallbackAvailable: providerResult.fallbackAvailable,
  }
}

function createRuntimeTool(definition: ToolDefinition): RuntimeTool {
  return {
    name: definition.name,
    description: definition.description,
    async execute(input, context) {
      const providerResult = await definition.execute(input, context)
      return toRuntimeResult(definition.name, providerResult, context)
    },
  }
}

export function createSentimentToolLayer(input: CreateSentimentToolLayerInput): RuntimeTool[] {
  const definitions: ToolDefinition[] = [
    {
      name: "query_metrics",
      description: `Query cleaned sentiment, service quality, FRT, ranking, breakdown, trend, and comparison metrics. Supported metrics:\n${formatMetricCatalogForPrompt()}`,
      execute: (toolInput, context) => input.dataStore.queryMetrics(toolInput, context),
    },
    {
      name: "query_conversations",
      description: "Query risk conversations, representative conversations, details, and masked evidence snippets.",
      execute: (toolInput, context) => input.dataStore.queryConversations(toolInput, context),
    },
    {
      name: "search_knowledge",
      description: "Search SOP, compliance rules, process knowledge, and training material RuleCard candidates.",
      execute: (toolInput, context) => input.knowledgeEngine.searchKnowledge(toolInput, context),
    },
    {
      name: "analyze_knowledge_match",
      description: "Match candidate RuleCards to conversation evidence, returning candidate windows and conservative ruleChecks.",
      execute: (toolInput, context) => input.knowledgeEngine.analyzeKnowledgeMatch(toolInput, context),
    },
    {
      name: "generate_supervisor_guidance",
      description: "Generate supervisor coaching points, training topics, and recommended follow-up actions.",
      execute: (toolInput, context) => input.knowledgeEngine.generateSupervisorGuidance(toolInput, context),
    },
  ]

  return definitions.map(createRuntimeTool)
}
