import { runSentimentRuntime } from "@/lib/sentiment-agent/runtime/graph"
import type { AiProvider } from "@/types/ai"
import type { RuntimeTool } from "@/lib/sentiment-agent/runtime/types"

function createProvider(responses: string[]): AiProvider & { calls: string[]; optionCalls: Array<Record<string, unknown>> } {
  const calls: string[] = []
  const optionCalls: Array<Record<string, unknown>> = []
  return {
    async chat(messages, options) {
      calls.push(JSON.stringify(messages))
      optionCalls.push({ ...(options ?? {}) })
      const next = responses.shift()
      if (!next) throw new Error("No model response configured")
      return next
    },
    async *chatStream() {
      throw new Error("chatStream is not used by sentiment runtime")
    },
    get calls() {
      return calls
    },
    get optionCalls() {
      return optionCalls
    },
  } as AiProvider & { calls: string[]; optionCalls: Array<Record<string, unknown>> }
}

function createMetricsTool(): RuntimeTool {
  return {
    name: "query_metrics",
    description: "Query metrics",
    async execute() {
      return {
        toolCallId: "call_metrics",
        toolName: "query_metrics",
        status: "ready",
        summary: "Bob negative rate is 23%.",
        data: { agent: "Bob", negativeRate: 0.23 },
        limitations: [],
        nextSuggestions: ["Query conversations for Bob"],
        resultRef: "metric:bob:today",
      }
    },
  }
}

describe("runSentimentRuntime", () => {
  it("executes model-selected tools and composes a final answer with answer context", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", agent: "Bob" },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。证据：metric:bob:today。",
      }),
    ])

    const result = await runSentimentRuntime({
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.status).toBe("completed")
    expect(result.finalAnswer).toContain("Bob 今天需要关注")
    expect(result.answerContext.metricResults).toEqual([{ agent: "Bob", negativeRate: 0.23 }])
    expect(result.answerContext.resultRefs).toEqual(["metric:bob:today"])
    expect(result.toolTrace).toHaveLength(1)
    expect(result.events.map((event) => event.eventType)).toEqual([
      "run_started",
      "model_thinking",
      "tool_call_started",
      "tool_call_completed",
      "loop_continued",
      "model_thinking",
      "answer_started",
      "answer_grounding_checked",
      "run_completed",
    ])
    expect(result.messages.some((message) => message.role === "tool" && message.content.includes("Bob negative rate"))).toBe(true)
  })

  it("normalizes data tool calls before executing tools", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: {
              time_expression: "today",
              metric_intent: "agent risk ranking",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：已按标准查询参数完成分析。",
      }),
    ])
    let capturedInput: Record<string, unknown> | null = null
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call_metrics",
          toolName: "query_metrics",
          status: "ready",
          summary: "Metrics query completed with normalized input.",
          data: { ok: true },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:normalized:today",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-normalized",
      threadId: "thread-normalized",
      account: "hisensesentimentanalysis",
      userQuestion: "今天哪些坐席需要关注？",
      provider,
      tools: [metricsTool],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 4,
    })

    expect(capturedInput).toMatchObject({
      window: {
        label: "today",
        start: "2026-05-27T00:00:00+08:00",
        end: "2026-05-27T08:30:00+08:00",
      },
      scope: {
        account: "hisensesentimentanalysis",
      },
      query_type: "ranking",
      metrics: [
        "agent_negative_rate",
        "agent_service_quality_avg",
        "agent_frt_breach_rate",
        "agent_unresolved_rate",
      ],
    })
    expect((capturedInput as unknown as Record<string, unknown>).time_expression).toBeUndefined()
    expect(result.answerContext.resolvedQuery).toEqual(capturedInput)
  })

  it("stores generic focus memory from ranking results", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_ranking",
            name: "query_metrics",
            input: {
              time_expression: "最近 15 天",
              query_type: "ranking",
              metrics: ["negative_rate"],
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bowen Monique 负面率最高。引用：metric:ranking",
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "call_ranking",
          toolName: "query_metrics",
          status: "ready",
          summary: "Ranking completed.",
          data: {
            agentRanking: [
              {
                agent: "Bowen Monique",
                team: "Unassigned",
                negativeRate: 0.22,
              },
              {
                agent: "Allen Revaldo",
                team: "Tier 1",
                negativeRate: 0.18,
              },
            ],
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:ranking",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-focus-memory",
      threadId: "thread-focus-memory",
      account: "hisensesentimentanalysis",
      userQuestion: "负面率最高的坐席是哪个？",
      provider,
      tools: [metricsTool],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 4,
    })

    expect(result.plannerThreadContext?.focusEntity).toMatchObject({
      type: "agent",
      name: "Bowen Monique",
      attributes: {
        team: "Unassigned",
        rank: 1,
      },
    })
    expect(result.plannerThreadContext?.mentionedEntities?.map((entity) => entity.name)).toEqual([
      "Bowen Monique",
      "Allen Revaldo",
    ])
    expect(result.plannerThreadContext?.lastResultSet).toMatchObject({
      type: "ranking",
      primaryEntityType: "agent",
    })
    expect(result.plannerThreadContext?.lastResultSet?.items[0]).toMatchObject({
      rank: 1,
      entity: {
        type: "agent",
        name: "Bowen Monique",
      },
    })
  })

  it("uses restored planner context for follow-up tool calls", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_followup",
            name: "query_metrics",
            input: {
              scope_expression: "Bob",
              metric_intent: "agent risk ranking",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 的追问已基于上一轮时间窗口分析。引用：metric:followup",
      }),
    ])
    let capturedInput: Record<string, unknown> | null = null
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call_followup",
          toolName: "query_metrics",
          status: "ready",
          summary: "Follow-up metrics query completed.",
          data: { agent: "Bob", negativeRate: 0.21 },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:followup",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-followup",
      threadId: "thread-followup",
      account: "hisensesentimentanalysis",
      userQuestion: "那 Bob 呢？",
      threadContext: "Previous conversation:\nUser: 今天哪些坐席需要关注？",
      plannerThreadContext: {
        lastWindow: {
          label: "today",
          start: "2026-05-27T00:00:00+08:00",
          end: "2026-05-27T08:30:00+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none",
        },
        lastScope: {
          account: "hisensesentimentanalysis",
          team: null,
          agent: null,
        },
        lastMetricIntent: "agent_negative_rate,agent_service_quality_avg",
        lastQueryType: "ranking",
      },
      provider,
      tools: [metricsTool],
      now: "2026-05-27T09:00:00+08:00",
      maxIterations: 4,
    })

    expect(capturedInput).toMatchObject({
      window: {
        label: "today",
        start: "2026-05-27T00:00:00+08:00",
        end: "2026-05-27T08:30:00+08:00",
      },
      scope: {
        account: "hisensesentimentanalysis",
        agent: "Bob",
      },
      query_type: "ranking",
    })
    expect(result.plannerThreadContext).toMatchObject({
      lastWindow: {
        label: "today",
        start: "2026-05-27T00:00:00+08:00",
      },
      lastScope: {
        account: "hisensesentimentanalysis",
        agent: "Bob",
      },
      lastQueryType: "ranking",
    })
  })

  it("does not force a non-default model temperature", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "final_answer",
        content: "结论：缺少数据，进入兜底。",
      }),
    ])

    await runSentimentRuntime({
      runId: "run-temperature",
      threadId: "thread-temperature",
      account: "hisensesentimentanalysis",
      userQuestion: "随便问一句",
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 1,
    })

    expect(provider.optionCalls[0]).not.toHaveProperty("temperature")
  })

  it("uses grounded model final answers after tools provide the answer context", async () => {
    const finalContent = [
      "结论：当前清洗数据资产中共识别到 33 个坐席。",
      "说明：这来自会话数据中的坐席字段，不等同于正式在职坐席花名册。",
      "引用：metric:agents:all_available",
    ].join("\n")
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_agents",
            name: "query_metrics",
            input: {
              metrics: ["known_agent_count"],
              query_type: "overview",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: finalContent,
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "call_agents",
          toolName: "query_metrics",
          status: "ready",
          summary: "Known agent count is ready.",
          data: {
            overview: {
              knownAgentCount: 33,
              activeAgentCount: 14,
              conversationCount: 108,
            },
          },
          limitations: ["knownAgentCount is derived from cleaned conversation data, not roster data."],
          nextSuggestions: [],
          resultRef: "metric:agents:all_available",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-agent-count",
      threadId: "thread-agent-count",
      account: "hisensesentimentanalysis",
      userQuestion: "我们有几个坐席",
      provider,
      tools: [metricsTool],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 4,
    })

    expect(result.finalAnswer).toBe(finalContent)
    expect(result.finalAnswer).toContain("33 个坐席")
    expect(result.finalAnswer).not.toContain("异常：")
    expect(result.answerContext.resultRefs).toEqual(["metric:agents:all_available"])
  })

  it("composes the final answer from AnswerContext instead of unsafe model text", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", agent: "Bob" },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Alice 99% 负面率，需要立即处罚。证据：fake-conversation。",
      }),
    ])

    const result = await runSentimentRuntime({
      runId: "run-safe-answer",
      threadId: "thread-safe-answer",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.finalAnswer).toContain("Bob")
    expect(result.finalAnswer).toContain("23%")
    expect(result.finalAnswer).toContain("metric:bob:today")
    expect(result.finalAnswer).toContain("当前只能做指标级判断")
    expect(result.finalAnswer).not.toContain("Alice 99%")
    expect(result.finalAnswer).not.toContain("fake-conversation")
    expect(result.finalAnswer).not.toContain("处罚")
  })

  it("returns a partial fallback when max iterations is reached", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{
          id: "call_1",
          name: "query_metrics",
          input: { time_expression: "today", agent: "Bob" },
        }],
      }),
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{
          id: "call_2",
          name: "query_metrics",
          input: { time_expression: "today", agent: "Bob" },
        }],
      }),
    ])

    const result = await runSentimentRuntime({
      runId: "run-2",
      threadId: "thread-2",
      account: "hisensesentimentanalysis",
      userQuestion: "今天整体怎么样？",
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 1,
    })

    expect(result.status).toBe("partial")
    expect(result.finalAnswer).toContain("当前分析已达到最大循环次数")
    expect(result.answerContext.fallbackReason).toContain("max iterations")
    expect(result.events.at(-1)).toMatchObject({
      eventType: "run_fallback",
      status: "completed",
    })
  })

  it("rejects model answers with numbers that cannot be traced to grounded facts", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", agent: "Bob" },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天负面率 88%。引用：metric:bob:today。",
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "call_metrics",
          toolName: "query_metrics",
          status: "ready",
          summary: "Bob negative rate is 23%.",
          naturalSummary: "- 今天 Bob 负面率 23%。",
          groundedFacts: [
            { kind: "entity", value: "Bob", label: "agent" },
            { kind: "percent", value: 0.23, label: "Bob.negative_rate" },
          ],
          data: { agent: "Bob", negativeRate: 0.23 },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:bob:today",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-grounding-percent",
      threadId: "thread-grounding-percent",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.finalAnswer).not.toContain("88%")
    const groundingEvent = result.events.find((event) => event.eventType === "answer_grounding_checked")
    expect(groundingEvent).toMatchObject({
      status: "failed",
      metadata: expect.objectContaining({
        groundingOutcome: "rejected",
        reason: "unverified_percent",
      }),
    })
  })

  it("accepts model answers when every percent and number is backed by grounded facts", async () => {
    const finalContent = "结论：Bob 今天负面率 23%。引用：metric:bob:today"
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", agent: "Bob" },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: finalContent,
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "call_metrics",
          toolName: "query_metrics",
          status: "ready",
          summary: "Bob negative rate is 23%.",
          naturalSummary: "- 今天 Bob 负面率 23%。",
          groundedFacts: [
            { kind: "entity", value: "Bob", label: "agent" },
            { kind: "percent", value: 0.23, label: "Bob.negative_rate" },
          ],
          data: { agent: "Bob", negativeRate: 0.23 },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:bob:today",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-grounding-pass",
      threadId: "thread-grounding-pass",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天怎么样？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.finalAnswer).toBe(finalContent)
    const groundingEvent = result.events.find((event) => event.eventType === "answer_grounding_checked")
    expect(groundingEvent?.status).toBe("completed")
  })

  it("asks the supervisor to clarify when the planner cannot resolve the request", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{
          id: "call_unresolvable",
          name: "query_metrics",
          input: { time_expression: "去年那个奇怪的时间", agent: "Bob" },
        }],
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        throw new Error("query_metrics should not be invoked when planner clarifies")
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-clarify",
      threadId: "thread-clarify",
      account: "hisensesentimentanalysis",
      userQuestion: "去年那个奇怪的时间 Bob 怎么样？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.status).toBe("clarifying")
    expect(result.finalAnswer.length).toBeGreaterThan(0)
    expect(result.events.some((event) => event.eventType === "clarification_requested")).toBe(true)
    expect(result.finalAnswer).not.toContain("Albert@cicada-speech.com")
    expect(result.finalAnswer).not.toContain("发送到")
  })

  it("returns failed status when the model emits unparsable JSON", async () => {
    const provider = createProvider([
      "{ this is not valid json }",
    ])

    const result = await runSentimentRuntime({
      runId: "run-failed-parse",
      threadId: "thread-failed-parse",
      account: "hisensesentimentanalysis",
      userQuestion: "今天整体怎么样？",
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.status).toBe("failed")
    expect(result.answerContext.fallbackReason).toMatch(/Invalid model action/)
  })

  it("emits a context_carried event when prior planner context is restored", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "final_answer",
        content: "结论：基于上一轮信息直接给出答复。",
      }),
    ])

    const result = await runSentimentRuntime({
      runId: "run-context-carried",
      threadId: "thread-context-carried",
      account: "hisensesentimentanalysis",
      userQuestion: "那他这周怎么样？",
      plannerThreadContext: {
        lastWindow: {
          label: "today",
          start: "2026-05-27T00:00:00+08:00",
          end: "2026-05-27T08:30:00+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none",
        },
        focusEntity: {
          type: "agent",
          name: "Bob",
          displayName: "Bob",
          source: "tool_result",
          confidence: 0.9,
        },
        lastQueryType: "ranking",
      },
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-27T09:00:00+08:00",
      maxIterations: 2,
    })

    const carried = result.events.find((event) => event.eventType === "context_carried")
    expect(carried).toBeDefined()
    expect(carried?.metadata).toMatchObject({
      focusEntityName: "Bob",
      focusEntityType: "agent",
      lastWindowLabel: "today",
      lastQueryType: "ranking",
    })
  })

  it("propagates focus entity across three follow-up turns", async () => {
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "call_metrics",
          toolName: "query_metrics",
          status: "ready",
          summary: "Bob ranking ready.",
          data: {
            agentRanking: [
              { agent: "Bob", team: "Tier 1", negativeRate: 0.22 },
              { agent: "Alice", team: "Tier 1", negativeRate: 0.18 },
            ],
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:ranking",
        }
      },
    }

    const turnOneProvider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{
          id: "call_metrics",
          name: "query_metrics",
          input: { time_expression: "today", query_type: "ranking", metrics: ["negative_rate"] },
        }],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 负面率最高。引用：metric:ranking",
      }),
    ])
    const turnOne = await runSentimentRuntime({
      runId: "run-turn-1",
      threadId: "thread-multi",
      account: "hisensesentimentanalysis",
      userQuestion: "今天负面率最高的坐席是谁？",
      provider: turnOneProvider,
      tools: [metricsTool],
      now: "2026-05-27T09:00:00+08:00",
      maxIterations: 4,
    })
    expect(turnOne.plannerThreadContext?.focusEntity?.name).toBe("Bob")

    let turnTwoCapturedInput: Record<string, unknown> | null = null
    const turnTwoTool: RuntimeTool = {
      ...metricsTool,
      async execute(input) {
        turnTwoCapturedInput = input
        return metricsTool.execute(input, {
          runId: "run-turn-2",
          threadId: "thread-multi",
          account: "hisensesentimentanalysis",
          toolCall: { id: "call_metrics", name: "query_metrics", input },
        })
      },
    }
    const turnTwoProvider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{
          id: "call_metrics",
          name: "query_metrics",
          input: { scope_expression: "他", metric_intent: "agent risk ranking" },
        }],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 的进一步分析已完成。引用：metric:ranking",
      }),
    ])
    const turnTwo = await runSentimentRuntime({
      runId: "run-turn-2",
      threadId: "thread-multi",
      account: "hisensesentimentanalysis",
      userQuestion: "那他怎么样？",
      plannerThreadContext: turnOne.plannerThreadContext,
      provider: turnTwoProvider,
      tools: [turnTwoTool],
      now: "2026-05-27T09:05:00+08:00",
      maxIterations: 4,
    })
    expect(turnTwo.events.some((event) => event.eventType === "context_carried")).toBe(true)
    expect(turnTwoCapturedInput).toMatchObject({
      scope: { agent: "Bob" },
    })

    let turnThreeCapturedInput: Record<string, unknown> | null = null
    const turnThreeTool: RuntimeTool = {
      ...metricsTool,
      async execute(input) {
        turnThreeCapturedInput = input
        return metricsTool.execute(input, {
          runId: "run-turn-3",
          threadId: "thread-multi",
          account: "hisensesentimentanalysis",
          toolCall: { id: "call_metrics", name: "query_metrics", input },
        })
      },
    }
    const turnThreeProvider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{
          id: "call_metrics",
          name: "query_metrics",
          input: { time_expression: "today", metric_intent: "agent risk ranking" },
        }],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 的本周复盘完成。引用：metric:ranking",
      }),
    ])
    const turnThree = await runSentimentRuntime({
      runId: "run-turn-3",
      threadId: "thread-multi",
      account: "hisensesentimentanalysis",
      userQuestion: "本周整体复盘",
      plannerThreadContext: turnTwo.plannerThreadContext,
      provider: turnThreeProvider,
      tools: [turnThreeTool],
      now: "2026-05-27T09:10:00+08:00",
      maxIterations: 4,
    })
    expect(turnThree.events.some((event) => event.eventType === "context_carried")).toBe(true)
    expect(turnThreeCapturedInput).toMatchObject({
      scope: { agent: "Bob" },
    })
  })
})
