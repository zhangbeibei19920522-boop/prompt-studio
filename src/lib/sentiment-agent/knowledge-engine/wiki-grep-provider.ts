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

const QUERY_TRANSLATION_GLOSSARY: Array<{ patterns: RegExp[]; terms: string[] }> = [
  {
    patterns: [/情绪承接/, /承接情绪/, /情绪安抚/, /安抚/, /共情/, /同理心/, /更不满/, /不满/, /抱怨/, /投诉/],
    terms: ["empathy", "acknowledge", "acknowledgement", "concern", "frustration", "rapport", "de-escalation"],
  },
  {
    patterns: [/政策解释/, /解释政策/, /直接解释/, /流程解释/, /规则解释/],
    terms: ["policy", "policy explanation", "resolution steps"],
  },
  {
    patterns: [/首响/, /首次响应/, /等待/, /等太久/, /响应慢/, /超时/],
    terms: ["first response", "acknowledgement", "waiting time", "delayed response", "expectation setting"],
  },
  {
    patterns: [/下一步/, /预期/, /时点/, /时间点/, /跟进/, /闭环/],
    terms: ["next step", "timing expectation", "expectation setting", "ownership", "follow up"],
  },
  {
    patterns: [/合规/, /违规/, /违反规定/, /违反规则/, /违反了/, /身份核实/, /身份验证/, /隐私/, /账户信息/, /敏感信息/, /披露/],
    terms: ["compliance", "violation", "rule", "identity verification", "privacy", "account information", "account disclosure", "protected information"],
  },
  {
    patterns: [/辱骂/, /不尊重/, /攻击/, /威胁/],
    terms: ["abusive", "disrespectful", "warning", "escalation"],
  },
  {
    patterns: [/培训/, /辅导/, /提升/, /表现不好/, /短板/],
    terms: ["training", "coaching", "service gap", "training topic"],
  },
]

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
    ...translateQueryToEnglishTerms(input.query),
    ...(input.categories ?? []),
    ...(input.riskTags ?? []),
    ...(input.scenarioTags ?? []),
    ...(input.evidenceTerms ?? []),
  ])
}

export function translateQueryToEnglishTerms(query: string): string[] {
  const text = query.toLowerCase()
  const terms: string[] = []
  for (const entry of QUERY_TRANSLATION_GLOSSARY) {
    if (entry.patterns.some((pattern) => pattern.test(text))) {
      terms.push(...entry.terms)
    }
  }
  return unique(terms)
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
    scoreField(`${asset.knowledgeId} ${asset.title} ${asset.aliases.join(" ")} ${asset.searchTerms.join(" ")}`, terms, 5),
    scoreArray([asset.category ?? "", ...asset.riskTags, ...asset.scenarioTags, ...asset.aliases, ...asset.searchTerms], terms, 4),
    scoreField(`${asset.trainingTopic ?? ""} ${asset.summary ?? ""}`, terms, 3),
    scoreField(`${asset.ruleText ?? ""} ${asset.doActions.join(" ")} ${asset.avoidActions.join(" ")}`, terms, 2),
    scoreField(asset.body, terms, 1),
  ]

  const score = scored.reduce((sum, item) => sum + item.score, 0)
  const matchedTerms = unique(scored.flatMap((item) => item.matched))
  return { score, matchedTerms }
}

function assetAllowedByCategories(asset: KnowledgeAsset, categories: string[] | undefined): boolean {
  const normalizedCategories = unique(categories ?? [])
  if (normalizedCategories.length === 0) return true
  const assetCategory = normalizeTerm(asset.category ?? "")
  const sourceFile = normalizeTerm(asset.sourceFile)
  return normalizedCategories.some((category) => (
    assetCategory === category
    || assetCategory.startsWith(`${category}.`)
    || sourceFile.startsWith(`${category}/`)
  ))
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
    .filter((asset) => assetAllowedByCategories(asset, input.categories))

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
