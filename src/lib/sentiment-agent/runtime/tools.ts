import type {
  RuntimeEvent,
  RuntimeTool,
  RuntimeToolCall,
  RuntimeToolResult,
  SentimentRuntimeState,
  ToolTraceRecord,
} from "./types"

export interface ExecuteRuntimeToolCallsInput {
  state: SentimentRuntimeState
  tools: RuntimeTool[]
  toolCalls: RuntimeToolCall[]
  preparedResults?: Map<string, RuntimeToolResult>
  now?: string
}

export interface ExecuteRuntimeToolCallsResult {
  results: RuntimeToolResult[]
  events: RuntimeEvent[]
  trace: ToolTraceRecord[]
}

function createEvent(
  state: SentimentRuntimeState,
  sequence: number,
  event: Omit<RuntimeEvent, "runId" | "threadId" | "sequence" | "createdAt">,
  now?: string
): RuntimeEvent {
  return {
    runId: state.runId,
    threadId: state.threadId,
    sequence,
    createdAt: now ?? new Date().toISOString(),
    ...event,
  }
}

function unavailableResult(toolCall: RuntimeToolCall, summary: string, limitation: string): RuntimeToolResult {
  return {
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    status: "unavailable",
    summary,
    data: null,
    limitations: [limitation],
    nextSuggestions: ["Try another available tool", "Generate a partial answer with the current data gap"],
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function latestResult(
  state: SentimentRuntimeState,
  toolName: string
): RuntimeToolResult | undefined {
  return [...state.toolTrace]
    .reverse()
    .find((record) => record.result.toolName === toolName)
    ?.result
}

function latestEvidenceSet(state: SentimentRuntimeState): unknown[] {
  const result = latestResult(state, "query_conversations")
  if (!result) return []
  return result.evidence?.length ? result.evidence : asArray(result.data)
}

function latestConversationWindows(state: SentimentRuntimeState): unknown[] {
  return latestResult(state, "query_conversations")?.conversationWindows ?? []
}

function latestKnowledgeHits(state: SentimentRuntimeState): unknown[] {
  return asArray(latestResult(state, "search_knowledge")?.data)
}

function latestKnowledgeMatchData(state: SentimentRuntimeState): {
  matches: unknown[]
  links: unknown[]
  ruleChecks: unknown[]
  candidateWindows: unknown[]
} {
  const data = asRecord(latestResult(state, "analyze_knowledge_match")?.data)
  return {
    matches: asArray(data.matches),
    links: asArray(data.links),
    ruleChecks: asArray(data.ruleChecks),
    candidateWindows: asArray(data.candidateWindows),
  }
}

function hasAnyKey(input: Record<string, unknown>, keys: string[]): boolean {
  return keys.some((key) => input[key] !== undefined)
}

function enrichToolInputFromTrace(
  state: SentimentRuntimeState,
  toolCall: RuntimeToolCall
): RuntimeToolCall {
  if (toolCall.name !== "analyze_knowledge_match" && toolCall.name !== "generate_supervisor_guidance") {
    return toolCall
  }

  const input = { ...toolCall.input }

  if (toolCall.name === "analyze_knowledge_match") {
    const evidenceSet = latestEvidenceSet(state)
    const conversationWindows = latestConversationWindows(state)
    const knowledgeHits = latestKnowledgeHits(state)
    if (!hasAnyKey(input, ["evidence_set", "evidenceSet", "evidence"]) && evidenceSet.length > 0) {
      input.evidence_set = evidenceSet
    }
    if (!hasAnyKey(input, ["conversation_windows", "conversationWindows", "conversations"]) && conversationWindows.length > 0) {
      input.conversation_windows = conversationWindows
    }
    if (!hasAnyKey(input, ["knowledge_hits", "knowledgeHits", "knowledge"]) && knowledgeHits.length > 0) {
      input.knowledge_hits = knowledgeHits
    }
  }

  if (toolCall.name === "generate_supervisor_guidance") {
    const evidenceSet = latestEvidenceSet(state)
    const { matches, links, ruleChecks, candidateWindows } = latestKnowledgeMatchData(state)
    if (!hasAnyKey(input, ["evidence_set", "evidenceSet", "evidence"]) && evidenceSet.length > 0) {
      input.evidence_set = evidenceSet
    }
    if (!hasAnyKey(input, ["knowledge_matches", "knowledgeMatches"]) && matches.length > 0) {
      input.knowledge_matches = matches
    }
    if (!hasAnyKey(input, ["knowledge_evidence_links", "knowledgeEvidenceLinks"]) && links.length > 0) {
      input.knowledge_evidence_links = links
    }
    if (!hasAnyKey(input, ["rule_checks", "ruleChecks"]) && ruleChecks.length > 0) {
      input.rule_checks = ruleChecks
    }
    if (!hasAnyKey(input, ["candidate_windows", "candidateWindows"]) && candidateWindows.length > 0) {
      input.candidate_windows = candidateWindows
    }
  }

  return { ...toolCall, input }
}

export async function executeRuntimeToolCalls(
  input: ExecuteRuntimeToolCallsInput
): Promise<ExecuteRuntimeToolCallsResult> {
  const toolMap = new Map(input.tools.map((tool) => [tool.name, tool]))
  const results: RuntimeToolResult[] = []
  const events: RuntimeEvent[] = []
  const trace: ToolTraceRecord[] = []

  let eventSequence = input.state.events.length
  let traceSequence = input.state.toolTrace.length

  for (const originalToolCall of input.toolCalls) {
    // 同批内可能出现 search_knowledge → query_conversations → analyze_knowledge_match
    // 串联调用。enrichToolInputFromTrace 必须能看到本批中已执行的前序结果，
    // 否则 analyze/guidance 拿不到 knowledge_hits / evidence 而降级。
    const enrichState: SentimentRuntimeState = {
      ...input.state,
      toolTrace: [...input.state.toolTrace, ...trace],
    }
    const toolCall = enrichToolInputFromTrace(enrichState, originalToolCall)
    eventSequence += 1
    events.push(createEvent(input.state, eventSequence, {
      eventType: "tool_call_started",
      label: `Running ${toolCall.name}`,
      status: "running",
      toolName: toolCall.name,
      metadata: { toolCallId: toolCall.id },
    }, input.now))

    const startedAt = Date.now()
    const preparedResult = input.preparedResults?.get(toolCall.id)
    const tool = toolMap.get(toolCall.name)
    let result: RuntimeToolResult

    if (preparedResult) {
      result = preparedResult
      eventSequence += 1
      events.push(createEvent(input.state, eventSequence, {
        eventType: "tool_call_completed",
        label: `${toolCall.name} completed`,
        status: "completed",
        toolName: toolCall.name,
        metadata: {
          toolCallId: toolCall.id,
          resultRef: result.resultRef,
          resultStatus: result.status,
        },
      }, input.now))
    } else if (!tool) {
      result = unavailableResult(
        toolCall,
        `${toolCall.name} is not available.`,
        `Tool is not available: ${toolCall.name}`
      )
      eventSequence += 1
      events.push(createEvent(input.state, eventSequence, {
        eventType: "tool_call_failed",
        label: `${toolCall.name} is not available`,
        status: "failed",
        toolName: toolCall.name,
        metadata: { toolCallId: toolCall.id },
      }, input.now))
    } else {
      try {
        result = await tool.execute(toolCall.input, {
          runId: input.state.runId,
          threadId: input.state.threadId,
          account: input.state.account,
          toolCall,
          abortSignal: input.state.abortSignal,
        })
        eventSequence += 1
        events.push(createEvent(input.state, eventSequence, {
          eventType: "tool_call_completed",
          label: `${toolCall.name} completed`,
          status: "completed",
          toolName: toolCall.name,
          metadata: {
            toolCallId: toolCall.id,
            resultRef: result.resultRef,
            resultStatus: result.status,
          },
        }, input.now))
      } catch (error) {
        const message = error instanceof Error ? error.message : "unknown error"
        result = unavailableResult(
          toolCall,
          `${toolCall.name} failed: ${message}`,
          message
        )
        eventSequence += 1
        events.push(createEvent(input.state, eventSequence, {
          eventType: "tool_call_failed",
          label: `${toolCall.name} failed`,
          status: "failed",
          toolName: toolCall.name,
          metadata: { toolCallId: toolCall.id, error: message },
        }, input.now))
      }
    }

    traceSequence += 1
    results.push(result)
    trace.push({
      sequence: traceSequence,
      toolCall,
      result,
      durationMs: Date.now() - startedAt,
    })
  }

  return { results, events, trace }
}
