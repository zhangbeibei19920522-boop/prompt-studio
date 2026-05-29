import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { vi } from "vitest"

describe("sentiment agent chat route", () => {
  let originalCwd: string
  let tempDir: string

  beforeEach(() => {
    originalCwd = process.cwd()
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-agent-chat-route-"))
    process.chdir(tempDir)
    vi.useRealTimers()
    vi.resetModules()
    vi.doUnmock("@/lib/sentiment-agent/local-runtime")
  })

  afterEach(async () => {
    vi.useRealTimers()
    const dbPath = path.join(tempDir, "data", "prompt-manager.db")
    if (fs.existsSync(dbPath)) {
      const { getDb } = await import("@/lib/db")
      getDb().close()
    }
    process.chdir(originalCwd)
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it("runs the local sentiment runtime instead of the fixed demo provider", async () => {
    const runLocalSentimentAgent = vi.fn(async () => ({
      runId: "sentiment-local-1",
      threadId: "sentiment-local-thread-1",
      status: "completed",
      finalAnswer: "结论：本地数据已完成分析。",
      answerContext: {
        userQuestion: "今天哪些坐席需要关注？",
        dataStatus: "ready",
        metricStatus: "ready",
        evidenceStatus: undefined,
        knowledgeStatus: undefined,
        guidanceStatus: undefined,
        metricResults: [{ overview: { conversationCount: 1, activeAgentCount: 1 } }],
        evidenceSet: [],
        evidenceRefs: [],
        knowledgeHits: [],
        knowledgeMatches: [],
        knowledgeEvidenceLinks: [],
        supervisorGuidance: [],
        citations: [],
        resultRefs: ["metric:local:today"],
        limitations: [],
        missingRequirements: [],
        missingData: [],
      },
      events: [{ eventType: "run_completed" }],
      toolTrace: [],
      messages: [],
    }))
    vi.doMock("@/lib/sentiment-agent/local-runtime", () => ({
      runLocalSentimentAgent,
    }))

    const { POST } = await import("@/app/api/sentiment-agent/chat/route")
    const response = await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({
          content: "今天哪些坐席需要关注？",
          account: "hisensesentimentanalysis",
        }),
      }) as never
    )

    const json = await response.json()

    expect(json.success).toBe(true)
    expect(json.data.finalAnswer).toContain("结论")
    expect(json.data.events.length).toBeGreaterThan(0)
    expect(json.data.runId).not.toMatch(/^sentiment-demo-/)
    expect(json.data.answerContext.resultRefs).not.toContain("metric:demo:today")
    expect(json.data.answerContext.limitations.join("\n")).not.toContain("Demo 数据")
    expect(json.sessionId).toEqual(expect.any(String))
    expect(runLocalSentimentAgent).toHaveBeenCalledWith({
      content: "今天哪些坐席需要关注？",
      account: "hisensesentimentanalysis",
      projectName: undefined,
      threadContext: undefined,
      sessionId: json.sessionId,
      plannerThreadContext: undefined,
    })
  })

  it("passes previous chat turns as thread context for multi-turn follow-ups", async () => {
    const runLocalSentimentAgent = vi.fn(async () => ({
      runId: "sentiment-local-2",
      threadId: "sentiment-local-thread-2",
      status: "completed",
      finalAnswer: "结论：延续上一轮上下文。",
      answerContext: {
        userQuestion: "那 Bob 呢？",
        dataStatus: "ready",
        metricStatus: "ready",
        evidenceStatus: undefined,
        knowledgeStatus: undefined,
        guidanceStatus: undefined,
        metricResults: [],
        evidenceSet: [],
        evidenceRefs: [],
        knowledgeHits: [],
        knowledgeMatches: [],
        knowledgeEvidenceLinks: [],
        supervisorGuidance: [],
        citations: [],
        resultRefs: [],
        limitations: [],
        missingRequirements: [],
        missingData: [],
      },
      events: [],
      toolTrace: [],
      messages: [],
    }))
    vi.doMock("@/lib/sentiment-agent/local-runtime", () => ({
      runLocalSentimentAgent,
    }))

    const { POST } = await import("@/app/api/sentiment-agent/chat/route")
    const response = await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({
          content: "那 Bob 呢？",
          account: "hisensesentimentanalysis",
          projectName: "OPPO Support Demo",
          threadContext: "User: 今天哪些坐席需要关注？\nAssistant: 先看 Bob。",
        }),
      }) as never
    )
    const json = await response.json()

    expect(runLocalSentimentAgent).toHaveBeenCalledWith({
      content: "那 Bob 呢？",
      account: "hisensesentimentanalysis",
      projectName: "OPPO Support Demo",
      threadContext: "User: 今天哪些坐席需要关注？\nAssistant: 先看 Bob。",
      sessionId: json.sessionId,
      plannerThreadContext: undefined,
    })
  })

  it("restores structured planner context for the same chat session", async () => {
    const runLocalSentimentAgent = vi.fn(async (input) => ({
      runId: `sentiment-local-${runLocalSentimentAgent.mock.calls.length}`,
      threadId: "sentiment-local-thread-session-1",
      status: "completed",
      finalAnswer: input.content === "那 Bob 呢？" ? "结论：Bob 延续上一轮窗口。" : "结论：今天先看 Bob。",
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
          agent: input.content === "那 Bob 呢？" ? "Bob" : null,
        },
        lastMetricIntent: "agent_negative_rate",
        lastQueryType: "ranking",
      },
      answerContext: {
        userQuestion: input.content,
        dataStatus: "ready",
        metricStatus: "ready",
        evidenceStatus: undefined,
        knowledgeStatus: undefined,
        guidanceStatus: undefined,
        metricResults: [],
        evidenceSet: [],
        evidenceRefs: [],
        knowledgeHits: [],
        knowledgeMatches: [],
        knowledgeEvidenceLinks: [],
        supervisorGuidance: [],
        citations: [],
        resultRefs: ["metric:session"],
        limitations: [],
        missingRequirements: [],
        missingData: [],
      },
      events: [],
      toolTrace: [],
      messages: [],
    }))
    vi.doMock("@/lib/sentiment-agent/local-runtime", () => ({
      runLocalSentimentAgent,
    }))

    const { POST } = await import("@/app/api/sentiment-agent/chat/route")
    await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "session-1",
          content: "今天哪些坐席需要关注？",
          account: "hisensesentimentanalysis",
        }),
      }) as never
    )

    await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "session-1",
          content: "那 Bob 呢？",
          account: "hisensesentimentanalysis",
        }),
      }) as never
    )

    expect(runLocalSentimentAgent).toHaveBeenNthCalledWith(2, {
      content: "那 Bob 呢？",
      account: "hisensesentimentanalysis",
      projectName: undefined,
      threadContext: "User: 今天哪些坐席需要关注？\nAssistant: 结论：今天先看 Bob。",
      sessionId: "session-1",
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
        lastMetricIntent: "agent_negative_rate",
        lastQueryType: "ranking",
      },
    })
  })

  it("ends an idle session after five minutes and starts a new session", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-05-27T08:30:00.000Z"))
    const runLocalSentimentAgent = vi.fn(async (input) => ({
      runId: `sentiment-local-${runLocalSentimentAgent.mock.calls.length}`,
      threadId: `sentiment-local-thread-${input.sessionId}`,
      status: "completed",
      finalAnswer: `结论：${input.content}`,
      plannerThreadContext: {
        lastWindow: {
          label: "today",
          start: "2026-05-27T00:00:00+08:00",
          end: "2026-05-27T08:30:00+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none",
        },
        lastScope: { account: "hisensesentimentanalysis", team: null, agent: null },
        lastMetricIntent: "agent_negative_rate",
        lastQueryType: "ranking",
      },
      answerContext: {
        userQuestion: input.content,
        dataStatus: "ready",
        metricStatus: "ready",
        evidenceStatus: undefined,
        knowledgeStatus: undefined,
        guidanceStatus: undefined,
        metricResults: [],
        evidenceSet: [],
        evidenceRefs: [],
        knowledgeHits: [],
        knowledgeMatches: [],
        knowledgeEvidenceLinks: [],
        supervisorGuidance: [],
        citations: [],
        resultRefs: ["metric:session"],
        limitations: [],
        missingRequirements: [],
        missingData: [],
      },
      events: [],
      toolTrace: [],
      messages: [],
    }))
    vi.doMock("@/lib/sentiment-agent/local-runtime", () => ({
      runLocalSentimentAgent,
    }))

    const { POST } = await import("@/app/api/sentiment-agent/chat/route")
    const firstResponse = await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "session-idle",
          content: "今天哪些坐席需要关注？",
          account: "hisensesentimentanalysis",
        }),
      }) as never
    )
    const firstJson = await firstResponse.json()

    vi.setSystemTime(new Date("2026-05-27T08:36:01.000Z"))
    const secondResponse = await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({
          sessionId: firstJson.sessionId,
          content: "那 Bob 呢？",
          account: "hisensesentimentanalysis",
          threadContext: "User: 今天哪些坐席需要关注？\nAssistant: 结论：今天哪些坐席需要关注？",
        }),
      }) as never
    )
    const secondJson = await secondResponse.json()

    expect(firstJson.sessionId).toBe("session-idle")
    expect(secondJson.sessionId).not.toBe("session-idle")
    expect(runLocalSentimentAgent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      content: "那 Bob 呢？",
      sessionId: secondJson.sessionId,
      threadContext: undefined,
      plannerThreadContext: undefined,
    }))
  })

  it("requires content", async () => {
    const { POST } = await import("@/app/api/sentiment-agent/chat/route")
    const response = await POST(
      new Request("http://localhost/api/sentiment-agent/chat", {
        method: "POST",
        body: JSON.stringify({ content: "" }),
      }) as never
    )

    const json = await response.json()

    expect(response.status).toBe(400)
    expect(json.success).toBe(false)
    expect(json.error).toBe("content is required")
  })
})
