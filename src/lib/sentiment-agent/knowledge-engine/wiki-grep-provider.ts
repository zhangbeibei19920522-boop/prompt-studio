import { execFile } from "node:child_process"
import { readdir, readFile, stat } from "node:fs/promises"
import { relative, resolve, sep } from "node:path"
import { promisify } from "node:util"
import { parseKnowledgeMarkdownAsset } from "./markdown"
import type { KnowledgeAsset, KnowledgeHit, WikiGrepProviderInput, WikiGrepProviderResult } from "./types"

const execFileAsync = promisify(execFile)
const DEFAULT_LIMIT = 5
const MAX_COLUMNS = 500

const STOP_WORDS = new Set([
  "the", "is", "a", "an", "and", "or", "to", "for", "of", "with", "by", "in", "on", "at",
  "did", "not", "before", "after", "this", "that", "these", "those", "customer", "customers",
  "agent", "agents", "坐席", "客服", "客户", "这个", "那个", "什么", "如何", "为什么", "一个",
])

function normalizePathForOutput(path: string): string {
  return path.split(sep).join("/")
}

function normalizeTerm(value: string): string {
  return value.toLowerCase().trim()
}

export function tokenizeKnowledgeQuery(query: string): string[] {
  const rawTokens = query
    .toLowerCase()
    .split(/[\s,，。！？、；：""''（）()\-_/\\·~～…]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1)
    .filter((token) => !STOP_WORDS.has(token))

  const tokens: string[] = []
  for (const token of rawTokens) {
    const hasCjk = /[\u3400-\u9fff]/.test(token)
    if (hasCjk && token.length > 2) {
      const chars = [...token]
      for (let index = 0; index < chars.length - 1; index++) {
        tokens.push(chars[index] + chars[index + 1])
      }
    }
    tokens.push(token)
  }

  return Array.from(new Set(tokens))
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.map(normalizeTerm).filter(Boolean)))
}

function collectSearchTerms(input: WikiGrepProviderInput): string[] {
  return unique([
    ...tokenizeKnowledgeQuery(input.query),
    ...(input.categories ?? []),
    ...(input.riskTags ?? []),
    ...(input.scenarioTags ?? []),
    ...(input.evidenceTerms ?? []),
  ])
}

function includesTerm(text: string | undefined, term: string): boolean {
  return Boolean(text && text.toLowerCase().includes(term))
}

function countMatchedTerms(text: string | undefined, terms: string[]): string[] {
  if (!text) return []
  const lower = text.toLowerCase()
  return terms.filter((term) => lower.includes(term))
}

function scoreField(text: string | undefined, terms: string[], weight: number): { score: number; matched: string[] } {
  const matched = countMatchedTerms(text, terms)
  return { score: matched.length * weight, matched }
}

function scoreArray(values: string[], terms: string[], weight: number): { score: number; matched: string[] } {
  const matched = terms.filter((term) => values.some((value) => normalizeTerm(value) === term || normalizeTerm(value).includes(term)))
  return { score: matched.length * weight, matched }
}

function scoreKnowledgeAsset(asset: KnowledgeAsset, terms: string[]): { score: number; matchedTerms: string[] } {
  const scored = [
    scoreField(`${asset.knowledgeId} ${asset.title}`, terms, 5),
    scoreArray([asset.category ?? "", ...asset.riskTags, ...asset.scenarioTags], terms, 4),
    scoreField(`${asset.trainingTopic ?? ""} ${asset.summary ?? ""}`, terms, 3),
    scoreField(`${asset.ruleText ?? ""} ${asset.doActions.join(" ")} ${asset.avoidActions.join(" ")}`, terms, 2),
    scoreField(asset.body, terms, 1),
  ]

  const score = scored.reduce((sum, item) => sum + item.score, 0)
  const matchedTerms = unique(scored.flatMap((item) => item.matched))
  return { score, matchedTerms }
}

function buildSnippet(asset: KnowledgeAsset, matchedTerms: string[]): string {
  const source = [
    asset.summary,
    asset.ruleText,
    asset.doActions.join(" "),
    asset.avoidActions.join(" "),
    asset.body,
  ].filter(Boolean).join("\n")
  const lower = source.toLowerCase()
  const anchor = matchedTerms.find((term) => lower.includes(term))
  if (!anchor) return source.replace(/\s+/g, " ").slice(0, MAX_COLUMNS)

  const index = lower.indexOf(anchor)
  const start = Math.max(0, index - 120)
  const end = Math.min(source.length, index + anchor.length + 180)
  const prefix = start > 0 ? "..." : ""
  const suffix = end < source.length ? "..." : ""
  return `${prefix}${source.slice(start, end).replace(/\s+/g, " ")}${suffix}`
}

function toHit(asset: KnowledgeAsset, score: number, matchedTerms: string[]): KnowledgeHit {
  return {
    ...asset,
    provider: "wiki_grep",
    matchedTerms,
    snippet: buildSnippet(asset, matchedTerms),
    relevanceScore: Math.round(Math.min(1, score / 30) * 100) / 100,
  }
}

async function discoverMarkdownFilesWithRg(rootDir: string, abortSignal?: AbortSignal): Promise<string[]> {
  const { stdout } = await execFileAsync("rg", [
    "--files",
    "--hidden",
    "--glob",
    "*.md",
    "--glob",
    "!.git",
    "--glob",
    "!node_modules",
  ], {
    cwd: rootDir,
    signal: abortSignal,
    timeout: 5000,
    maxBuffer: 5_000_000,
  })

  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => resolve(rootDir, line))
}

async function discoverMarkdownFilesNative(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue
    const fullPath = resolve(rootDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await discoverMarkdownFilesNative(fullPath))
      continue
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      files.push(fullPath)
    }
  }

  return files
}

async function discoverMarkdownFiles(rootDir: string, abortSignal?: AbortSignal): Promise<{ missingRoot: boolean; files: string[] }> {
  try {
    const rootStat = await stat(rootDir)
    if (!rootStat.isDirectory()) return { missingRoot: true, files: [] }
  } catch {
    return { missingRoot: true, files: [] }
  }

  try {
    return { missingRoot: false, files: await discoverMarkdownFilesWithRg(rootDir, abortSignal) }
  } catch {
    return { missingRoot: false, files: await discoverMarkdownFilesNative(rootDir) }
  }
}

async function loadAsset(rootDir: string, filePath: string): Promise<KnowledgeAsset | null> {
  try {
    const content = await readFile(filePath, "utf8")
    const sourceFile = normalizePathForOutput(relative(rootDir, filePath))
    return parseKnowledgeMarkdownAsset(content, sourceFile)
  } catch {
    return null
  }
}

export async function searchWikiGrepProvider(input: WikiGrepProviderInput): Promise<WikiGrepProviderResult> {
  const rootDir = resolve(input.rootDir)
  const discovery = await discoverMarkdownFiles(rootDir, input.abortSignal)
  if (discovery.missingRoot) {
    return { status: "missing_root", hits: [], provider: "wiki_grep", rootDir }
  }

  const terms = collectSearchTerms(input)
  if (terms.length === 0) {
    return { status: "ready", hits: [], provider: "wiki_grep", rootDir }
  }

  const assets = (await Promise.all(discovery.files.map((file) => loadAsset(rootDir, file))))
    .filter((asset): asset is KnowledgeAsset => Boolean(asset))

  const scored = assets
    .map((asset) => {
      const { score, matchedTerms } = scoreKnowledgeAsset(asset, terms)
      return { asset, score, matchedTerms }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.asset.title.localeCompare(b.asset.title)
    })

  const offset = input.offset ?? 0
  const limit = input.limit ?? DEFAULT_LIMIT

  return {
    status: "ready",
    hits: scored.slice(offset, offset + limit).map((item) => toHit(item.asset, item.score, item.matchedTerms)),
    provider: "wiki_grep",
    rootDir,
  }
}
