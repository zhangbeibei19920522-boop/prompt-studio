import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"

import { parseKnowledgeMarkdownAsset } from "./markdown"
import { tokenizeKnowledgeQuery } from "./wiki-grep-provider"
import type { KnowledgeAsset, RuleCard, RuleSeverity } from "./types"

const DEFAULT_WIKI_ROOT_DIR = "docs/Sentiment analysis Agent/knowledge-wiki"

export interface CompileRuleCardsFromWikiInput {
  wikiRootDir?: string
  cwd?: string
}

export interface RuleCardCompileSkippedFile {
  file: string
  reason: string
}

export interface CompileRuleCardsFromWikiResult {
  rootDir: string
  fileCount: number
  ruleCards: RuleCard[]
  byBusinessArea: Record<string, number>
  skipped: RuleCardCompileSkippedFile[]
}

export interface WriteRuleCardArtifactsInput {
  outputDir: string
  compileResult: CompileRuleCardsFromWikiResult
}

export interface WriteRuleCardArtifactsResult {
  ruleCardsJsonlPath: string
  manifestPath: string
}

interface RuleCardManifest {
  generated_at: string
  source_root: string
  source_file_count: number
  rule_count: number
  skipped_count: number
  by_business_area: Record<string, number>
  skipped: RuleCardCompileSkippedFile[]
}

function normalizePathForOutput(path: string): string {
  return path.split(sep).join("/")
}

async function discoverMarkdownFiles(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue
    if (entry.isDirectory() && (entry.name === "_draft" || entry.name.startsWith("_"))) continue
    const fullPath = resolve(rootDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await discoverMarkdownFiles(fullPath))
      continue
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      files.push(fullPath)
    }
  }

  return files.sort((left, right) => left.localeCompare(right))
}

function relativeName(rootDir: string, fullPath: string): string {
  return normalizePathForOutput(relative(rootDir, fullPath))
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
}

function normalizeTag(tag: string): string {
  return tag.toLowerCase().trim()
}

function severityForAsset(asset: KnowledgeAsset): RuleSeverity {
  const tags = [
    asset.category,
    ...asset.riskTags,
    ...asset.scenarioTags,
  ].filter((value): value is string => Boolean(value)).map(normalizeTag)

  if (tags.some((tag) => /compliance|privacy|identity|disclosure|breach/.test(tag))) return "high"
  if (tags.some((tag) => /escalation|complaint|risk|negative/.test(tag))) return "medium"
  return "low"
}

function businessAreaForAsset(asset: KnowledgeAsset): string {
  const category = asset.category?.trim() || "general"
  const specific = asset.scenarioTags.find((tag) => tag.trim())
    ?? asset.riskTags.find((tag) => tag.trim())
  return specific ? `${category}.${specific}` : category
}

function expandedEvidenceHintsForAsset(asset: KnowledgeAsset): string[] {
  const text = [
    asset.knowledgeId,
    asset.title,
    asset.summary,
    asset.ruleText,
    asset.trainingTopic,
    ...asset.aliases,
    ...asset.searchTerms,
    ...asset.riskTags,
    ...asset.scenarioTags,
  ].filter(Boolean).join(" ").toLowerCase()
  const hints: string[] = []

  if (/first response|frt|delayed response|delayed_response|waiting|等待|首响|首次响应/.test(text)) {
    hints.push("first response", "waiting time", "delayed response", "expectation setting")
  }
  if (/identity|verification|privacy|account disclosure|account information|身份|隐私|账户信息|披露/.test(text)) {
    hints.push("identity verification", "verify identity", "account information", "account status", "privacy")
  }
  if (/empathy|acknowledge|rapport|frustration|情绪|共情|安抚|不满|抱怨/.test(text)) {
    hints.push("empathy", "acknowledge", "frustration", "de-escalation")
  }

  return hints
}

function validateKnowledgeAsset(asset: KnowledgeAsset): string | null {
  if (!asset.knowledgeId || !asset.title) return "missing knowledge_id or title"
  if (!asset.ruleText && asset.doActions.length === 0 && asset.avoidActions.length === 0) {
    return "missing rule text and behavior definitions"
  }
  return null
}

export function compileRuleCardFromAsset(asset: KnowledgeAsset): RuleCard {
  const whenApplies = uniqueStrings([
    asset.summary ?? "",
    ...asset.applicableScope,
    ...asset.scenarioTags.map((tag) => `Scenario: ${tag}`),
  ])
  const compliantBehavior = uniqueStrings([
    ...asset.doActions,
    asset.ruleText && asset.doActions.length === 0 ? asset.ruleText : "",
  ])
  const violationBehavior = uniqueStrings(asset.avoidActions)
  const evidenceSearchHints = uniqueStrings([
    asset.title,
    asset.category ?? "",
    asset.trainingTopic ?? "",
    ...asset.aliases,
    ...asset.searchTerms,
    ...asset.riskTags,
    ...asset.scenarioTags,
    ...expandedEvidenceHintsForAsset(asset),
    ...tokenizeKnowledgeQuery([
      asset.title,
      asset.trainingTopic,
      asset.ruleText,
      asset.summary,
      ...asset.doActions,
      ...asset.avoidActions,
    ].filter(Boolean).join(" ")).slice(0, 24),
  ])

  return {
    ruleId: `rule:${asset.knowledgeId}`,
    title: asset.title,
    businessArea: businessAreaForAsset(asset),
    whenApplies,
    compliantBehavior,
    violationBehavior,
    evidenceSearchHints,
    severity: severityForAsset(asset),
    sourceKnowledgeId: asset.knowledgeId,
    sourceFile: asset.sourceFile,
    sourceSection: asset.sourceSection,
    sourcePage: asset.sourcePage,
  }
}

export async function compileRuleCardsFromWiki(
  input: CompileRuleCardsFromWikiInput = {}
): Promise<CompileRuleCardsFromWikiResult> {
  const cwd = input.cwd ?? process.cwd()
  const rootDir = input.wikiRootDir
    ? resolve(cwd, input.wikiRootDir)
    : resolve(cwd, DEFAULT_WIKI_ROOT_DIR)

  const rootStat = await stat(rootDir).catch(() => null)
  if (!rootStat?.isDirectory()) {
    throw new Error(`Knowledge wiki root not found: ${rootDir}`)
  }

  const files = await discoverMarkdownFiles(rootDir)
  const ruleCards: RuleCard[] = []
  const skipped: RuleCardCompileSkippedFile[] = []

  for (const file of files) {
    const sourceFile = relativeName(rootDir, file)
    try {
      const content = await readFile(file, "utf8")
      const asset = parseKnowledgeMarkdownAsset(content, sourceFile)
      const invalidReason = validateKnowledgeAsset(asset)
      if (invalidReason) {
        skipped.push({ file: sourceFile, reason: invalidReason })
        continue
      }
      ruleCards.push(compileRuleCardFromAsset(asset))
    } catch (error) {
      skipped.push({ file: sourceFile, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  const byBusinessArea: Record<string, number> = {}
  for (const ruleCard of ruleCards) {
    byBusinessArea[ruleCard.businessArea] = (byBusinessArea[ruleCard.businessArea] ?? 0) + 1
  }

  return {
    rootDir,
    fileCount: files.length,
    ruleCards,
    byBusinessArea,
    skipped,
  }
}

function stableRuleCardForJson(ruleCard: RuleCard): RuleCard {
  return {
    ruleId: ruleCard.ruleId,
    title: ruleCard.title,
    businessArea: ruleCard.businessArea,
    whenApplies: ruleCard.whenApplies,
    compliantBehavior: ruleCard.compliantBehavior,
    violationBehavior: ruleCard.violationBehavior,
    evidenceSearchHints: ruleCard.evidenceSearchHints,
    severity: ruleCard.severity,
    sourceKnowledgeId: ruleCard.sourceKnowledgeId,
    ...(ruleCard.sourceFile ? { sourceFile: ruleCard.sourceFile } : {}),
    ...(ruleCard.sourceSection ? { sourceSection: ruleCard.sourceSection } : {}),
    ...(typeof ruleCard.sourcePage === "number" ? { sourcePage: ruleCard.sourcePage } : {}),
  }
}

function buildManifest(input: CompileRuleCardsFromWikiResult): RuleCardManifest {
  return {
    generated_at: new Date().toISOString(),
    source_root: input.rootDir,
    source_file_count: input.fileCount,
    rule_count: input.ruleCards.length,
    skipped_count: input.skipped.length,
    by_business_area: input.byBusinessArea,
    skipped: input.skipped,
  }
}

export function renderRuleCardsJsonl(ruleCards: RuleCard[]): string {
  return ruleCards
    .map((ruleCard) => JSON.stringify(stableRuleCardForJson(ruleCard)))
    .join("\n")
}

export async function writeRuleCardArtifacts(
  input: WriteRuleCardArtifactsInput
): Promise<WriteRuleCardArtifactsResult> {
  const outputDir = resolve(input.outputDir)
  const ruleCardsJsonlPath = join(outputDir, "rule-cards.jsonl")
  const manifestPath = join(outputDir, "manifest.json")

  await mkdir(dirname(ruleCardsJsonlPath), { recursive: true })
  await writeFile(ruleCardsJsonlPath, `${renderRuleCardsJsonl(input.compileResult.ruleCards)}\n`, "utf8")
  await writeFile(manifestPath, `${JSON.stringify(buildManifest(input.compileResult), null, 2)}\n`, "utf8")

  return {
    ruleCardsJsonlPath,
    manifestPath,
  }
}
