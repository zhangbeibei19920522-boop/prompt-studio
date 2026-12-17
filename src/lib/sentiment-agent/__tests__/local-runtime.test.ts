import fs from "node:fs"
import os from "node:os"
import path from "node:path"

async function setupLocalRuntimeTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-local-runtime-"))
  process.chdir(tempDir)
  vi.resetModules()

  const dbModule = await import("@/lib/db")
  const dataStoreModule = await import("@/lib/sentiment-agent/data-store")
  const localRuntimeModule = await import("@/lib/sentiment-agent/local-runtime")
  const db = dbModule.getDb()

  return {
    db,
    ...dataStoreModule,
    ...localRuntimeModule,
    cleanup() {
      db.close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

describe("local sentiment runtime", () => {
  it("uses a lightweight reasoning profile for simple lookup questions", async () => {
    const ctx = await setupLocalRuntimeTest()
    try {
      expect(ctx.shouldUseDeepReasoningForQuestion("我们有几个坐席？")).toBe(false)
      expect(ctx.shouldUseDeepReasoningForQuestion("负面率最高的坐席是谁？")).toBe(false)
      expect(ctx.shouldUseDeepReasoningForQuestion("根据培训材料，坐席们在哪些方面表现不好？")).toBe(true)
      expect(ctx.shouldUseDeepReasoningForQuestion("为什么 Bob 服务质量低？")).toBe(true)
      expect(ctx.shouldUseDeepReasoningForQuestion("哪些坐席有违规发言，都说了些什么？")).toBe(true)
    } finally {
      ctx.cleanup()
    }
  })

  it("uses the latest ingested local data timestamp as the trial runtime clock", async () => {
    const ctx = await setupLocalRuntimeTest()
    try {
      const store = ctx.createSqliteSentimentDataStore(ctx.db)
      store.ingestConversations([
        {
          conversation_id: "conv-older",
          account: "hisensesentimentanalysis",
          date: "2026-05-20 09:00:00",
          agent: "Bob",
          team: "Tier 1",
          sentiment: "neutral",
        },
        {
          conversation_id: "conv-newer",
          account: "hisensesentimentanalysis",
          date: "2026-05-26 15:58:41",
          agent: "Alice",
          team: "Tier 1",
          sentiment: "negative",
        },
      ], {
        source: "sentimentSearch",
        account: "hisensesentimentanalysis",
        windowStart: "2026-05-12T00:00:00+08:00",
        windowEnd: "2026-05-27T08:00:00+08:00",
        timezone: "Asia/Shanghai",
      })

      expect(ctx.resolveLocalRuntimeNow({
        dataStore: store,
        account: "hisensesentimentanalysis",
        timezone: "Asia/Shanghai",
        fallbackNow: "2026-06-02T10:00:00+08:00",
      })).toBe("2026-05-26T15:58:41+08:00")
    } finally {
      ctx.cleanup()
    }
  })

  it("falls back to the real runtime clock when no local rows exist for the account", async () => {
    const ctx = await setupLocalRuntimeTest()
    try {
      const store = ctx.createSqliteSentimentDataStore(ctx.db)

      expect(ctx.resolveLocalRuntimeNow({
        dataStore: store,
        account: "hisensesentimentanalysis",
        timezone: "Asia/Shanghai",
        fallbackNow: "2026-06-02T10:00:00+08:00",
      })).toBe("2026-06-02T10:00:00+08:00")
    } finally {
      ctx.cleanup()
    }
  })
})
