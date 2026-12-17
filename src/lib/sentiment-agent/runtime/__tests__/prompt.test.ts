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
      wallNow: "2026-06-08T17:00:00+08:00",
      dataNow: "2026-05-26T15:58:41+08:00",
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
    expect(prompt).toContain("Business expression rules")
    expect(prompt).toContain("Choose the answer shape from the user's question")
    expect(prompt).toContain("Metric questions")
    expect(prompt).toContain("Review/risk questions")
    expect(prompt).toContain("Do not expose internal tool terms")

    expect(prompt).toContain('"type": "tool_call"')
    expect(prompt).toContain('"type": "final_answer"')
    expect(prompt).toContain("hisensesentimentanalysis")
    expect(prompt).toContain("2026-05-26T10:00:00+08:00")
    expect(prompt).toContain("Real current time: 2026-06-08T17:00:00+08:00")
    expect(prompt).toContain("Current demo/sample data latest time: 2026-05-26T15:58:41+08:00")
  })

  it("uses metric metadata and quality self-check instead of hard-coded ranking examples", () => {
    const prompt = buildSentimentSystemPrompt({
      account: "hisensesentimentanalysis",
      availableTools: [{ name: "query_metrics", description: "Query metric aggregates" }],
      now: "2026-05-26T10:00:00+08:00",
    })

    expect(prompt).toContain("polarity")
    expect(prompt).toContain("Before returning final_answer")
    expect(prompt).toContain("return another tool_call")
    expect(prompt).not.toContain("首响最长/最差 →")
    expect(prompt).not.toContain("接线量最多 →")
    expect(prompt).not.toContain("负面率最高 →")
    expect(prompt).not.toContain("Examples that should trigger")
    expect(prompt).not.toContain("Example for")
  })

  it("requires semantic rule matching before diagnosis conclusions", () => {
    const prompt = buildSentimentSystemPrompt({
      account: "hisensesentimentanalysis",
      availableTools: [
        { name: "query_conversations", description: "Query evidence conversations" },
        { name: "search_knowledge", description: "Search coaching knowledge" },
        { name: "analyze_knowledge_match", description: "Match knowledge to evidence" },
      ],
      now: "2026-05-26T10:00:00+08:00",
    })

    expect(prompt).toContain("Knowledge hits plus conversation snippets are not enough")
    expect(prompt).toContain("must call analyze_knowledge_match")
    expect(prompt).toContain("semantic rule check")
  })
})
