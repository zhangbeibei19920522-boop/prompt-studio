import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  SentimentAgentPanel,
  SentimentDebugDrawer,
  SentimentTurnView,
} from "@/components/sentiment-agent/sentiment-agent-panel"
import type { SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"

const runtimeResult: SentimentRuntimeResult = {
  runId: "run-1",
  threadId: "thread-1",
  status: "completed",
  finalAnswer: "结论：Bob 需要关注。",
  answerContext: {
    userQuestion: "今天哪些坐席需要关注？",
    dataStatus: "ready",
    metricStatus: "ready",
    evidenceStatus: "ready",
    knowledgeStatus: "ready",
    guidanceStatus: "ready",
    metricResults: [{ agent: "Bob", negativeRate: 0.23 }],
    evidenceSet: [{ conversationId: "conv-1", text: "customer waited too long" }],
    evidenceRefs: ["conv-1"],
    knowledgeHits: [],
    knowledgeMatches: [],
    knowledgeEvidenceLinks: [],
    supervisorGuidance: [{ action: "Coach FRT acknowledgement" }],
    citations: [],
    resultRefs: ["metric:today"],
    limitations: [],
    missingRequirements: [],
    missingData: [],
  },
  events: [
    {
      runId: "run-1",
      threadId: "thread-1",
      sequence: 1,
      eventType: "tool_call_started",
      label: "Query metrics",
      status: "running",
      toolName: "query_metrics",
      createdAt: "2026-05-27T08:00:00+08:00",
    },
  ],
  toolTrace: [
    {
      sequence: 1,
      durationMs: 31,
      toolCall: {
        id: "call-1",
        name: "query_metrics",
        input: { time_expression: "today", query_type: "agent_ranking" },
      },
      result: {
        toolCallId: "call-1",
        toolName: "query_metrics",
        status: "ready",
        summary: "Bob negative rate is high",
        data: { agent: "Bob", negativeRate: 0.23 },
        limitations: [],
        nextSuggestions: [],
        resultRef: "metric:today",
      },
    },
  ],
  messages: [
    { role: "user", content: "今天哪些坐席需要关注？" },
    { role: "assistant", content: "{\"type\":\"final_answer\"}" },
  ],
}

describe("SentimentAgentPanel", () => {
  it("can be configured to call demo wrapper APIs with a demo token", () => {
    const html = renderToStaticMarkup(
      <SentimentAgentPanel
        projectName="External Demo"
        apiBasePath="/api/sentiment-agent-demo"
        demoToken="demo-secret"
        notice="Demo environment"
      />
    )

    expect(html).toContain("Sentiment analysis Agent")
    expect(html).toContain("Demo environment")
  })

  it("renders a ChatGPT-style multi-turn sentiment agent workspace", () => {
    const html = renderToStaticMarkup(<SentimentAgentPanel projectName="OPPO Support Demo" />)

    expect(html).toContain("Sentiment analysis Agent")
    expect(html).toContain("面向客服主管的对话式质量诊断 Agent")
    expect(html).toContain("定期主动复查、如实回报是改善还是恶化")
    expect(html).toContain("数据范围")
    expect(html).toContain("问答 2026-05-11~05-26 · 监控复查 05-27~06-10")
    expect(html).toContain("单次约 30 秒到 1 分钟")
    expect(html).toContain("aria-label=\"Sentiment Agent 消息发送框\"")
    expect(html).toContain("输入问题，支持连续追问")
    expect(html).toContain("发送")
    expect(html).toContain("历史对话")
    expect(html).toContain("aria-label=\"打开历史会话抽屉\"")
    expect(html).toContain("aria-label=\"历史会话抽屉\"")
    expect(html).toContain("新建对话")
    expect(html).not.toContain("今天哪些坐席需要关注？")
    expect(html).not.toContain("Bob 为什么负面率偏高？")
    expect(html).not.toContain("和昨天比，FRT 有什么变化？")
    expect(html).not.toContain("给我一组主管辅导建议。")
    expect(html).toContain("从底部发送一个问题开始。")
    expect(html).toContain("min-h-[calc(100vh-92px)]")
    expect(html).toContain("flex min-h-0 flex-1")
    expect(html).toContain("mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col")
    expect(html).toContain("sticky bottom-0")
    expect(html).not.toContain("xl:grid-cols-[260px_minmax(0,1fr)]")
    expect(html).not.toContain("fixed bottom-0 left-0 right-0")
    expect(html).not.toContain("rounded-lg border border-zinc-200 bg-zinc-50")
    expect(html).toContain("max-w-3xl")
    expect(html).toContain("rounded-[28px]")
    expect(html).toContain("py-2")
    expect(html).toContain("min-h-10")
    expect(html).toContain("max-h-40")
    expect(html).toContain("items-center")
    expect(html).toContain("py-0")
    expect(html).toContain("aria-label=\"发送消息\"")
    expect(html).not.toContain("min-h-[100px]")
    expect(html).not.toContain("max-h-[100px]")
    expect(html).not.toContain("shadow-[0_18px_50px_rgba(15,23,42,0.16)]")
    expect(html).not.toContain("border-t border-zinc-200 bg-white/95")
    expect(html).toContain("sticky top-0")
    expect(html).toContain("Debug drawer")
    expect(html).not.toContain("Runtime Trace</span>")
    expect(html).not.toContain("AnswerContext</div>")
  })

  it("renders runtime details in the right debug drawer for a selected agent message", () => {
    const html = renderToStaticMarkup(
      <SentimentDebugDrawer
        open
        turn={{
          id: "assistant-1",
          role: "assistant",
          content: "结论：Bob 需要关注。",
          createdAt: "08:00",
          result: runtimeResult,
        }}
        onClose={() => {}}
      />
    )

    expect(html).toContain("Debug drawer")
    expect(html).toContain("query_metrics")
    expect(html).toContain("Tool Calls")
    expect(html).toContain("Runtime Events")
    expect(html).toContain("AnswerContext")
    expect(html).toContain("Bob negative rate is high")
  })

  it("surfaces RuleCheck status and evidence refs in the debug drawer", () => {
    const html = renderToStaticMarkup(
      <SentimentDebugDrawer
        open
        turn={{
          id: "assistant-rulechecks",
          role: "assistant",
          content: "结论：只发现候选风险窗口。",
          createdAt: "08:00",
          result: {
            ...runtimeResult,
            answerContext: {
              ...runtimeResult.answerContext,
              ruleChecks: [
                {
                  ruleId: "rule:identity",
                  conversationId: "conv-1",
                  status: "violation",
                  evidenceRefs: ["turn:conv-1:1"],
                  reason: "The agent disclosed account status before verification.",
                },
                {
                  ruleId: "rule:privacy",
                  conversationId: "conv-2",
                  status: "insufficient_evidence",
                  evidenceRefs: ["turn:conv-2:3"],
                  reason: "The window lacks enough context.",
                },
              ],
              candidateConversationWindows: [
                { windowId: "window-1", conversationId: "conv-1", matchedRuleId: "rule:identity" },
              ],
            },
          },
        }}
        onClose={() => {}}
      />
    )

    expect(html).toContain("Rule checks")
    expect(html).toContain("Violation")
    expect(html).toContain("Insufficient evidence")
    expect(html).toContain("turn:conv-1:1")
    expect(html).toContain("Candidate windows")
  })

  it("shows supervisor-facing progress in the main assistant turn while analysis is running", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-pending",
          role: "assistant",
          content: "",
          createdAt: "08:01",
          pending: true,
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("分析进度")
    expect(html).toContain("理解问题")
    expect(html).toContain("查询指标")
    expect(html).toContain("查找证据")
    expect(html).toContain("组织回答")
    expect(html).toContain("scroll-mt-32")
    expect(html).not.toContain("Tool Calls")
    expect(html).not.toContain("AnswerContext")
  })

  it("renders streamed runtime events in the pending assistant turn", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-streaming",
          role: "assistant",
          content: "",
          createdAt: "08:02",
          pending: true,
          runtimeEvents: [
            {
              runId: "run-stream",
              threadId: "thread-stream",
              sequence: 1,
              eventType: "tool_call_started",
              label: "Running search_knowledge",
              status: "running",
              toolName: "search_knowledge",
              createdAt: "2026-05-27T08:02:00+08:00",
            },
          ],
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("分析进度")
    expect(html).toContain("检索知识")
    expect(html).toContain("进行中")
  })

  it("collapses repeated runtime progress events into one public stage", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-streaming-details",
          role: "assistant",
          content: "",
          createdAt: "08:03",
          pending: true,
          runtimeEvents: [
            {
              runId: "run-stream",
              threadId: "thread-stream",
              sequence: 1,
              eventType: "tool_call_started",
              label: "query_metrics: 解析坐席数量",
              status: "running",
              toolName: "query_metrics",
              createdAt: "2026-05-27T08:03:00+08:00",
            },
            {
              runId: "run-stream",
              threadId: "thread-stream",
              sequence: 2,
              eventType: "tool_call_completed",
              label: "query_metrics: 坐席数量已返回",
              status: "completed",
              toolName: "query_metrics",
              createdAt: "2026-05-27T08:03:01+08:00",
            },
          ],
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("查询指标")
    expect(html).toContain("完成")
    expect(html).not.toContain("query_metrics: 解析坐席数量")
    expect(html).not.toContain("query_metrics: 坐席数量已返回")
  })

  it("wraps long knowledge references inside the message bubble", () => {
    const longKnowledgeReference = `knowledge:${"long-reference-token".repeat(18)}`

    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-long-reference",
          role: "assistant",
          content: `数据引用：${longKnowledgeReference}`,
          createdAt: "08:03",
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain(longKnowledgeReference)
    expect(html).toContain("break-words")
    expect(html).toContain("[overflow-wrap:anywhere]")
  })

  it("renders assistant markdown emphasis instead of showing raw asterisks", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-markdown",
          role: "assistant",
          content: "结论：**需要优先复核** White Kjell。",
          createdAt: "08:04",
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("<strong")
    expect(html).toContain("需要优先复核</strong>")
    expect(html).not.toContain("**需要优先复核**")
  })

  it("renders long assistant markdown answers with compact spacing", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-long-markdown",
          role: "assistant",
          content: [
            "结论：过去 15 天找到 10 通风险会话。",
            "",
            "## 优先处理清单",
            "",
            "### 最高优先级：建议主管先复核并回访",
            "",
            "1. **REc546a8772ba1ba57d83b8a02b549ad72｜White Kjell｜首响 120.65 秒**",
            "   - 异常：首响等待最突出。",
            "   - 证据：客户明确表达不满。",
            "   - 建议：主管主动回访。",
          ].join("\n"),
          createdAt: "08:04",
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("<h2")
    expect(html).toContain("优先处理清单</h2>")
    expect(html).toContain("<h3")
    expect(html).toContain("最高优先级：建议主管先复核并回访</h3>")
    expect(html).toContain("space-y-3")
    expect(html).not.toContain("whitespace-pre-wrap")
  })

  it("keeps user messages as plain text", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "user-markdown-looking-text",
          role: "user",
          content: "我输入 **原样文本**",
          createdAt: "08:04",
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("**原样文本**")
    expect(html).not.toContain("<strong>原样文本</strong>")
  })

  it("does not leave planning or answer steps running after the run is completed", () => {
    const completedResult: SentimentRuntimeResult = {
      ...runtimeResult,
      events: [
        {
          runId: "run-completed",
          threadId: "thread-completed",
          sequence: 1,
          eventType: "run_started",
          label: "Understanding the supervisor question",
          status: "completed",
          createdAt: "2026-05-27T08:00:00+08:00",
        },
        {
          runId: "run-completed",
          threadId: "thread-completed",
          sequence: 2,
          eventType: "model_thinking",
          label: "Planning the next analysis step",
          status: "running",
          createdAt: "2026-05-27T08:00:01+08:00",
        },
        {
          runId: "run-completed",
          threadId: "thread-completed",
          sequence: 3,
          eventType: "tool_call_completed",
          label: "query_metrics completed",
          status: "completed",
          toolName: "query_metrics",
          createdAt: "2026-05-27T08:00:02+08:00",
        },
        {
          runId: "run-completed",
          threadId: "thread-completed",
          sequence: 4,
          eventType: "answer_started",
          label: "Composing supervisor-facing answer",
          status: "running",
          createdAt: "2026-05-27T08:00:03+08:00",
        },
        {
          runId: "run-completed",
          threadId: "thread-completed",
          sequence: 5,
          eventType: "answer_grounding_checked",
          label: "Model final answer passed grounding check",
          status: "completed",
          createdAt: "2026-05-27T08:00:04+08:00",
        },
        {
          runId: "run-completed",
          threadId: "thread-completed",
          sequence: 6,
          eventType: "run_completed",
          label: "Analysis completed",
          status: "completed",
          createdAt: "2026-05-27T08:00:05+08:00",
        },
      ],
    }

    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-completed",
          role: "assistant",
          content: completedResult.finalAnswer,
          createdAt: "08:05",
          result: completedResult,
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("完成分析")
    expect(html).not.toContain("进行中")
  })

  it("shows grounding as completed when fallback answer generation completes after a failed check", () => {
    const completedResult: SentimentRuntimeResult = {
      ...runtimeResult,
      status: "partial",
      events: [
        {
          runId: "run-fallback",
          threadId: "thread-fallback",
          sequence: 1,
          eventType: "run_started",
          label: "Understanding the supervisor question",
          status: "completed",
          createdAt: "2026-05-27T08:00:00+08:00",
        },
        {
          runId: "run-fallback",
          threadId: "thread-fallback",
          sequence: 2,
          eventType: "answer_grounding_checked",
          label: "Model final answer rejected: unverified_number",
          status: "failed",
          createdAt: "2026-05-27T08:00:01+08:00",
        },
        {
          runId: "run-fallback",
          threadId: "thread-fallback",
          sequence: 3,
          eventType: "answer_grounding_checked",
          label: "Generated fallback answer from grounded facts",
          status: "completed",
          createdAt: "2026-05-27T08:00:02+08:00",
        },
        {
          runId: "run-fallback",
          threadId: "thread-fallback",
          sequence: 4,
          eventType: "run_completed",
          label: "Analysis completed",
          status: "completed",
          createdAt: "2026-05-27T08:00:03+08:00",
        },
      ],
    }

    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-fallback",
          role: "assistant",
          content: completedResult.finalAnswer,
          createdAt: "08:05",
          result: completedResult,
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("校验回答")
    expect(html).toContain("完成")
    expect(html).not.toContain("失败")
    expect(html).not.toContain("Model final answer rejected: unverified_number")
    expect(html).not.toContain("Generated fallback answer from grounded facts")
  })

  it("does not expose transient validation retry failures after the final answer succeeds", () => {
    const completedResult: SentimentRuntimeResult = {
      ...runtimeResult,
      status: "completed",
      events: [
        {
          runId: "run-retry",
          threadId: "thread-retry",
          sequence: 1,
          eventType: "run_started",
          label: "Understanding the supervisor question",
          status: "completed",
          createdAt: "2026-05-27T08:00:00+08:00",
        },
        {
          runId: "run-retry",
          threadId: "thread-retry",
          sequence: 2,
          eventType: "answer_started",
          label: "Composing supervisor-facing answer",
          status: "running",
          createdAt: "2026-05-27T08:00:01+08:00",
        },
        {
          runId: "run-retry",
          threadId: "thread-retry",
          sequence: 3,
          eventType: "answer_grounding_checked",
          label: "Model final answer rejected: unverified_number",
          status: "failed",
          createdAt: "2026-05-27T08:00:02+08:00",
        },
        {
          runId: "run-retry",
          threadId: "thread-retry",
          sequence: 4,
          eventType: "loop_continued",
          label: "Regenerating answer after grounding feedback",
          status: "completed",
          createdAt: "2026-05-27T08:00:03+08:00",
        },
        {
          runId: "run-retry",
          threadId: "thread-retry",
          sequence: 5,
          eventType: "answer_grounding_checked",
          label: "Model final answer passed grounding check",
          status: "completed",
          createdAt: "2026-05-27T08:00:04+08:00",
        },
        {
          runId: "run-retry",
          threadId: "thread-retry",
          sequence: 6,
          eventType: "run_completed",
          label: "Analysis completed",
          status: "completed",
          createdAt: "2026-05-27T08:00:05+08:00",
        },
      ],
    }

    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-retry",
          role: "assistant",
          content: completedResult.finalAnswer,
          createdAt: "08:06",
          result: completedResult,
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("校验回答")
    expect(html).toContain("完成")
    expect(html).not.toContain("失败")
    expect(html).not.toContain("Model final answer rejected: unverified_number")
  })

  it("renders a monitoring proposal card when the agent proposes a watch", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-monitor",
          role: "assistant",
          content: "White Kjell 平均首响 13.9 秒，明显偏慢。",
          createdAt: "08:07",
          result: {
            ...runtimeResult,
            monitorProposal: {
              targetType: "agent",
              targetName: "White Kjell",
              metric: "frt_avg_response_time_seconds",
              metricLabel: "平均首响时长",
              baselineValue: 13.9,
              reason: "首响明显偏慢，适合持续跟进辅导效果。",
              period: "weekly",
            },
          },
        }}
        onDebug={() => {}}
      />
    )

    expect(html).toContain("要我持续盯这个指标吗？")
    expect(html).toContain("White Kjell")
    expect(html).toContain("平均首响时长")
    expect(html).toContain("13.9")
    expect(html).toContain("首响明显偏慢，适合持续跟进辅导效果。")
    expect(html).toContain("复查周期")
    expect(html).toContain("每周")
    expect(html).toContain("持续监控")
    expect(html).toContain("忽略")
  })

  it("does not render a monitoring card when the agent proposes no watch", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "assistant-no-monitor",
          role: "assistant",
          content: "上周接线量合计 4594 通。",
          createdAt: "08:08",
          result: runtimeResult,
        }}
        onDebug={() => {}}
      />
    )

    expect(html).not.toContain("要我持续盯这个指标吗？")
    expect(html).not.toContain("持续监控")
  })

  it("renders an improvement review write-back with a 改善 badge", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "review-improved",
          role: "assistant",
          content: "White Kjell 的平均首响时长从 13.9 降到 4.4，改善（68%）。",
          createdAt: "09:00",
          reviewTrend: "improved",
        }}
        onDebug={() => {}}
      />
    )
    expect(html).toContain("主动复查")
    expect(html).toContain("改善")
    expect(html).toContain("4.4")
    expect(html).toContain("emerald")
  })

  it("renders a worsening review write-back with a 恶化 badge, honestly", () => {
    const html = renderToStaticMarkup(
      <SentimentTurnView
        turn={{
          id: "review-worsened",
          role: "assistant",
          content: "Thompson Roshane 的平均首响时长从 10.8 变为 21.6，恶化（100%）。",
          createdAt: "09:01",
          reviewTrend: "worsened",
        }}
        onDebug={() => {}}
      />
    )
    expect(html).toContain("主动复查")
    expect(html).toContain("恶化")
    expect(html).toContain("21.6")
    expect(html).toContain("amber")
  })
})
