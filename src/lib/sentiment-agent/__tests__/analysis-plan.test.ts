import { createAnalysisPlan } from "@/lib/sentiment-agent/analysis-plan"
import type { AiProvider } from "@/types/ai"

function createCapturingProvider(response: string): AiProvider & { calls: string[] } {
  const calls: string[] = []
  return {
    async chat(messages) {
      calls.push(JSON.stringify(messages))
      return response
    },
    async *chatStream() {
      throw new Error("chatStream is not used by analysis planner")
    },
    get calls() {
      return calls
    },
  } as AiProvider & { calls: string[] }
}

describe("createAnalysisPlan", () => {
  it("instructs the planner to use an evidence-to-knowledge semantic diagnosis path", async () => {
    const provider = createCapturingProvider(JSON.stringify({
      steps: ["Find evidence", "Check knowledge", "Judge rule fit"],
      tool_strategy: ["query_conversations", "search_knowledge", "analyze_knowledge_match"],
      success_criteria: ["Answer includes evidence and semantic judgment"],
    }))

    await createAnalysisPlan({
      provider,
      userQuestion: "根据培训材料，坐席们在哪些方面表现不好？",
      availableTools: [
        { name: "query_conversations", description: "Fetch conversation evidence" },
        { name: "search_knowledge", description: "Search training documents" },
        { name: "analyze_knowledge_match", description: "Judge rule fit" },
        { name: "generate_supervisor_guidance", description: "Generate coaching guidance" },
      ],
    })

    expect(provider.calls[0]).toContain("diagnosis, training, compliance")
    expect(provider.calls[0]).toContain("evidence")
    expect(provider.calls[0]).toContain("knowledge")
    expect(provider.calls[0]).toContain("semantic rule check")
    expect(provider.calls[0]).toContain("supervisor guidance")
  })

  it("separates root-cause analysis from compliance semantic checks", async () => {
    const provider = createCapturingProvider(JSON.stringify({
      steps: ["Fetch metrics", "Fetch evidence", "Explain cause"],
      tool_strategy: ["query_metrics", "query_conversations"],
      success_criteria: ["Answer explains the driver with evidence"],
    }))

    await createAnalysisPlan({
      provider,
      userQuestion: "为什么 Allen 的负面率比较高？",
      availableTools: [
        { name: "query_metrics", description: "Fetch metric breakdown" },
        { name: "query_conversations", description: "Fetch conversation evidence" },
        { name: "search_knowledge", description: "Search training documents" },
        { name: "analyze_knowledge_match", description: "Judge rule fit" },
      ],
    })

    expect(provider.calls[0]).toContain("Separate root-cause analysis from rule/compliance diagnosis")
    expect(provider.calls[0]).toContain("metrics -> conversation evidence -> business explanation")
    expect(provider.calls[0]).toContain("Use knowledge only when the question explicitly asks for SOP")
  })
})
