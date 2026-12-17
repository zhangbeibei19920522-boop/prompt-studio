import { assembleAnswerContext } from "@/lib/sentiment-agent/runtime/answer-context"
import { executeRuntimeToolCalls } from "@/lib/sentiment-agent/runtime/tools"
import type { RuntimeTool, RuntimeToolResult, SentimentRuntimeState } from "@/lib/sentiment-agent/runtime/types"

function createState(overrides: Partial<SentimentRuntimeState> = {}): SentimentRuntimeState {
  return {
    runId: "run-1",
    threadId: "thread-1",
    account: "hisensesentimentanalysis",
    userQuestion: "今天哪些坐席需要关注？",
    messages: [],
    iterationCount: 0,
    maxIterations: 4,
    toolCallCount: 0,
    maxToolCalls: 8,
    lastToolCalls: [],
    toolTrace: [],
    toolStatuses: {},
    events: [],
    resultRefs: [],
    ...overrides,
  }
}

function toolResult(overrides: Partial<RuntimeToolResult>): RuntimeToolResult {
  return {
    toolCallId: "call-1",
    toolName: "query_metrics",
    status: "ready",
    summary: "ok",
    data: null,
    limitations: [],
    nextSuggestions: [],
    ...overrides,
  }
}

describe("executeRuntimeToolCalls", () => {
  it("returns a structured unavailable result for unknown tools", async () => {
    const state = createState()

    const { results, events } = await executeRuntimeToolCalls({
      state,
      tools: [],
      toolCalls: [{ id: "call-unknown", name: "missing_tool", input: {} }],
      now: "2026-05-26T10:00:00.000Z",
    })

    expect(results[0]).toMatchObject({
      toolCallId: "call-unknown",
      toolName: "missing_tool",
      status: "unavailable",
    })
    expect(results[0]?.limitations[0]).toContain("Tool is not available")
    expect(events.map((event) => event.eventType)).toEqual([
      "tool_call_started",
      "tool_call_failed",
    ])
  })

  it("converts tool exceptions into structured results and failed events", async () => {
    const failingTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        throw new Error("database offline")
      },
    }

    const { results, events } = await executeRuntimeToolCalls({
      state: createState(),
      tools: [failingTool],
      toolCalls: [{ id: "call-metrics", name: "query_metrics", input: {} }],
      now: "2026-05-26T10:00:00.000Z",
    })

    expect(results[0]).toMatchObject({
      toolCallId: "call-metrics",
      toolName: "query_metrics",
      status: "unavailable",
      summary: "query_metrics failed: database offline",
    })
    expect(events.at(-1)).toMatchObject({
      eventType: "tool_call_failed",
      toolName: "query_metrics",
      status: "failed",
    })
  })

  it("adds latest knowledge hits and evidence set to knowledge matching calls", async () => {
    let capturedInput: Record<string, unknown> | undefined
    const matchingTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match knowledge to evidence",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call-match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "matched",
          data: { matches: [], links: [] },
          limitations: [],
          nextSuggestions: [],
        }
      },
    }
    const evidence = [{ id: "ev1", text: "Customer waited too long", riskTags: ["frt_breach"] }]
    const knowledge = [{ knowledgeId: "kn1", title: "FRT acknowledgement" }]

    await executeRuntimeToolCalls({
      state: createState({
        toolTrace: [
          {
            sequence: 1,
            durationMs: 1,
            toolCall: { id: "call-evidence", name: "query_conversations", input: {} },
            result: toolResult({
              toolCallId: "call-evidence",
              toolName: "query_conversations",
              evidence,
            }),
          },
          {
            sequence: 2,
            durationMs: 1,
            toolCall: { id: "call-knowledge", name: "search_knowledge", input: {} },
            result: toolResult({
              toolCallId: "call-knowledge",
              toolName: "search_knowledge",
              data: knowledge,
            }),
          },
        ],
      }),
      tools: [matchingTool],
      toolCalls: [{ id: "call-match", name: "analyze_knowledge_match", input: {} }],
      now: "2026-05-26T10:00:00.000Z",
    })

    expect(capturedInput).toMatchObject({
      evidence_set: evidence,
      knowledge_hits: knowledge,
    })
  })

  it("injects same-batch prior results into a chained knowledge match call", async () => {
    let capturedInput: Record<string, unknown> | undefined
    const evidence = [{ id: "ev1", text: "Customer waited too long", riskTags: ["frt_breach"] }]
    const knowledge = [{ knowledgeId: "kn1", title: "FRT acknowledgement" }]
    const conversationsTool: RuntimeTool = {
      name: "query_conversations",
      description: "Fetch conversations",
      async execute() {
        return {
          toolCallId: "call-evidence",
          toolName: "query_conversations",
          status: "ready",
          summary: "ok",
          data: evidence,
          evidence,
          limitations: [],
          nextSuggestions: [],
        }
      },
    }
    const knowledgeTool: RuntimeTool = {
      name: "search_knowledge",
      description: "Search knowledge",
      async execute() {
        return {
          toolCallId: "call-knowledge",
          toolName: "search_knowledge",
          status: "ready",
          summary: "ok",
          data: knowledge,
          limitations: [],
          nextSuggestions: [],
        }
      },
    }
    const matchingTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match knowledge to evidence",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call-match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "matched",
          data: { matches: [], links: [] },
          limitations: [],
          nextSuggestions: [],
        }
      },
    }

    // 关键：toolTrace 初始为空，三个工具在同一批 toolCalls[] 里串联调用。
    // 修复前 analyze_knowledge_match 拿不到同批前序结果而降级。
    await executeRuntimeToolCalls({
      state: createState({ toolTrace: [] }),
      tools: [conversationsTool, knowledgeTool, matchingTool],
      toolCalls: [
        { id: "call-evidence", name: "query_conversations", input: {} },
        { id: "call-knowledge", name: "search_knowledge", input: {} },
        { id: "call-match", name: "analyze_knowledge_match", input: {} },
      ],
      now: "2026-05-26T10:00:00.000Z",
    })

    expect(capturedInput).toMatchObject({
      evidence_set: evidence,
      knowledge_hits: knowledge,
    })
  })

  it("adds latest conversation windows to knowledge matching calls", async () => {
    let capturedInput: Record<string, unknown> | undefined
    const evidence = [{ id: "ev1", conversationId: "conv-1", text: "Can you check my account status?" }]
    const conversationWindows = [{
      conversationId: "conv-1",
      agent: "Alice",
      turns: [
        { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
        { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
      ],
    }]
    const knowledge = [{ knowledgeId: "kn1", title: "Identity verification" }]
    const matchingTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match knowledge to evidence",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call-match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "matched",
          data: { matches: [], links: [] },
          limitations: [],
          nextSuggestions: [],
        }
      },
    }

    await executeRuntimeToolCalls({
      state: createState({
        toolTrace: [
          {
            sequence: 1,
            durationMs: 1,
            toolCall: { id: "call-evidence", name: "query_conversations", input: {} },
            result: toolResult({
              toolCallId: "call-evidence",
              toolName: "query_conversations",
              evidence,
              conversationWindows,
            }),
          },
          {
            sequence: 2,
            durationMs: 1,
            toolCall: { id: "call-knowledge", name: "search_knowledge", input: {} },
            result: toolResult({
              toolCallId: "call-knowledge",
              toolName: "search_knowledge",
              data: knowledge,
            }),
          },
        ],
      }),
      tools: [matchingTool],
      toolCalls: [{ id: "call-match", name: "analyze_knowledge_match", input: {} }],
      now: "2026-05-26T10:00:00.000Z",
    })

    expect(capturedInput).toMatchObject({
      evidence_set: evidence,
      conversation_windows: conversationWindows,
      knowledge_hits: knowledge,
    })
  })

  it("adds latest knowledge matches, rule checks, windows, links, and evidence to supervisor guidance calls", async () => {
    let capturedInput: Record<string, unknown> | undefined
    const guidanceTool: RuntimeTool = {
      name: "generate_supervisor_guidance",
      description: "Generate supervisor guidance",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call-guidance",
          toolName: "generate_supervisor_guidance",
          status: "ready",
          summary: "guided",
          data: [],
          limitations: [],
          nextSuggestions: [],
        }
      },
    }
    const evidence = [{ id: "ev1", text: "Customer waited too long", riskTags: ["frt_breach"] }]
    const matches = [{ knowledgeId: "kn1", title: "FRT acknowledgement", evidenceRefs: ["ev1"] }]
    const links = [{ linkId: "link1", knowledgeId: "kn1", evidenceId: "ev1" }]
    const ruleChecks = [{ ruleId: "rule:kn1", conversationId: "conv-1", status: "violation", evidenceRefs: ["ev1"] }]
    const candidateWindows = [{ windowId: "window:kn1:conv-1:1", conversationId: "conv-1", matchedRuleId: "rule:kn1" }]

    await executeRuntimeToolCalls({
      state: createState({
        toolTrace: [
          {
            sequence: 1,
            durationMs: 1,
            toolCall: { id: "call-evidence", name: "query_conversations", input: {} },
            result: toolResult({
              toolCallId: "call-evidence",
              toolName: "query_conversations",
              evidence,
            }),
          },
          {
            sequence: 2,
            durationMs: 1,
            toolCall: { id: "call-match", name: "analyze_knowledge_match", input: {} },
            result: toolResult({
              toolCallId: "call-match",
              toolName: "analyze_knowledge_match",
              data: { matches, links, ruleChecks, candidateWindows },
            }),
          },
        ],
      }),
      tools: [guidanceTool],
      toolCalls: [{ id: "call-guidance", name: "generate_supervisor_guidance", input: {} }],
      now: "2026-05-26T10:00:00.000Z",
    })

    expect(capturedInput).toMatchObject({
      evidence_set: evidence,
      knowledge_matches: matches,
      knowledge_evidence_links: links,
      rule_checks: ruleChecks,
      candidate_windows: candidateWindows,
    })
  })
})

describe("assembleAnswerContext", () => {
  it("maps tool results into answer context fields", () => {
    const context = assembleAnswerContext({
      state: createState({
        toolTrace: [
          {
            sequence: 1,
            durationMs: 10,
            toolCall: { id: "metrics", name: "query_metrics", input: { time_expression: "today" } },
            result: toolResult({
              toolCallId: "metrics",
              resultRef: "metric:today",
              data: { negativeRate: 0.23 },
              dataFreshness: { updatedAt: "2026-05-26T09:00:00.000Z" },
            }),
          },
          {
            sequence: 2,
            durationMs: 5,
            toolCall: { id: "evidence", name: "query_conversations", input: {} },
            result: toolResult({
              toolCallId: "evidence",
              toolName: "query_conversations",
              resultRef: "evidence:risk",
              data: [{ conversationId: "c1" }],
              evidence: [{ id: "ev1", text: "I waited too long" }],
            }),
          },
          {
            sequence: 3,
            durationMs: 5,
            toolCall: { id: "knowledge", name: "search_knowledge", input: {} },
            result: toolResult({
              toolCallId: "knowledge",
              toolName: "search_knowledge",
              resultRef: "knowledge:frt",
              data: [{ title: "FRT coaching" }],
            }),
          },
          {
            sequence: 4,
            durationMs: 5,
            toolCall: { id: "match", name: "analyze_knowledge_match", input: {} },
            result: toolResult({
              toolCallId: "match",
              toolName: "analyze_knowledge_match",
              data: {
                matches: [{ ruleId: "r1" }],
                links: [{ evidenceId: "ev1", ruleId: "r1" }],
                candidateWindows: [{ windowId: "w1", conversationId: "c1", matchedRuleId: "r1" }],
                ruleChecks: [{ ruleId: "r1", conversationId: "c1", status: "insufficient_evidence" }],
              },
            }),
          },
          {
            sequence: 5,
            durationMs: 5,
            toolCall: { id: "guidance", name: "generate_supervisor_guidance", input: {} },
            result: toolResult({
              toolCallId: "guidance",
              toolName: "generate_supervisor_guidance",
              data: [{ action: "Coach on acknowledgement and FRT" }],
            }),
          },
        ],
      }),
    })

    expect(context.metricResults).toEqual([{ negativeRate: 0.23 }])
    expect(context.evidenceSet).toEqual([{ id: "ev1", text: "I waited too long" }])
    expect(context.evidenceRefs).toEqual(["ev1"])
    expect(context.knowledgeHits).toEqual([{ title: "FRT coaching" }])
    expect(context.knowledgeMatches).toEqual([{ ruleId: "r1" }])
    expect(context.knowledgeEvidenceLinks).toEqual([{ evidenceId: "ev1", ruleId: "r1" }])
    expect(context.candidateConversationWindows).toEqual([{ windowId: "w1", conversationId: "c1", matchedRuleId: "r1" }])
    expect(context.ruleChecks).toEqual([{ ruleId: "r1", conversationId: "c1", status: "insufficient_evidence" }])
    expect(context.supervisorGuidance).toEqual([{ action: "Coach on acknowledgement and FRT" }])
    expect(context.resultRefs).toEqual(["metric:today", "evidence:risk", "knowledge:frt"])
    expect(context.metricStatus).toBe("ready")
    expect(context.evidenceStatus).toBe("ready")
    expect(context.knowledgeStatus).toBe("ready")
    expect(context.guidanceStatus).toBe("ready")
  })

  it("preserves tool-layer data request metadata for fallback answers", () => {
    const context = assembleAnswerContext({
      state: createState({
        toolTrace: [
          {
            sequence: 1,
            durationMs: 10,
            toolCall: { id: "metrics", name: "query_metrics", input: { time_expression: "today" } },
            result: toolResult({
              toolCallId: "metrics",
              status: "unavailable",
              summary: "No local metric window is available.",
              data: null,
              missingData: ["conversation_metrics", "frt_report"],
              dataRequest: {
                neededData: [
                  "会话列表数据，包含 conversation_id、时间、坐席、团队、客户线、情绪分、质量分",
                  "FRT 报表数据，包含 SLA 达标率、平均 FRT、超时会话数",
                ],
                sendTo: "Albert@cicada-speech.com",
                note: "请尽量提供样例文件、字段字典、接口文档或可访问的数据源。",
              },
              userMessage: "当前查询范围内缺少完成该分析所需的数据，请发送到 Albert@cicada-speech.com。",
              fallbackAvailable: false,
            }),
          },
        ],
      }),
    })

    expect(context.metricStatus).toBe("unavailable")
    expect(context.missingData).toEqual(["conversation_metrics", "frt_report"])
    expect(context.dataRequest).toMatchObject({
      email: "Albert@cicada-speech.com",
      sendTo: "Albert@cicada-speech.com",
      neededData: [
        "会话列表数据，包含 conversation_id、时间、坐席、团队、客户线、情绪分、质量分",
        "FRT 报表数据，包含 SLA 达标率、平均 FRT、超时会话数",
      ],
      message: "当前查询范围内缺少完成该分析所需的数据，请发送到 Albert@cicada-speech.com。",
    })
  })
})
