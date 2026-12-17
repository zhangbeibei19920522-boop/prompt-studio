import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { vi } from "vitest"

async function setupRouteTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-watches-route-"))
  process.chdir(tempDir)
  vi.resetModules()

  const route = await import("@/app/api/sentiment-agent/watches/route")
  const dbModule = await import("@/lib/db")
  dbModule.getDb() // 触发建表

  return {
    ...route,
    cleanup() {
      dbModule.getDb().close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/sentiment-agent/watches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("sentiment agent watches route", () => {
  it("creates a watch and derives next check from period", async () => {
    const ctx = await setupRouteTest()
    try {
      const res = await ctx.POST(postRequest({
        account: "hisensesentimentanalysis",
        targetName: "White Kjell",
        metric: "frt_avg_response_time_seconds",
        metricLabel: "平均首响时长",
        baselineValue: 13.9,
        baselineWindowStart: "2026-05-11T00:00:00+08:00",
        baselineWindowEnd: "2026-05-26T23:59:59+08:00",
        period: "weekly",
        reason: "首响偏慢，跟进辅导效果",
      }))
      expect(res.status).toBe(201)
      const json = await res.json()
      expect(json.success).toBe(true)
      expect(json.data.targetName).toBe("White Kjell")
      expect(json.data.status).toBe("active")
      expect(json.data.baselineValue).toBe(13.9)
      // 基线末刻 5/26 + 7 天 = 6/2
      expect(json.data.nextCheckAt.startsWith("2026-06-02")).toBe(true)
    } finally {
      ctx.cleanup()
    }
  })

  it("rejects a create missing targetName or metric", async () => {
    const ctx = await setupRouteTest()
    try {
      const res = await ctx.POST(postRequest({ targetName: "X" }))
      expect(res.status).toBe(400)
      const json = await res.json()
      expect(json.success).toBe(false)
    } finally {
      ctx.cleanup()
    }
  })

  it("lists watches, filterable by status", async () => {
    const ctx = await setupRouteTest()
    try {
      await ctx.POST(postRequest({ targetName: "A", metric: "m1", period: "daily", baselineWindowEnd: "2026-05-26T00:00:00+08:00" }))
      await ctx.POST(postRequest({ targetName: "B", metric: "m2", period: "biweekly", baselineWindowEnd: "2026-05-26T00:00:00+08:00" }))

      const listRes = await ctx.GET(new Request("http://localhost/api/sentiment-agent/watches?account=hisensesentimentanalysis"))
      const listJson = await listRes.json()
      expect(listJson.success).toBe(true)
      expect(listJson.data).toHaveLength(2)

      const activeRes = await ctx.GET(new Request("http://localhost/api/sentiment-agent/watches?status=active"))
      const activeJson = await activeRes.json()
      expect(activeJson.data).toHaveLength(2)
    } finally {
      ctx.cleanup()
    }
  })
})
