import { createMonorepoSentimentConnector } from "@/lib/sentiment-agent/data-store"

describe("monorepo sentiment connector", () => {
  it("posts sentiment requests to the documented endpoints with token and session auth", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response(JSON.stringify({ code: 1, data: { list: [{ conversation_id: "conv-1" }], count: 1 } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })
    }

    const connector = createMonorepoSentimentConnector({
      baseUrl: "https://customer-portal.example.test",
      token: "test-token",
      sessionId: "test-session",
      fetcher,
    })

    const result = await connector.searchConversations({
      account: "hisensesentimentanalysis",
      windowStart: "2026-05-27T00:00:00+08:00",
      windowEnd: "2026-05-27T12:00:00+08:00",
      timezone: "Asia/Shanghai",
      page: 1,
      pageSize: 50,
    })

    expect(result.data.list).toEqual([{ conversation_id: "conv-1" }])
    expect(calls[0]?.url).toBe("https://customer-portal.example.test/api/sentimentSearch/")
    expect(calls[0]?.init.method).toBe("POST")
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: "Token test-token",
      Cookie: "sessionid=test-session",
      "Content-Type": "application/json",
    })
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      customer: "hisensesentimentanalysis",
      start_date: 1779811200,
      end_date: 1779854400,
      timezone: "Asia/Shanghai",
      page: 1,
      pagesize: 50,
    })
  })

  it("uses the documented detail and FRT endpoints", async () => {
    const urls: string[] = []
    const fetcher = async (url: string | URL | Request) => {
      urls.push(String(url))
      return new Response(JSON.stringify({ code: 200, data: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }

    const connector = createMonorepoSentimentConnector({
      baseUrl: "https://customer-portal.example.test/",
      token: "test-token",
      sessionId: "test-session",
      fetcher,
    })

    await connector.getConversationDetail({ account: "hisensesentimentanalysis", conversationId: "conv-1" })
    await connector.getAgentPerformance({ account: "hisensesentimentanalysis", windowStart: "2026-05-27T00:00:00+08:00", windowEnd: "2026-05-27T12:00:00+08:00" })
    await connector.getTeamPerformance({ account: "hisensesentimentanalysis", windowStart: "2026-05-27T00:00:00+08:00", windowEnd: "2026-05-27T12:00:00+08:00" })
    await connector.getFrtReport({ account: "hisensesentimentanalysis", windowStart: "2026-05-27T00:00:00+08:00", windowEnd: "2026-05-27T12:00:00+08:00", frtThresholdSeconds: 30 })
    await connector.getAgentFrtReport({ account: "hisensesentimentanalysis", windowStart: "2026-05-27T00:00:00+08:00", windowEnd: "2026-05-27T12:00:00+08:00", frtThresholdSeconds: 30 })

    expect(urls).toEqual([
      "https://customer-portal.example.test/api/sentimentDetail/",
      "https://customer-portal.example.test/api/agent_performance/",
      "https://customer-portal.example.test/api/team_performance/",
      "https://customer-portal.example.test/api/sentiment_frt_report/",
      "https://customer-portal.example.test/api/sentiment_agent_frt_report/",
    ])
  })
})
