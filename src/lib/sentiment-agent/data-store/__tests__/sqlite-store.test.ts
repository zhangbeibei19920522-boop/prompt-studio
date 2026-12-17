import fs from "node:fs"
import os from "node:os"
import path from "node:path"

async function setupSqliteStoreTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-sqlite-store-"))
  process.chdir(tempDir)
  vi.resetModules()

  const dbModule = await import("@/lib/db")
  const dataStoreModule = await import("@/lib/sentiment-agent/data-store")
  const db = dbModule.getDb()

  return {
    db,
    ...dataStoreModule,
    cleanup() {
      db.close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

const WINDOW = {
  start: "2026-05-13T00:00:00+08:00",
  end: "2026-05-27T23:59:59+08:00",
  timezone: "Asia/Shanghai",
  granularity: "none",
}

describe("sqlite sentiment data store", () => {
  it("creates raw and normalized sentiment tables in the local database", async () => {
    const ctx = await setupSqliteStoreTest()
    try {
      const rows = ctx.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sentiment_%' ORDER BY name")
        .all() as Array<{ name: string }>

      expect(rows.map((row) => row.name)).toEqual([
        "sentiment_agent_messages",
        "sentiment_agent_sessions",
        "sentiment_conversations",
        "sentiment_frt_reports",
        "sentiment_raw_conversations",
        "sentiment_raw_details",
        "sentiment_raw_fetches",
        "sentiment_raw_reports",
        "sentiment_rule_evaluations",
        "sentiment_training_rules",
        "sentiment_turns",
        "sentiment_watches",
      ])
    } finally {
      ctx.cleanup()
    }
  })

  it("persists raw API rows, cleaned conversations, turns, and local metrics", async () => {
    const ctx = await setupSqliteStoreTest()
    try {
      const store = ctx.createSqliteSentimentDataStore(ctx.db)
      store.ingestConversations([
        {
          conversation_id: "conv-db-1",
          account: "hisensesentimentanalysis",
          date: "2026-05-20 09:00:00",
          agent: "Bob",
          team: "Tier 1",
          phone: "5551234567",
          sentiment: "negative",
          score: 0.2,
          frt: 65,
          agent_quality_score: 76,
        },
        {
          conversation_id: "conv-db-2",
          account: "hisensesentimentanalysis",
          date: "2026-05-21 10:00:00",
          agent: "Alice",
          team: "Tier 1",
          phone: "5559998888",
          sentiment: "positive",
          score: 0.8,
          frt: 12,
          agent_quality_score: 90,
        },
      ], {
        source: "sentimentSearch",
        account: "hisensesentimentanalysis",
        windowStart: WINDOW.start,
        windowEnd: WINDOW.end,
        timezone: "Asia/Shanghai",
      })
      store.ingestDetails([
        {
          conversation_id: "conv-db-1",
          account: "hisensesentimentanalysis",
          message: [
            { event: "user", text: "My number is 5551234567 and I am upset.", time: "00:00:05", label: "negative", score: 0.1 },
            { event: "agent", text: "Please wait.", time: "00:01:05", label: "neutral", score: 0.5 },
          ],
        },
      ], {
        source: "sentimentDetail",
        account: "hisensesentimentanalysis",
        windowStart: WINDOW.start,
        windowEnd: WINDOW.end,
        timezone: "Asia/Shanghai",
      })
      store.ingestFrtReport({
        account: "hisensesentimentanalysis",
        windowStart: WINDOW.start,
        windowEnd: WINDOW.end,
        raw: {
          sla_compliance_rate: 0.5,
          agv_response_time: 38.5,
          sla_breaches: 1,
        },
      })

      const rawRow = ctx.db
        .prepare("SELECT raw_json FROM sentiment_raw_conversations WHERE conversation_id = ?")
        .get("conv-db-1") as { raw_json: string } | undefined
      expect(rawRow?.raw_json).toContain("5551234567")

      const normalizedRow = ctx.db
        .prepare("SELECT phone_masked, phone_hash FROM sentiment_conversations WHERE conversation_id = ?")
        .get("conv-db-1") as { phone_masked: string; phone_hash: string } | undefined
      expect(normalizedRow?.phone_masked).toBe("******67")
      expect(normalizedRow?.phone_hash).toHaveLength(64)

      const provider = store.createProvider()
      const metrics = await provider.queryMetrics({
        window: WINDOW,
        scope: { account: "hisensesentimentanalysis" },
        query_type: "ranking",
        metrics: ["conversation_count", "negative_rate"],
      }, {
        runId: "run-1",
        threadId: "thread-1",
        account: "hisensesentimentanalysis",
        toolCall: { id: "call-1", name: "query_metrics", input: {} },
      })
      expect(metrics.status).toBe("ready")
      expect(metrics.data).toMatchObject({
        overview: {
          conversationCount: 2,
          negativeRate: 0.5,
          frtSlaComplianceRate: 0.5,
        },
      })

      const conversations = await provider.queryConversations({
        window: WINDOW,
        scope: { account: "hisensesentimentanalysis" },
        mode: "risk_samples",
      }, {
        runId: "run-1",
        threadId: "thread-1",
        account: "hisensesentimentanalysis",
        toolCall: { id: "call-2", name: "query_conversations", input: {} },
      })
      expect(conversations.evidence).toEqual([
        expect.objectContaining({
          conversationId: "conv-db-1",
          text: "My number is ********67 and I am upset.",
        }),
      ])
    } finally {
      ctx.cleanup()
    }
  })
})
