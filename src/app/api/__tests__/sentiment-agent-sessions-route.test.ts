import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { vi } from "vitest"

describe("sentiment agent session routes", () => {
  let originalCwd: string
  let tempDir: string

  beforeEach(() => {
    originalCwd = process.cwd()
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-agent-session-routes-"))
    process.chdir(tempDir)
    vi.resetModules()
  })

  afterEach(async () => {
    const dbPath = path.join(tempDir, "data", "prompt-manager.db")
    if (fs.existsSync(dbPath)) {
      const { getDb } = await import("@/lib/db")
      getDb().close()
    }
    process.chdir(originalCwd)
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it("lists sentiment agent sessions with summaries ordered by last activity", async () => {
    const store = await import("@/lib/sentiment-agent/session-store")
    const older = store.createSentimentAgentSession({
      id: "session-older",
      projectName: "OPPO Support Demo",
      account: "hisensesentimentanalysis",
      now: "2026-05-27T08:20:00.000Z",
    })
    store.createSentimentAgentMessage({
      sessionId: older.id,
      role: "user",
      content: "今天哪些坐席需要关注？",
      now: "2026-05-27T08:20:01.000Z",
    })
    store.createSentimentAgentMessage({
      sessionId: older.id,
      role: "assistant",
      content: "结论：先看 Bob。",
      now: "2026-05-27T08:20:02.000Z",
    })
    store.updateSentimentAgentSessionActivity({
      id: older.id,
      now: "2026-05-27T08:20:02.000Z",
    })

    const newer = store.createSentimentAgentSession({
      id: "session-newer",
      projectName: "OPPO Support Demo",
      account: "hisensesentimentanalysis",
      now: "2026-05-27T08:40:00.000Z",
    })
    store.createSentimentAgentMessage({
      sessionId: newer.id,
      role: "user",
      content: "FRT 和昨天比如何？",
      now: "2026-05-27T08:40:01.000Z",
    })
    store.updateSentimentAgentSessionActivity({
      id: newer.id,
      now: "2026-05-27T08:40:01.000Z",
    })

    const { GET } = await import("@/app/api/sentiment-agent/sessions/route")
    const response = await GET(
      new Request("http://localhost/api/sentiment-agent/sessions?account=hisensesentimentanalysis") as never
    )
    const json = await response.json()

    expect(json.success).toBe(true)
    expect(json.data.map((session: { id: string }) => session.id)).toEqual([
      "session-newer",
      "session-older",
    ])
    expect(json.data[0]).toMatchObject({
      id: "session-newer",
      account: "hisensesentimentanalysis",
      projectName: "OPPO Support Demo",
      status: "active",
      messageCount: 1,
      lastMessagePreview: "FRT 和昨天比如何？",
    })
    expect(json.data[1]).toMatchObject({
      messageCount: 2,
      lastMessagePreview: "结论：先看 Bob。",
    })
  })

  it("loads a sentiment agent session with persisted messages and runtime debug result", async () => {
    const store = await import("@/lib/sentiment-agent/session-store")
    const session = store.createSentimentAgentSession({
      id: "session-detail",
      projectName: "OPPO Support Demo",
      account: "hisensesentimentanalysis",
      now: "2026-05-27T08:30:00.000Z",
    })
    store.createSentimentAgentMessage({
      sessionId: session.id,
      role: "user",
      content: "Bob 为什么负面率偏高？",
      now: "2026-05-27T08:30:01.000Z",
    })
    store.createSentimentAgentMessage({
      sessionId: session.id,
      role: "assistant",
      content: "结论：Bob 的等待时长偏高。",
      runtimeResult: {
        runId: "run-debug-1",
        finalAnswer: "结论：Bob 的等待时长偏高。",
        toolTrace: [{ sequence: 1, toolCall: { name: "query_metrics" } }],
      },
      now: "2026-05-27T08:30:02.000Z",
    })

    const { GET } = await import("@/app/api/sentiment-agent/sessions/[id]/messages/route")
    const response = await GET(
      new Request("http://localhost/api/sentiment-agent/sessions/session-detail/messages") as never,
      { params: Promise.resolve({ id: "session-detail" }) }
    )
    const json = await response.json()

    expect(json.success).toBe(true)
    expect(json.data.session).toMatchObject({
      id: "session-detail",
      projectName: "OPPO Support Demo",
    })
    expect(json.data.messages).toEqual([
      expect.objectContaining({
        role: "user",
        content: "Bob 为什么负面率偏高？",
        runtimeResult: null,
      }),
      expect.objectContaining({
        role: "assistant",
        content: "结论：Bob 的等待时长偏高。",
        runtimeResult: expect.objectContaining({
          runId: "run-debug-1",
          toolTrace: [expect.objectContaining({ sequence: 1 })],
        }),
      }),
    ])
  })
})
