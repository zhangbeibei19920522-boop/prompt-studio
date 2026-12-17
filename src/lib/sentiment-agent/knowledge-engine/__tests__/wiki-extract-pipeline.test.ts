import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { AiProvider, ChatMessage } from "@/types/ai"
import { parseKnowledgeWikiExtractArgs } from "@/lib/sentiment-agent/knowledge-engine/wiki-extract-cli"
import { extractWikiDraftsFromDocument, parseWikiExtractionSummaryResponse } from "@/lib/sentiment-agent/knowledge-engine/wiki-extract-pipeline"

function fakeProvider(response: string, calls: ChatMessage[][] = []): AiProvider {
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

describe("knowledge wiki extraction pipeline", () => {
  it("parses CLI arguments for a phase-A sample extraction", () => {
    const options = parseKnowledgeWikiExtractArgs([
      "--source",
      "docs/Sentiment analysis Agent/knowledge/privacy.pdf",
      "--output",
      "docs/Sentiment analysis Agent/knowledge-wiki/_draft",
      "--version",
      "2026-01-02",
      "--dry-run",
      "--max-chars",
      "12000",
      "--model",
      "gpt-5",
    ])

    expect(options).toMatchObject({
      source: "docs/Sentiment analysis Agent/knowledge/privacy.pdf",
      output: "docs/Sentiment analysis Agent/knowledge-wiki/_draft",
      version: "2026-01-02",
      dryRun: true,
      maxChars: 12000,
      model: "gpt-5",
    })
  })

  it("parses fenced LLM JSON into a normalized extraction summary", () => {
    const summary = parseWikiExtractionSummaryResponse([
      "```json",
      JSON.stringify({
        doc_summary: "Privacy SOP.",
        category: "compliance",
        rule_points: [{
          title: "Verify identity before account changes",
          rule_text: "Agents must verify the customer before changing account information.",
          do_actions: ["Ask approved verification questions."],
          avoid_actions: ["Do not change account data based only on phone number."],
          source_section: "Section 3.2",
          source_page: "12",
          risk_tags: ["privacy_risk"],
          scenario_tags: ["account_change"],
          training_topic: "Identity verification",
          applicable_scope: ["Tier 1"],
          aliases: ["身份核实"],
          search_terms: ["identity verification"],
          confidence: "high",
        }],
      }),
      "```",
    ].join("\n"))

    expect(summary.rule_points[0]).toMatchObject({
      title: "Verify identity before account changes",
      source_page: 12,
      aliases: ["身份核实"],
      search_terms: ["identity verification"],
      confidence: "high",
    })
  })

  it("extracts a source document and writes reviewable wiki drafts", async () => {
    const root = await mkdtemp(join(tmpdir(), "sentiment-wiki-extract-"))
    const calls: ChatMessage[][] = []

    try {
      const sourcePath = join(root, "privacy-sop.txt")
      const outputRoot = join(root, "_draft")
      await writeFile(sourcePath, "Section 3.2: Verify identity before changing account information.")

      const result = await extractWikiDraftsFromDocument({
        sourcePath,
        outputRoot,
        provider: fakeProvider(JSON.stringify({
          doc_summary: "Privacy SOP.",
          category: "compliance",
          rule_points: [{
            title: "Verify identity before account changes",
            rule_text: "Agents must verify the customer before changing account information.",
            do_actions: ["Ask approved verification questions."],
            avoid_actions: ["Do not change account data based only on phone number."],
            source_section: "Section 3.2",
            source_page: 12,
            risk_tags: ["privacy_risk"],
            scenario_tags: ["account_change"],
            training_topic: "Identity verification",
            applicable_scope: ["Tier 1", "customer service"],
            aliases: ["身份核实"],
            search_terms: ["identity verification", "account change"],
            confidence: "high",
          }],
        }), calls),
        version: "2026-01-02",
      })

      expect(result.drafts).toHaveLength(1)
      expect(result.writtenFiles).toEqual([
        join(outputRoot, "compliance", "verify-identity-before-account-changes.md"),
        join(outputRoot, "_summary.json"),
      ])
      expect(calls[0][1].content).toContain("Section 3.2: Verify identity")
      expect(calls[0][1].content).toContain("aliases")
      expect(calls[0][1].content).toContain("search_terms")

      const draft = await readFile(join(outputRoot, "compliance", "verify-identity-before-account-changes.md"), "utf8")
      expect(draft).toContain("source_page: 12")
      expect(draft).toContain("aliases:")
      expect(draft).toContain("  - 身份核实")
      expect(draft).toContain("search_terms:")
      expect(draft).toContain("  - identity verification")

      const summary = JSON.parse(await readFile(join(outputRoot, "_summary.json"), "utf8")) as {
        source_doc: string
        draft_count: number
        confidence: Record<string, number>
      }
      expect(summary).toMatchObject({
        source_doc: "privacy-sop.txt",
        draft_count: 1,
        confidence: { high: 1 },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("supports dry-run extraction without writing draft files", async () => {
    const root = await mkdtemp(join(tmpdir(), "sentiment-wiki-extract-"))

    try {
      const sourcePath = join(root, "privacy-sop.txt")
      const outputRoot = join(root, "_draft")
      await writeFile(sourcePath, "Section 3.2: Verify identity before account changes.")

      const result = await extractWikiDraftsFromDocument({
        sourcePath,
        outputRoot,
        provider: fakeProvider(JSON.stringify({
          doc_summary: "Privacy SOP.",
          category: "compliance",
          rule_points: [{
            title: "Verify identity before account changes",
            rule_text: "Verify identity first.",
            do_actions: ["Ask approved verification questions."],
            avoid_actions: [],
            source_section: "Section 3.2",
            source_page: 12,
            risk_tags: ["privacy_risk"],
            scenario_tags: ["account_change"],
            training_topic: "Identity verification",
            applicable_scope: ["Tier 1"],
            aliases: ["身份核实"],
            search_terms: ["identity verification"],
            confidence: "high",
          }],
        })),
        dryRun: true,
      })

      expect(result.drafts).toHaveLength(1)
      await expect(stat(outputRoot)).rejects.toThrow()
      expect(result.writtenFiles).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
