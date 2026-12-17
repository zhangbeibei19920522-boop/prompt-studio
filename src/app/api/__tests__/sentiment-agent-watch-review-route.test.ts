import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { vi } from "vitest"

async function setupReviewRouteTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-review-route-"))
  process.chdir(tempDir)
  vi.resetModules()

  const reviewRoute = await import("@/app/api/sentiment-agent/watches/[id]/review/route")
  const dataStoreModule = await import("@/lib/sentiment-agent/data-store")
  const watchesStore = await import("@/lib/sentiment-agent/data-store/watches-store")
  const dbModule = await import("@/lib/db")
  const db = dbModule.getDb()
  const store = dataStoreModule.createSqliteSentimentDataStore(db)

  return {
    ...reviewRoute,
    ...watchesStore,
    store,
    cleanup() {
      db.close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

function reviewRequest(): Request {
  return new Request("http://localhost/api/sentiment-agent/watches/x/review", { method: "POST" })
}

describe("sentiment agent watch review route", () => {
  it("recomputes the metric, judges trend, and writes a checkpoint", async () => {
    const ctx = await setupReviewRouteTest()
    try {
      // 监控段内该坐席首响明显下降（基线 13.9 → ~4.5）。
      ctx.store.ingestConversations([
        { conversation_id: "c1", account: "hisensesentimentanalysis", date: "2026-05-28 09:00:00", agent: "White Kjell", team: "T1", sentiment: "neutral", frt: 4 },
        { conversation_id: "c2", account: "hisensesentimentanalysis", date: "2026-05-29 09:00:00", agent: "White Kjell", team: "T1", sentiment: "neutral", frt: 5 },
      ], {
        source: "sentimentSearch",
        account: "hisensesentimentanalysis",
        windowStart: "2026-05-27T00:00:00+08:00",
        windowEnd: "2026-06-10T23:59:59+08:00",
        timezone: "Asia/Shanghai",
      })

      const watch = ctx.createWatch({
        account: "hisensesentimentanalysis",
        targetName: "White Kjell",
        metric: "frt_avg_response_time_seconds",
        metricLabel: "平均首响时长",
        baselineValue: 13.9,
        baselineWindowEnd: "2026-05-26T23:59:59+08:00",
        period: "weekly",
      })

      const res = await ctx.POST(reviewRequest(), { params: Promise.resolve({ id: watch.id }) })
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.success).toBe(true)
      expect(json.data.trend).toBe("improved")
      expect(json.data.value).toBeCloseTo(4.5, 1)
      expect(typeof json.data.message).toBe("string")
      expect(json.data.message.length).toBeGreaterThan(0)

      // checkpoint 已落库到 watch 轨迹。
      const reloaded = ctx.getWatch(watch.id)
      expect(reloaded?.checkpoints).toHaveLength(1)
      expect(reloaded?.checkpoints[0].trend).toBe("improved")
      expect(reloaded?.nextCheckAt).not.toBe("")
    } finally {
      ctx.cleanup()
    }
  })

  it("returns 404 for an unknown watch id", async () => {
    const ctx = await setupReviewRouteTest()
    try {
      const res = await ctx.POST(reviewRequest(), { params: Promise.resolve({ id: "nope" }) })
      expect(res.status).toBe(404)
      const json = await res.json()
      expect(json.success).toBe(false)
    } finally {
      ctx.cleanup()
    }
  })

  it("formats a rate metric as a percentage and reviews one period (5/27~6/2)", async () => {
    const ctx = await setupReviewRouteTest()
    try {
      // 监控段内 White Kjell 全部不超时（frt < 30）→ 超时率 0%，相对基线 12.5% 改善。
      // 注意 6/5 这条落在首个 weekly 窗口（5/27~6/2）之外，用来验证窗口确实只取一周期。
      ctx.store.ingestConversations([
        { conversation_id: "r1", account: "hisensesentimentanalysis", date: "2026-05-28 09:00:00", agent: "White Kjell", team: "T1", sentiment: "neutral", frt: 4 },
        { conversation_id: "r2", account: "hisensesentimentanalysis", date: "2026-05-29 09:00:00", agent: "White Kjell", team: "T1", sentiment: "neutral", frt: 6 },
        { conversation_id: "r3", account: "hisensesentimentanalysis", date: "2026-06-05 09:00:00", agent: "White Kjell", team: "T1", sentiment: "negative", frt: 120 },
      ], {
        source: "sentimentSearch",
        account: "hisensesentimentanalysis",
        windowStart: "2026-05-27T00:00:00+08:00",
        windowEnd: "2026-06-10T23:59:59+08:00",
        timezone: "Asia/Shanghai",
      })

      const watch = ctx.createWatch({
        account: "hisensesentimentanalysis",
        targetName: "White Kjell",
        metric: "agent_frt_breach_rate",
        metricLabel: "坐席 FRT 超时率",
        baselineValue: 0.125,
        baselineWindowEnd: "2026-05-26T23:59:59+08:00",
        period: "weekly",
      })

      const res = await ctx.POST(reviewRequest(), { params: Promise.resolve({ id: watch.id }) })
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.success).toBe(true)
      // 回写消息按百分比呈现，绝不出现裸 ratio。
      expect(json.data.message).toContain("%")
      expect(json.data.message).toContain("12.5%")
      expect(json.data.message).not.toMatch(/从 0\.1 /)

      // 首个 weekly 复查窗口 = 5/27~6/2（不含 6/5 的超时会话）→ 当前超时率 0%，改善。
      const reloaded = ctx.getWatch(watch.id)
      expect(reloaded?.checkpoints).toHaveLength(1)
      expect(reloaded?.checkpoints[0].windowEnd).toBe("2026-06-02T23:59:59+08:00")
      expect(reloaded?.checkpoints[0].value).toBe(0)
      expect(reloaded?.checkpoints[0].trend).toBe("improved")
      expect(reloaded?.checkpoints[0].note).toContain("%")
    } finally {
      ctx.cleanup()
    }
  })
})
