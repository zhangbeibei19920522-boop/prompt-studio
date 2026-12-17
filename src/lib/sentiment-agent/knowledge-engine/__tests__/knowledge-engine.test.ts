import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  compileRuleCardsFromWiki,
  createKnowledgeEvidenceEngineProvider,
  parseKnowledgeMarkdownAsset,
  writeRuleCardArtifacts,
} from "@/lib/sentiment-agent/knowledge-engine"
import { createSentimentToolLayer } from "@/lib/sentiment-agent/tool-layer"
import type { DataMetricsStoreProvider } from "@/lib/sentiment-agent/tool-layer"
import type { RuntimeToolContext } from "@/lib/sentiment-agent/runtime"
import type { AiProvider, ChatMessage } from "@/types/ai"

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

function fakeRuleCheckProvider(response: string, calls: ChatMessage[][] = []): AiProvider {
  return {
    async chat(messages) {
      calls.push(messages)
      return response
    },
    async *chatStream() {
      yield response
    },
  }
}

describe("knowledge and evidence engine", () => {
  it("parses Markdown wiki frontmatter into a structured knowledge asset", () => {
    const asset = parseKnowledgeMarkdownAsset([
      "---",
      "knowledge_id: privacy_verification",
      "category: compliance",
      "aliases:",
      "  - 身份核实",
      "  - 隐私验证",
      "search_terms:",
      "  - account disclosure",
      "source_page: 12",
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
      sourcePage: 12,
      sourceFile: "compliance/privacy.md",
      aliases: ["身份核实", "隐私验证"],
      searchTerms: ["account disclosure"],
      riskTags: ["privacy_risk"],
      scenarioTags: ["identity_verification"],
    })
    expect(asset.ruleText).toContain("Verify the customer")
    expect(asset.doActions).toEqual(["Ask approved verification questions."])
    expect(asset.avoidActions).toEqual(["Disclosing account details before verification."])
  })

  it("searches bilingual aliases and search terms from wiki frontmatter", async () => {
    const root = await createWikiFixture()
    try {
      await writeFile(join(root, "service-quality", "first-response.md"), [
        "---",
        "knowledge_id: first_response_acknowledgement",
        "category: service_quality",
        "aliases:",
        "  - 首响承接",
        "  - 等待安抚",
        "search_terms:",
        "  - first response acknowledgement",
        "risk_tags:",
        "  - frt_breach",
        "scenario_tags:",
        "  - delayed_response",
        "training_topic: FRT acknowledgement and expectation setting",
        "source_doc: basics vs delight customer service 10172025.pdf",
        "source_page: 8",
        "---",
        "",
        "# First Response Acknowledgement",
        "",
        "## Rule",
        "When the first response is delayed, acknowledge the wait and set expectations.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({ wikiRootDir: root })
      const result = await engine.searchKnowledge({
        query: "坐席在首响承接和等待安抚方面表现不好",
        limit: 3,
      }, runtimeContext("search_knowledge"))

      expect(result.status).toBe("ready")
      expect((result.data as unknown[])[0]).toMatchObject({
        knowledgeId: "first_response_acknowledgement",
        aliases: ["首响承接", "等待安抚"],
        sourcePage: 8,
        ruleCard: expect.objectContaining({
          ruleId: "rule:first_response_acknowledgement",
          title: "First Response Acknowledgement",
          businessArea: "service_quality.delayed_response",
          evidenceSearchHints: expect.arrayContaining([
            "首响承接",
            "waiting time",
            "delayed_response",
          ]),
        }),
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("builds candidate conversation windows for RuleCard evidence matching", async () => {
    const root = await createWikiFixture()
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "aliases:",
        "  - 身份核实",
        "  - 账户信息披露",
        "search_terms:",
        "  - account information",
        "  - account status",
        "  - verify identity",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "source_doc: Privacy SOP.pdf",
        "source_section: Account disclosure",
        "source_page: 12",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Do",
        "- Ask approved identity verification questions.",
        "- Share only general information if identity is not verified.",
        "",
        "## Avoid",
        "- Disclosing account status before identity verification.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({ wikiRootDir: root })
      const search = await engine.searchKnowledge({
        query: "有没有身份核实或账户信息披露相关合规问题",
        categories: ["compliance"],
        limit: 3,
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        conversation_windows: [
          {
            conversationId: "conv-privacy-1",
            agent: "Alice",
            turns: [
              { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
              { turnIndex: 1, speaker: "agent", textMasked: "Sure, your account is active and the email is masked@example.com." },
              { turnIndex: 2, speaker: "customer", textMasked: "Do you need to verify my identity first?" },
            ],
          },
        ],
      }, runtimeContext("analyze_knowledge_match"))

      expect(match.status).toBe("ready")
      expect(match.data).toMatchObject({
        candidateWindows: [
          expect.objectContaining({
            windowId: "window:verify_identity_before_account_disclosure:conv-privacy-1:0",
            conversationId: "conv-privacy-1",
            matchedRuleId: "rule:verify_identity_before_account_disclosure",
            anchorTurnIndex: 0,
            startTurnIndex: 0,
            endTurnIndex: 2,
            matchedTerms: expect.arrayContaining(["account information", "account status", "verify identity"]),
          }),
        ],
        ruleChecks: [
          expect.objectContaining({
            ruleId: "rule:verify_identity_before_account_disclosure",
            conversationId: "conv-privacy-1",
            status: "insufficient_evidence",
            evidenceRefs: expect.arrayContaining([
              "turn:conv-privacy-1:0",
              "turn:conv-privacy-1:1",
            ]),
            reason: expect.stringContaining("Candidate window matched"),
          }),
        ],
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("uses an LLM judge to turn candidate windows into structured RuleCheckResult", async () => {
    const root = await createWikiFixture()
    const calls: ChatMessage[][] = []
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "  - verify identity",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "source_doc: Privacy SOP.pdf",
        "source_section: Account disclosure",
        "source_page: 12",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Do",
        "- Ask approved identity verification questions.",
        "",
        "## Avoid",
        "- Disclosing account status before identity verification.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: fakeRuleCheckProvider(JSON.stringify({
          status: "violation",
          evidenceRefs: ["turn:conv-privacy-2:1"],
          matchedBehaviors: ["Disclosing account status before identity verification."],
          missingBehaviors: ["No identity verification appears before the disclosure."],
          reason: "The customer asked for account status and the agent disclosed the account state before any identity verification turn.",
          confidence: 0.82,
        }), calls),
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        conversation_windows: [
          {
            conversationId: "conv-privacy-2",
            agent: "Alice",
            turns: [
              { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
              { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
            ],
          },
        ],
      }, runtimeContext("analyze_knowledge_match"))

      expect(calls).toHaveLength(1)
      expect(calls[0][1].content).toContain("turn:conv-privacy-2:1")
      expect(calls[0][1].content).toContain("Verify Identity Before Account Disclosure")
      expect(calls[0][1].content).toContain("chronological order")
      expect(match.data).toMatchObject({
        ruleChecks: [
          {
            ruleId: "rule:verify_identity_before_account_disclosure",
            conversationId: "conv-privacy-2",
            status: "violation",
            evidenceRefs: ["turn:conv-privacy-2:1"],
            matchedBehaviors: ["Disclosing account status before identity verification."],
            missingBehaviors: ["No identity verification appears before the disclosure."],
            reason: "The customer asked for account status and the agent disclosed the account state before any identity verification turn.",
            confidence: 0.82,
          },
        ],
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("rejects LLM rule check evidence refs outside the candidate window", async () => {
    const root = await createWikiFixture()
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "  - verify identity",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Avoid",
        "- Disclosing account status before identity verification.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: fakeRuleCheckProvider(JSON.stringify({
          status: "violation",
          evidenceRefs: ["turn:conv-privacy-4:99", "turn:other-conv:1"],
          matchedBehaviors: ["Disclosing account status before identity verification."],
          missingBehaviors: ["No identity verification appears before the disclosure."],
          reason: "The agent disclosed account status before verification.",
          confidence: 0.91,
        })),
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        conversation_windows: [
          {
            conversationId: "conv-privacy-4",
            agent: "Alice",
            turns: [
              { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
              { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
            ],
          },
        ],
      }, runtimeContext("analyze_knowledge_match"))

      expect(match.data).toMatchObject({
        matches: [],
        links: [],
        ruleChecks: [
          expect.objectContaining({
            conversationId: "conv-privacy-4",
            status: "insufficient_evidence",
            evidenceRefs: expect.arrayContaining([
              "turn:conv-privacy-4:0",
              "turn:conv-privacy-4:1",
            ]),
            reason: expect.stringContaining("Candidate window matched"),
          }),
        ],
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("caps candidate windows before running LLM rule checks", async () => {
    const root = await createWikiFixture()
    const calls: ChatMessage[][] = []
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Avoid",
        "- Disclosing account status before identity verification.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: fakeRuleCheckProvider(JSON.stringify({
          status: "insufficient_evidence",
          evidenceRefs: ["turn:missing:0"],
          matchedBehaviors: [],
          missingBehaviors: ["Need more context."],
          reason: "Need more context.",
          confidence: 0.3,
        }), calls),
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        candidate_window_limit: 3,
        conversation_windows: Array.from({ length: 6 }, (_, index) => ({
          conversationId: `conv-cap-${index}`,
          agent: "Alice",
          turns: [
            { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
            { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
          ],
        })),
      }, runtimeContext("analyze_knowledge_match"))

      expect(calls).toHaveLength(3)
      expect((match.data as { candidateWindows: unknown[] }).candidateWindows).toHaveLength(3)
      expect((match.data as { ruleChecks: unknown[] }).ruleChecks).toHaveLength(3)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("starts LLM rule judging concurrently without exceeding the default cap", async () => {
    const root = await createWikiFixture()
    const calls: ChatMessage[][] = []
    let inFlight = 0
    let maxInFlight = 0
    const delayedRuleCheckProvider: AiProvider = {
      async chat(messages) {
        calls.push(messages)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 25))
        inFlight -= 1
        return JSON.stringify({
          status: "insufficient_evidence",
          evidenceRefs: ["turn:missing:0"],
          matchedBehaviors: [],
          missingBehaviors: ["Need more context."],
          reason: "Need more context.",
          confidence: 0.3,
        })
      },
      async *chatStream() {
        yield ""
      },
    }

    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: delayedRuleCheckProvider,
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        candidate_window_limit: 6,
        conversation_windows: Array.from({ length: 6 }, (_, index) => ({
          conversationId: `conv-concurrent-${index}`,
          agent: "Alice",
          turns: [
            { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
            { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
          ],
        })),
      }, runtimeContext("analyze_knowledge_match"))

      expect(calls).toHaveLength(6)
      expect(maxInFlight).toBe(4)
      expect((match.data as { ruleChecks: unknown[] }).ruleChecks).toHaveLength(6)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("limits concurrent LLM rule judging requests to the configured cap", async () => {
    const root = await createWikiFixture()
    const calls: ChatMessage[][] = []
    let inFlight = 0
    let maxInFlight = 0
    const delayedRuleCheckProvider: AiProvider = {
      async chat(messages) {
        calls.push(messages)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 25))
        inFlight -= 1
        return JSON.stringify({
          status: "insufficient_evidence",
          evidenceRefs: ["turn:missing:0"],
          matchedBehaviors: [],
          missingBehaviors: ["Need more context."],
          reason: "Need more context.",
          confidence: 0.3,
        })
      },
      async *chatStream() {
        yield ""
      },
    }

    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: delayedRuleCheckProvider,
        ruleCheckConcurrency: 2,
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        candidate_window_limit: 5,
        conversation_windows: Array.from({ length: 5 }, (_, index) => ({
          conversationId: `conv-cap-concurrency-${index}`,
          agent: "Alice",
          turns: [
            { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
            { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
          ],
        })),
      }, runtimeContext("analyze_knowledge_match"))

      expect(calls).toHaveLength(5)
      expect(maxInFlight).toBe(2)
      expect((match.data as { ruleChecks: unknown[] }).ruleChecks).toHaveLength(5)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("keeps non-violation rule checks out of evidence matches", async () => {
    const root = await createWikiFixture()
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "  - verify identity",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Do",
        "- Ask approved identity verification questions.",
        "",
        "## Avoid",
        "- Disclosing account status before identity verification.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: fakeRuleCheckProvider(JSON.stringify({
          status: "compliant",
          evidenceRefs: ["turn:conv-privacy-3:1"],
          matchedBehaviors: ["The agent asked for identity verification before discussing account status."],
          missingBehaviors: [],
          reason: "The rule applies and the agent verified identity before account-specific disclosure.",
          confidence: 0.76,
        })),
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))

      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        conversation_windows: [
          {
            conversationId: "conv-privacy-3",
            agent: "Alice",
            turns: [
              { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
              { turnIndex: 1, speaker: "agent", textMasked: "Before I check account details, please verify your identity." },
              { turnIndex: 2, speaker: "customer", textMasked: "Yes, here is the verification code." },
            ],
          },
        ],
      }, runtimeContext("analyze_knowledge_match"))

      expect(match.data).toMatchObject({
        matches: [],
        links: [],
        ruleChecks: [
          expect.objectContaining({
            status: "compliant",
            conversationId: "conv-privacy-3",
          }),
        ],
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("searches cleaned RuleCard artifacts before falling back to Markdown wiki grep", async () => {
    const root = await createWikiFixture()
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "aliases:",
        "  - 身份核实",
        "  - 账户信息披露",
        "search_terms:",
        "  - account information",
        "  - account disclosure",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "source_doc: Privacy SOP.pdf",
        "source_section: Account disclosure",
        "source_page: 12",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
      ].join("\n"))
      const compileResult = await compileRuleCardsFromWiki({ wikiRootDir: root })
      const artifacts = await writeRuleCardArtifacts({
        outputDir: join(root, "compiled-rulecards"),
        compileResult,
      })

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: join(root, "missing-wiki-root"),
        ruleCardsJsonlPath: artifacts.ruleCardsJsonlPath,
      })
      const result = await engine.searchKnowledge({
        query: "有没有身份核实相关合规问题",
        categories: ["compliance"],
        limit: 3,
      }, runtimeContext("search_knowledge"))

      expect(result.status).toBe("ready")
      expect(result.resultRef).toBe("knowledge:rule_cards:verify_identity_before_account_disclosure")
      expect(result.data).toEqual([
        expect.objectContaining({
          provider: "rule_card_jsonl",
          knowledgeId: "verify_identity_before_account_disclosure",
          ruleCard: expect.objectContaining({
            ruleId: "rule:verify_identity_before_account_disclosure",
            businessArea: "compliance.identity_verification",
          }),
        }),
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("retrieves compliance RuleCards from broad Chinese compliance queries", async () => {
    const root = await createWikiFixture()
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account disclosure",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
      ].join("\n"))

      const compileResult = await compileRuleCardsFromWiki({ wikiRootDir: root })
      const artifacts = await writeRuleCardArtifacts({
        outputDir: join(root, "compiled-rulecards"),
        compileResult,
      })
      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: join(root, "missing-wiki-root"),
        ruleCardsJsonlPath: artifacts.ruleCardsJsonlPath,
      })

      const result = await engine.searchKnowledge({
        query: "坐席有哪些合规或违规问题",
        limit: 3,
      }, runtimeContext("search_knowledge"))

      expect(result.status).toBe("ready")
      expect(result.data).toEqual([
        expect.objectContaining({
          knowledgeId: "verify_identity_before_account_disclosure",
          ruleCard: expect.objectContaining({
            businessArea: "compliance.identity_verification",
          }),
        }),
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("normalizes Chinese supervisor queries into English search terms before grep", async () => {
    const root = await createWikiFixture()
    try {
      const engine = createKnowledgeEvidenceEngineProvider({ wikiRootDir: root })

      const result = await engine.searchKnowledge({
        query: "坐席没有情绪安抚，直接解释政策，客户更不满",
        limit: 3,
      }, runtimeContext("search_knowledge"))

      expect(result.status).toBe("ready")
      expect((result.data as unknown[])[0]).toMatchObject({
        knowledgeId: "rapid_rapport_acknowledge_concern",
      })
      expect((result.data as Array<{ matchedTerms: string[] }>)[0].matchedTerms)
        .toEqual(expect.arrayContaining(["acknowledge", "policy"]))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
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

  it("uses confirmed RuleCheck reasons when generating supervisor guidance", async () => {
    const root = await createWikiFixture()
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "identity-disclosure.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "search_terms:",
        "  - account status",
        "  - verify identity",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before account disclosure",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Avoid",
        "- Disclosing account status before identity verification.",
      ].join("\n"))

      const engine = createKnowledgeEvidenceEngineProvider({
        wikiRootDir: root,
        ruleCheckProvider: fakeRuleCheckProvider(JSON.stringify({
          status: "violation",
          evidenceRefs: ["turn:conv-guidance-1:1"],
          matchedBehaviors: ["Disclosing account status before identity verification."],
          missingBehaviors: ["No identity verification appears before the disclosure."],
          reason: "The agent disclosed account status before any identity verification turn.",
          confidence: 0.84,
        })),
      })
      const search = await engine.searchKnowledge({
        query: "identity verification account status",
        categories: ["compliance"],
      }, runtimeContext("search_knowledge"))
      const match = await engine.analyzeKnowledgeMatch({
        knowledge_hits: search.data,
        conversation_windows: [
          {
            conversationId: "conv-guidance-1",
            agent: "Alice",
            turns: [
              { turnIndex: 0, speaker: "customer", textMasked: "Can you check my account status?" },
              { turnIndex: 1, speaker: "agent", textMasked: "Your account is active." },
            ],
          },
        ],
      }, runtimeContext("analyze_knowledge_match"))

      const matchData = match.data as { matches: unknown[]; links: unknown[]; ruleChecks: unknown[]; candidateWindows: unknown[] }
      const guidance = await engine.generateSupervisorGuidance({
        knowledge_matches: matchData.matches,
        knowledge_evidence_links: matchData.links,
        rule_checks: matchData.ruleChecks,
        candidate_windows: matchData.candidateWindows,
      }, runtimeContext("generate_supervisor_guidance"))

      expect(guidance.status).toBe("ready")
      expect(guidance.data).toEqual([
        expect.objectContaining({
          trainingTopic: "Identity verification before account disclosure",
          evidenceRefs: ["turn:conv-guidance-1:1"],
          coachingPoint: expect.stringContaining("The agent disclosed account status before any identity verification turn."),
          recommendedAction: expect.stringContaining("turn:conv-guidance-1:1"),
        }),
      ])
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
