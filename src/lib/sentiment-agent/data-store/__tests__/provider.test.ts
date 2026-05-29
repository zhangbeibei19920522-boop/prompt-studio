import {
  createInMemorySentimentDataStore,
  createSentimentDataStoreProvider,
} from "@/lib/sentiment-agent/data-store"

const WINDOW = {
  start: "2026-05-27T00:00:00+08:00",
  end: "2026-05-27T12:00:00+08:00",
  timezone: "Asia/Shanghai",
  granularity: "none",
}

describe("sentiment data store provider", () => {
  it("ingests cleaned conversations and returns overview plus agent ranking metrics", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "conv-1",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Bob",
        team: "Tier 1",
        sentiment: "negative",
        score: 0.2,
        frt: 61,
        agent_quality_score: 78,
      },
      {
        conversation_id: "conv-2",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Alice",
        team: "Tier 1",
        sentiment: "positive",
        score: 0.9,
        frt: 12,
        agent_quality_score: 92,
      },
      {
        conversation_id: "conv-3",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 10:00:00",
        agent: "Bob",
        team: "Tier 1",
        sentiment: "negative",
        score: 0.1,
        frt: 20,
        agent_quality_score: 82,
      },
    ])
    store.ingestFrtReport({
      account: "hisensesentimentanalysis",
      windowStart: WINDOW.start,
      windowEnd: WINDOW.end,
      raw: {
        sla_compliance_rate: 0.67,
        agv_response_time: 31,
        sla_breaches: 1,
      },
    })

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "ranking",
      metrics: ["conversation_count", "negative_rate", "service_quality_avg", "frt_sla_compliance_rate"],
      limit: 10,
    }, {
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-1", name: "query_metrics", input: {} },
    })

    expect(result.status).toBe("ready")
    expect(result.data).toMatchObject({
      overview: {
        conversationCount: 3,
        activeAgentCount: 2,
        negativeRate: 0.667,
        serviceQualityAvg: 84,
        frtSlaComplianceRate: 0.67,
        frtAvgResponseTimeSeconds: 31,
        frtSlaBreaches: 1,
      },
      agentRanking: [
        expect.objectContaining({
          agent: "Bob",
          conversationCount: 2,
          negativeRate: 1,
          serviceQualityAvg: 80,
          frtBreachRate: 0.5,
        }),
        expect.objectContaining({
          agent: "Alice",
          conversationCount: 1,
          negativeRate: 0,
          serviceQualityAvg: 92,
          frtBreachRate: 0,
        }),
      ],
    })
    expect(result.resultRef).toBe("metric:hisensesentimentanalysis:2026-05-27T00:00:00+08:00:2026-05-27T12:00:00+08:00:ranking")
  })

  it("returns risk conversations with masked evidence snippets", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "conv-risk",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Bob",
        team: "Tier 1",
        sentiment: "negative",
        phone: "5551234567",
        frt: 90,
      },
    ])
    store.ingestDetails([
      {
        conversation_id: "conv-risk",
        account: "hisensesentimentanalysis",
        message: [
          { event: "user", text: "My phone is 5551234567 and I waited too long.", time: "00:00:05", label: "negative", score: 0.1 },
          { event: "agent", text: "Please wait.", time: "00:01:30", label: "neutral", score: 0.5 },
        ],
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryConversations({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      mode: "risk_samples",
      limit: 5,
    }, {
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-2", name: "query_conversations", input: {} },
    })

    expect(result.status).toBe("ready")
    expect(result.data).toEqual([
      expect.objectContaining({
        conversationId: "conv-risk",
        agent: "Bob",
        riskTags: ["negative_emotion", "frt_breach"],
      }),
    ])
    expect(result.evidence).toEqual([
      expect.objectContaining({
        id: "ev:conv-risk:0",
        conversationId: "conv-risk",
        text: "My phone is ********67 and I waited too long.",
        evidenceType: "negative_sentiment",
      }),
    ])
  })

  it("marks risk conversations as partial and requests details when turns are missing", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "conv-risk-no-detail",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Bob",
        team: "Tier 1",
        sentiment: "negative",
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryConversations({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      mode: "risk_samples",
      limit: 5,
    }, {
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-no-detail", name: "query_conversations", input: {} },
    })

    expect(result.status).toBe("partial")
    expect(result.data).toEqual([
      expect.objectContaining({
        conversationId: "conv-risk-no-detail",
        agent: "Bob",
        riskTags: ["negative_emotion"],
      }),
    ])
    expect(result.evidence).toEqual([])
    expect(result.missingData).toEqual(["conversation_detail", "evidence_snippets"])
    expect(result.limitations).toContain("Conversation rows are available, but detail turns are missing.")
  })

  it("separates known agent count from active agents in the requested window", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "conv-today-1",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Bob",
        team: "Tier 1",
      },
      {
        conversation_id: "conv-today-2",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Alice",
        team: "Tier 1",
      },
      {
        conversation_id: "conv-yesterday",
        account: "hisensesentimentanalysis",
        date: "2026-05-26 09:00:00",
        agent: "Charlie",
        team: "Tier 1",
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "overview",
      metrics: ["known_agent_count", "active_agent_count", "conversation_count"],
    }, {
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-agent-count", name: "query_metrics", input: {} },
    })

    expect(result.status).toBe("ready")
    expect(result.data).toMatchObject({
      overview: {
        conversationCount: 2,
        activeAgentCount: 2,
        knownAgentCount: 3,
      },
    })
  })

  it("ranks agents by negative rate when the requested metric is negative_rate", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "conv-frt-risk",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Fast Negative Zero",
        team: "Tier 1",
        sentiment: "positive",
        frt: 90,
      },
      {
        conversation_id: "conv-negative-1",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Negative Leader",
        team: "Tier 1",
        sentiment: "negative",
        frt: 5,
      },
      {
        conversation_id: "conv-negative-2",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 10:00:00",
        agent: "Negative Leader",
        team: "Tier 1",
        sentiment: "positive",
        frt: 5,
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "ranking",
      metrics: ["negative_rate", "conversation_count"],
      limit: 10,
    }, {
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-negative-ranking", name: "query_metrics", input: {} },
    })

    expect(result.status).toBe("ready")
    expect(result.data).toMatchObject({
      agentRanking: [
        expect.objectContaining({
          agent: "Negative Leader",
          negativeRate: 0.5,
        }),
        expect.objectContaining({
          agent: "Fast Negative Zero",
          negativeRate: 0,
          frtBreachRate: 1,
        }),
      ],
    })
  })

  it("returns unavailable with concrete missing data when no cleaned conversations exist", async () => {
    const store = createInMemorySentimentDataStore()
    const provider = createSentimentDataStoreProvider(store)

    const result = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "overview",
      metrics: ["conversation_count"],
    }, {
      runId: "run-1",
      threadId: "thread-1",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-3", name: "query_metrics", input: {} },
    })

    expect(result).toMatchObject({
      status: "unavailable",
      summary: "No cleaned sentiment conversations are available for this window.",
      data: null,
      missingData: ["conversation_metrics", "conversation_list"],
      fallbackAvailable: false,
    })
  })
})
