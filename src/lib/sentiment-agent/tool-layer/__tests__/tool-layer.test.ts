import { createDemoSentimentToolProviders, createSentimentToolLayer } from "@/lib/sentiment-agent/tool-layer"
import type {
  DataMetricsStoreProvider,
  KnowledgeEvidenceEngineProvider,
} from "@/lib/sentiment-agent/tool-layer"
import type { RuntimeToolContext } from "@/lib/sentiment-agent/runtime"

function runtimeContext(toolName: string, id = `call-${toolName}`): RuntimeToolContext {
  return {
    runId: "run-1",
    threadId: "thread-1",
    account: "hisensesentimentanalysis",
    toolCall: {
      id,
      name: toolName,
      input: { probe: toolName },
    },
  }
}

function createProviders() {
  const calls: string[] = []

  const dataStore: DataMetricsStoreProvider = {
    async queryMetrics(input) {
      calls.push(`queryMetrics:${String(input.probe)}`)
      return {
        status: "ready",
        summary: "Metrics are ready.",
        data: { negativeRate: 0.23 },
        dataFreshness: {
          source: "test_store",
          updatedAt: "2026-05-27T08:00:00+08:00",
        },
        limitations: [],
        nextSuggestions: ["query_conversations"],
        resultRef: "metric:test",
      }
    },
    async queryConversations(input) {
      calls.push(`queryConversations:${String(input.probe)}`)
      return {
        status: "ready",
        summary: "Evidence is ready.",
        data: [{ conversationId: "conv-1" }],
        evidence: [{ id: "ev-1", conversationId: "conv-1", text: "masked evidence" }],
        limitations: [],
        nextSuggestions: ["search_knowledge"],
        resultRef: "evidence:test",
      }
    },
  }

  const knowledgeEngine: KnowledgeEvidenceEngineProvider = {
    async searchKnowledge(input) {
      calls.push(`searchKnowledge:${String(input.probe)}`)
      return {
        status: "ready",
        summary: "Knowledge is ready.",
        data: [{ knowledgeId: "kn-1", title: "Rapport building" }],
        limitations: [],
        nextSuggestions: ["analyze_knowledge_match"],
        resultRef: "knowledge:test",
      }
    },
    async analyzeKnowledgeMatch(input) {
      calls.push(`analyzeKnowledgeMatch:${String(input.probe)}`)
      return {
        status: "ready",
        summary: "Knowledge matched evidence.",
        data: {
          matches: [{ ruleId: "kn-1", evidenceId: "ev-1" }],
          links: [{ knowledgeId: "kn-1", evidenceId: "ev-1" }],
        },
        limitations: [],
        nextSuggestions: ["generate_supervisor_guidance"],
        resultRef: "match:test",
      }
    },
    async generateSupervisorGuidance(input) {
      calls.push(`generateSupervisorGuidance:${String(input.probe)}`)
      return {
        status: "ready",
        summary: "Guidance is ready.",
        data: [{ action: "Coach on acknowledgement before process explanation." }],
        limitations: [],
        nextSuggestions: ["compose_answer"],
        resultRef: "guidance:test",
      }
    },
  }

  return { calls, dataStore, knowledgeEngine }
}

describe("createSentimentToolLayer", () => {
  it("exposes the five first-version sentiment tools", () => {
    const { dataStore, knowledgeEngine } = createProviders()

    const tools = createSentimentToolLayer({ dataStore, knowledgeEngine })

    expect(tools.map((tool) => tool.name)).toEqual([
      "query_metrics",
      "query_conversations",
      "search_knowledge",
      "analyze_knowledge_match",
      "generate_supervisor_guidance",
    ])
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(10)
    }
  })

  it("dispatches each runtime tool to the matching provider and preserves tool call identity", async () => {
    const { calls, dataStore, knowledgeEngine } = createProviders()
    const tools = createSentimentToolLayer({ dataStore, knowledgeEngine })

    for (const tool of tools) {
      const result = await tool.execute({ probe: tool.name }, runtimeContext(tool.name))
      expect(result.toolName).toBe(tool.name)
      expect(result.toolCallId).toBe(`call-${tool.name}`)
      expect(result.status).toBe("ready")
      expect(result.resultRef).toContain(":test")
    }

    expect(calls).toEqual([
      "queryMetrics:query_metrics",
      "queryConversations:query_conversations",
      "searchKnowledge:search_knowledge",
      "analyzeKnowledgeMatch:analyze_knowledge_match",
      "generateSupervisorGuidance:generate_supervisor_guidance",
    ])
  })

  it("adds customer-facing data request metadata when local metrics are unavailable", async () => {
    const { dataStore, knowledgeEngine } = createProviders()
    dataStore.queryMetrics = async () => ({
      status: "unavailable",
      summary: "No local metric window is available.",
      data: null,
      missingData: ["conversation_metrics", "frt_report"],
      limitations: ["The requested window has not been ingested."],
      nextSuggestions: [],
      fallbackAvailable: false,
    })

    const tools = createSentimentToolLayer({ dataStore, knowledgeEngine })
    const queryMetrics = tools.find((tool) => tool.name === "query_metrics")
    expect(queryMetrics).toBeDefined()

    const result = await queryMetrics!.execute({ probe: "missing" }, runtimeContext("query_metrics"))

    expect(result.status).toBe("unavailable")
    expect(result.dataRequest).toMatchObject({
      neededData: expect.arrayContaining([
        "会话列表数据，包含 conversation_id、时间、坐席、团队、客户线、情绪分、质量分",
        "FRT 报表数据，包含 SLA 达标率、平均 FRT、超时会话数",
      ]),
      sendTo: "Albert@cicada-speech.com",
    })
    expect(result.userMessage).toContain("Albert@cicada-speech.com")
    expect(result.userMessage).not.toContain("指标结果")
    expect(result.userMessage).not.toContain(["当前这个时间窗口的数据", "还没有完成接入或清洗"].join(""))
    expect(result.fallbackAvailable).toBe(false)
  })

  it("provides demo providers for the standalone Sentiment Agent demo", async () => {
    const { dataStore, knowledgeEngine } = createDemoSentimentToolProviders()
    const tools = createSentimentToolLayer({ dataStore, knowledgeEngine })

    const results = await Promise.all(
      tools.map((tool) => tool.execute({ probe: tool.name }, runtimeContext(tool.name)))
    )

    expect(results.map((result) => result.resultRef)).toEqual([
      "metric:demo:today",
      "evidence:demo:risk",
      "knowledge:demo:coaching",
      "match:demo:knowledge-evidence",
      "guidance:demo:supervisor",
    ])
    expect(results.every((result) => result.status === "ready")).toBe(true)
  })
})
