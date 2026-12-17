import { describe, it, expect } from "vitest"

import { buildRuleJudgeMessages, parseJudgeVerdict } from "@/lib/sentiment-agent/diagnosis/evaluate-rules"
import type { TrainingRuleRecord } from "@/lib/sentiment-agent/data-store/training-rules-store"

const rule: TrainingRuleRecord = {
  id: "r1",
  knowledgeId: "verify_identity_before_account_change",
  category: "compliance",
  title: "Verify identity before account changes",
  ruleText: "The agent must verify identity before making account changes.",
  doActions: ["Ask for full name + order number"],
  avoidActions: ["Change details based only on a phone match"],
  riskTags: ["privacy_breach"],
  scenarioTags: ["account_change"],
  trainingTopic: "Identity verification",
  sourceDoc: "SOP.pdf",
  sourceSection: "3.2",
  sourcePage: 12,
  applicableScope: ["Tier 1"],
  severity: "high",
  confidence: "high",
  version: "2026-01-02",
  sourceFile: "compliance/verify-identity.md",
}

describe("buildRuleJudgeMessages", () => {
  it("includes the rule, do/avoid actions, and transcript", () => {
    const messages = buildRuleJudgeMessages(rule, "[conv-1#3] AGENT: Updated your address.")
    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe("system")
    const user = messages[1].content
    expect(user).toContain("Verify identity before account changes")
    expect(user).toContain("Ask for full name + order number")
    expect(user).toContain("Change details based only on a phone match")
    expect(user).toContain("[conv-1#3] AGENT: Updated your address.")
  })
})

describe("parseJudgeVerdict", () => {
  it("parses a fenced JSON verdict with violations", () => {
    const verdict = parseJudgeVerdict('```json\n{ "evaluated_turn_count": 5, "violation_count": 2, "confidence": 0.8, "violations": [{ "conversation_id": "conv-1", "turn_id": "conv-1#3", "quote": "Updated your address.", "reason": "No identity check." }] }\n```')
    expect(verdict.evaluatedTurnCount).toBe(5)
    expect(verdict.violationCount).toBe(2)
    expect(verdict.confidence).toBe(0.8)
    expect(verdict.samples).toHaveLength(1)
    expect(verdict.samples[0].conversationId).toBe("conv-1")
    expect(verdict.samples[0].turnId).toBe("conv-1#3")
  })

  it("returns a zero verdict on invalid JSON", () => {
    const verdict = parseJudgeVerdict("not json at all")
    expect(verdict.violationCount).toBe(0)
    expect(verdict.evaluatedTurnCount).toBe(0)
    expect(verdict.samples).toHaveLength(0)
  })

  it("clamps confidence to 0..1 and rounds negative counts to zero", () => {
    const verdict = parseJudgeVerdict('{ "evaluated_turn_count": -3, "violation_count": -1, "confidence": 5 }')
    expect(verdict.confidence).toBe(1)
    expect(verdict.violationCount).toBe(0)
    expect(verdict.evaluatedTurnCount).toBe(0)
  })

  it("caps samples at 5", () => {
    const violations = Array.from({ length: 8 }, (_, i) => ({
      conversation_id: `conv-${i}`,
      quote: `q${i}`,
      reason: `r${i}`,
    }))
    const verdict = parseJudgeVerdict(JSON.stringify({ evaluated_turn_count: 8, violation_count: 8, confidence: 0.5, violations }))
    expect(verdict.samples).toHaveLength(5)
  })
})
