import type {
  AnswerContext,
  DataFreshnessSummary,
  RuntimeToolCall,
  RuntimeToolResult,
  SentimentRuntimeState,
  ToolResultStatus,
} from "./types"

export interface AssembleAnswerContextInput {
  state: SentimentRuntimeState
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]
}

function statusFor(results: RuntimeToolResult[], toolNames: string[]): ToolResultStatus | undefined {
  const matched = results.filter((result) => toolNames.includes(result.toolName))
  if (matched.length === 0) return undefined
  if (matched.some((result) => result.status === "sync_failed")) return "sync_failed"
  if (matched.some((result) => result.status === "unavailable")) return "unavailable"
  if (matched.some((result) => result.status === "partial")) return "partial"
  return "ready"
}

function extractEvidenceRefs(evidenceSet: unknown[]): string[] {
  return evidenceSet
    .map((item) => {
      if (typeof item !== "object" || item === null) return null
      const record = item as Record<string, unknown>
      return typeof record.id === "string"
        ? record.id
        : typeof record.evidenceId === "string"
          ? record.evidenceId
          : null
    })
    .filter((value): value is string => Boolean(value))
}

function extractMatches(data: unknown): unknown[] {
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    const matches = (data as Record<string, unknown>).matches
    return asArray(matches)
  }
  return asArray(data)
}

function extractLinks(data: unknown): unknown[] {
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    return asArray((data as Record<string, unknown>).links)
  }
  return []
}

function extractCandidateWindows(data: unknown): unknown[] {
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    return asArray((data as Record<string, unknown>).candidateWindows)
  }
  return []
}

function extractRuleChecks(data: unknown): unknown[] {
  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    return asArray((data as Record<string, unknown>).ruleChecks)
  }
  return []
}

function firstFreshness(results: RuntimeToolResult[]): DataFreshnessSummary | undefined {
  return results.find((result) => result.dataFreshness)?.dataFreshness
}

function isResolvedQueryInput(input: RuntimeToolCall["input"]): boolean {
  return typeof input.window === "object"
    && input.window !== null
    && typeof input.scope === "object"
    && input.scope !== null
    && typeof input.query_type === "string"
    && Array.isArray(input.metrics)
}

function latestResolvedQuery(state: SentimentRuntimeState): unknown {
  return [...state.toolTrace]
    .reverse()
    .find((record) => (
      ["query_metrics", "query_conversations"].includes(record.toolCall.name)
      && isResolvedQueryInput(record.toolCall.input)
    ))
    ?.toolCall.input
}

function allResolvedQueries(state: SentimentRuntimeState): unknown[] {
  return state.toolTrace
    .filter((record) => (
      ["query_metrics", "query_conversations"].includes(record.toolCall.name)
      && isResolvedQueryInput(record.toolCall.input)
    ))
    .map((record) => record.toolCall.input)
}

function metricResultGroupsFromState(state: SentimentRuntimeState): { input: unknown; data: unknown[] }[] {
  return state.toolTrace
    .filter((record) => record.toolCall.name === "query_metrics")
    .map((record) => ({
      input: record.toolCall.input,
      data: asArray(record.result.data),
    }))
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

export function assembleAnswerContext(input: AssembleAnswerContextInput): AnswerContext {
  const results = input.state.toolTrace.map((record) => record.result)
  const metricResults = results
    .filter((result) => result.toolName === "query_metrics")
    .flatMap((result) => asArray(result.data))
  const conversationResults = results.filter((result) => result.toolName === "query_conversations")
  const evidenceSet = conversationResults.flatMap((result) => {
    const evidence = result.evidence ?? []
    return evidence.length > 0 ? evidence : asArray(result.data)
  })
  const knowledgeHits = results
    .filter((result) => result.toolName === "search_knowledge")
    .flatMap((result) => asArray(result.data))
  const matchResults = results.filter((result) => result.toolName === "analyze_knowledge_match")
  const guidanceResults = results
    .filter((result) => result.toolName === "generate_supervisor_guidance")
    .flatMap((result) => asArray(result.data))

  const limitations = results.flatMap((result) => result.limitations)
  const missingData = unique(results.flatMap((result) => {
    if (result.missingData && result.missingData.length > 0) return result.missingData
    return result.status !== "ready" ? [`${result.toolName}: ${result.summary}`] : []
  }))
  const resultRefs = unique(
    results
      .map((result) => result.resultRef)
      .filter((value): value is string => Boolean(value)),
  )
  const groundedFacts = results.flatMap((result) => result.groundedFacts ?? [])
  const dataRequests = results
    .map((result) => result.dataRequest)
    .filter((value): value is NonNullable<RuntimeToolResult["dataRequest"]> => Boolean(value))
  const firstUserMessage = results.find((result) => result.userMessage)?.userMessage
  const requestedData = unique(dataRequests.flatMap((request) => request.neededData))
  const firstDataRequest = dataRequests[0]

  const dataStatus = statusFor(results, [
    "query_metrics",
    "query_conversations",
    "search_knowledge",
    "analyze_knowledge_match",
    "generate_supervisor_guidance",
  ])

  return {
    userQuestion: input.state.userQuestion,
    resolvedQuery: latestResolvedQuery(input.state),
    resolvedQueries: allResolvedQueries(input.state),
    metricResultGroups: metricResultGroupsFromState(input.state),
    dataStatus,
    metricStatus: statusFor(results, ["query_metrics"]),
    evidenceStatus: statusFor(results, ["query_conversations"]),
    knowledgeStatus: statusFor(results, ["search_knowledge", "analyze_knowledge_match"]),
    guidanceStatus: statusFor(results, ["generate_supervisor_guidance"]),
    dataFreshness: firstFreshness(results),
    metricResults,
    naturalSummaries: results
      .map((result) => result.naturalSummary)
      .filter((value): value is string => Boolean(value && value.trim())),
    evidenceSet,
    evidenceRefs: extractEvidenceRefs(evidenceSet),
    knowledgeHits,
    knowledgeMatches: matchResults.flatMap((result) => extractMatches(result.data)),
    knowledgeEvidenceLinks: matchResults.flatMap((result) => extractLinks(result.data)),
    candidateConversationWindows: matchResults.flatMap((result) => extractCandidateWindows(result.data)),
    ruleChecks: matchResults.flatMap((result) => extractRuleChecks(result.data)),
    supervisorGuidance: guidanceResults,
    citations: [],
    resultRefs,
    groundedFacts,
    limitations,
    missingRequirements: input.state.fallbackReason ? [input.state.fallbackReason] : [],
    missingData,
    dataRequest: firstDataRequest
      ? {
          message: firstUserMessage
            ?? "Please provide the missing raw data, field dictionary, or interface coverage needed for this analysis.",
          email: firstDataRequest.sendTo,
          neededData: requestedData,
          sendTo: firstDataRequest.sendTo,
          note: firstDataRequest.note,
        }
      : undefined,
    fallbackReason: input.state.fallbackReason,
  }
}
