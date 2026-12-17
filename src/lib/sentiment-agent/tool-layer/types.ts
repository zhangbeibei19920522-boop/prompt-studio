import type {
  DataFreshnessSummary,
  GroundedFact,
  RuntimeToolContext,
  ToolDataRequest,
  ToolResultStatus,
} from "@/lib/sentiment-agent/runtime"

export interface ToolLayerProviderResult {
  status: ToolResultStatus
  summary: string
  data: unknown
  /** Optional Chinese natural-language summary; see RuntimeToolResult. */
  naturalSummary?: string
  /** Optional grounded facts; see RuntimeToolResult.groundedFacts. */
  groundedFacts?: GroundedFact[]
  evidence?: unknown[]
  conversationWindows?: unknown[]
  dataFreshness?: DataFreshnessSummary
  limitations?: string[]
  nextSuggestions?: string[]
  resultRef?: string
  missingData?: string[]
  dataRequest?: ToolDataRequest
  userMessage?: string
  fallbackAvailable?: boolean
}

export type ToolLayerInput = Record<string, unknown>

export type ToolLayerProviderContext = RuntimeToolContext

export interface DataMetricsStoreProvider {
  queryMetrics(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
  queryConversations(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
}

export interface KnowledgeEvidenceEngineProvider {
  searchKnowledge(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
  analyzeKnowledgeMatch(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
  generateSupervisorGuidance(input: ToolLayerInput, context: ToolLayerProviderContext): Promise<ToolLayerProviderResult>
}

export interface CreateSentimentToolLayerInput {
  dataStore: DataMetricsStoreProvider
  knowledgeEngine: KnowledgeEvidenceEngineProvider
}
