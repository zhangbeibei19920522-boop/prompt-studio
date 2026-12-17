import type { AiProvider, ChatMessage } from "@/types/ai"
import { runSentimentRuntime } from "@/lib/sentiment-agent/runtime"
import type { SentimentRuntimeResult } from "@/lib/sentiment-agent/runtime"
import { createDemoSentimentToolProviders, createSentimentToolLayer } from "./tool-layer"

interface RunSentimentDemoAgentInput {
  content: string
  account?: string
  projectName?: string
}

function createDemoProvider(): AiProvider {
  async function chat(messages: ChatMessage[]): Promise<string> {
    const hasToolResults = messages.some((message) => message.content.includes("Tool result from"))
    if (!hasToolResults) {
      return JSON.stringify({
        type: "tool_call",
        tool_calls: [
          {
            id: "call_metrics",
            name: "query_metrics",
            input: {
              time_expression: "today",
              query_type: "agent_ranking",
              metrics: ["negative_rate", "quality_score", "frt_timeout_rate"],
            },
          },
          {
            id: "call_conversations",
            name: "query_conversations",
            input: {
              mode: "risk_samples",
              risk_filter: "negative_or_frt_timeout",
            },
          },
          {
            id: "call_knowledge",
            name: "search_knowledge",
            input: {
              query: "FRT timeout acknowledgement empathy escalation coaching",
            },
          },
          {
            id: "call_match",
            name: "analyze_knowledge_match",
            input: {
              evidence_refs: ["ev-demo-1", "ev-demo-2"],
              knowledge_refs: ["kn-demo-frt", "kn-demo-rapport"],
            },
          },
          {
            id: "call_guidance",
            name: "generate_supervisor_guidance",
            input: {
              metric_summary: "Bob negative rate and FRT timeout are above the demo threshold.",
              evidence_refs: ["ev-demo-1", "ev-demo-2"],
              knowledge_matches: ["kn-demo-frt", "kn-demo-rapport"],
            },
          },
        ],
      })
    }

    return JSON.stringify({
      type: "final_answer",
      content: [
        "结论：今天优先关注 Bob 和 Alice。Bob 的负面率、FRT 超时率同时偏高，Alice 的质量分低于团队均值。",
        "",
        "异常：Bob 负面率 23%、FRT 超时率 18%；Alice 质量分 82，低于团队均值 88。",
        "",
        "原因：样本中主要问题集中在等待时间解释不足、首次回应缺少安抚、升级路径说明不清。",
        "",
        "证据：ev-demo-1 显示客户明确表达等待过久；ev-demo-2 显示坐席直接进入流程说明但缺少情绪承接。",
        "",
        "建议动作：先抽查 Bob 的超时会话，做一次 FRT 与开场安抚话术辅导；对 Alice 复盘政策解释类会话，并安排一次升级路径训练。",
        "",
        "可继续追问：可以问“给我 Bob 的具体会话证据”“和昨天比怎么样”“按团队看是什么原因”。",
      ].join("\n"),
    })
  }

  async function* chatStream(): AsyncGenerator<string> {
    yield await chat([])
  }

  return { chat, chatStream }
}

export async function runSentimentDemoAgent(
  input: RunSentimentDemoAgentInput
): Promise<SentimentRuntimeResult> {
  const demoProviders = createDemoSentimentToolProviders()

  return runSentimentRuntime({
    runId: `sentiment-demo-${Date.now()}`,
    threadId: `sentiment-demo-thread-${Date.now()}`,
    account: input.account ?? "hisensesentimentanalysis",
    userQuestion: input.content,
    threadContext: input.projectName ? `Current project: ${input.projectName}` : undefined,
    provider: createDemoProvider(),
    tools: createSentimentToolLayer(demoProviders),
    dataNow: "2026-05-27T08:00:00+08:00",
    now: "2026-05-27T08:00:00+08:00",
    maxIterations: 4,
    maxToolCalls: 8,
  })
}
