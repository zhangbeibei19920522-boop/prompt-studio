import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  SentimentAgentPanel,
  SentimentDebugDrawer,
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
  it("renders a ChatGPT-style multi-turn sentiment agent workspace", () => {
    const html = renderToStaticMarkup(<SentimentAgentPanel projectName="OPPO Support Demo" />)

    expect(html).toContain("Sentiment analysis Agent")
    expect(html).toContain("OPPO Support Demo")
    expect(html).toContain("aria-label=\"Sentiment Agent 消息发送框\"")
    expect(html).toContain("输入问题，支持连续追问")
    expect(html).toContain("发送")
    expect(html).toContain("历史对话")
    expect(html).toContain("aria-label=\"打开历史会话抽屉\"")
    expect(html).toContain("aria-label=\"历史会话抽屉\"")
    expect(html).toContain("新建对话")
    expect(html).toContain("今天哪些坐席需要关注？")
    expect(html).toContain("从底部发送一个问题开始。")
    expect(html).toContain("min-h-[calc(100vh-92px)]")
    expect(html).toContain("flex min-h-0 flex-1")
    expect(html).toContain("mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col")
    expect(html).toContain("sticky bottom-0")
    expect(html).not.toContain("xl:grid-cols-[260px_minmax(0,1fr)]")
    expect(html).not.toContain("fixed bottom-0 left-0 right-0")
    expect(html).not.toContain("rounded-lg border border-zinc-200 bg-zinc-50")
    expect(html).toContain("max-w-3xl")
    expect(html).toContain("rounded-2xl")
    expect(html).not.toContain("border-t border-zinc-200 bg-white/95")
    expect(html).not.toContain("sticky top-0")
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
})
