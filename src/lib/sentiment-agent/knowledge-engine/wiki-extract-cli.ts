import { resolve } from "node:path"

import { createAiProvider } from "@/lib/ai/provider"
import { getSettings } from "@/lib/db/repositories/settings"
import type { AiProvider, AiProviderConfig } from "@/types/ai"
import { extractWikiDraftsFromDocument } from "./wiki-extract-pipeline"

export interface KnowledgeWikiExtractCliOptions {
  source?: string
  output?: string
  version?: string
  dryRun: boolean
  maxChars?: number
  maxTokens?: number
  provider?: string
  apiKey?: string
  model?: string
  baseUrl?: string
  help: boolean
}

interface KnowledgeWikiExtractCliRuntime {
  cwd?: string
  env?: NodeJS.ProcessEnv
  provider?: AiProvider
  stdout?: (message: string) => void
}

const USAGE = `Usage:
  npm run knowledge:extract -- \\
    --source "docs/Sentiment analysis Agent/knowledge/Customer Identity Verification & Data Privacy SOP (Agent Training) 01022026.pdf" \\
    --output "docs/Sentiment analysis Agent/knowledge-wiki/_draft" \\
    --dry-run

Options:
  --source <path>      PDF/DOCX/DOC/TXT source document to extract
  --output <path>      Draft wiki output root
  --version <value>    Optional wiki version written to frontmatter
  --dry-run            Print extraction result without writing draft files
  --max-chars <n>      Max source characters sent to the LLM, default 60000
  --max-tokens <n>     Max completion tokens, default 12000
  --provider <name>    AI provider override, default from Prompt Studio settings
  --model <name>       Model override, default from Prompt Studio settings
  --base-url <url>     Base URL override, default from Prompt Studio settings
  --api-key <key>      API key override, default from Prompt Studio settings or env
`

function readValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer`)
  }
  return parsed
}

export function parseKnowledgeWikiExtractArgs(argv: string[]): KnowledgeWikiExtractCliOptions {
  const options: KnowledgeWikiExtractCliOptions = {
    dryRun: false,
    help: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    switch (arg) {
      case "--help":
      case "-h":
        options.help = true
        break
      case "--source":
        options.source = readValue(argv, index, arg)
        index += 1
        break
      case "--output":
        options.output = readValue(argv, index, arg)
        index += 1
        break
      case "--version":
        options.version = readValue(argv, index, arg)
        index += 1
        break
      case "--dry-run":
        options.dryRun = true
        break
      case "--max-chars":
        options.maxChars = parsePositiveInteger(readValue(argv, index, arg), arg)
        index += 1
        break
      case "--max-tokens":
        options.maxTokens = parsePositiveInteger(readValue(argv, index, arg), arg)
        index += 1
        break
      case "--provider":
        options.provider = readValue(argv, index, arg)
        index += 1
        break
      case "--api-key":
        options.apiKey = readValue(argv, index, arg)
        index += 1
        break
      case "--model":
        options.model = readValue(argv, index, arg)
        index += 1
        break
      case "--base-url":
        options.baseUrl = readValue(argv, index, arg)
        index += 1
        break
      default:
        throw new Error(`Unknown option: ${arg}\n\n${USAGE}`)
    }
  }

  return options
}

function settingsOrNull(): AiProviderConfig | null {
  try {
    const settings = getSettings()
    return {
      provider: settings.provider,
      apiKey: settings.apiKey,
      model: settings.model,
      baseUrl: settings.baseUrl,
    }
  } catch {
    return null
  }
}

function resolveProviderConfig(
  options: KnowledgeWikiExtractCliOptions,
  env: NodeJS.ProcessEnv
): AiProviderConfig {
  const settings = settingsOrNull()
  const config = {
    provider: options.provider ?? env.AI_PROVIDER ?? settings?.provider ?? "openai",
    apiKey: options.apiKey ?? env.AI_API_KEY ?? env.OPENAI_API_KEY ?? settings?.apiKey ?? "",
    model: options.model ?? env.AI_MODEL ?? env.OPENAI_MODEL ?? settings?.model ?? "",
    baseUrl: options.baseUrl ?? env.AI_BASE_URL ?? env.OPENAI_BASE_URL ?? settings?.baseUrl ?? "",
  }

  if (!config.apiKey) {
    throw new Error("AI API key is missing. Configure Prompt Studio settings or pass --api-key / AI_API_KEY.")
  }
  if (!config.model) {
    throw new Error("AI model is missing. Configure Prompt Studio settings or pass --model / AI_MODEL.")
  }

  return config
}

export async function runKnowledgeWikiExtractCli(
  argv: string[],
  runtime: KnowledgeWikiExtractCliRuntime = {}
): Promise<void> {
  const options = parseKnowledgeWikiExtractArgs(argv)
  const stdout = runtime.stdout ?? console.log
  const cwd = runtime.cwd ?? process.cwd()
  const env = runtime.env ?? process.env

  if (options.help) {
    stdout(USAGE)
    return
  }

  if (!options.source || !options.output) {
    throw new Error(`--source and --output are required.\n\n${USAGE}`)
  }

  const provider = runtime.provider ?? createAiProvider(resolveProviderConfig(options, env))
  const result = await extractWikiDraftsFromDocument({
    sourcePath: resolve(cwd, options.source),
    outputRoot: resolve(cwd, options.output),
    provider,
    version: options.version,
    dryRun: options.dryRun,
    maxSourceChars: options.maxChars,
    maxTokens: options.maxTokens,
  })

  if (options.dryRun) {
    stdout(JSON.stringify({
      summary: result.summary,
      extraction: result.extraction,
      drafts: result.drafts.map((draft) => ({
        knowledge_id: draft.knowledgeId,
        relative_path: draft.relativePath,
        confidence: draft.confidence,
      })),
    }, null, 2))
    return
  }

  stdout(`Wrote ${result.drafts.length} wiki draft(s):`)
  for (const file of result.writtenFiles) {
    stdout(`- ${file}`)
  }
}
