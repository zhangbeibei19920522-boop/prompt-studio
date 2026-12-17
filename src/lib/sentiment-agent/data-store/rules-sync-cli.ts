import { syncTrainingRulesFromWiki } from "./rules-ingestion"

export interface RulesSyncCliOptions {
  wikiRoot?: string
  help: boolean
}

interface RulesSyncCliRuntime {
  cwd?: string
  stdout?: (message: string) => void
}

const USAGE = `Usage:
  npm run knowledge:rules-sync
  npm run knowledge:rules-sync -- --wiki-root "docs/Sentiment analysis Agent/knowledge-wiki"

Options:
  --wiki-root <path>   Knowledge wiki root to ingest, default docs/Sentiment analysis Agent/knowledge-wiki
  --help, -h           Show this help
`

export function parseRulesSyncArgs(argv: string[]): RulesSyncCliOptions {
  const options: RulesSyncCliOptions = { help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--wiki-root") {
      const value = argv[index + 1]
      if (!value || value.startsWith("--")) throw new Error("Missing value for --wiki-root")
      options.wikiRoot = value
      index += 1
    } else {
      throw new Error(`Unknown option: ${arg}\n\n${USAGE}`)
    }
  }
  return options
}

export async function runRulesSyncCli(
  argv: string[],
  runtime: RulesSyncCliRuntime = {}
): Promise<void> {
  const options = parseRulesSyncArgs(argv)
  const stdout = runtime.stdout ?? console.log

  if (options.help) {
    stdout(USAGE)
    return
  }

  const result = await syncTrainingRulesFromWiki({
    wikiRootDir: options.wikiRoot,
    cwd: runtime.cwd ?? process.cwd(),
  })

  stdout(`Synced ${result.ruleCount} training rule(s) from ${result.fileCount} file(s) in ${result.rootDir}.`)
  const categories = Object.entries(result.byCategory).sort((a, b) => b[1] - a[1])
  for (const [category, count] of categories) {
    stdout(`- ${category}: ${count}`)
  }
  if (result.skipped.length > 0) {
    stdout(`Skipped ${result.skipped.length} file(s):`)
    for (const item of result.skipped) {
      stdout(`- ${item.file}: ${item.reason}`)
    }
  }
}
