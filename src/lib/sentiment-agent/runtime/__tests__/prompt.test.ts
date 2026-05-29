import { buildSentimentSystemPrompt } from "@/lib/sentiment-agent/runtime/prompt"

describe("buildSentimentSystemPrompt", () => {
  it("describes the supervisor goal, grounding rules, tools, and JSON action protocol", () => {
    const prompt = buildSentimentSystemPrompt({
      account: "hisensesentimentanalysis",
      availableTools: [
        { name: "query_metrics", description: "Query metric aggregates" },
        { name: "query_conversations", description: "Query evidence conversations" },
        { name: "search_knowledge", description: "Search coaching knowledge" },
      ],
      now: "2026-05-26T10:00:00+08:00",
    })

    expect(prompt).toContain("Sentiment Analysis Agent")
    expect(prompt).toContain("customer service supervisor")
    expect(prompt).toContain("discover anomalies")
    expect(prompt).toContain("explain causes")
    expect(prompt).toContain("provide evidence")
    expect(prompt).toContain("recommend actions")

    expect(prompt).toContain("query_metrics")
    expect(prompt).toContain("query_conversations")
    expect(prompt).toContain("search_knowledge")

    expect(prompt).toContain("No metrics, no metric conclusion")
    expect(prompt).toContain("No evidence, do not present causes as facts")
    expect(prompt).toContain("No knowledge, do not present coaching as SOP requirements")
    expect(prompt).toContain("Never expose hidden chain-of-thought")

    expect(prompt).toContain('"type": "tool_call"')
    expect(prompt).toContain('"type": "final_answer"')
    expect(prompt).toContain("hisensesentimentanalysis")
    expect(prompt).toContain("2026-05-26T10:00:00+08:00")
  })
})
