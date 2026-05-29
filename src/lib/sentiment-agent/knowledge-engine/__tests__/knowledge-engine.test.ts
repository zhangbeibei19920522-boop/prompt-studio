import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createKnowledgeEvidenceEngineProvider, parseKnowledgeMarkdownAsset } from "@/lib/sentiment-agent/knowledge-engine"
import { createSentimentToolLayer } from "@/lib/sentiment-agent/tool-layer"
import type { DataMetricsStoreProvider } from "@/lib/sentiment-agent/tool-layer"
import type { RuntimeToolContext } from "@/lib/sentiment-agent/runtime"

function runtimeContext(toolName: string): RuntimeToolContext {
  return {
    runId: "run-knowledge",
    threadId: "thread-knowledge",
    account: "hisensesentimentanalysis",
    toolCall: {
      id: `call-${toolName}`,
      name: toolName,
      input: {},
    },
  }
}

async function createWikiFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sentiment-knowledge-"))
  await mkdir(join(root, "service-quality"), { recursive: true })
  await mkdir(join(root, "process"), { recursive: true })

  await writeFile(join(root, "service-quality", "rapid-rapport.md"), [
    "---",
    "knowledge_id: rapid_rapport_acknowledge_concern",
    "category: service_quality",
    "risk_tags:",
    "  - lack_of_empathy",
    "  - escalation_risk",
    "scenario_tags:",
    "  - complaint",
    "  - negative_sentiment",
    "training_topic: Rapport building and de-escalation",
    "source_doc: Rapid Rapport Building for Customer Success.pdf",
    "source_section: Acknowledge concern before resolution",
    "version: 2026-01-01",
    "---",
    "",
    "# Acknowledge Concern Before Resolution",
    "",
    "## Rule",
    "When customers show frustration, the agent should acknowledge the concern before moving into policy explanation or resolution steps.",
    "",
    "## Do",
    "- Restate the customer's concern.",
    "- Acknowledge the impact.",
    "- Then explain the next step.",
    "",
    "## Avoid",
    "- Jumping directly to policy language.",
  ].join("\n"))

  await writeFile(join(root, "process", "receipt-validation.md"), [
    "---",
    "knowledge_id: receipt_validation_policy",
    "category: process",
    "risk_tags:",
    "  - missing_documentation",
    "scenario_tags:",
    "  - warranty",
    "training_topic: Receipt validation",
    "source_doc: Receipt Validation -Updated version-01062026.pdf",
    "---",
    "",
    "# Receipt Validation",
    "",
    "This policy requires agents to validate receipt details before warranty decisions.",
  ].join("\n"))

  return root
}

const emptyDataStore: DataMetricsStoreProvider = {
  async queryMetrics() {
    throw new Error("queryMetrics is not used by these tests")
  },
  async queryConversations() {
    throw new Error("queryConversations is not used by these tests")
  },
}

describe("knowledge and evidence engine", () => {
  it("parses Markdown wiki frontmatter into a structured knowledge asset", () => {
    const asset = parseKnowledgeMarkdownAsset([
      "---",
      "knowledge_id: privacy_verification",
      "category: compliance",
      "risk_tags:",
      "  - privacy_risk",
      "scenario_tags:",
      "  - identity_verification",
      "training_topic: Identity verification",
      "source_doc: Customer Identity Verification & Data Privacy SOP.pdf",
      "---",
      "# Verify Identity Before Sharing Account Details",
      "## Rule",
      "Verify the customer before sharing account-specific information.",
      "## Do",
      "- Ask approved verification questions.",
      "## Avoid",
      "- Disclosing account details before verification.",
    ].join("\n"), "compliance/privacy.md")

    expect(asset).toMatchObject({
      knowledgeId: "privacy_verification",
      category: "compliance",
      title: "Verify Identity Before Sharing Account Details",
      trainingTopic: "Identity verification",
      sourceDoc: "Customer Identity Verification & Data Privacy SOP.pdf",
      sourceFile: "compliance/privacy.md",
      riskTags: ["privacy_risk"],
      scenarioTags: ["identity_verification"],
    })
    expect(asset.ruleText).toContain("Verify the customer")
    expect(asset.doActions).toEqual(["Ask approved verification questions."])
    expect(asset.avoidActions).toEqual(["Disclosing account details before verification."])
  })

  it("searches wiki assets and ranks tag/title matches above weaker body matches", async () => {
    const root = await createWikiFixture()
    try {
      const engine = createKnowledgeEvidenceEngineProvider({ wikiRootDir: root })

      const result = await engine.searchKnowledge({
        query: "agent skipped empathy and did not acknowledge frustration before policy explanation",
        risk_tags: ["lack_of_empathy"],
        scenario_tags: ["complaint"],
        limit: 5,
      }, runtimeContext("search_knowledge"))

      expect(result.status).toBe("ready")
      expect(result.resultRef).toMatch(/^knowledge:wiki_grep:/)
      expect(result.data).toEqual([
        expect.objectContaining({
          knowledgeId: "rapid_rapport_acknowledge_concern",
          title: "Acknowledge Concern Before Resolution",
          category: "service_quality",
          riskTags: ["lack_of_empathy", "escalation_risk"],
          sourceDoc: "Rapid Rapport Building for Customer Success.pdf",
        }),
        expect.objectContaining({
          knowledgeId: "receipt_validation_policy",
        }),
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("matches knowledge to evidence and generates traceable supervisor guidance", async () => {
    const root = await createWikiFixture()
    try {
      const engine = createKnowledgeEvidenceEngineProvider({ wikiRootDir: root })
      const search = await engine.searchKnowledge({
        query: "customer frustration lack of empathy policy explanation",
        risk_tags: ["lack_of_empathy"],
        scenario_tags: ["complaint"],
        limit: 3,
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        evidence_set: [
          {
            id: "ev-generic-negative",
            conversationId: "conv-demo-1001",
            text: "Customer waited for the first response and felt negative.",
            riskTags: ["frt_breach"],
            scenarioTags: ["negative_sentiment"],
          },
          {
            id: "ev-demo-2",
            conversationId: "conv-demo-1002",
            text: "Agent explained the policy but did not acknowledge the customer's frustration.",
            riskTags: ["lack_of_empathy"],
            scenarioTags: ["complaint"],
          },
        ],
      }, runtimeContext("analyze_knowledge_match"))

      expect(match.status).toBe("ready")
      expect(match.data).toMatchObject({
        matches: [
          expect.objectContaining({
            knowledgeId: "rapid_rapport_acknowledge_concern",
            evidenceRefs: ["ev-demo-2"],
            trainingTopic: "Rapport building and de-escalation",
          }),
        ],
        links: [
          expect.objectContaining({
            knowledgeId: "rapid_rapport_acknowledge_concern",
            evidenceId: "ev-demo-2",
            matchType: "training_topic",
          }),
        ],
      })

      const guidance = await engine.generateSupervisorGuidance({
        knowledge_matches: (match.data as { matches: unknown[] }).matches,
        knowledge_evidence_links: (match.data as { links: unknown[] }).links,
        evidence_set: [
          {
            id: "ev-demo-2",
            conversationId: "conv-demo-1002",
            agent: "Alice",
            text: "Agent explained the policy but did not acknowledge the customer's frustration.",
          },
        ],
      }, runtimeContext("generate_supervisor_guidance"))

      expect(guidance.status).toBe("ready")
      expect(guidance.data).toEqual([
        expect.objectContaining({
          trainingTopic: "Rapport building and de-escalation",
          evidenceRefs: ["ev-demo-2"],
          sourceRefs: ["rapid_rapport_acknowledge_concern"],
          recommendedAction: expect.stringContaining("Alice"),
        }),
      ])
      expect(guidance.resultRef).toBe("guidance:knowledge-evidence")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("returns customer-facing fallback metadata through the tool layer when wiki assets are missing", async () => {
    const engine = createKnowledgeEvidenceEngineProvider({ wikiRootDir: join(tmpdir(), "missing-sentiment-wiki") })
    const tools = createSentimentToolLayer({ dataStore: emptyDataStore, knowledgeEngine: engine })
    const searchKnowledge = tools.find((tool) => tool.name === "search_knowledge")

    const result = await searchKnowledge!.execute({
      query: "privacy verification",
      limit: 3,
    }, runtimeContext("search_knowledge"))

    expect(result.status).toBe("partial")
    expect(result.missingData).toEqual(["knowledge_wiki", "knowledge_assets"])
    expect(result.dataRequest).toMatchObject({
      sendTo: "Albert@cicada-speech.com",
      neededData: expect.arrayContaining([
        "清洗后的 Markdown wiki 知识页，包含 knowledge_id、分类、标签、规则、推荐动作和来源文档",
      ]),
    })
    expect(result.userMessage).toContain("Albert@cicada-speech.com")
  })
})
