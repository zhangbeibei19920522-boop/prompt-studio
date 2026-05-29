import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import type { MonorepoSentimentConnector } from "@/lib/sentiment-agent/data-store"

async function setupIngestionTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-ingestion-"))
  process.chdir(tempDir)
  vi.resetModules()

  const { getDb } = await import("@/lib/db")
  const dataStoreModule = await import("@/lib/sentiment-agent/data-store")
  const db = getDb()
  const store = dataStoreModule.createSqliteSentimentDataStore(db)

  return {
    db,
    store,
    ...dataStoreModule,
    cleanup() {
      db.close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

describe("sentiment monorepo window ingestion", () => {
  it("builds a past-days validation window in the requested timezone", async () => {
    const ctx = await setupIngestionTest()
    try {
      expect(ctx.buildPastDaysWindow({
        now: "2026-05-27T09:30:00+08:00",
        days: 15,
        timezone: "Asia/Shanghai",
      })).toEqual({
        start: "2026-05-12T00:00:00+08:00",
        end: "2026-05-27T09:30:00+08:00",
        timezone: "Asia/Shanghai",
      })
    } finally {
      ctx.cleanup()
    }
  })

  it("fetches a window from monorepo APIs and persists raw plus cleaned data locally", async () => {
    const ctx = await setupIngestionTest()
    try {
      const calls: string[] = []
      const connector: MonorepoSentimentConnector = {
        async searchConversations(input) {
          calls.push(`search:${input.page}`)
          if (input.page === 1) {
            return {
              code: 1,
              data: {
                count: 2,
                list: [
                  {
                    conversation_id: "conv-15d-1",
                    account: "hisensesentimentanalysis",
                    date: "2026-05-20 09:00:00",
                    agent: "Bob",
                    team: "Tier 1",
                    sentiment: "negative",
                    score: 0.2,
                    frt: 62,
                    agent_quality_score: 77,
                  },
                ],
              },
            }
          }
          return {
            code: 1,
            data: {
              count: 2,
              list: [
                {
                  conversation_id: "conv-15d-2",
                  account: "hisensesentimentanalysis",
                  date: "2026-05-21 10:00:00",
                  agent: "Alice",
                  team: "Tier 1",
                  sentiment: "positive",
                  score: 0.8,
                  frt: 10,
                  agent_quality_score: 91,
                },
              ],
            },
          }
        },
        async getConversationDetail(input) {
          calls.push(`detail:${input.conversationId}`)
          return {
            code: 1,
            data: {
              conversation_id: input.conversationId,
              account: input.account,
              message: [
                { event: "user", text: `Evidence for ${input.conversationId}`, time: "00:00:05", label: "negative", score: 0.1 },
              ],
            },
          }
        },
        async getFrtReport() {
          calls.push("frt")
          return {
            code: 200,
            data: {
              sla_compliance_rate: 0.5,
              agv_response_time: 36,
              sla_breaches: 1,
            },
          }
        },
        async getAgentFrtReport() {
          calls.push("agent-frt")
          return { code: 200, data: [] }
        },
        async getAgentPerformance() {
          calls.push("agent-performance")
          return { code: 200, data: { data_list: [] } }
        },
        async getTeamPerformance() {
          calls.push("team-performance")
          return { code: 200, data: { data_list: [] } }
        },
      }

      const summary = await ctx.ingestMonorepoSentimentWindow({
        connector,
        store: ctx.store,
        account: "hisensesentimentanalysis",
        window: {
          start: "2026-05-12T00:00:00+08:00",
          end: "2026-05-27T09:30:00+08:00",
          timezone: "Asia/Shanghai",
        },
        pageSize: 1,
        conversationDetailLimit: 1,
        frtThresholdSeconds: 30,
      })

      expect(summary).toEqual({
        account: "hisensesentimentanalysis",
        windowStart: "2026-05-12T00:00:00+08:00",
        windowEnd: "2026-05-27T09:30:00+08:00",
        conversationCount: 2,
        detailCount: 1,
        frtReportFetched: true,
      })
      expect(calls).toEqual([
        "search:1",
        "search:2",
        "detail:conv-15d-1",
        "frt",
        "agent-frt",
        "agent-performance",
        "team-performance",
      ])
      expect((ctx.db.prepare("SELECT COUNT(*) AS count FROM sentiment_raw_conversations").get() as { count: number }).count).toBe(2)
      expect((ctx.db.prepare("SELECT COUNT(*) AS count FROM sentiment_conversations").get() as { count: number }).count).toBe(2)
      expect((ctx.db.prepare("SELECT COUNT(*) AS count FROM sentiment_turns").get() as { count: number }).count).toBe(1)
      expect((ctx.db.prepare("SELECT COUNT(*) AS count FROM sentiment_raw_reports").get() as { count: number }).count).toBe(4)
      expect((ctx.db.prepare("SELECT COUNT(*) AS count FROM sentiment_frt_reports").get() as { count: number }).count).toBe(1)
    } finally {
      ctx.cleanup()
    }
  })
})
