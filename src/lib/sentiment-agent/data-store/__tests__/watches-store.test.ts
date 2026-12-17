import fs from "node:fs"
import os from "node:os"
import path from "node:path"

async function setupWatchesTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-watches-"))
  process.chdir(tempDir)
  vi.resetModules()

  const dbModule = await import("@/lib/db")
  const store = await import("@/lib/sentiment-agent/data-store/watches-store")
  const db = dbModule.getDb()

  return {
    db,
    ...store,
    cleanup() {
      db.close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

const ACCOUNT = "hisensesentimentanalysis"

describe("sentiment watches store", () => {
  it("creates a watch and reads it back with defaults", async () => {
    const ctx = await setupWatchesTest()
    try {
      const created = ctx.createWatch({
        account: ACCOUNT,
        targetName: "White Kjell",
        metric: "frt_avg_response_time_seconds",
        metricLabel: "平均首响时长",
        baselineValue: 13.9,
        baselineWindowStart: "2026-05-11T00:00:00+08:00",
        baselineWindowEnd: "2026-05-26T23:59:59+08:00",
        period: "weekly",
        nextCheckAt: "2026-06-10T00:00:00+08:00",
        reason: "首响偏慢，值得跟进辅导效果",
        createdFromRunId: "run-1",
        threadId: "thread-1",
      })

      expect(created.id).toBeTruthy()
      expect(created.targetType).toBe("agent")
      expect(created.status).toBe("active")
      expect(created.baselineValue).toBe(13.9)
      expect(created.checkpoints).toEqual([])

      const fetched = ctx.getWatch(created.id)
      expect(fetched?.targetName).toBe("White Kjell")
      expect(fetched?.metricLabel).toBe("平均首响时长")
    } finally {
      ctx.cleanup()
    }
  })

  it("lists watches by account and status", async () => {
    const ctx = await setupWatchesTest()
    try {
      ctx.createWatch({ account: ACCOUNT, targetName: "A", metric: "m1" })
      const second = ctx.createWatch({ account: ACCOUNT, targetName: "B", metric: "m2" })
      ctx.updateWatch(second.id, { status: "paused" })

      expect(ctx.listWatches(ACCOUNT)).toHaveLength(2)
      expect(ctx.listWatches(ACCOUNT, "active")).toHaveLength(1)
      expect(ctx.listWatches(ACCOUNT, "paused")).toHaveLength(1)
      expect(ctx.listWatches("other-account")).toHaveLength(0)
    } finally {
      ctx.cleanup()
    }
  })

  it("returns only due active watches for the heartbeat", async () => {
    const ctx = await setupWatchesTest()
    try {
      // 已到期
      ctx.createWatch({ account: ACCOUNT, targetName: "due", metric: "m", nextCheckAt: "2026-06-01T00:00:00+08:00" })
      // 未到期
      ctx.createWatch({ account: ACCOUNT, targetName: "future", metric: "m", nextCheckAt: "2026-12-01T00:00:00+08:00" })
      // 到期但已暂停 → 不算
      const paused = ctx.createWatch({ account: ACCOUNT, targetName: "paused", metric: "m", nextCheckAt: "2026-06-01T00:00:00+08:00" })
      ctx.updateWatch(paused.id, { status: "paused" })

      const due = ctx.listDueWatches(ACCOUNT, "2026-06-10T00:00:00+08:00")
      expect(due.map((w) => w.targetName)).toEqual(["due"])
    } finally {
      ctx.cleanup()
    }
  })

  it("appends checkpoints as a trajectory and advances next check", async () => {
    const ctx = await setupWatchesTest()
    try {
      const watch = ctx.createWatch({
        account: ACCOUNT,
        targetName: "White Kjell",
        metric: "frt_avg_response_time_seconds",
        baselineValue: 13.9,
        nextCheckAt: "2026-06-03T00:00:00+08:00",
      })

      ctx.appendCheckpoint(watch.id, {
        value: 9.1, windowStart: "2026-05-27", windowEnd: "2026-06-03",
        checkedAt: "2026-06-03T00:00:00+08:00", trend: "improved",
      }, "2026-06-10T00:00:00+08:00")

      const after = ctx.appendCheckpoint(watch.id, {
        value: 4.4, windowStart: "2026-06-04", windowEnd: "2026-06-10",
        checkedAt: "2026-06-10T00:00:00+08:00", trend: "improved",
      }, "2026-06-17T00:00:00+08:00")

      expect(after?.checkpoints.map((c) => c.value)).toEqual([9.1, 4.4])
      expect(after?.nextCheckAt).toBe("2026-06-17T00:00:00+08:00")
    } finally {
      ctx.cleanup()
    }
  })

  it("deletes a watch", async () => {
    const ctx = await setupWatchesTest()
    try {
      const watch = ctx.createWatch({ account: ACCOUNT, targetName: "X", metric: "m" })
      expect(ctx.deleteWatch(watch.id)).toBe(true)
      expect(ctx.getWatch(watch.id)).toBeNull()
      expect(ctx.deleteWatch("nonexistent")).toBe(false)
    } finally {
      ctx.cleanup()
    }
  })
})
