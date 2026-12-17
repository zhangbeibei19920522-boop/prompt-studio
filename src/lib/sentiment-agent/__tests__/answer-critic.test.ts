import { critiqueFinalAnswer } from "@/lib/sentiment-agent/answer-critic"
import type { AnswerContext } from "@/lib/sentiment-agent/runtime"
import type { AiProvider } from "@/types/ai"

function createProvider(response: string): AiProvider & { calls: string[] } {
  const calls: string[] = []
  return {
    async chat(messages) {
      calls.push(JSON.stringify(messages))
      return response
    },
    async *chatStream() {
      throw new Error("chatStream is not used by answer critic")
    },
    get calls() {
      return calls
    },
  } as AiProvider & { calls: string[] }
}

function createAnswerContext(overrides: Partial<AnswerContext> = {}): AnswerContext {
  return {
    userQuestion: "根据培训材料，Bob 有哪些服务问题？",
    metricResults: [],
    evidenceSet: [],
    evidenceRefs: [],
    knowledgeHits: [],
    knowledgeMatches: [],
    knowledgeEvidenceLinks: [],
    supervisorGuidance: [],
    citations: [],
    resultRefs: [],
    groundedFacts: [],
    limitations: [],
    missingRequirements: [],
    missingData: [],
    ...overrides,
  }
}

describe("critiqueFinalAnswer", () => {
  it("requires semantic rule checks when the analysis plan includes analyze_knowledge_match", async () => {
    const provider = createProvider(JSON.stringify({
      verdict: "sufficient",
      reason: "The answer is acceptable.",
    }))

    const result = await critiqueFinalAnswer({
      provider,
      userQuestion: "根据培训材料，Bob 有哪些服务问题？",
      finalAnswer: "结论：Bob 需要训练情绪安抚。",
      answerContext: createAnswerContext({
        evidenceSet: [{ conversationId: "conv-1", text: "I cannot help." }],
        knowledgeHits: [{ knowledgeId: "rule-1", title: "Acknowledge frustration" }],
      }),
      analysisPlan: {
        steps: ["Fetch evidence", "Find training rules", "Run semantic rule check"],
        toolStrategy: ["query_conversations", "search_knowledge", "analyze_knowledge_match"],
        successCriteria: ["Final answer must include semantic rule judgment."],
      },
    })

    expect(result.passed).toBe(false)
    expect(result.verdict).toBe("needs_more_tools")
    expect(result.reason).toBe("missing_planned_semantic_rule_check")
    expect(result.feedback).toContain("analyze_knowledge_match")
    expect(provider.calls).toHaveLength(0)
  })

  it("does not require semantic rule checks for cause analysis when evidence is already available", async () => {
    const provider = createProvider(JSON.stringify({
      verdict: "sufficient",
      reason: "The answer explains the negative drivers from evidence.",
    }))

    const result = await critiqueFinalAnswer({
      provider,
      userQuestion: "为什么 Allen 的负面率比较高？",
      finalAnswer: "Allen 的负面主要来自保修收据卡点和客户重复说明后没有得到清晰承接。",
      turnIntent: "cause_analysis",
      answerContext: createAnswerContext({
        metricResults: [{ agent: "Allen Revaldo", negativeRate: 0.024 }],
        evidenceSet: [{ conversationId: "conv-1", text: "I went through this three times." }],
      }),
      analysisPlan: {
        steps: ["Fetch metrics", "Fetch evidence", "Optionally check knowledge"],
        toolStrategy: ["query_metrics", "query_conversations", "analyze_knowledge_match"],
        successCriteria: ["Final answer must explain likely drivers with evidence."],
      },
    })

    expect(result.passed).toBe(true)
    expect(result.reason).toBe("The answer explains the negative drivers from evidence.")
    expect(provider.calls).toHaveLength(1)
  })
})
