import { describe, it, expect } from "vitest"

import { collectGroundedFactsFromData } from "@/lib/sentiment-agent/data-store/grounded-facts"

describe("collectGroundedFactsFromData", () => {
  it("extracts overview numbers with correct percent/number kinds", () => {
    const facts = collectGroundedFactsFromData({
      overview: {
        conversationCount: 4226,
        knownAgentCount: 33,
        negativeRate: 0.006,
        frtSlaComplianceRate: 0.91,
        frtAvgResponseTimeSeconds: 5.2,
      },
    })
    expect(facts).toContainEqual({ kind: "number", value: 4226, label: "conversation_count" })
    expect(facts).toContainEqual({ kind: "number", value: 33, label: "known_agent_count" })
    expect(facts).toContainEqual({ kind: "percent", value: 0.006, label: "negative_rate" })
    expect(facts).toContainEqual({ kind: "percent", value: 0.91, label: "frt_sla_compliance_rate" })
    // 秒数是 number，不是 percent —— 这是上一轮退兜底的根因字段
    expect(facts).toContainEqual({ kind: "number", value: 5.2, label: "frt_avg_response_time_seconds" })
  })

  it("prefixes per-agent ranking facts with the agent name", () => {
    const facts = collectGroundedFactsFromData({
      agentRanking: [
        { agent: "White Kjell", negativeRate: 0.008, frtBreachRate: 0.117, conversationCount: 120, avgFirstResponseTimeSeconds: 14 },
      ],
    })
    expect(facts).toContainEqual({ kind: "entity", value: "White Kjell", label: "agent" })
    expect(facts).toContainEqual({ kind: "percent", value: 0.008, label: "White Kjell.negative_rate" })
    expect(facts).toContainEqual({ kind: "percent", value: 0.117, label: "White Kjell.frt_breach_rate" })
    expect(facts).toContainEqual({ kind: "number", value: 120, label: "White Kjell.conversation_count" })
    // per-agent 平均首响秒数：number，带 agent 前缀
    expect(facts).toContainEqual({ kind: "number", value: 14, label: "White Kjell.frt_avg_response_time_seconds" })
  })

  it("treats *Rate / *rate fields as percent and counts as number", () => {
    const facts = collectGroundedFactsFromData({
      overview: { negativeRate: 0.23, conversationCount: 100, violationRate: 0.5 },
    })
    const negative = facts.find((f) => f.label === "negative_rate")
    const conv = facts.find((f) => f.label === "conversation_count")
    const violation = facts.find((f) => f.label === "violation_rate")
    expect(negative?.kind).toBe("percent")
    expect(conv?.kind).toBe("number")
    expect(violation?.kind).toBe("percent")
  })

  it("excludes id / timestamp / index numbers", () => {
    const facts = collectGroundedFactsFromData({
      rows: [
        { conversationId: "conv-1", turnIndex: 7, eventTimeLocalMs: 1716000000000, conversationCount: 3 },
      ],
    })
    // 序号、时间戳不抽
    expect(facts.some((f) => f.value === 7)).toBe(false)
    expect(facts.some((f) => f.value === 1716000000000)).toBe(false)
    // 真实计数抽
    expect(facts.some((f) => f.kind === "number" && f.value === 3)).toBe(true)
    // conversationId 作为 entity 抽
    expect(facts).toContainEqual({ kind: "entity", value: "conv-1", label: "conversation_id" })
  })

  it("does not over-exclude legitimate metric fields with ms/id/index substrings", () => {
    // 回归：裸后缀正则会误伤 forms/items/grid/priceIndex 这类合法指标
    const facts = collectGroundedFactsFromData({
      overview: { forms: 5, items: 12, grid: 3, priceIndex: 4.2, complaintItems: 8 },
    })
    expect(facts.some((f) => f.value === 5 && f.label === "forms")).toBe(true)
    expect(facts.some((f) => f.value === 12 && f.label === "items")).toBe(true)
    expect(facts.some((f) => f.value === 4.2 && f.label === "priceIndex")).toBe(true)
    expect(facts.some((f) => f.value === 8 && f.label === "complaintItems")).toBe(true)
  })

  it("skips window / dataFreshness meta subtrees", () => {
    const facts = collectGroundedFactsFromData({
      window: { start: "2026-05-12T00:00:00+08:00", granularityDays: 15 },
      dataFreshness: { updatedAtMs: 1716000000000, coverageCount: 99 },
      overview: { conversationCount: 10 },
    })
    expect(facts.some((f) => f.value === 15)).toBe(false)
    expect(facts.some((f) => f.value === 99)).toBe(false)
    expect(facts).toContainEqual({ kind: "number", value: 10, label: "conversation_count" })
  })

  it("dedupes identical kind+label+value", () => {
    const facts = collectGroundedFactsFromData({
      a: { conversationCount: 5 },
      b: { conversationCount: 5 },
    })
    expect(facts.filter((f) => f.label === "conversation_count" && f.value === 5)).toHaveLength(1)
  })

  it("does not extract numbers embedded in strings", () => {
    const facts = collectGroundedFactsFromData({
      overview: { note: "负面率 23% 偏高", conversationCount: 4 },
    })
    expect(facts.some((f) => f.value === 23)).toBe(false)
    expect(facts).toContainEqual({ kind: "number", value: 4, label: "conversation_count" })
  })

  it("returns empty for null / primitive input", () => {
    expect(collectGroundedFactsFromData(null)).toEqual([])
    expect(collectGroundedFactsFromData(42)).toEqual([])
    expect(collectGroundedFactsFromData("x")).toEqual([])
  })
})
