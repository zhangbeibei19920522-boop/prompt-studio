import fs from "node:fs"
import path from "node:path"

describe("sentiment agent demo page", () => {
  it("mounts only the Sentiment Agent panel against demo wrapper APIs", () => {
    const pagePath = path.join(process.cwd(), "src", "app", "sentiment-agent-demo", "page.tsx")
    const source = fs.readFileSync(pagePath, "utf8")

    expect(source).toContain("SentimentAgentPanel")
    expect(source).toContain('apiBasePath="/api/sentiment-agent-demo"')
    expect(source).toContain("demoToken={token}")
    expect(source).not.toContain("Demo environment")
    expect(source).not.toContain("Results are generated from the current local sample dataset and draft knowledge assets.")
    expect(source).not.toContain("WorkspaceFrame")
    expect(source).not.toContain("workspaceModules")
    expect(source).not.toContain("Prompt")
  })
})
