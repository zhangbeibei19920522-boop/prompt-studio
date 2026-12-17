import { classifyTurnContract } from "@/lib/sentiment-agent/planner/turn-contract"
import type { PlannerRuntimeContext } from "@/lib/sentiment-agent/planner"

const contextWithAllen: PlannerRuntimeContext = {
  now: "2026-05-26T15:58:41+08:00",
  timezone: "Asia/Shanghai",
  defaultAccount: "hisensesentimentanalysis",
  threadContext: {
    lastScope: {
      account: "hisensesentimentanalysis",
      team: null,
      agent: "Allen Revaldo",
    },
    focusEntity: {
      type: "agent",
      name: "Allen Revaldo",
    },
  },
}

describe("classifyTurnContract", () => {
  it("inherits the previous agent for pronoun follow-ups", () => {
    const contract = classifyTurnContract({
      question: "他属于哪个 team？",
      rawInput: { metric_intent: "team lookup" },
      context: contextWithAllen,
    })

    expect(contract.intent).toBe("agent_attribute")
    expect(contract.scopeMode).toBe("inherit_focus")
    expect(contract.evidenceMode).toBe("metrics_only")
  })

  it("clears the previous agent for global agent-list questions", () => {
    const contract = classifyTurnContract({
      question: "今天有哪些坐席有对话？",
      rawInput: { time_expression: "today", query_type: "overview" },
      context: contextWithAllen,
    })

    expect(contract.intent).toBe("metric_overview")
    expect(contract.scopeMode).toBe("global")
  })

  it("classifies cause analysis separately from compliance review", () => {
    const contract = classifyTurnContract({
      question: "为什么 Allen 的负面率比较高？",
      rawInput: { query_type: "breakdown" },
      context: contextWithAllen,
    })

    expect(contract.intent).toBe("cause_analysis")
    expect(contract.evidenceMode).toBe("conversation_evidence")
  })

  it("requires semantic rules only for compliance review questions", () => {
    const contract = classifyTurnContract({
      question: "哪些坐席有违规发言，都说了些什么？",
      rawInput: { query_type: "diagnosis" },
      context: contextWithAllen,
    })

    expect(contract.intent).toBe("compliance_review")
    expect(contract.scopeMode).toBe("global")
    expect(contract.evidenceMode).toBe("semantic_rule_check")
  })

  it("recognizes date context questions", () => {
    const contract = classifyTurnContract({
      question: "今天是哪天？",
      rawInput: {},
      context: contextWithAllen,
    })

    expect(contract.intent).toBe("date_context")
    expect(contract.scopeMode).toBe("none")
    expect(contract.timeMode).toBe("data_now")
  })
})
