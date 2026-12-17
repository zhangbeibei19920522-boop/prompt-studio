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
  it("answers date context deterministically without inheriting scope or calling the model", async () => {
    const provider = createProvider([])

    const result = await runSentimentRuntime({
      runId: "run-date-context",
      threadId: "thread-date-context",
      account: "hisensesentimentanalysis",
      userQuestion: "今天是哪天",
      provider,
      tools: [createMetricsTool()],
      wallNow: "2026-06-08T17:00:00+08:00",
      dataNow: "2026-05-26T15:58:41+08:00",
      now: "2026-05-26T15:58:41+08:00",
      maxIterations: 4,
    })

    expect(provider.calls).toHaveLength(0)
    expect(result.status).toBe("completed")
    expect(result.finalAnswer).toContain("真实今天是 2026年6月8日")
    expect(result.finalAnswer).toContain("Demo 的本地样例数据最新到 2026-05-26 15:58:41")
    expect(result.finalAnswer).toContain("指标查询里“今天”会按 2026年5月26日")
    expect(result.toolTrace).toHaveLength(0)
    expect(result.turnContract?.intent).toBe("date_context")
  })

  it("executes model-selected tools and composes a final answer with answer context", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", agent: "Bob", query_type: "ranking", metrics: ["agent_negative_rate"] },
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
      "answer_quality_checked",
      "run_completed",
    ])
    expect(result.messages.some((message) => message.role === "tool" && message.content.includes("Bob negative rate"))).toBe(true)
  })

  it("emits runtime events through onEvent while the graph is running", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", query_type: "ranking", metrics: ["agent_negative_rate"] },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。证据：metric:bob:today。",
      }),
    ])
    const streamedEvents: string[] = []

    const result = await runSentimentRuntime({
      runId: "run-stream-events",
      threadId: "thread-stream-events",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      tools: [createMetricsTool()],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
      onEvent(event) {
        streamedEvents.push(event.eventType)
      },
    })

    expect(streamedEvents).toEqual(result.events.map((event) => event.eventType))
    expect(streamedEvents).toContain("tool_call_started")
    expect(streamedEvents).toContain("tool_call_completed")
    expect(streamedEvents).toContain("answer_started")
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
              query_type: "ranking",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：已按标准查询参数完成分析。来源：metric:normalized:today",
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

  it("corrects contradictory sort direction before executing a ranking tool call", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_fastest",
            name: "query_metrics",
            input: {
              time_expression: "today",
              query_type: "ranking",
              metrics: ["frt_avg_response_time_seconds"],
              sort: { metric: "frt_avg_response_time_seconds", direction: "desc" },
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：已按首响最快查询。来源：metric:fastest",
      }),
    ])
    let capturedInput: Record<string, unknown> | null = null
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute(input) {
        capturedInput = input
        return {
          toolCallId: "call_fastest",
          toolName: "query_metrics",
          status: "ready",
          summary: "Fastest FRT query completed.",
          data: { ok: true },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:fastest",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-sort-correction",
      threadId: "thread-sort-correction",
      account: "hisensesentimentanalysis",
      userQuestion: "哪个坐席首响最快？",
      provider,
      tools: [metricsTool],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 4,
    })

    expect(capturedInput).toMatchObject({
      sort: { metric: "frt_avg_response_time_seconds", direction: "asc" },
    })
    expect(result.answerContext.resolvedQuery).toMatchObject({
      sort: { metric: "frt_avg_response_time_seconds", direction: "asc" },
    })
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
              query_type: "ranking",
              metrics: ["agent_negative_rate", "agent_service_quality_avg"],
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

  it("creates an internal analysis plan before the first model decision when a planner provider is available", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。",
      }),
    ])
    const analysisPlanProvider = createProvider([
      JSON.stringify({
        steps: [
          "先判断主管问题要回答的是表现短板和培训方向。",
          "先查指标找出异常对象，再拉取代表性会话证据。",
          "最后结合培训知识做语义判断，再组织主管建议。",
        ],
        tool_strategy: ["query_metrics", "query_conversations", "search_knowledge", "analyze_knowledge_match"],
        success_criteria: ["回答必须包含异常对象、证据和培训建议。"],
      }),
    ])

    const result = await runSentimentRuntime({
      runId: "run-analysis-plan",
      threadId: "thread-analysis-plan",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      analysisPlanProvider,
      tools: [createMetricsTool()],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 2,
    })

    expect(analysisPlanProvider.calls).toHaveLength(1)
    expect(provider.calls[0]).toContain("Internal analysis plan")
    expect(provider.calls[0]).toContain("先查指标找出异常对象")
    expect(provider.calls[0]).toContain("query_conversations")
    expect(result.events.map((event) => event.eventType).slice(0, 3)).toEqual([
      "run_started",
      "analysis_plan_created",
      "model_thinking",
    ])
    expect(result.messages.some((message) =>
      message.role === "system" &&
      message.content.includes("Internal analysis plan") &&
      message.content.includes("success criteria")
    )).toBe(true)
  })

  it("continues the main runtime when internal analysis planning fails", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。",
      }),
    ])
    const failingAnalysisPlanProvider: AiProvider = {
      async chat() {
        throw new Error("planner unavailable")
      },
      async *chatStream() {
        throw new Error("chatStream is not used by sentiment runtime")
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-analysis-plan-failure",
      threadId: "thread-analysis-plan-failure",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      analysisPlanProvider: failingAnalysisPlanProvider,
      tools: [createMetricsTool()],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 2,
    })

    expect(result.status).toBe("completed")
    expect(result.finalAnswer).toContain("Bob")
    expect(provider.calls).toHaveLength(1)
    expect(result.events.map((event) => event.eventType)).not.toContain("analysis_plan_created")
  })

  it("passes planned success criteria to the answer critic", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。",
      }),
    ])
    const analysisPlanProvider = createProvider([
      JSON.stringify({
        steps: ["判断是否需要关注，再确认证据和动作。"],
        tool_strategy: ["query_metrics", "query_conversations"],
        success_criteria: ["最终回答必须包含是否需要关注、证据依据和主管下一步动作。"],
      }),
    ])
    const criticProvider = createProvider([
      JSON.stringify({
        verdict: "sufficient",
        reason: "The draft satisfies the plan.",
      }),
    ])

    await runSentimentRuntime({
      runId: "run-critic-plan-criteria",
      threadId: "thread-critic-plan-criteria",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天需要关注吗？",
      provider,
      analysisPlanProvider,
      answerCriticProvider: criticProvider,
      tools: [createMetricsTool()],
      now: "2026-05-27T08:30:00+08:00",
      maxIterations: 2,
    })

    expect(criticProvider.calls).toHaveLength(1)
    expect(criticProvider.calls[0]).toContain("Planned success criteria")
    expect(criticProvider.calls[0]).toContain("最终回答必须包含是否需要关注、证据依据和主管下一步动作")
    expect(criticProvider.calls[0]).toContain("query_metrics")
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

  it("rejects an answer missing a result_ref, then accepts the corrected retry", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: { time_expression: "today", agent: "Bob", query_type: "ranking", metrics: ["agent_negative_rate"] },
          },
        ],
      }),
      // 缺 result_ref → 被打回
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。",
      }),
      // 收到反馈后补上来源 → 通过
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。来源：metric:bob:today",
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
      maxIterations: 6,
    })

    // 最终用的是 LLM 改对后的回答，不是模板
    expect(result.finalAnswer).toContain("Bob")
    expect(result.finalAnswer).toContain("metric:bob:today")
    // 出现过一次 grounding 拒绝事件
    const rejected = result.events.filter(
      (event) => event.eventType === "answer_grounding_checked" && event.status === "failed"
    )
    expect(rejected.length).toBeGreaterThanOrEqual(1)
    // 最终通过
    const passed = result.events.find(
      (event) => event.eventType === "answer_grounding_checked" && event.status === "completed"
    )
    expect(passed).toBeDefined()
  })

  it("uses an LLM critic to reject shallow but grounded answers and continue with more tools", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: {
              time_expression: "today",
              query_type: "ranking",
              metrics: ["agent_negative_rate"],
              sort: { metric: "agent_negative_rate", direction: "desc" },
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 今天需要关注。来源：metric:critic",
      }),
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_conversations",
            name: "query_conversations",
            input: {
              time_expression: "today",
              query_type: "breakdown",
              metrics: ["evidence_snippets"],
              agent: "Bob",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "结论：Bob 今天需要关注，主要风险来自负向会话证据。",
          "证据：conv-critic-1 中客户表达不满，坐席回复没有充分承接。",
          "建议：主管抽查该会话并做一对一复盘。",
          "来源：metric:critic、evidence:critic",
        ].join("\n"),
      }),
    ])
    const criticProvider = createProvider([
      JSON.stringify({
        verdict: "needs_more_tools",
        reason: "The answer states Bob needs attention but does not explain why or cite conversation evidence.",
        feedback: "请继续调用 query_conversations 获取 Bob 的代表性会话证据，然后再回答风险原因和主管动作。",
      }),
      JSON.stringify({
        verdict: "sufficient",
        reason: "The answer addresses the supervisor question with metric and conversation evidence.",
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
          summary: "Bob has the highest negative rate.",
          data: { agentRanking: [{ agent: "Bob", negativeRate: 0.23 }] },
          groundedFacts: [
            { kind: "entity", value: "Bob", label: "agent" },
            { kind: "percent", value: 0.23, label: "Bob.negative_rate" },
          ],
          limitations: [],
          nextSuggestions: ["query_conversations"],
          resultRef: "metric:critic",
        }
      },
    }
    const conversationsTool: RuntimeTool = {
      name: "query_conversations",
      description: "Query conversations",
      async execute() {
        return {
          toolCallId: "call_conversations",
          toolName: "query_conversations",
          status: "ready",
          summary: "Found conversation evidence for Bob.",
          data: [
            {
              conversationId: "conv-critic-1",
              agent: "Bob",
              text: "I cannot help with that right now.",
            },
          ],
          evidence: [
            {
              evidenceId: "conv-critic-1",
              conversationId: "conv-critic-1",
              agent: "Bob",
              text: "I cannot help with that right now.",
            },
          ],
          limitations: [],
          nextSuggestions: [],
          resultRef: "evidence:critic",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-llm-critic",
      threadId: "thread-llm-critic",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天怎么样？",
      provider,
      answerCriticProvider: criticProvider,
      tools: [metricsTool, conversationsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 8,
    })

    expect(result.finalAnswer).toContain("conv-critic-1")
    expect(result.toolTrace.map((record) => record.toolCall.name)).toEqual([
      "query_metrics",
      "query_conversations",
    ])
    expect(criticProvider.calls).toHaveLength(2)
    const rejected = result.events.find(
      (event) =>
        event.eventType === "answer_critic_checked" &&
        event.status === "failed" &&
        (event.metadata as Record<string, unknown> | undefined)?.verdict === "needs_more_tools"
    )
    expect(rejected).toBeDefined()
    expect(result.messages.some((message) =>
      message.role === "user" &&
      message.content.includes("query_conversations") &&
      message.content.includes("代表性会话证据")
    )).toBe(true)
  })

  it("rejects shallow diagnosis answers and asks the model to gather missing evidence", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: {
              time_expression: "最近 15 天",
              query_type: "diagnosis",
              metrics: ["agent_negative_rate"],
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：Bob 需要培训。来源：metric:diagnosis",
      }),
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_conversations",
            name: "query_conversations",
            input: {
              time_expression: "最近 15 天",
              query_type: "diagnosis",
              metrics: ["evidence_snippets"],
              agent: "Bob",
            },
          },
          {
            id: "call_knowledge",
            name: "search_knowledge",
            input: {
              query: "empathy and clear explanation coaching",
              category: "service_quality",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "结论：Bob 的培训重点应放在情绪安抚和解释清晰度。",
          "证据：conv-1 中坐席直接跳到处理步骤，没有先承接客户不满。",
          "培训依据：服务质量材料要求先承接客户情绪，再解释处理步骤。",
          "建议：主管抽查同类会话，围绕先安抚、再解释、最后给下一步做辅导。",
          "来源：metric:diagnosis、evidence:diagnosis、knowledge:service-quality",
        ].join("\n"),
      }),
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_match",
            name: "analyze_knowledge_match",
            input: {},
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "结论：Bob 的培训重点应放在情绪安抚和解释清晰度；语义判定显示当前是候选风险窗口，证据不足以确认违规。",
          "证据：conv-1 中坐席直接跳到处理步骤，没有先承接客户不满。",
          "培训依据：服务质量材料要求先承接客户情绪，再解释处理步骤。",
          "建议：主管抽查同类会话，围绕先安抚、再解释、最后给下一步做辅导。",
          "来源：metric:diagnosis、evidence:diagnosis、knowledge:service-quality、match:service-quality",
        ].join("\n"),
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
          summary: "Bob has the highest risk in the diagnosis window.",
          data: { agentRanking: [{ agent: "Bob", negativeRate: 0.31 }] },
          groundedFacts: [
            { kind: "entity", value: "Bob", label: "agent" },
            { kind: "percent", value: 0.31, label: "Bob.negative_rate" },
          ],
          limitations: [],
          nextSuggestions: ["query_conversations"],
          resultRef: "metric:diagnosis",
        }
      },
    }
    const conversationsTool: RuntimeTool = {
      name: "query_conversations",
      description: "Query conversations",
      async execute() {
        return {
          toolCallId: "call_conversations",
          toolName: "query_conversations",
          status: "ready",
          summary: "Found conversation evidence for Bob.",
          data: [
            {
              conversationId: "conv-1",
              agent: "Bob",
              text: "I can process that request now.",
            },
          ],
          evidence: [
            {
              evidenceId: "conv-1",
              conversationId: "conv-1",
              agent: "Bob",
              text: "I can process that request now.",
            },
          ],
          limitations: [],
          nextSuggestions: [],
          resultRef: "evidence:diagnosis",
        }
      },
    }
    const knowledgeTool: RuntimeTool = {
      name: "search_knowledge",
      description: "Search knowledge",
      async execute() {
        return {
          toolCallId: "call_knowledge",
          toolName: "search_knowledge",
          status: "ready",
          summary: "Found service quality coaching rule.",
          data: [
            {
              knowledgeId: "acknowledge-customer-anger-or-frustration",
              title: "Acknowledge customer frustration before resolution steps",
              snippet: "Acknowledge the customer's concern before moving into policy explanation or resolution steps.",
            },
          ],
          limitations: [],
          nextSuggestions: [],
          resultRef: "knowledge:service-quality",
        }
      },
    }
    const matchTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match knowledge to evidence",
      async execute() {
        return {
          toolCallId: "call_match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "Rule check completed.",
          data: {
            matches: [],
            links: [],
            candidateWindows: [
              {
                windowId: "window-1",
                conversationId: "conv-1",
                agent: "Bob",
              },
            ],
            ruleChecks: [
              {
                ruleId: "rule:acknowledge_customer_anger_or_frustration",
                conversationId: "conv-1",
                status: "insufficient_evidence",
                evidenceRefs: ["conv-1"],
                reason: "The candidate window is relevant, but the snippet alone is insufficient to confirm violation.",
              },
            ],
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "match:service-quality",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-answer-quality-diagnosis",
      threadId: "thread-answer-quality-diagnosis",
      account: "hisensesentimentanalysis",
      userQuestion: "根据培训材料，坐席们在哪个方面表现不好？我们应该提升哪些方面的培训？",
      provider,
      tools: [metricsTool, conversationsTool, knowledgeTool, matchTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 8,
    })

    expect(result.finalAnswer).toContain("情绪安抚")
    expect(result.finalAnswer).toContain("conv-1")
    expect(result.finalAnswer).toContain("evidence:diagnosis")
    expect(result.finalAnswer).toContain("knowledge:service-quality")
    expect(result.finalAnswer).toContain("match:service-quality")
    expect(result.toolTrace.map((record) => record.toolCall.name)).toEqual([
      "query_metrics",
      "query_conversations",
      "search_knowledge",
      "analyze_knowledge_match",
    ])
    const qualityRejected = result.events.find(
      (event) =>
        event.eventType === "answer_quality_checked" &&
        event.status === "failed" &&
        (event.metadata as Record<string, unknown> | undefined)?.reason === "missing_evidence_for_diagnosis"
    )
    expect(qualityRejected).toBeDefined()
    expect(result.messages.some((message) =>
      message.role === "user" &&
      message.content.includes("query_conversations") &&
      message.content.includes("证据")
    )).toBe(true)
  })

  it("rejects diagnosis answers that skip semantic rule matching after evidence and knowledge are available", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_conversations",
            name: "query_conversations",
            input: {
              time_expression: "最近 15 天",
              query_type: "diagnosis",
              metrics: ["evidence_snippets"],
              agent: "Bob",
            },
          },
          {
            id: "call_knowledge",
            name: "search_knowledge",
            input: {
              query: "privacy verification before account disclosure",
              category: "compliance",
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "结论：Bob 可能在隐私核实方面需要培训。",
          "证据：conv-privacy-1 中出现账号信息处理窗口。",
          "培训依据：隐私规则要求披露账号信息前完成身份核实。",
          "来源：evidence:semantic、knowledge:semantic",
        ].join("\n"),
      }),
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_match",
            name: "analyze_knowledge_match",
            input: {},
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "结论：Bob 存在一个需要 QA 复核的隐私核实候选风险窗口，当前语义判定结果是证据不足以确认违规。",
          "证据：conv-privacy-1 中的候选窗口已和隐私核实规则做过语义匹配。",
          "建议：主管先抽查完整会话，再决定是否做一对一辅导。",
          "来源：evidence:semantic、knowledge:semantic、match:semantic",
        ].join("\n"),
      }),
    ])

    const conversationsTool: RuntimeTool = {
      name: "query_conversations",
      description: "Query conversations",
      async execute() {
        return {
          toolCallId: "call_conversations",
          toolName: "query_conversations",
          status: "ready",
          summary: "Found candidate privacy evidence.",
          data: [
            {
              conversationId: "conv-privacy-1",
              agent: "Bob",
              text: "I can help with your account details.",
            },
          ],
          evidence: [
            {
              evidenceId: "conv-privacy-1",
              conversationId: "conv-privacy-1",
              agent: "Bob",
              text: "I can help with your account details.",
            },
          ],
          conversationWindows: [
            {
              windowId: "window-privacy-1",
              conversationId: "conv-privacy-1",
              agent: "Bob",
            },
          ],
          limitations: [],
          nextSuggestions: ["analyze_knowledge_match"],
          resultRef: "evidence:semantic",
        }
      },
    }
    const knowledgeTool: RuntimeTool = {
      name: "search_knowledge",
      description: "Search knowledge",
      async execute() {
        return {
          toolCallId: "call_knowledge",
          toolName: "search_knowledge",
          status: "ready",
          summary: "Found privacy verification RuleCard.",
          data: [
            {
              knowledgeId: "verify-identity-before-account-disclosure",
              title: "Verify identity before account disclosure",
              snippet: "Do not disclose account details before sufficient verification.",
            },
          ],
          limitations: [],
          nextSuggestions: ["analyze_knowledge_match"],
          resultRef: "knowledge:semantic",
        }
      },
    }
    const matchTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match knowledge to evidence",
      async execute() {
        return {
          toolCallId: "call_match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "Rule check completed.",
          data: {
            matches: [],
            links: [],
            candidateWindows: [
              {
                windowId: "window-privacy-1",
                conversationId: "conv-privacy-1",
                agent: "Bob",
              },
            ],
            ruleChecks: [
              {
                ruleId: "rule:verify_identity_before_account_disclosure",
                conversationId: "conv-privacy-1",
                status: "insufficient_evidence",
                evidenceRefs: ["conv-privacy-1"],
                reason: "The window is relevant, but full chronology is insufficient to confirm violation.",
              },
            ],
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "match:semantic",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-semantic-rule-required",
      threadId: "thread-semantic-rule-required",
      account: "hisensesentimentanalysis",
      userQuestion: "根据培训材料，Bob 有没有隐私核实方面的问题？",
      provider,
      tools: [conversationsTool, knowledgeTool, matchTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 8,
    })

    expect(result.finalAnswer).toContain("语义判定")
    expect(result.finalAnswer).toContain("证据不足以确认违规")
    expect(result.finalAnswer).toContain("match:semantic")
    expect(result.toolTrace.map((record) => record.toolCall.name)).toEqual([
      "query_conversations",
      "search_knowledge",
      "analyze_knowledge_match",
    ])
    const qualityRejected = result.events.find(
      (event) =>
        event.eventType === "answer_quality_checked" &&
        event.status === "failed" &&
        (event.metadata as Record<string, unknown> | undefined)?.reason === "missing_semantic_rule_check"
    )
    expect(qualityRejected).toBeDefined()
    expect(result.messages.some((message) =>
      message.role === "user" &&
      message.content.includes("analyze_knowledge_match") &&
      message.content.includes("语义")
    )).toBe(true)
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

  it("never lets an unverifiable number reach the user, even across retries", async () => {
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
      // 三次都幻觉 88% → 每次被打回，预算耗尽后兜底
      JSON.stringify({ type: "final_answer", content: "结论：Bob 今天负面率 88%。引用：metric:bob:today。" }),
      JSON.stringify({ type: "final_answer", content: "结论：Bob 今天负面率 88%。引用：metric:bob:today。" }),
      JSON.stringify({ type: "final_answer", content: "结论：Bob 今天负面率 88%。引用：metric:bob:today。" }),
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
      maxIterations: 8,
    })

    // 硬约束：幻觉数字绝不进用户回答
    expect(result.finalAnswer).not.toContain("88%")
    // 至少一次 grounding 拒绝（reason=unverified_percent）
    const rejected = result.events.find(
      (event) =>
        event.eventType === "answer_grounding_checked" &&
        event.status === "failed" &&
        (event.metadata as Record<string, unknown> | undefined)?.reason === "unverified_percent"
    )
    expect(rejected).toBeDefined()
    // 兜底用工具的真实 23%
    expect(result.finalAnswer).toContain("23%")
    expect(result.answerContext.fallbackReason).toBe("grounding retries exhausted")
    const lastGrounding = result.events
      .filter((event) => event.eventType === "answer_grounding_checked")
      .at(-1)
    expect(lastGrounding).toMatchObject({
      status: "completed",
      label: "Generated fallback answer from grounded facts",
    })
  })

  it("rejects scoped metric answers when the named agent does not match the scoped subject", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: {
              window: {
                label: "past_7_days",
                start: "2026-05-19T00:00:00+08:00",
                end: "2026-05-26T15:58:41+08:00",
                timezone: "Asia/Shanghai",
                granularity: "none",
              },
              scope: { agent: "Berdugo Jhonatan" },
              query_type: "overview",
              metrics: ["agent_negative_rate", "conversation_count"],
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "Allen Revaldo 当前窗口负面率 4%，共 55 通会话。参考：metric:berdugo:past7",
      }),
      JSON.stringify({
        type: "final_answer",
        content: "Berdugo Jhonatan 当前窗口负面率 4%，共 55 通会话。参考：metric:berdugo:past7",
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute(_input, context) {
        return {
          toolCallId: context.toolCall.id,
          toolName: "query_metrics",
          status: "ready",
          summary: "Berdugo Jhonatan negative rate is 4%.",
          naturalSummary: "- Berdugo Jhonatan 当前窗口负面率 4%，共 55 通会话。",
          groundedFacts: [
            { kind: "entity", value: "Berdugo Jhonatan", label: "agent" },
            { kind: "percent", value: 0.036, label: "Berdugo Jhonatan.negative_rate" },
            { kind: "number", value: 55, label: "Berdugo Jhonatan.conversation_count" },
          ],
          data: {
            overview: {
              conversationCount: 55,
              negativeRate: 0.036,
            },
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:berdugo:past7",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-entity-grounding",
      threadId: "thread-entity-grounding",
      account: "hisensesentimentanalysis",
      userQuestion: "对比上一个 7 天，他的负面率是上升了还是下降了",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T15:58:41+08:00",
      maxIterations: 4,
    })

    expect(result.finalAnswer).toContain("Berdugo Jhonatan")
    expect(result.finalAnswer).not.toContain("Allen Revaldo")
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "answer_grounding_checked",
          status: "failed",
          metadata: expect.objectContaining({
            reason: "scoped_entity_mismatch",
          }),
        }),
      ])
    )
  })

  it("does not treat product names in a scoped answer as mismatched agents", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: {
              scope: { agent: "Berdugo Jhonatan" },
              query_type: "overview",
              metrics: ["agent_negative_rate", "conversation_count"],
            },
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "Berdugo Jhonatan 当前窗口负面率 4%，共 55 通会话。",
          "Roku TV 相关问题涉及部分会话，需要抽查确认是产品流程问题还是坐席解释不清。",
          "建议主管优先查看相关会话，确认是否需要补充 Roku TV 激活引导话术。",
          "参考：metric:berdugo:past7",
        ].join("\n"),
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "Berdugo Jhonatan 当前窗口负面率 4%，共 55 通会话。",
          "Roku TV 相关问题涉及部分会话，需要抽查确认是产品流程问题还是坐席解释不清。",
          "建议主管优先查看相关会话，确认是否需要补充 Roku TV 激活引导话术。",
          "参考：metric:berdugo:past7",
        ].join("\n"),
      }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute(_input, context) {
        return {
          toolCallId: context.toolCall.id,
          toolName: "query_metrics",
          status: "ready",
          summary: "Berdugo Jhonatan negative rate is 4%.",
          naturalSummary: "- Berdugo Jhonatan 当前窗口负面率 4%，共 55 通会话。",
          groundedFacts: [
            { kind: "entity", value: "Berdugo Jhonatan", label: "agent" },
            { kind: "percent", value: 0.036, label: "Berdugo Jhonatan.negative_rate" },
            { kind: "number", value: 55, label: "Berdugo Jhonatan.conversation_count" },
          ],
          data: {
            overview: {
              conversationCount: 55,
              negativeRate: 0.036,
            },
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:berdugo:past7",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-product-name-grounding",
      threadId: "thread-product-name-grounding",
      account: "hisensesentimentanalysis",
      userQuestion: "Berdugo 的负面率是多少？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T15:58:41+08:00",
      maxIterations: 4,
    })

    expect(result.status).toBe("completed")
    expect(result.finalAnswer).toContain("Roku TV")
    expect(result.events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "answer_grounding_checked",
          status: "failed",
          metadata: expect.objectContaining({
            reason: "scoped_entity_mismatch",
          }),
        }),
      ])
    )
  })

  it("rejects confirmed violation wording when rule checks are not confirmed violations", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_match",
            name: "analyze_knowledge_match",
            input: {},
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：发现坐席存在违规问题。来源：match:knowledge-evidence",
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：只发现候选风险窗口，当前证据不足以确认违规。来源：match:knowledge-evidence",
      }),
    ])
    const matchTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match rules to evidence",
      async execute() {
        return {
          toolCallId: "call_match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "Matched 1 RuleCard candidate to conversation evidence.",
          data: {
            matches: [{ knowledgeId: "identity", evidenceRefs: ["turn:conv-1:1"] }],
            links: [{ knowledgeId: "identity", evidenceId: "conv-1" }],
            ruleChecks: [
              {
                ruleId: "rule:identity",
                conversationId: "conv-1",
                status: "insufficient_evidence",
                evidenceRefs: ["turn:conv-1:1"],
                reason: "Candidate window matched, but evidence is insufficient.",
              },
            ],
          },
          limitations: ["Rule checks are conservative candidate matches."],
          nextSuggestions: [],
          resultRef: "match:knowledge-evidence",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-rule-claim-grounding",
      threadId: "thread-rule-claim-grounding",
      account: "hisensesentimentanalysis",
      userQuestion: "坐席有哪些违反规定的问题？",
      provider,
      tools: [matchTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 6,
    })

    expect(result.finalAnswer).toContain("证据不足以确认违规")
    expect(result.finalAnswer).not.toContain("存在违规问题")
    const rejected = result.events.find(
      (event) =>
        event.eventType === "answer_grounding_checked" &&
        event.status === "failed" &&
        (event.metadata as Record<string, unknown> | undefined)?.reason === "unconfirmed_rule_violation_claim"
    )
    expect(rejected).toBeDefined()
  })

  it("accepts negated violation wording and numbered headings when no violation is confirmed", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_match",
            name: "analyze_knowledge_match",
            input: {},
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: [
          "结论：当前没有证据确认坐席存在违规，建议作为候选风险窗口交给 QA 人工抽查。",
          "",
          "1) 发现",
          "- 已找到 10 通候选风险会话，但没有 status='violation' 的 RuleCheck。",
          "",
          "2) 建议",
          "- 优先抽查 White Kjell 相关候选窗口。",
          "",
          "来源：match:knowledge-evidence",
        ].join("\n"),
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：当前没有证据确认坐席存在违规。来源：match:knowledge-evidence",
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：当前没有证据确认坐席存在违规。来源：match:knowledge-evidence",
      }),
    ])
    const matchTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match rules to evidence",
      async execute() {
        return {
          toolCallId: "call_match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "Matched 1 RuleCard candidate to conversation evidence.",
          groundedFacts: [
            { kind: "number", value: 10, label: "risk_conversation_count" },
            { kind: "entity", value: "White Kjell", label: "agent" },
          ],
          data: {
            matches: [],
            links: [],
            candidateWindows: [{ windowId: "window-1", conversationId: "RE-review-1", agent: "White Kjell" }],
            ruleChecks: [
              {
                ruleId: "rule:identity",
                conversationId: "RE-review-1",
                status: "insufficient_evidence",
                evidenceRefs: [],
                reason: "Candidate window matched, but evidence is insufficient.",
              },
            ],
          },
          limitations: ["Rule checks are conservative candidate matches."],
          nextSuggestions: [],
          resultRef: "match:knowledge-evidence",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-negated-violation-grounding",
      threadId: "thread-negated-violation-grounding",
      account: "hisensesentimentanalysis",
      userQuestion: "目前坐席存在什么违规行为不？哪个最严重？",
      provider,
      tools: [matchTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    expect(result.status).toBe("completed")
    expect(result.finalAnswer).toContain("没有证据确认坐席存在违规")
    expect(result.answerContext.fallbackReason).toBeUndefined()
    const failedGrounding = result.events.find(
      (event) => event.eventType === "answer_grounding_checked" && event.status === "failed"
    )
    expect(failedGrounding).toBeUndefined()
  })

  it("rejects final answers that cite evidence refs not returned by tools", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_match",
            name: "analyze_knowledge_match",
            input: {},
          },
        ],
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：已确认违规，证据是 turn:conv-1:99。来源：match:knowledge-evidence",
      }),
      JSON.stringify({
        type: "final_answer",
        content: "结论：已确认违规，证据是 turn:conv-1:1。来源：match:knowledge-evidence",
      }),
    ])
    const matchTool: RuntimeTool = {
      name: "analyze_knowledge_match",
      description: "Match rules to evidence",
      async execute() {
        return {
          toolCallId: "call_match",
          toolName: "analyze_knowledge_match",
          status: "ready",
          summary: "Matched 1 confirmed RuleCard violation.",
          data: {
            matches: [{ knowledgeId: "identity", evidenceRefs: ["turn:conv-1:1"] }],
            links: [{ knowledgeId: "identity", evidenceId: "conv-1" }],
            ruleChecks: [
              {
                ruleId: "rule:identity",
                conversationId: "conv-1",
                status: "violation",
                evidenceRefs: ["turn:conv-1:1"],
                reason: "The agent disclosed account status before verification.",
              },
            ],
          },
          limitations: [],
          nextSuggestions: [],
          resultRef: "match:knowledge-evidence",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-evidence-ref-grounding",
      threadId: "thread-evidence-ref-grounding",
      account: "hisensesentimentanalysis",
      userQuestion: "坐席有哪些违反规定的问题？",
      provider,
      tools: [matchTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 6,
    })

    expect(result.finalAnswer).toContain("turn:conv-1:1")
    expect(result.finalAnswer).not.toContain("turn:conv-1:99")
    const rejected = result.events.find(
      (event) =>
        event.eventType === "answer_grounding_checked" &&
        event.status === "failed" &&
        (event.metadata as Record<string, unknown> | undefined)?.reason === "unverified_evidence_ref"
    )
    expect(rejected).toBeDefined()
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

  it("ignores numeric tokens inside required result refs during grounding", async () => {
    const resultRef = "metric:hisensesentimentanalysis:2026-05-11T00:00:00+08:00:2026-05-26T15:58:41+08:00:breakdown"
    const finalContent = `结论：Bob 今天负面率 23%。引用：${resultRef}`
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
      JSON.stringify({ type: "final_answer", content: finalContent }),
      JSON.stringify({ type: "final_answer", content: finalContent }),
      JSON.stringify({ type: "final_answer", content: finalContent }),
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
          resultRef,
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-grounding-result-ref-digits",
      threadId: "thread-grounding-result-ref-digits",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天怎么样？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 6,
    })

    expect(result.finalAnswer).toBe(finalContent)
    expect(result.answerContext.fallbackReason).toBeUndefined()
    const failedGrounding = result.events.find(
      (event) => event.eventType === "answer_grounding_checked" && event.status === "failed"
    )
    expect(failedGrounding).toBeUndefined()
  })

  it("accepts a number that appears in the tool naturalSummary even if not a grounded fact", async () => {
    // 回归：14 秒只在 naturalSummary 里、没单独登记成 fact。LLM 照抄不该被判幻觉。
    const finalContent = "结论：White Kjell 首响最慢，平均首响 14 秒。引用：metric:slow:today"
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [{ id: "c", name: "query_metrics", input: { time_expression: "today", query_type: "ranking" } }],
      }),
      JSON.stringify({ type: "final_answer", content: finalContent }),
    ])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "c",
          toolName: "query_metrics",
          status: "ready",
          summary: "White Kjell slowest.",
          naturalSummary: "- 首响最慢：White Kjell，平均首响 14 秒。",
          // 注意：14 没有单独的 grounded fact，只有一个无关的 negative_rate
          groundedFacts: [
            { kind: "entity", value: "White Kjell", label: "agent" },
            { kind: "percent", value: 0.008, label: "White Kjell.negative_rate" },
          ],
          data: { agent: "White Kjell" },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:slow:today",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-summary-number",
      threadId: "thread-summary-number",
      account: "hisensesentimentanalysis",
      userQuestion: "哪个坐席首响最慢？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 4,
    })

    // 一次通过，输出 LLM 原话，不退兜底
    expect(result.finalAnswer).toBe(finalContent)
    expect(result.answerContext.fallbackReason).toBeUndefined()
    const grounding = result.events.find((event) => event.eventType === "answer_grounding_checked")
    expect(grounding?.status).toBe("completed")
  })

  it("feeds grounding feedback back and outputs the LLM's corrected number", async () => {
    const provider = createProvider([
      JSON.stringify({
        type: "tool_call",
        tool_calls: [
          { id: "call_metrics", name: "query_metrics", input: { time_expression: "today", agent: "Bob" } },
        ],
      }),
      // 第一次幻觉 88% → 被打回并收到"真实值 23%"的反馈
      JSON.stringify({ type: "final_answer", content: "结论：Bob 今天负面率 88%。引用：metric:bob:today" }),
      // 第二次按反馈改成 23% → 通过
      JSON.stringify({ type: "final_answer", content: "结论：Bob 今天负面率 23%。引用：metric:bob:today" }),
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
      runId: "run-grounding-feedback",
      threadId: "thread-grounding-feedback",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天怎么样？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 6,
    })

    // 最终是 LLM 自己改对后的回答，不是兜底模板
    expect(result.finalAnswer).toBe("结论：Bob 今天负面率 23%。引用：metric:bob:today")
    expect(result.finalAnswer).not.toContain("88%")
    expect(result.answerContext.fallbackReason).toBeUndefined()
    // 一次拒绝 + 一次通过
    const rejected = result.events.filter(
      (event) => event.eventType === "answer_grounding_checked" && event.status === "failed"
    )
    expect(rejected).toHaveLength(1)
    const passed = result.events.find(
      (event) => event.eventType === "answer_grounding_checked" && event.status === "completed"
    )
    expect(passed).toBeDefined()
    // 反馈作为 user 消息进入对话
    expect(result.messages.some((m) => m.role === "user" && m.content.includes("23%"))).toBe(true)
  })

  it("stays bounded when the model issues more tool calls after grounding feedback", async () => {
    // 反馈后 LLM 不重答，反而一直发 tool_call —— iterationCount 必须兜底，不能死循环
    const toolCall = JSON.stringify({
      type: "tool_call",
      tool_calls: [{ id: "c", name: "query_metrics", input: { time_expression: "today", agent: "Bob" } }],
    })
    const badAnswer = JSON.stringify({ type: "final_answer", content: "结论：Bob 今天负面率 88%。引用：metric:bob:today" })
    // 第一次 final_answer 被打回 → 之后无限发 tool_call
    const provider = createProvider([toolCall, badAnswer, ...Array.from({ length: 20 }, () => toolCall)])
    const metricsTool: RuntimeTool = {
      name: "query_metrics",
      description: "Query metrics",
      async execute() {
        return {
          toolCallId: "c",
          toolName: "query_metrics",
          status: "ready",
          summary: "Bob 23%.",
          naturalSummary: "- 今天 Bob 负面率 23%。",
          groundedFacts: [{ kind: "percent", value: 0.23, label: "Bob.negative_rate" }],
          data: { agent: "Bob", negativeRate: 0.23 },
          limitations: [],
          nextSuggestions: [],
          resultRef: "metric:bob:today",
        }
      },
    }

    const result = await runSentimentRuntime({
      runId: "run-bounded",
      threadId: "thread-bounded",
      account: "hisensesentimentanalysis",
      userQuestion: "Bob 今天怎么样？",
      provider,
      tools: [metricsTool],
      now: "2026-05-26T10:00:00.000Z",
      maxIterations: 5,
    })

    // 不死循环：provider 调用次数受 maxIterations 约束（留一点余量）
    expect(provider.calls.length).toBeLessThanOrEqual(7)
    // 最终有兜底答案，不含幻觉数字
    expect(result.finalAnswer.length).toBeGreaterThan(0)
    expect(result.finalAnswer).not.toContain("88%")
    expect(result.answerContext.fallbackReason).toBeDefined()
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
