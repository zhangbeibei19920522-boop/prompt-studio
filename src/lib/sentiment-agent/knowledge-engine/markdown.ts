import type { KnowledgeAsset } from "./types"

type FrontmatterValue = string | string[]

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

function stripQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\""))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function parseInlineArray(value: string): string[] {
  const trimmed = value.trim()
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [stripQuotes(trimmed)]
  return trimmed
    .slice(1, -1)
    .split(",")
    .map((item) => stripQuotes(item))
    .filter(Boolean)
}

function parseFrontmatter(raw: string): Record<string, FrontmatterValue> {
  const record: Record<string, FrontmatterValue> = {}
  let currentListKey: string | null = null

  for (const line of raw.split(/\r?\n/)) {
    const listItem = line.match(/^\s*-\s+(.+?)\s*$/)
    if (listItem && currentListKey) {
      const existing = record[currentListKey]
      const values = Array.isArray(existing) ? existing : existing ? [existing] : []
      record[currentListKey] = [...values, stripQuotes(listItem[1])]
      continue
    }

    const keyValue = line.match(/^([A-Za-z0-9_]+):\s*(.*?)\s*$/)
    if (!keyValue) continue

    const key = keyValue[1]
    const value = keyValue[2]
    currentListKey = key

    if (!value) {
      record[key] = []
      continue
    }

    record[key] = parseInlineArray(value)
  }

  return record
}

function asString(value: FrontmatterValue | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value
}

function asArray(value: FrontmatterValue | undefined): string[] {
  if (!value) return []
  return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean)
}

function asNumber(value: FrontmatterValue | undefined): number | undefined {
  const raw = asString(value)
  if (!raw) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

function extractTitle(body: string, sourceFile: string): string {
  const heading = body.match(/^#\s+(.+?)\s*$/m)
  if (heading) return heading[1].trim()
  const fileName = sourceFile.split("/").pop() ?? sourceFile
  return fileName.replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim()
}

function extractSections(body: string): Map<string, string> {
  const sections = new Map<string, string>()
  const lines = body.split(/\r?\n/)
  let currentTitle: string | null = null
  let currentLines: string[] = []

  function flush(): void {
    if (!currentTitle) return
    sections.set(currentTitle.toLowerCase(), currentLines.join("\n").trim())
  }

  for (const line of lines) {
    const heading = line.match(/^##+\s+(.+?)\s*$/)
    if (heading) {
      flush()
      currentTitle = heading[1].trim()
      currentLines = []
      continue
    }
    if (currentTitle) currentLines.push(line)
  }

  flush()
  return sections
}

function extractSectionText(sections: Map<string, string>, names: string[]): string | undefined {
  for (const name of names) {
    const value = sections.get(name.toLowerCase())
    if (value) return value.replace(/^\s*-\s+/gm, "").trim()
  }
  return undefined
}

function extractList(sectionText: string | undefined): string[] {
  if (!sectionText) return []
  const bullets = sectionText
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*-\s+(.+?)\s*$/)?.[1]?.trim())
    .filter((value): value is string => Boolean(value))

  if (bullets.length > 0) return bullets
  return sectionText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function firstParagraph(body: string): string | undefined {
  const cleaned = body
    .replace(/^---[\s\S]*?---\s*/, "")
    .replace(/^#\s+.+$/m, "")
    .split(/\n\s*\n/)
    .map((part) => part.replace(/^##+\s+.+$/gm, "").trim())
    .find((part) => part && !part.startsWith("-"))
  return cleaned
}

export function parseKnowledgeMarkdownAsset(content: string, sourceFile: string): KnowledgeAsset {
  const frontmatterMatch = content.match(FRONTMATTER_PATTERN)
  const frontmatter = frontmatterMatch ? parseFrontmatter(frontmatterMatch[1]) : {}
  const body = frontmatterMatch ? content.slice(frontmatterMatch[0].length) : content
  const title = asString(frontmatter.title) ?? extractTitle(body, sourceFile)
  const sections = extractSections(body)
  const ruleText = asString(frontmatter.rule_text) ?? extractSectionText(sections, ["Rule", "Rules", "SOP"])
  const doActions = asArray(frontmatter.do_actions)
  const avoidActions = asArray(frontmatter.avoid_actions)

  return {
    knowledgeId: asString(frontmatter.knowledge_id) ?? sourceFile.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, ""),
    sourceDoc: asString(frontmatter.source_doc),
    sourceSection: asString(frontmatter.source_section),
    sourcePage: asNumber(frontmatter.source_page),
    category: asString(frontmatter.category),
    title,
    aliases: asArray(frontmatter.aliases),
    searchTerms: asArray(frontmatter.search_terms),
    summary: asString(frontmatter.summary) ?? firstParagraph(body),
    ruleText,
    doActions: doActions.length > 0 ? doActions : extractList(sections.get("do")),
    avoidActions: avoidActions.length > 0 ? avoidActions : extractList(sections.get("avoid")),
    trainingTopic: asString(frontmatter.training_topic),
    riskTags: asArray(frontmatter.risk_tags),
    scenarioTags: asArray(frontmatter.scenario_tags),
    applicableScope: asArray(frontmatter.applicable_scope),
    version: asString(frontmatter.version),
    confidence: asString(frontmatter.confidence),
    sourceFile,
    body,
  }
}
