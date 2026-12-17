import { compileRuleCardsFromWiki, writeRuleCardArtifacts } from "./rule-card-compiler"
import { resolve } from "node:path"

const DEFAULT_OUTPUT_DIR = "docs/Sentiment analysis Agent/rule-cards"

export interface RuleCardCompilerCliOptions {
  wikiRoot?: string
  output?: string
  help: boolean
}

interface RuleCardCompilerCliRuntime {
  cwd?: string
  stdout?: (message: string) => void
}

const USAGE = `Usage:
  npm run knowledge:rulecards
  npm run knowledge:rulecards -- --wiki-root "docs/Sentiment analysis Agent/knowledge-wiki" --output "docs/Sentiment analysis Agent/rule-cards"

Options:
  --wiki-root <path>   Knowledge wiki root, default docs/Sentiment analysis Agent/knowledge-wiki
  --output <path>      Output directory for rule-cards.jsonl and manifest.json, default docs/Sentiment analysis Agent/rule-cards
  --help, -h           Show this help
`

export function parseRuleCardCompilerArgs(argv: string[]): RuleCardCompilerCliOptions {
  const options: RuleCardCompilerCliOptions = { help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--wiki-root") {
      const value = argv[index + 1]
      if (!value || value.startsWith("--")) throw new Error("Missing value for --wiki-root")
      options.wikiRoot = value
      index += 1
    } else if (arg === "--output") {
      const value = argv[index + 1]
      if (!value || value.startsWith("--")) throw new Error("Missing value for --output")
      options.output = value
      index += 1
    } else {
      throw new Error(`Unknown option: ${arg}\n\n${USAGE}`)
    }
  }
  return options
}

export async function runRuleCardCompilerCli(
  argv: string[],
  runtime: RuleCardCompilerCliRuntime = {}
): Promise<void> {
  const options = parseRuleCardCompilerArgs(argv)
  const stdout = runtime.stdout ?? console.log
  const cwd = runtime.cwd ?? process.cwd()

  if (options.help) {
    stdout(USAGE)
    return
  }

  const compileResult = await compileRuleCardsFromWiki({
    wikiRootDir: options.wikiRoot,
    cwd,
  })
  const writeResult = await writeRuleCardArtifacts({
    outputDir: resolve(cwd, options.output ?? DEFAULT_OUTPUT_DIR),
    compileResult,
  })

  stdout(`Compiled ${compileResult.ruleCards.length} RuleCard(s) from ${compileResult.fileCount} file(s).`)
  stdout(`- JSONL: ${writeResult.ruleCardsJsonlPath}`)
  stdout(`- Manifest: ${writeResult.manifestPath}`)
  const areas = Object.entries(compileResult.byBusinessArea).sort((left, right) => bSort(left, right))
  for (const [area, count] of areas) {
    stdout(`- ${area}: ${count}`)
  }
  if (compileResult.skipped.length > 0) {
    stdout(`Skipped ${compileResult.skipped.length} file(s):`)
    for (const item of compileResult.skipped) {
      stdout(`- ${item.file}: ${item.reason}`)
    }
  }
}

function bSort(left: [string, number], right: [string, number]): number {
  if (right[1] !== left[1]) return right[1] - left[1]
  return left[0].localeCompare(right[0])
}
