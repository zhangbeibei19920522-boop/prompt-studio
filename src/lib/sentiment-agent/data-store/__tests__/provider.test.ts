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
    expect(result.conversationWindows).toEqual([
      {
        conversationId: "conv-risk",
        agent: "Bob",
        turns: [
          {
            turnIndex: 0,
            speaker: "customer",
            textMasked: "My phone is ********67 and I waited too long.",
            timestamp: "00:00:05",
          },
          {
            turnIndex: 1,
            speaker: "agent",
            textMasked: "Please wait.",
            timestamp: "00:01:30",
          },
        ],
      },
    ])
  })

  it("orders risk samples by severity, not insertion time, so a truncated limit keeps the worst", async () => {
    const store = createInMemorySentimentDataStore()
    // 全部落在 WINDOW（5/27 上午）内，用小时区分插入序：时间最早的首响最低，时间最晚的首响最高。
    // 若截断前不排序，slice 会留下时间早的、漏掉最慢的。
    store.ingestConversations([
      {
        conversation_id: "conv-early-fast",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Early",
        team: "Tier 1",
        sentiment: "neutral",
        frt: 40,
      },
      {
        conversation_id: "conv-mid",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Mid",
        team: "Tier 1",
        sentiment: "neutral",
        frt: 120,
      },
      {
        conversation_id: "conv-late-slowest",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 10:00:00",
        agent: "Late",
        team: "Tier 1",
        sentiment: "neutral",
        frt: 140,
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryConversations({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      mode: "risk_samples",
      limit: 2,
    }, {
      runId: "run-sev",
      threadId: "thread-sev",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-sev", name: "query_conversations", input: {} },
    })

    const ids = (result.data as Array<{ conversationId: string }>).map((row) => row.conversationId)
    // conv-early-fast 时间最早但首响最低，被截断挤出；最慢的两条留下，最慢者排第一。
    expect(ids).toEqual(["conv-late-slowest", "conv-mid"])
    expect(ids).not.toContain("conv-early-fast")
  })

  it("ranks a high-FRT positive conversation above a low-FRT negative one when FRT dominates", async () => {
    const store = createInMemorySentimentDataStore()
    // 一通 140s 的 positive 长尾慢会话 vs 一通 35s 的 negative 会话。
    // 「最慢」语义下，140s 那条该排第一——验证 risk score 没被「负面标签」粗暴压过首响严重度。
    store.ingestConversations([
      {
        conversation_id: "conv-slow-positive",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Slow",
        team: "Tier 1",
        sentiment: "positive",
        frt: 140,
      },
      {
        conversation_id: "conv-fast-negative",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Fast",
        team: "Tier 1",
        sentiment: "negative",
        frt: 35,
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryConversations({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      mode: "risk_samples",
      limit: 5,
    }, {
      runId: "run-mix",
      threadId: "thread-mix",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-mix", name: "query_conversations", input: {} },
    })

    const ids = (result.data as Array<{ conversationId: string }>).map((row) => row.conversationId)
    // 140s 超时严重度（110 分）压过 35s+负面（5+60=65 分），最慢者浮顶。
    expect(ids[0]).toBe("conv-slow-positive")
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

  it("ranks agents ascending when sort.direction is asc", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "c1",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Slow",
        team: "Tier 1",
        sentiment: "neutral",
        frt: 200,
      },
      {
        conversation_id: "c2",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Fast",
        team: "Tier 1",
        sentiment: "neutral",
        frt: 10,
      },
      {
        conversation_id: "c3",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 10:00:00",
        agent: "Mid",
        team: "Tier 1",
        sentiment: "neutral",
        frt: 60,
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "ranking",
      metrics: ["frt_avg_response_time_seconds"],
      sort: { metric: "frt_avg_response_time_seconds", direction: "asc" },
      limit: 10,
    }, {
      runId: "run-asc",
      threadId: "thread-asc",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-asc", name: "query_metrics", input: {} },
    })

    expect(result.status).toBe("ready")
    const ranking = (result.data as { agentRanking: { agent: string }[] }).agentRanking
    expect(ranking.map((row) => row.agent)).toEqual(["Fast", "Mid", "Slow"])

    // 回归：按首响排序的问题，每个坐席的平均首响秒数必须登记为 grounded fact，
    // 否则 LLM 写"Slow 平均首响 200 秒"会被 grounding 判幻觉 → 退兜底。
    const facts = result.groundedFacts ?? []
    const slowFrt = facts.find((f) => f.label === "Slow.frt_avg_response_time_seconds")
    expect(slowFrt).toMatchObject({ kind: "number", value: 200 })
    expect(facts.find((f) => f.label === "Fast.frt_avg_response_time_seconds")).toMatchObject({ value: 10 })
  })

  it("filters agents by structured_filters.thresholds before ranking", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      {
        conversation_id: "v1",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "High",
        sentiment: "neutral",
      },
      {
        conversation_id: "v2",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:30:00",
        agent: "High",
        sentiment: "neutral",
      },
      {
        conversation_id: "v3",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "High",
        sentiment: "neutral",
      },
      {
        conversation_id: "v4",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 10:00:00",
        agent: "Low",
        sentiment: "neutral",
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    const result = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "ranking",
      metrics: ["conversation_count"],
      sort: { metric: "conversation_count", direction: "desc" },
      structured_filters: {
        thresholds: [{ metric: "conversation_count", op: "gte", value: 2 }],
      },
      limit: 10,
    }, {
      runId: "run-thresh",
      threadId: "thread-thresh",
      account: "hisensesentimentanalysis",
      toolCall: { id: "call-thresh", name: "query_metrics", input: {} },
    })

    expect(result.status).toBe("ready")
    const ranking = (result.data as { agentRanking: { agent: string; conversationCount: number }[] }).agentRanking
    expect(ranking.map((row) => row.agent)).toEqual(["High"])
  })

  it("recomputes FRT breach rate when query_overrides.frt_breach_threshold_seconds is set", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      // 三通会话首响 25/45/120 秒
      {
        conversation_id: "f1",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 08:00:00",
        agent: "Bob",
        sentiment: "neutral",
        frt: 25,
      },
      {
        conversation_id: "f2",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 09:00:00",
        agent: "Bob",
        sentiment: "neutral",
        frt: 45,
      },
      {
        conversation_id: "f3",
        account: "hisensesentimentanalysis",
        date: "2026-05-27 10:00:00",
        agent: "Bob",
        sentiment: "neutral",
        frt: 120,
      },
    ])

    const provider = createSentimentDataStoreProvider(store)
    // 默认 30 秒：45 和 120 算超时 → 2/3
    const def = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "ranking",
      metrics: ["agent_frt_breach_rate"],
      sort: { metric: "agent_frt_breach_rate", direction: "desc" },
      limit: 10,
    }, {
      runId: "run-def", threadId: "t-def", account: "hisensesentimentanalysis",
      toolCall: { id: "c-def", name: "query_metrics", input: {} },
    })
    expect(def.status).toBe("ready")
    const defRow = (def.data as { agentRanking: { frtBreachRate: number }[] }).agentRanking[0]
    expect(defRow.frtBreachRate).toBeCloseTo(0.667, 2)

    // 60 秒覆写：只有 120 算超时 → 1/3
    const overridden = await provider.queryMetrics({
      window: WINDOW,
      scope: { account: "hisensesentimentanalysis" },
      query_type: "ranking",
      metrics: ["agent_frt_breach_rate"],
      sort: { metric: "agent_frt_breach_rate", direction: "desc" },
      query_overrides: { frt_breach_threshold_seconds: 60 },
      limit: 10,
    }, {
      runId: "run-over", threadId: "t-over", account: "hisensesentimentanalysis",
      toolCall: { id: "c-over", name: "query_metrics", input: {} },
    })
    expect(overridden.status).toBe("ready")
    const overRow = (overridden.data as { agentRanking: { frtBreachRate: number }[] }).agentRanking[0]
    expect(overRow.frtBreachRate).toBeCloseTo(0.333, 2)

    // naturalSummary 应该写出生效阈值并标"用户本次配置"
    expect(overridden.naturalSummary).toContain("60 秒")
    expect(overridden.naturalSummary).toContain("用户本次配置")
  })
})
