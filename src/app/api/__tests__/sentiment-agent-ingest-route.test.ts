import fs from "node:fs"
import os from "node:os"
import path from "node:path"

async function withTempDatabase<T>(run: () => Promise<T>): Promise<T> {
  const originalCwd = process.cwd()
  const originalEnv = {
    baseUrl: process.env.SENTIMENT_MONOREPO_BASE_URL,
    token: process.env.SENTIMENT_MONOREPO_TOKEN,
    sessionId: process.env.SENTIMENT_MONOREPO_SESSIONID,
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentiment-ingest-route-"))
  process.chdir(tempDir)
  vi.resetModules()

  try {
    return await run()
  } finally {
    try {
      const { getDb } = await import("@/lib/db")
      getDb().close()
    } catch {
      // Some route branches return before opening SQLite.
    }
    if (originalEnv.baseUrl === undefined) delete process.env.SENTIMENT_MONOREPO_BASE_URL
    else process.env.SENTIMENT_MONOREPO_BASE_URL = originalEnv.baseUrl
    if (originalEnv.token === undefined) delete process.env.SENTIMENT_MONOREPO_TOKEN
    else process.env.SENTIMENT_MONOREPO_TOKEN = originalEnv.token
    if (originalEnv.sessionId === undefined) delete process.env.SENTIMENT_MONOREPO_SESSIONID
    else process.env.SENTIMENT_MONOREPO_SESSIONID = originalEnv.sessionId
    vi.unstubAllGlobals()
    vi.resetModules()
    process.chdir(originalCwd)
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

describe("sentiment agent ingest route", () => {
  it("requires monorepo credentials before trying to fetch data", async () => {
    await withTempDatabase(async () => {
      delete process.env.SENTIMENT_MONOREPO_BASE_URL
      delete process.env.SENTIMENT_MONOREPO_TOKEN
      delete process.env.SENTIMENT_MONOREPO_SESSIONID

      const { POST } = await import("@/app/api/sentiment-agent/ingest/route")
      const response = await POST(
        new Request("http://localhost/api/sentiment-agent/ingest", {
          method: "POST",
          body: JSON.stringify({ now: "2026-05-27T09:30:00+08:00" }),
        })
      )

      const json = await response.json()
      expect(response.status).toBe(400)
      expect(json.success).toBe(false)
      expect(json.missingEnv).toEqual([
        "SENTIMENT_MONOREPO_BASE_URL",
        "SENTIMENT_MONOREPO_TOKEN",
        "SENTIMENT_MONOREPO_SESSIONID",
      ])
    })
  })

  it("ingests the default 15-day window into local SQLite", async () => {
    await withTempDatabase(async () => {
      process.env.SENTIMENT_MONOREPO_BASE_URL = "https://portal.example.com"
      process.env.SENTIMENT_MONOREPO_TOKEN = "token"
      process.env.SENTIMENT_MONOREPO_SESSIONID = "session"

      vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const requestUrl = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
        const requestBody = JSON.parse(String(init?.body ?? "{}")) as { page?: number; conversation_id?: string }
        const pathname = new URL(requestUrl).pathname

        if (pathname === "/api/sentimentSearch/") {
          return Response.json({
            code: 1,
            data: {
              count: 1,
              list: [
                {
                  conversation_id: "conv-route-1",
                  account: "hisensesentimentanalysis",
                  date: "2026-05-20 09:00:00",
                  agent: "Bob",
                  team: "Tier 1",
                  sentiment: "negative",
                  score: 0.2,
                  frt: 62,
                },
              ],
            },
          })
        }

        if (pathname === "/api/sentimentDetail/") {
          return Response.json({
            code: 1,
            data: {
              conversation_id: requestBody.conversation_id,
              account: "hisensesentimentanalysis",
              message: [
                { event: "user", text: "My phone is 5551234567", time: "00:00:05", label: "negative", score: 0.1 },
              ],
            },
          })
        }

        if (pathname === "/api/sentiment_frt_report/") {
          return Response.json({
            code: 200,
            data: {
              sla_compliance_rate: 0.8,
              agv_response_time: 24,
              sla_breaches: 1,
            },
          })
        }

        return Response.json({ code: 200, data: [] })
      }))

      const { POST } = await import("@/app/api/sentiment-agent/ingest/route")
      const response = await POST(
        new Request("http://localhost/api/sentiment-agent/ingest", {
          method: "POST",
          body: JSON.stringify({
            now: "2026-05-27T09:30:00+08:00",
            pageSize: 1,
            maxPages: 1,
            conversationDetailLimit: 1,
          }),
        })
      )

      const json = await response.json()
      expect(response.status).toBe(200)
      expect(json.success).toBe(true)
      expect(json.data.window).toEqual({
        start: "2026-05-12T00:00:00+08:00",
        end: "2026-05-27T09:30:00+08:00",
        timezone: "Asia/Shanghai",
      })
      expect(json.data.summary.conversationCount).toBe(1)
      expect(json.data.summary.detailCount).toBe(1)

      const { getDb } = await import("@/lib/db")
      const db = getDb()
      expect((db.prepare("SELECT COUNT(*) AS count FROM sentiment_conversations").get() as { count: number }).count).toBe(1)
      expect((db.prepare("SELECT COUNT(*) AS count FROM sentiment_turns").get() as { count: number }).count).toBe(1)
      expect((db.prepare("SELECT COUNT(*) AS count FROM sentiment_raw_reports").get() as { count: number }).count).toBe(4)
    })
  })
})
