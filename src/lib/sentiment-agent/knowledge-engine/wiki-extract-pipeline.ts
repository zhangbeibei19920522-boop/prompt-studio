import { mkdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, extname, join } from "node:path"

import { parseDocumentBuffer } from "@/lib/utils/parse-document"
import type { AiProvider, ChatMessage } from "@/types/ai"
import {
  renderWikiDraftsFromExtraction,
  type RenderedWikiDraft,
  type WikiExtractionConfidence,
  type WikiExtractionRulePoint,
  type WikiExtractionSummary,
} from "./wiki-extraction"

const DEFAULT_MAX_SOURCE_CHARS = 60_000
const DEFAULT_MAX_TOKENS = 12_000

export interface ExtractWikiDraftsFromDocumentInput {
  sourcePath: string
  outputRoot: string
  provider: AiProvider
  version?: string
  dryRun?: boolean
  maxSourceChars?: number
  maxTokens?: number
}

export interface KnowledgeWikiExtractionRunSummary {
  source_doc: string
  source_path: string
  source_chars: number
  prompt_chars: number
  draft_count: number
  confidence: Record<WikiExtractionConfidence, number>
  drafts: Array<{
    knowledge_id: string
    relative_path: string
    confidence: WikiExtractionConfidence
  }>
}

export interface ExtractWikiDraftsFromDocumentResult {
  extraction: WikiExtractionSummary
  drafts: RenderedWikiDraft[]
  summary: KnowledgeWikiExtractionRunSummary
  writtenFiles: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => asString(item))
    .filter(Boolean)
}

function asPageNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(asString(value))
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error("Knowledge wiki extraction rule point is missing a valid source_page")
  }
  return parsed
}

function asConfidence(value: unknown): WikiExtractionConfidence {
  const normalized = asString(value).toLowerCase()
  if (normalized === "high" || normalized === "medium" || normalized === "low") {
    return normalized
  }
  return "low"
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = asString(record[key])
  if (!value) {
    throw new Error(`Knowledge wiki extraction rule point is missing ${key}`)
  }
  return value
}

function normalizeRulePoint(value: unknown): WikiExtractionRulePoint {
  if (!isRecord(value)) {
    throw new Error("Knowledge wiki extraction rule point must be an object")
  }

  return {
    title: requiredString(value, "title"),
    rule_text: requiredString(value, "rule_text"),
    do_actions: asStringArray(value.do_actions),
    avoid_actions: asStringArray(value.avoid_actions),
    source_section: requiredString(value, "source_section"),
    source_page: asPageNumber(value.source_page),
    risk_tags: asStringArray(value.risk_tags),
    scenario_tags: asStringArray(value.scenario_tags),
    training_topic: requiredString(value, "training_topic"),
    applicable_scope: asStringArray(value.applicable_scope),
    aliases: asStringArray(value.aliases),
    search_terms: asStringArray(value.search_terms),
    confidence: asConfidence(value.confidence),
    review_note: asString(value.review_note) || undefined,
  }
}

function extractJsonPayload(responseText: string): string {
  const trimmed = responseText.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced?.[1]) return fenced[1].trim()

  const firstBrace = trimmed.indexOf("{")
  const lastBrace = trimmed.lastIndexOf("}")
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }

  return trimmed
}

export function parseWikiExtractionSummaryResponse(responseText: string): WikiExtractionSummary {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJsonPayload(responseText))
  } catch (error) {
    throw new Error(`Knowledge wiki extraction response is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.rule_points)) {
    throw new Error("Knowledge wiki extraction response must include rule_points")
  }

  return {
    doc_summary: asString(parsed.doc_summary),
    category: asString(parsed.category, "general"),
    rule_points: parsed.rule_points.map(normalizeRulePoint),
  }
}

function truncateSourceText(text: string, maxSourceChars: number): string {
  if (text.length <= maxSourceChars) return text
  return `${text.slice(0, maxSourceChars)}\n\n[TRUNCATED: source document exceeded ${maxSourceChars} characters.]`
}

export function buildWikiExtractionMessages(input: {
  sourceDoc: string
  sourceText: string
}): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You extract customer-service training materials into reviewable knowledge wiki rules.",
        "Return only valid JSON. Do not include markdown outside the JSON.",
        "Extract concrete, actionable rules only. Do not invent rules that are not supported by the source.",
        "Each rule must be traceable with source_section and source_page. If a page is unclear, estimate the nearest page and set confidence to low with review_note.",
        "Generate aliases for common supervisor Chinese phrasing and search_terms in English so multilingual user queries can retrieve English training knowledge.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Source document: ${input.sourceDoc}`,
        "",
        "Return JSON with this exact shape:",
        "{",
        '  "doc_summary": "short summary",',
        '  "category": "compliance | service_quality | escalation | process | product | general",',
        '  "rule_points": [',
        "    {",
        '      "title": "short action-oriented rule title",',
        '      "rule_text": "one precise rule statement",',
        '      "do_actions": ["concrete action"],',
        '      "avoid_actions": ["specific behavior to avoid"],',
        '      "source_section": "section heading or nearest location",',
        '      "source_page": 1,',
        '      "risk_tags": ["snake_case_risk"],',
        '      "scenario_tags": ["snake_case_scenario"],',
        '      "training_topic": "training topic for supervisors",',
        '      "applicable_scope": ["Tier 1", "customer service"],',
        '      "aliases": ["中文主管常用说法"],',
        '      "search_terms": ["english retrieval phrase"],',
        '      "confidence": "high | medium | low",',
        '      "review_note": "required when confidence is not high"',
        "    }",
        "  ]",
        "}",
        "",
        "Source text:",
        input.sourceText,
      ].join("\n"),
    },
  ]
}

function countConfidence(drafts: RenderedWikiDraft[]): Record<WikiExtractionConfidence, number> {
  return drafts.reduce<Record<WikiExtractionConfidence, number>>((counts, draft) => {
    counts[draft.confidence] += 1
    return counts
  }, { high: 0, medium: 0, low: 0 })
}

function buildRunSummary(input: {
  sourcePath: string
  sourceDoc: string
  sourceChars: number
  promptChars: number
  drafts: RenderedWikiDraft[]
}): KnowledgeWikiExtractionRunSummary {
  return {
    source_doc: input.sourceDoc,
    source_path: input.sourcePath,
    source_chars: input.sourceChars,
    prompt_chars: input.promptChars,
    draft_count: input.drafts.length,
    confidence: countConfidence(input.drafts),
    drafts: input.drafts.map((draft) => ({
      knowledge_id: draft.knowledgeId,
      relative_path: draft.relativePath,
      confidence: draft.confidence,
    })),
  }
}

export async function extractWikiDraftsFromDocument(
  input: ExtractWikiDraftsFromDocumentInput
): Promise<ExtractWikiDraftsFromDocumentResult> {
  const sourceDoc = basename(input.sourcePath)
  const ext = extname(input.sourcePath).replace(/^\./, "") || "txt"
  const buffer = await readFile(input.sourcePath)
  const sourceText = await parseDocumentBuffer(buffer, ext)
  const promptSourceText = truncateSourceText(sourceText, input.maxSourceChars ?? DEFAULT_MAX_SOURCE_CHARS)
  const messages = buildWikiExtractionMessages({
    sourceDoc,
    sourceText: promptSourceText,
  })

  const responseText = await input.provider.chat(messages, {
    temperature: 0,
    maxTokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
  })
  const extraction = parseWikiExtractionSummaryResponse(responseText)
  const drafts = renderWikiDraftsFromExtraction({
    sourceDoc,
    version: input.version,
    extraction,
  })
  const summary = buildRunSummary({
    sourcePath: input.sourcePath,
    sourceDoc,
    sourceChars: sourceText.length,
    promptChars: messages.reduce((total, message) => total + message.content.length, 0),
    drafts,
  })

  const writtenFiles: string[] = []
  if (!input.dryRun) {
    for (const draft of drafts) {
      const filePath = join(input.outputRoot, draft.relativePath)
      await mkdir(dirname(filePath), { recursive: true })
      await writeFile(filePath, draft.content, "utf8")
      writtenFiles.push(filePath)
    }

    const summaryPath = join(input.outputRoot, "_summary.json")
    await mkdir(dirname(summaryPath), { recursive: true })
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8")
    writtenFiles.push(summaryPath)
  }

  return {
    extraction,
    drafts,
    summary,
    writtenFiles,
  }
}
