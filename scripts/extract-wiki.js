#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */

const path = require("node:path")

const rootDir = path.resolve(__dirname, "..")

function loadRunner() {
  let jitiModule
  try {
    jitiModule = require("jiti")
  } catch {
    console.error("Missing jiti runtime. Run npm install before using knowledge:extract.")
    process.exit(1)
  }

  const createJiti = jitiModule.createJiti || jitiModule.default || jitiModule
  const jiti = createJiti(__filename, {
    alias: {
      "@": path.join(rootDir, "src"),
    },
  })

  return jiti("../src/lib/sentiment-agent/knowledge-engine/wiki-extract-cli.ts")
}

const { runKnowledgeWikiExtractCli } = loadRunner()

runKnowledgeWikiExtractCli(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdout: (message) => console.log(message),
}).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
