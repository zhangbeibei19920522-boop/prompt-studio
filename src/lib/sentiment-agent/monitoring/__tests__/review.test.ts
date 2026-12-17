import { createInMemorySentimentDataStore } from "@/lib/sentiment-agent/data-store/store"
import { determineTrend, reviewWatch } from "@/lib/sentiment-agent/monitoring/review"
import type { WatchRecord } from "@/lib/sentiment-agent/data-store/watches-store"

function makeWatch(overrides: Partial<WatchRecord> = {}): WatchRecord {
  return {
    id: "watch-1",
    account: "hisensesentimentanalysis",
    targetType: "agent",
    targetName: "White Kjell",
    metric: "frt_avg_response_time_seconds",
    metricLabel: "平均首响时长",
    baselineValue: 13.9,
    baselineWindowStart: "2026-05-11T00:00:00+08:00",
    baselineWindowEnd: "2026-05-26T23:59:59+08:00",
    period: "weekly",
    nextCheckAt: "",
    status: "active",
    reason: "",
    checkpoints: [],
    createdFromRunId: "",
    threadId: "",
    createdAt: "2026-05-26T00:00:00+08:00",
    updatedAt: "2026-05-26T00:00:00+08:00",
    ...overrides,
  }
}

describe("determineTrend", () => {
  it("treats a drop in a lower-is-better metric as improvement", () => {
    const r = determineTrend(13.9, 4.4, "frt_avg_response_time_seconds")
    expect(r.trend).toBe("improved")
    expect(r.changePercent).toBeCloseTo(-0.683, 2)
  })

  it("treats a rise in a lower-is-better metric as worsening", () => {
    const r = determineTrend(10.8, 21.6, "frt_avg_response_time_seconds")
    expect(r.trend).toBe("worsened")
    expect(r.changePercent).toBeCloseTo(1.0, 2)
  })

  it("treats a rise in a higher-is-better metric as improvement", () => {
    expect(determineTrend(0.6, 0.9, "frt_sla_compliance_rate").trend).toBe("improved")
  })

  it("treats a small change within threshold as flat", () => {
    expect(determineTrend(13.9, 14.2, "frt_avg_response_time_seconds").trend).toBe("flat")
  })

  it("returns unknown when a value is missing", () => {
    expect(determineTrend(null, 4.4, "frt_avg_response_time_seconds").trend).toBe("unknown")
    expect(determineTrend(13.9, null, "frt_avg_response_time_seconds").trend).toBe("unknown")
  })

  it("returns unknown for a neutral metric (no good/bad direction)", () => {
    expect(determineTrend(100, 200, "conversation_count").trend).toBe("unknown")
  })
})

describe("reviewWatch (deterministic recompute in monitoring segment)", () => {
  it("reports improvement when the agent got faster", async () => {
    const store = createInMemorySentimentDataStore()
    // 监控段内 White Kjell 首响明显下降。
    store.ingestConversations([
      { conversation_id: "c1", account: "hisensesentimentanalysis", date: "2026-05-28 09:00:00", agent: "White Kjell", team: "T1", sentiment: "neutral", frt: 4 },
      { conversation_id: "c2", account: "hisensesentimentanalysis", date: "2026-05-29 09:00:00", agent: "White Kjell", team: "T1", sentiment: "neutral", frt: 5 },
    ])
    const review = await reviewWatch(makeWatch({ baselineValue: 13.9 }), {
      provider: store.createProvider(),
      now: "2026-06-10T12:00:00+08:00",
    })
    expect(review.trend).toBe("improved")
    expect(review.value).toBeCloseTo(4.5, 1)
  })

  it("reports worsening when the agent got slower", async () => {
    const store = createInMemorySentimentDataStore()
    store.ingestConversations([
      { conversation_id: "t1", account: "hisensesentimentanalysis", date: "2026-05-28 09:00:00", agent: "Thompson Roshane", team: "T1", sentiment: "neutral", frt: 21 },
      { conversation_id: "t2", account: "hisensesentimentanalysis", date: "2026-05-29 09:00:00", agent: "Thompson Roshane", team: "T1", sentiment: "neutral", frt: 22 },
    ])
    const review = await reviewWatch(makeWatch({ targetName: "Thompson Roshane", baselineValue: 10.8 }), {
      provider: store.createProvider(),
      now: "2026-06-10T12:00:00+08:00",
    })
    expect(review.trend).toBe("worsened")
    expect(review.value).toBeCloseTo(21.5, 1)
  })

  it("returns unknown value when the agent has no data in the monitoring window", async () => {
    const store = createInMemorySentimentDataStore()
    const review = await reviewWatch(makeWatch(), {
      provider: store.createProvider(),
      now: "2026-06-10T12:00:00+08:00",
    })
    expect(review.value).toBeNull()
    expect(review.trend).toBe("unknown")
  })
})

describe("reviewWatch window rolls forward by period", () => {
  it("first weekly review covers one period after the baseline window (5/27~6/2)", async () => {
    const store = createInMemorySentimentDataStore()
    const review = await reviewWatch(makeWatch({ period: "weekly", checkpoints: [] }), {
      provider: store.createProvider(),
      now: "2026-06-11T01:00:00+08:00",
    })
    expect(review.windowStart).toBe("2026-05-27T00:00:00+08:00")
    expect(review.windowEnd).toBe("2026-06-02T23:59:59+08:00")
  })

  it("next review rolls to the period after the last checkpoint (6/3~6/9)", async () => {
    const store = createInMemorySentimentDataStore()
    const review = await reviewWatch(
      makeWatch({
        period: "weekly",
        checkpoints: [
          { value: 0.02, windowStart: "2026-05-27T00:00:00+08:00", windowEnd: "2026-06-02T23:59:59+08:00", checkedAt: "", trend: "improved" },
        ],
      }),
      { provider: store.createProvider(), now: "2026-06-11T01:00:00+08:00" }
    )
    expect(review.windowStart).toBe("2026-06-03T00:00:00+08:00")
    expect(review.windowEnd).toBe("2026-06-09T23:59:59+08:00")
  })

  it("caps the window end at the data ceiling (6/10) when a period would overshoot", async () => {
    const store = createInMemorySentimentDataStore()
    const review = await reviewWatch(
      makeWatch({
        period: "weekly",
        checkpoints: [
          { value: 0.02, windowStart: "2026-06-03T00:00:00+08:00", windowEnd: "2026-06-09T23:59:59+08:00", checkedAt: "", trend: "improved" },
        ],
      }),
      { provider: store.createProvider(), now: "2026-06-11T01:00:00+08:00" }
    )
    expect(review.windowStart).toBe("2026-06-10T00:00:00+08:00")
    expect(review.windowEnd).toBe("2026-06-10T23:59:59+08:00")
  })

  it("returns unknown when the window collapses past the data ceiling (data exhausted)", async () => {
    const store = createInMemorySentimentDataStore()
    const review = await reviewWatch(
      makeWatch({
        period: "weekly",
        checkpoints: [
          { value: 0.02, windowStart: "2026-06-10T00:00:00+08:00", windowEnd: "2026-06-10T23:59:59+08:00", checkedAt: "", trend: "improved" },
        ],
      }),
      { provider: store.createProvider(), now: "2026-06-11T01:00:00+08:00" }
    )
    expect(review.value).toBeNull()
    expect(review.trend).toBe("unknown")
  })
})
