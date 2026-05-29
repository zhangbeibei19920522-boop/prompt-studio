import type {
  DataMetricsStoreProvider,
  KnowledgeEvidenceEngineProvider,
} from "./types"
import { createKnowledgeEvidenceEngineProvider } from "@/lib/sentiment-agent/knowledge-engine"

const DEMO_EVIDENCE_SET = [
  {
    id: "ev-demo-1",
    conversationId: "conv-demo-1001",
    agent: "Bob",
    text: "Customer waited for the first response and repeated the same request.",
    riskTags: ["frt_breach", "waiting_time_escalation"],
    scenarioTags: ["delayed_response", "negative_sentiment"],
  },
  {
    id: "ev-demo-2",
    conversationId: "conv-demo-1002",
    agent: "Alice",
    text: "Agent explained the policy but did not acknowledge the customer's frustration.",
    riskTags: ["lack_of_empathy"],
    scenarioTags: ["complaint", "negative_sentiment"],
  },
]

const DEMO_KNOWLEDGE_QUERY = {
  query: "FRT timeout acknowledgement empathy escalation coaching",
  risk_tags: ["frt_breach", "lack_of_empathy"],
  scenario_tags: ["delayed_response", "complaint", "negative_sentiment"],
  limit: 5,
}

export function createDemoSentimentToolProviders(): {
  dataStore: DataMetricsStoreProvider
  knowledgeEngine: KnowledgeEvidenceEngineProvider
} {
  const knowledgeEngine = createKnowledgeEvidenceEngineProvider()

  return {
    dataStore: {
      async queryMetrics(input, context) {
        return {
          status: "ready",
          summary: "Demo metrics show Bob and Alice as the highest attention agents today.",
          naturalSummary: [
            "- 范围：今天，共 248 通会话，整体负面率 14%、服务质量均分 86、FRT 达标率 91%。",
            "- TopN：1. Bob（负面率 23%，FRT 超时率 18%）；2. Alice（负面率 16%，FRT 超时率 9%）；3. Chris（负面率 11%，FRT 超时率 4%）。",
          ].join("\n"),
          groundedFacts: [
            { kind: "number", value: 248, label: "conversation_count" },
            { kind: "percent", value: 0.14, label: "negative_rate" },
            { kind: "number", value: 86, label: "service_quality_avg" },
            { kind: "percent", value: 0.91, label: "frt_sla_compliance_rate" },
            { kind: "entity", value: "Bob", label: "agent" },
            { kind: "entity", value: "Alice", label: "agent" },
            { kind: "entity", value: "Chris", label: "agent" },
            { kind: "percent", value: 0.23, label: "Bob.negative_rate" },
            { kind: "percent", value: 0.18, label: "Bob.frt_breach_rate" },
            { kind: "percent", value: 0.16, label: "Alice.negative_rate" },
            { kind: "percent", value: 0.09, label: "Alice.frt_breach_rate" },
            { kind: "percent", value: 0.11, label: "Chris.negative_rate" },
            { kind: "percent", value: 0.04, label: "Chris.frt_breach_rate" },
          ],
          data: {
            account: context.account,
            query: input,
            overview: {
              conversationCount: 248,
              negativeRate: 0.14,
              qualityScore: 86,
              frtSlaComplianceRate: 0.91,
            },
            agentRanking: [
              { agent: "Bob", negativeRate: 0.23, qualityScore: 84, frtTimeoutRate: 0.18 },
              { agent: "Alice", negativeRate: 0.16, qualityScore: 82, frtTimeoutRate: 0.09 },
              { agent: "Chris", negativeRate: 0.11, qualityScore: 90, frtTimeoutRate: 0.04 },
            ],
          },
          dataFreshness: {
            source: "demo_data_store",
            updatedAt: "2026-05-27T08:00:00+08:00",
            windowStart: "2026-05-27T00:00:00+08:00",
            windowEnd: "2026-05-27T23:59:59+08:00",
            coverage: "demo window",
          },
          limitations: ["当前为 Demo 数据，后续由 Data & Metrics Store 接入 monorepo 清洗结果。"],
          nextSuggestions: ["query_conversations", "search_knowledge"],
          resultRef: "metric:demo:today",
        }
      },
      async queryConversations() {
        return {
          status: "ready",
          summary: "Two demo evidence snippets were found for high-risk conversations.",
          naturalSummary: "- 今天找到 2 通风险会话，涉及 Bob、Alice，已脱敏可引用片段 2 条。",
          groundedFacts: [
            { kind: "number", value: 2, label: "risk_conversation_count" },
            { kind: "entity", value: "Bob", label: "agent" },
            { kind: "entity", value: "Alice", label: "agent" },
            { kind: "entity", value: "conv-demo-1001", label: "conversation_id" },
            { kind: "entity", value: "conv-demo-1002", label: "conversation_id" },
          ],
          data: [
            { conversationId: "conv-demo-1001", agent: "Bob", rootCause: "FRT timeout" },
            { conversationId: "conv-demo-1002", agent: "Alice", rootCause: "unclear escalation" },
          ],
          evidence: [
            {
              ...DEMO_EVIDENCE_SET[0],
            },
            {
              ...DEMO_EVIDENCE_SET[1],
            },
          ],
          limitations: [],
          nextSuggestions: ["search_knowledge"],
          resultRef: "evidence:demo:risk",
        }
      },
    },
    knowledgeEngine: {
      async searchKnowledge(input, context) {
        const result = await knowledgeEngine.searchKnowledge({
          ...DEMO_KNOWLEDGE_QUERY,
          ...input,
        }, context)
        return {
          ...result,
          resultRef: "knowledge:demo:coaching",
        }
      },
      async analyzeKnowledgeMatch(input, context) {
        const knowledge = await knowledgeEngine.searchKnowledge(DEMO_KNOWLEDGE_QUERY, context)
        const result = await knowledgeEngine.analyzeKnowledgeMatch({
          ...input,
          knowledge_hits: knowledge.data,
          evidence_set: DEMO_EVIDENCE_SET,
        }, context)
        return {
          ...result,
          resultRef: "match:demo:knowledge-evidence",
        }
      },
      async generateSupervisorGuidance(input, context) {
        const knowledge = await knowledgeEngine.searchKnowledge(DEMO_KNOWLEDGE_QUERY, context)
        const match = await knowledgeEngine.analyzeKnowledgeMatch({
          knowledge_hits: knowledge.data,
          evidence_set: DEMO_EVIDENCE_SET,
        }, context)
        const matchData = typeof match.data === "object" && match.data !== null
          ? match.data as { matches?: unknown[]; links?: unknown[] }
          : {}
        const result = await knowledgeEngine.generateSupervisorGuidance({
          ...input,
          knowledge_matches: matchData.matches ?? [],
          knowledge_evidence_links: matchData.links ?? [],
          evidence_set: DEMO_EVIDENCE_SET,
        }, context)
        return {
          ...result,
          resultRef: "guidance:demo:supervisor",
        }
      },
    },
  }
}
