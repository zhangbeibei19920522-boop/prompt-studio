import { renderWikiDraftsFromExtraction } from "@/lib/sentiment-agent/knowledge-engine/wiki-extraction"

describe("knowledge wiki extraction rendering", () => {
  it("renders extracted rule points into reviewable Markdown wiki drafts", () => {
    const drafts = renderWikiDraftsFromExtraction({
      sourceDoc: "Customer Identity Verification & Data Privacy SOP (Agent Training) 01022026.pdf",
      version: "2026-01-02",
      extraction: {
        doc_summary: "Identity verification SOP.",
        category: "compliance",
        rule_points: [
          {
            title: "Verify identity before account changes",
            rule_text: "Agents must verify the customer before changing account information.",
            do_actions: ["Ask approved verification questions."],
            avoid_actions: ["Do not change account data based only on phone number."],
            source_section: "Section 3.2",
            source_page: 12,
            risk_tags: ["privacy_risk"],
            scenario_tags: ["account_change"],
            training_topic: "Identity verification before sensitive operations",
            applicable_scope: ["Tier 1", "customer service"],
            aliases: ["身份核实", "账户变更前验证"],
            search_terms: ["identity verification", "account change"],
            confidence: "high",
          },
          {
            title: "Document verification in case log",
            rule_text: "Document the verification outcome in the case log.",
            do_actions: ["Record the verification result."],
            avoid_actions: [],
            source_section: "Inferred from Section 4",
            source_page: 18,
            risk_tags: ["privacy_risk"],
            scenario_tags: ["case_log"],
            training_topic: "Verification documentation",
            applicable_scope: ["Tier 1"],
            aliases: ["验证记录"],
            search_terms: ["case log"],
            confidence: "low",
            review_note: "AI inferred this from adjacent case-log guidance; confirm before approval.",
          },
        ],
      },
    })

    expect(drafts).toHaveLength(2)
    expect(drafts[0]).toMatchObject({
      relativePath: "compliance/verify-identity-before-account-changes.md",
      knowledgeId: "verify_identity_before_account_changes",
      confidence: "high",
    })
    expect(drafts[0].content).toContain("source_page: 12")
    expect(drafts[0].content).toContain("aliases:")
    expect(drafts[0].content).toContain("  - 身份核实")
    expect(drafts[0].content).toContain("search_terms:")
    expect(drafts[0].content).toContain("## Rule")
    expect(drafts[0].content).not.toContain("## REVIEW")

    expect(drafts[1]).toMatchObject({
      relativePath: "compliance/document-verification-in-case-log.md",
      confidence: "low",
    })
    expect(drafts[1].content).toContain("## REVIEW")
    expect(drafts[1].content).toContain("AI inferred this from adjacent case-log guidance")
  })
})
