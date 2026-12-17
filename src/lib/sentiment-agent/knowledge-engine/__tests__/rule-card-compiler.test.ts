import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { compileRuleCardsFromWiki, writeRuleCardArtifacts } from "@/lib/sentiment-agent/knowledge-engine"
import { parseRuleCardCompilerArgs, runRuleCardCompilerCli } from "@/lib/sentiment-agent/knowledge-engine/rule-card-compiler-cli"

describe("RuleCard compiler", () => {
  it("cleans Markdown wiki assets into validated RuleCards", async () => {
    const root = await mkdtemp(join(tmpdir(), "sentiment-rulecards-"))
    try {
      await mkdir(join(root, "compliance"), { recursive: true })
      await writeFile(join(root, "compliance", "privacy.md"), [
        "---",
        "knowledge_id: verify_identity_before_account_disclosure",
        "category: compliance",
        "aliases:",
        "  - 身份核实",
        "  - 账户信息披露",
        "search_terms:",
        "  - account information",
        "  - account status",
        "risk_tags:",
        "  - privacy_breach",
        "scenario_tags:",
        "  - identity_verification",
        "training_topic: Identity verification before disclosure",
        "source_doc: Privacy SOP.pdf",
        "source_section: Account disclosure",
        "source_page: 12",
        "confidence: high",
        "---",
        "",
        "# Verify Identity Before Account Disclosure",
        "",
        "## Rule",
        "",
        "Agents must verify identity before sharing account-specific information.",
        "",
        "## Do",
        "",
        "- Ask approved identity verification questions.",
        "",
        "## Avoid",
        "",
        "- Disclosing account status before identity verification.",
      ].join("\n"))
      await writeFile(join(root, "compliance", "missing-rule.md"), [
        "---",
        "knowledge_id: bad_rule",
        "category: compliance",
        "---",
        "",
        "# Bad Rule",
      ].join("\n"))

      const result = await compileRuleCardsFromWiki({ wikiRootDir: root })

      expect(result.ruleCards).toEqual([
        expect.objectContaining({
          ruleId: "rule:verify_identity_before_account_disclosure",
          sourceKnowledgeId: "verify_identity_before_account_disclosure",
          title: "Verify Identity Before Account Disclosure",
          businessArea: "compliance.identity_verification",
          severity: "high",
          sourceFile: "compliance/privacy.md",
          sourcePage: 12,
          whenApplies: expect.arrayContaining([
            "Scenario: identity_verification",
          ]),
          compliantBehavior: ["Ask approved identity verification questions."],
          violationBehavior: ["Disclosing account status before identity verification."],
          evidenceSearchHints: expect.arrayContaining([
            "身份核实",
            "account information",
            "account status",
            "verify identity",
          ]),
        }),
      ])
      expect(result.skipped).toEqual([
        {
          file: "compliance/missing-rule.md",
          reason: "missing rule text and behavior definitions",
        },
      ])
      expect(result.byBusinessArea).toEqual({
        "compliance.identity_verification": 1,
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("writes stable RuleCard JSONL and manifest artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "sentiment-rulecards-"))
    try {
      await mkdir(join(root, "service-quality"), { recursive: true })
      await writeFile(join(root, "service-quality", "empathy.md"), [
        "---",
        "knowledge_id: show_empathy_before_solution",
        "category: service_quality",
        "aliases:",
        "  - 先共情",
        "search_terms:",
        "  - empathy before solution",
        "risk_tags:",
        "  - empathy_gap",
        "scenario_tags:",
        "  - upset_customer",
        "training_topic: Empathy before resolution",
        "source_doc: Service SOP.pdf",
        "source_section: Empathy",
        "source_page: 3",
        "---",
        "",
        "# Show empathy before solution",
        "",
        "## Rule",
        "",
        "Acknowledge the customer's feelings before offering a solution.",
        "",
        "## Do",
        "",
        "- Acknowledge the customer's frustration.",
        "",
        "## Avoid",
        "",
        "- Jumping directly to solution language.",
      ].join("\n"))

      const outputDir = join(root, "compiled")
      const compileResult = await compileRuleCardsFromWiki({ wikiRootDir: root })
      const writeResult = await writeRuleCardArtifacts({
        outputDir,
        compileResult,
      })

      const jsonl = await readFile(writeResult.ruleCardsJsonlPath, "utf8")
      const manifest = JSON.parse(await readFile(writeResult.manifestPath, "utf8")) as {
        rule_count: number
        skipped_count: number
        by_business_area: Record<string, number>
      }

      expect(jsonl.trim().split("\n")).toHaveLength(1)
      expect(JSON.parse(jsonl)).toMatchObject({
        ruleId: "rule:show_empathy_before_solution",
        businessArea: "service_quality.upset_customer",
      })
      expect(manifest).toMatchObject({
        rule_count: 1,
        skipped_count: 0,
        by_business_area: {
          "service_quality.upset_customer": 1,
        },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("parses and runs the RuleCard compiler CLI", async () => {
    const options = parseRuleCardCompilerArgs([
      "--wiki-root",
      "docs/Sentiment analysis Agent/knowledge-wiki",
      "--output",
      "docs/Sentiment analysis Agent/rule-cards",
    ])

    expect(options).toEqual({
      help: false,
      wikiRoot: "docs/Sentiment analysis Agent/knowledge-wiki",
      output: "docs/Sentiment analysis Agent/rule-cards",
    })

    const root = await mkdtemp(join(tmpdir(), "sentiment-rulecards-cli-"))
    const stdout: string[] = []
    try {
      await mkdir(join(root, "wiki", "service-quality"), { recursive: true })
      await writeFile(join(root, "wiki", "service-quality", "listen.md"), [
        "---",
        "knowledge_id: listen_before_solving",
        "category: service_quality",
        "scenario_tags:",
        "  - active_listening",
        "training_topic: Active listening",
        "source_doc: Service SOP.pdf",
        "source_section: Listen",
        "source_page: 2",
        "---",
        "",
        "# Listen before solving",
        "",
        "## Rule",
        "",
        "Listen to the customer before jumping into resolution.",
      ].join("\n"))

      await runRuleCardCompilerCli([
        "--wiki-root",
        "wiki",
        "--output",
        "compiled",
      ], {
        cwd: root,
        stdout: (message) => stdout.push(message),
      })

      expect(stdout[0]).toContain("Compiled 1 RuleCard(s)")
      expect(await readFile(join(root, "compiled", "rule-cards.jsonl"), "utf8"))
        .toContain("rule:listen_before_solving")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
