import {
  buildVerifiedFacts,
  composeReviewMessage,
  isMessageGrounded,
  renderTemplateMessage,
} from "@/lib/sentiment-agent/monitoring/review-message"
import type { ReviewResult } from "@/lib/sentiment-agent/monitoring/review"
import type { WatchRecord } from "@/lib/sentiment-agent/data-store/watches-store"
import type { AiProvider } from "@/types/ai"

function makeWatch(overrides: Partial<WatchRecord> = {}): WatchRecord {
  return {
    id: "w1", account: "hisensesentimentanalysis", targetType: "agent",
    targetName: "White Kjell", metric: "frt_avg_response_time_seconds",
    metricLabel: "平均首响时长", baselineValue: 13.9,
    baselineWindowStart: "", baselineWindowEnd: "", period: "weekly",
    nextCheckAt: "", status: "active", reason: "", checkpoints: [],
    createdFromRunId: "", threadId: "", createdAt: "", updatedAt: "",
    ...overrides,
  }
}

function makeReview(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    value: 4.4, baselineValue: 13.9, trend: "improved", changePercent: -0.683,
    windowStart: "2026-05-27T00:00:00+08:00", windowEnd: "2026-06-10T23:59:59+08:00",
    checkedAt: "2026-06-10T12:00:00+08:00",
    ...overrides,
  }
}

function fakeProvider(reply: string): AiProvider {
  return { chat: async () => reply } as unknown as AiProvider
}

describe("renderTemplateMessage", () => {
  it("states baseline, current value, and trend with magnitude", () => {
    const facts = buildVerifiedFacts(makeWatch(), makeReview())
    const msg = renderTemplateMessage(facts)
    expect(msg).toContain("White Kjell")
    expect(msg).toContain("平均首响时长")
    expect(msg).toContain("13.9")
    expect(msg).toContain("4.4")
    expect(msg).toContain("改善")
    expect(msg).toContain("68%")
  })

  it("honestly states worsening without softening", () => {
    const facts = buildVerifiedFacts(
      makeWatch({ targetName: "Thompson Roshane", baselineValue: 10.8 }),
      makeReview({ value: 21.6, baselineValue: 10.8, trend: "worsened", changePercent: 1.0 })
    )
    const msg = renderTemplateMessage(facts)
    expect(msg).toContain("恶化")
    expect(msg).toContain("21.6")
  })
})

describe("isMessageGrounded", () => {
  const facts = buildVerifiedFacts(makeWatch(), makeReview())

  it("accepts a message that only uses verified numbers and correct direction", () => {
    expect(isMessageGrounded("White Kjell 首响从 13.9 秒降到 4.4 秒，改善约 68%。", facts)).toBe(true)
  })

  it("rejects a fabricated number", () => {
    expect(isMessageGrounded("White Kjell 首响从 13.9 秒降到 4.4 秒，改善约 90%。", facts)).toBe(false)
  })

  it("rejects a flipped trend direction", () => {
    expect(isMessageGrounded("White Kjell 首响出现恶化。", facts)).toBe(false)
  })

  it("accepts the honest difference value (降了约 9.5 秒)", () => {
    // baseline 13.9 − current 4.4 = 9.5，是对同一事实的如实复述，应放行。
    expect(isMessageGrounded("跟进了 White Kjell，首响降了约 9.5 秒，改善明显。", facts)).toBe(true)
  })

  it("accepts integer approximations of verified values (约 14 秒)", () => {
    // 13.9 说成「约 14」是合法约数。
    expect(isMessageGrounded("White Kjell 首响从约 14 秒降到约 4 秒，改善明显。", facts)).toBe(true)
  })

  it("still rejects a fabricated magnitude even with loosened numbers", () => {
    // 放宽后仍须拦住凭空数字：30 名坐席、第 1 名都不在事实里。
    expect(isMessageGrounded("White Kjell 改善约 68%，在 30 名坐席里排第 1。", facts)).toBe(false)
  })
})

describe("composeReviewMessage", () => {
  it("uses the LLM polish when it stays grounded", async () => {
    const result = await composeReviewMessage(makeWatch(), makeReview(), {
      provider: fakeProvider("White Kjell 的平均首响从 13.9 秒降到 4.4 秒，改善约 68%。"),
    })
    expect(result.source).toBe("llm")
  })

  it("appends the review-window footnote without breaking grounding", async () => {
    // 脚注在 grounding 校验之后拼接：复查区间日期出现在最终文案里，
    // 但不参与数字校验，故 LLM 路径不会被脚注里的日期数字误判成 template。
    const result = await composeReviewMessage(makeWatch(), makeReview(), {
      provider: fakeProvider("White Kjell 的平均首响从 13.9 秒降到 4.4 秒，改善约 68%。"),
    })
    expect(result.source).toBe("llm")
    expect(result.message).toContain("复查区间 05-27~06-10")
    expect(result.message).toContain("演示历史数据")
  })

  it("falls back to template when the LLM fabricates a number", async () => {
    const result = await composeReviewMessage(makeWatch(), makeReview(), {
      provider: fakeProvider("White Kjell 首响降到 4.4 秒，改善约 95%，超过团队所有 30 名坐席。"),
    })
    expect(result.source).toBe("template")
    expect(result.message).toContain("68%")
  })

  it("falls back to template when the LLM flips the direction", async () => {
    const result = await composeReviewMessage(makeWatch(), makeReview(), {
      provider: fakeProvider("White Kjell 首响恶化到 4.4 秒。"),
    })
    expect(result.source).toBe("template")
  })

  it("uses the template when no provider is available", async () => {
    const result = await composeReviewMessage(makeWatch(), makeReview(), {})
    expect(result.source).toBe("template")
  })

  it("uses the template for an unknown trend without calling the LLM", async () => {
    let called = false
    const provider = { chat: async () => { called = true; return "x" } } as unknown as AiProvider
    const result = await composeReviewMessage(
      makeWatch(),
      makeReview({ trend: "unknown", value: null, changePercent: null }),
      { provider }
    )
    expect(result.source).toBe("template")
    expect(called).toBe(false)
  })
})

describe("rate metrics are shown as percentages (not raw ratio)", () => {
  // White Kjell 超时率：基线 0.125（12.5%）→ 当前 0.023（2.3%），改善约 82%。
  function rateWatch() {
    return makeWatch({
      metric: "agent_frt_breach_rate",
      metricLabel: "坐席 FRT 超时率",
      baselineValue: 0.125,
    })
  }
  function rateReview() {
    return makeReview({ value: 0.023, baselineValue: 0.125, trend: "improved", changePercent: -0.816 })
  }

  it("renders the template with percent values, never the raw 0.1 / 0", () => {
    const facts = buildVerifiedFacts(rateWatch(), rateReview())
    const msg = renderTemplateMessage(facts)
    expect(msg).toContain("12.5%")
    expect(msg).toContain("2.3%")
    expect(msg).toContain("改善")
    expect(msg).not.toMatch(/从 0\.1 /)
    expect(msg).not.toMatch(/变为 0[，。]/)
  })

  it("grounds a percent-phrased LLM message (12.5% → 2.3%, 改善 82%)", () => {
    const facts = buildVerifiedFacts(rateWatch(), rateReview())
    expect(isMessageGrounded("White Kjell 超时率从 12.5% 降到 2.3%，改善约 82%。", facts)).toBe(true)
  })

  it("grounds a 'percentage points dropped' phrasing (降了约 10 个百分点)", () => {
    // 12.5% − 2.3% = 10.2 个百分点，是对同一事实的如实复述。
    const facts = buildVerifiedFacts(rateWatch(), rateReview())
    expect(isMessageGrounded("跟进了 White Kjell，超时率降了约 10 个百分点，改善明显。", facts)).toBe(true)
  })

  it("still rejects a fabricated percentage even after loosening", () => {
    const facts = buildVerifiedFacts(rateWatch(), rateReview())
    expect(isMessageGrounded("White Kjell 超时率从 12.5% 降到 2.3%，改善约 95%。", facts)).toBe(false)
  })

  it("composeReviewMessage falls back to a percent-formatted template", async () => {
    // LLM 编造数字 → 回退模板，模板必须是百分比格式。
    const result = await composeReviewMessage(rateWatch(), rateReview(), {
      provider: fakeProvider("White Kjell 超时率骤降到 2.3%，改善高达 99%，全队第一。"),
    })
    expect(result.source).toBe("template")
    expect(result.message).toContain("12.5%")
    expect(result.message).toContain("2.3%")
  })
})
