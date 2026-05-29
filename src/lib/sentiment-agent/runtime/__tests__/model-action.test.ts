import { parseModelAction } from "@/lib/sentiment-agent/runtime/model-action"

describe("parseModelAction", () => {
  it("parses fenced tool_call JSON", () => {
    const action = parseModelAction(`\`\`\`json
{
  "type": "tool_call",
  "tool_calls": [
    {
      "id": "call_metrics",
      "name": "query_metrics",
      "input": { "time_expression": "today" }
    }
  ]
}
\`\`\``)

    expect(action.type).toBe("tool_call")
    if (action.type !== "tool_call") throw new Error("expected tool_call")
    expect(action.toolCalls).toEqual([
      {
        id: "call_metrics",
        name: "query_metrics",
        input: { time_expression: "today" },
      },
    ])
  })

  it("parses plain final_answer JSON", () => {
    const action = parseModelAction('{ "type": "final_answer", "content": "结论：今天整体稳定。" }')

    expect(action).toMatchObject({
      type: "final_answer",
      content: "结论：今天整体稳定。",
    })
  })

  it("falls back to final_answer for plain text", () => {
    const action = parseModelAction("结论：当前没有足够数据。")

    expect(action).toMatchObject({
      type: "final_answer",
      content: "结论：当前没有足够数据。",
    })
  })

  it("returns an error for malformed action JSON", () => {
    const action = parseModelAction('{ "type": "tool_call", "tool_calls": "query_metrics" }')

    expect(action.type).toBe("error")
    if (action.type !== "error") throw new Error("expected error")
    expect(action.message).toContain("Invalid model action")
  })
})
