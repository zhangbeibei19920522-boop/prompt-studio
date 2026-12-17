export type WikiExtractionConfidence = "high" | "medium" | "low"

export interface WikiExtractionRulePoint {
  title: string
  rule_text: string
  do_actions: string[]
  avoid_actions: string[]
  source_section: string
  source_page: number
  risk_tags: string[]
  scenario_tags: string[]
  training_topic: string
  applicable_scope: string[]
  aliases?: string[]
  search_terms?: string[]
  confidence: WikiExtractionConfidence
  review_note?: string
}

export interface WikiExtractionSummary {
  doc_summary: string
  category: string
  rule_points: WikiExtractionRulePoint[]
}

export interface RenderWikiDraftsFromExtractionInput {
  sourceDoc: string
  version?: string
  extraction: WikiExtractionSummary
}

export interface RenderedWikiDraft {
  knowledgeId: string
  relativePath: string
  confidence: WikiExtractionConfidence
  content: string
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    || "knowledge-rule"
}

function knowledgeIdFromTitle(title: string): string {
  return slugify(title).replace(/-/g, "_")
}

function yamlArray(key: string, values: string[] | undefined): string[] {
  const usable = (values ?? []).map((value) => value.trim()).filter(Boolean)
  if (usable.length === 0) return []
  return [key, ...usable.map((value) => `  - ${value}`)]
}

function mdList(values: string[]): string {
  const usable = values.map((value) => value.trim()).filter(Boolean)
  return usable.length > 0 ? usable.map((value) => `- ${value}`).join("\n") : "- None specified"
}

function reviewBlock(point: WikiExtractionRulePoint): string {
  if (point.confidence === "high") return ""
  const note = point.review_note?.trim() || "请人工核对该规则是否有明确原文依据后再进入正式 wiki。"
  return [
    "",
    "## REVIEW",
    "",
    `> ${note}`,
  ].join("\n")
}

function renderDraft(input: RenderWikiDraftsFromExtractionInput, point: WikiExtractionRulePoint): RenderedWikiDraft {
  const category = input.extraction.category || "general"
  const knowledgeId = knowledgeIdFromTitle(point.title)
  const frontmatter = [
    "---",
    `knowledge_id: ${knowledgeId}`,
    `category: ${category}`,
    ...yamlArray("aliases:", point.aliases),
    ...yamlArray("search_terms:", point.search_terms),
    ...yamlArray("risk_tags:", point.risk_tags),
    ...yamlArray("scenario_tags:", point.scenario_tags),
    `training_topic: ${point.training_topic}`,
    `source_doc: ${input.sourceDoc}`,
    `source_section: ${point.source_section}`,
    `source_page: ${point.source_page}`,
    ...(input.version ? [`version: ${input.version}`] : []),
    ...yamlArray("applicable_scope:", point.applicable_scope),
    `confidence: ${point.confidence}`,
    "---",
  ]

  const content = [
    frontmatter.join("\n"),
    "",
    `# ${point.title}`,
    "",
    "## Rule",
    "",
    point.rule_text,
    "",
    "## Do",
    "",
    mdList(point.do_actions),
    "",
    "## Avoid",
    "",
    mdList(point.avoid_actions),
    reviewBlock(point),
    "",
  ].join("\n")

  return {
    knowledgeId,
    relativePath: `${category}/${slugify(point.title)}.md`,
    confidence: point.confidence,
    content,
  }
}

export function renderWikiDraftsFromExtraction(input: RenderWikiDraftsFromExtractionInput): RenderedWikiDraft[] {
  return input.extraction.rule_points.map((point) => renderDraft(input, point))
}
