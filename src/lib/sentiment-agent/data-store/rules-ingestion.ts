import { readFile, readdir, stat } from "node:fs/promises"
import { resolve } from "node:path"

import { parseKnowledgeMarkdownAsset } from "@/lib/sentiment-agent/knowledge-engine/markdown"
import { upsertTrainingRule } from "./training-rules-store"

const DEFAULT_WIKI_ROOT_DIR = "docs/Sentiment analysis Agent/knowledge-wiki"

export interface SyncTrainingRulesInput {
  wikiRootDir?: string
  cwd?: string
}

export interface SyncTrainingRulesResult {
  rootDir: string
  fileCount: number
  ruleCount: number
  byCategory: Record<string, number>
  skipped: { file: string; reason: string }[]
}

async function discoverMarkdownFiles(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue
    // 草稿目录不入正式规则表
    if (entry.isDirectory() && (entry.name === "_draft" || entry.name.startsWith("_"))) continue
    const fullPath = resolve(rootDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await discoverMarkdownFiles(fullPath)))
      continue
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      files.push(fullPath)
    }
  }
  return files
}

function relativeName(rootDir: string, fullPath: string): string {
  return fullPath.startsWith(rootDir) ? fullPath.slice(rootDir.length).replace(/^[/\\]/, "") : fullPath
}

/**
 * Walk the knowledge-wiki directory, parse each markdown asset, and UPSERT it
 * into sentiment_training_rules keyed by knowledge_id. Reuses the same
 * frontmatter parser the wiki-grep provider relies on.
 */
export async function syncTrainingRulesFromWiki(
  input: SyncTrainingRulesInput = {}
): Promise<SyncTrainingRulesResult> {
  const cwd = input.cwd ?? process.cwd()
  const rootDir = input.wikiRootDir
    ? resolve(cwd, input.wikiRootDir)
    : resolve(cwd, DEFAULT_WIKI_ROOT_DIR)

  const rootStat = await stat(rootDir).catch(() => null)
  if (!rootStat?.isDirectory()) {
    throw new Error(`Knowledge wiki root not found: ${rootDir}`)
  }

  const files = await discoverMarkdownFiles(rootDir)
  const byCategory: Record<string, number> = {}
  const skipped: { file: string; reason: string }[] = []
  let ruleCount = 0

  for (const file of files) {
    const name = relativeName(rootDir, file)
    try {
      const content = await readFile(file, "utf8")
      const asset = parseKnowledgeMarkdownAsset(content, name)
      if (!asset.knowledgeId || !asset.title) {
        skipped.push({ file: name, reason: "missing knowledge_id or title" })
        continue
      }
      upsertTrainingRule(asset)
      ruleCount += 1
      const category = asset.category ?? "general"
      byCategory[category] = (byCategory[category] ?? 0) + 1
    } catch (error) {
      skipped.push({ file: name, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  return { rootDir, fileCount: files.length, ruleCount, byCategory, skipped }
}
