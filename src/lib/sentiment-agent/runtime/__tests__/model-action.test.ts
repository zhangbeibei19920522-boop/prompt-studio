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

  it("extracts the first balanced JSON when the model emits two stacked objects", () => {
    const action = parseModelAction(
      '{ "type": "final_answer", "content": "结论：今天整体稳定。" }\n{ "type": "tool_call" }'
    )

    expect(action).toMatchObject({
      type: "final_answer",
      content: "结论：今天整体稳定。",
    })
  })

  it("ignores braces inside string values when scanning", () => {
    const action = parseModelAction(
      '{ "type": "final_answer", "content": "包含 { 和 } 的中文括号内容" }'
    )

    expect(action).toMatchObject({
      type: "final_answer",
      content: "包含 { 和 } 的中文括号内容",
    })
  })

  it("extracts JSON even when wrapped in leading prose", () => {
    const action = parseModelAction(
      '我先思考一下：\n{ "type": "final_answer", "content": "结论：稳定。" }'
    )

    expect(action).toMatchObject({
      type: "final_answer",
      content: "结论：稳定。",
    })
  })

  describe("monitor_proposal on final_answer", () => {
    it("parses a full monitor proposal", () => {
      const action = parseModelAction(JSON.stringify({
        type: "final_answer",
        content: "White Kjell 平均首响 13.9 秒，偏慢。",
        monitor_proposal: {
          target_type: "agent",
          target_name: "White Kjell",
          metric: "frt_avg_response_time_seconds",
          metric_label: "平均首响时长",
          baseline_value: 13.9,
          reason: "首响偏慢，可通过辅导改善，值得持续跟进",
          period: "weekly",
        },
      }))
      if (action.type !== "final_answer") throw new Error("expected final_answer")
      expect(action.monitorProposal).toEqual({
        targetType: "agent",
        targetName: "White Kjell",
        metric: "frt_avg_response_time_seconds",
        metricLabel: "平均首响时长",
        baselineValue: 13.9,
        reason: "首响偏慢，可通过辅导改善，值得持续跟进",
        period: "weekly",
      })
    })

    it("leaves monitorProposal undefined when absent (old path unchanged)", () => {
      const action = parseModelAction('{ "type": "final_answer", "content": "结论：稳定。" }')
      if (action.type !== "final_answer") throw new Error("expected final_answer")
      expect(action.monitorProposal).toBeUndefined()
    })

    it("drops a proposal missing target_name or metric", () => {
      const action = parseModelAction(JSON.stringify({
        type: "final_answer",
        content: "x",
        monitor_proposal: { target_type: "agent", reason: "no target/metric" },
      }))
      if (action.type !== "final_answer") throw new Error("expected final_answer")
      expect(action.monitorProposal).toBeUndefined()
    })

    it("defaults period to weekly and baseline to null on bad values", () => {
      const action = parseModelAction(JSON.stringify({
        type: "final_answer",
        content: "x",
        monitor_proposal: {
          target_name: "Team A", metric: "agent_negative_rate",
          target_type: "team", period: "hourly", baseline_value: "oops",
        },
      }))
      if (action.type !== "final_answer") throw new Error("expected final_answer")
      expect(action.monitorProposal?.period).toBe("weekly")
      expect(action.monitorProposal?.targetType).toBe("team")
      expect(action.monitorProposal?.baselineValue).toBeNull()
      expect(action.monitorProposal?.metricLabel).toBe("agent_negative_rate")
    })
  })
})
