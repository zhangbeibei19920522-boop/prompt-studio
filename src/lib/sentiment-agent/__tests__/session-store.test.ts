import fs from "node:fs"
import os from "node:os"
import path from "node:path"

describe("sentiment agent session store", () => {
  it("persists sessions, messages, planner context, runtime debug results, and ended state", async () => {
    const originalCwd = process.cwd()
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-agent-sessions-"))

    try {
      process.chdir(tempDir)
      vi.resetModules()

      const store = await import("@/lib/sentiment-agent/session-store")
      const plannerThreadContext = {
        lastWindow: {
          label: "today",
          start: "2026-05-27T00:00:00+08:00",
          end: "2026-05-27T08:30:00+08:00",
          timezone: "Asia/Shanghai",
          granularity: "none" as const,
        },
        lastScope: {
          account: "hisensesentimentanalysis",
          team: null,
          agent: "Bob",
        },
        lastMetricIntent: "agent_negative_rate",
        lastQueryType: "ranking",
      }
      const session = store.createSentimentAgentSession({
        id: "session-1",
        projectName: "OPPO Support Demo",
        account: "hisensesentimentanalysis",
        now: "2026-05-27T08:30:00.000Z",
      })

      store.createSentimentAgentMessage({
        sessionId: session.id,
        role: "user",
        content: "今天哪些坐席需要关注？",
        now: "2026-05-27T08:30:01.000Z",
      })
      store.createSentimentAgentMessage({
        sessionId: session.id,
        role: "assistant",
        content: "结论：先看 Bob。",
        runtimeResult: {
          runId: "run-1",
          finalAnswer: "结论：先看 Bob。",
          plannerThreadContext,
        },
        now: "2026-05-27T08:30:02.000Z",
      })
      const updated = store.updateSentimentAgentSessionActivity({
        id: session.id,
        plannerThreadContext,
        now: "2026-05-27T08:30:02.000Z",
      })

      expect(updated).toMatchObject({
        id: "session-1",
        status: "active",
        projectName: "OPPO Support Demo",
        account: "hisensesentimentanalysis",
        plannerThreadContext,
      })
      expect(store.findSentimentAgentMessagesBySession(session.id)).toEqual([
        expect.objectContaining({
          role: "user",
          content: "今天哪些坐席需要关注？",
          runtimeResult: null,
        }),
        expect.objectContaining({
          role: "assistant",
          content: "结论：先看 Bob。",
          runtimeResult: expect.objectContaining({
            runId: "run-1",
            plannerThreadContext,
          }),
        }),
      ])

      const ended = store.endSentimentAgentSession(session.id, "2026-05-27T08:36:00.000Z")

      expect(ended).toMatchObject({
        id: "session-1",
        status: "ended",
        endedAt: "2026-05-27T08:36:00.000Z",
      })
    } finally {
      const dbPath = path.join(tempDir, "data", "prompt-manager.db")
      if (fs.existsSync(dbPath)) {
        const { getDb } = await import("@/lib/db")
        getDb().close()
      }
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
