import { composeAnswer } from "@/lib/sentiment-agent/runtime/answer-composer"
import type { AnswerContext } from "@/lib/sentiment-agent/runtime/types"

function context(overrides: Partial<AnswerContext> = {}): AnswerContext {
  return {
    userQuestion: "今天哪些坐席需要关注？",
    dataStatus: "ready",
    metricStatus: "ready",
    evidenceStatus: "ready",
    knowledgeStatus: "ready",
    guidanceStatus: "ready",
    metricResults: [],
    evidenceSet: [],
    evidenceRefs: [],
    knowledgeHits: [],
    knowledgeMatches: [],
    knowledgeEvidenceLinks: [],
    supervisorGuidance: [],
    citations: [],
    resultRefs: [],
    limitations: [],
    missingRequirements: [],
    missingData: [],
    ...overrides,
  }
}

describe("composeAnswer", () => {
  it("builds a supervisor answer only from AnswerContext facts", () => {
    const answer = composeAnswer(context({
      metricResults: [
        { agent: "Bob", negativeRate: 0.23, qualityScore: 84, frtTimeoutRate: 0.18 },
      ],
      evidenceSet: [
        {
          id: "ev-demo-1",
          conversationId: "conv-demo-1001",
          turnId: "turn-12",
          agent: "Bob",
          text: "Customer waited for the first response and repeated the same request.",
        },
      ],
      knowledgeMatches: [
        { ruleId: "kn-demo-frt", gap: "first response acknowledgement" },
      ],
      supervisorGuidance: [
        {
          agent: "Bob",
          action: "Review FRT timeout conversations and coach on first response acknowledgement.",
        },
      ],
      resultRefs: ["metric:demo:today", "evidence:demo:risk"],
    }))

    expect(answer).toContain("结论：")
    expect(answer).toContain("异常：")
    expect(answer).toContain("原因：")
    expect(answer).toContain("证据：")
    expect(answer).toContain("建议动作：")
    expect(answer).toContain("可继续追问：")
    expect(answer).toContain("Bob")
    expect(answer).toContain("23%")
    expect(answer).toContain("conv-demo-1001")
    expect(answer).toContain("turn-12")
    expect(answer).toContain("metric:demo:today")
    expect(answer).not.toContain("Alice")
    expect(answer).not.toContain("99%")
  })

  it("uses a concrete data request instead of business conclusions when metrics are unavailable", () => {
    const answer = composeAnswer(context({
      dataStatus: "unavailable",
      metricStatus: "unavailable",
      metricResults: [],
      resolvedQuery: {
        window: {
          label: "last_15_days",
          start: "2026-05-12T00:00:00+08:00",
          end: "2026-05-27T08:30:00+08:00",
          timezone: "Asia/Shanghai",
          granularity: "day",
        },
      },
      dataRequest: {
        message: "当前查询范围内缺少完成该分析所需的数据，请发送到 Albert@cicada-speech.com。",
        email: "Albert@cicada-speech.com",
        neededData: ["会话列表数据", "FRT 报表数据"],
        sendTo: "Albert@cicada-speech.com",
      },
      missingData: ["conversation_metrics", "frt_report"],
    }))

    expect(answer).toContain("暂时不能给出可靠结论")
    expect(answer).toContain("会话列表数据")
    expect(answer).toContain("FRT 报表数据")
    expect(answer).toContain("Albert@cicada-speech.com")
    expect(answer).toContain("过去 15 天")
    expect(answer).not.toContain("当前时间窗口的数据")
    expect(answer).not.toContain("当前这个时间窗口的数据")
    expect(answer).not.toContain("还没有完成接入或清洗")
    expect(answer).not.toContain("异常：")
    expect(answer).not.toContain("建议动作：")
  })

  it("uses sync failure fallback without making business conclusions", () => {
    const answer = composeAnswer(context({
      dataStatus: "sync_failed",
      metricStatus: "sync_failed",
      metricResults: [
        { agent: "Bob", negativeRate: 0.23 },
      ],
      missingData: ["数据接口"],
    }))

    expect(answer).toContain("当前数据源暂时无法同步")
    expect(answer).toContain("数据接口")
    expect(answer).toContain("Albert@cicada-speech.com")
    expect(answer).not.toContain("Bob")
    expect(answer).not.toContain("异常：")
  })

  it("answers from conversation evidence when no metric results were requested", () => {
    const answer = composeAnswer(context({
      userQuestion: "哪些坐席有违规发言，都说了些什么",
      dataStatus: "partial",
      evidenceStatus: "partial",
      metricStatus: undefined,
      metricResults: [],
      evidenceSet: [
        {
          conversationId: "conv-risk-1",
          agent: "Bob",
          date: "2026-05-27 08:00:00",
          riskTags: ["negative_emotion"],
          sentiment: "negative",
        },
        {
          conversationId: "conv-risk-2",
          agent: "Alice",
          date: "2026-05-27 09:00:00",
          riskTags: ["frt_breach"],
          sentiment: "neutral",
        },
      ],
      resolvedQuery: {
        window: { label: "last_15_days" },
      },
      limitations: ["Conversation rows are available, but detail turns are missing."],
      dataRequest: {
        message: "请补齐会话详情数据。",
        email: "Albert@cicada-speech.com",
        neededData: ["会话详情数据，包含 conversation_id、逐轮发言角色、发言时间、发言文本"],
        sendTo: "Albert@cicada-speech.com",
      },
      resultRefs: ["evidence:hisense:last_15_days"],
    }))

    expect(answer).toContain("过去 15 天")
    expect(answer).toContain("Bob")
    expect(answer).toContain("Alice")
    expect(answer).toContain("conv-risk-1")
    expect(answer).toContain("conv-risk-2")
    expect(answer).toContain("还不能确认具体说了什么")
    expect(answer).toContain("会话详情数据")
    expect(answer).toContain("Albert@cicada-speech.com")
    expect(answer).not.toContain("指标结果")
    expect(answer).not.toContain(["没有返回可用的", "指标结果"].join(""))
  })

  it("downgrades cause and evidence language when conversation evidence is unavailable", () => {
    const answer = composeAnswer(context({
      metricResults: [
        { agent: "Bob", negativeRate: 0.23 },
      ],
      evidenceStatus: "unavailable",
      evidenceSet: [],
    }))

    expect(answer).toContain("Bob")
    expect(answer).toContain("23%")
    expect(answer).toContain("当前只能做指标级判断")
    expect(answer).toContain("会话详情数据")
    expect(answer).not.toContain("会话 conv")
  })

  it("answers requested entity attributes from metric result rows", () => {
    const answer = composeAnswer(context({
      userQuestion: "他属于哪个 team？",
      resolvedQuery: {
        window: { label: "last_15_days" },
        scope: {
          account: "hisensesentimentanalysis",
          agent: "Bowen Monique",
        },
        query_type: "breakdown",
      },
      metricResults: [
        {
          overview: { conversationCount: 90 },
          agentRanking: [
            {
              agent: "Bowen Monique",
              team: null,
              teamRaw: "Unassigned",
              teamStatus: "unresolved",
              teamExplanation: "上游会话和坐席报表返回 Unassigned，不能视为正式团队名称",
              conversationCount: 90,
            },
          ],
        },
      ],
      resultRefs: ["metric:hisense:last_15_days:breakdown"],
    }))

    expect(answer).toContain("Bowen Monique")
    expect(answer).toContain("未识别到")
    expect(answer).toContain("Unassigned")
    expect(answer).toContain("不是正式团队名称")
    expect(answer).toContain("坐席维表")
    expect(answer).not.toContain("属于 Unassigned team")
    expect(answer).not.toContain("需要关注")
    expect(answer).not.toContain("当前负面率")
  })

  it("summarizes nested agent ranking metric results from the demo data store", () => {
    const answer = composeAnswer(context({
      metricResults: [
        {
          overview: { conversationCount: 248, negativeRate: 0.14 },
          agentRanking: [
            { agent: "Bob", negativeRate: 0.23, qualityScore: 84, frtTimeoutRate: 0.18 },
            { agent: "Alice", negativeRate: 0.16, qualityScore: 82, frtTimeoutRate: 0.09 },
          ],
        },
      ],
      evidenceStatus: "unavailable",
      evidenceSet: [],
      resultRefs: ["metric:demo:today"],
    }))

    expect(answer).toContain("Bob")
    expect(answer).toContain("Alice")
    expect(answer).toContain("23%")
    expect(answer).toContain("18%")
    expect(answer).not.toContain("当前负面率 暂无")
  })

  it("does not let known agent count in overview override a negative-rate ranking answer", () => {
    const answer = composeAnswer(context({
      userQuestion: "负面率最高的坐席是哪个",
      resolvedQuery: {
        window: { label: "last_7_days" },
        query_type: "ranking",
        metrics: ["agent_negative_rate", "conversation_count"],
      },
      metricResults: [
        {
          overview: {
            conversationCount: 1570,
            activeAgentCount: 33,
            knownAgentCount: 33,
            negativeRate: 0.006,
          },
          agentRanking: [
            { agent: "Bob", negativeRate: 0.23, conversationCount: 12 },
            { agent: "Alice", negativeRate: 0.16, conversationCount: 20 },
          ],
        },
      ],
      evidenceStatus: "unavailable",
      evidenceSet: [],
      resultRefs: ["metric:hisensesentimentanalysis:last_7_days:ranking"],
    }))

    expect(answer).toContain("Bob")
    expect(answer).toContain("23%")
    expect(answer).not.toContain("当前清洗数据资产中共识别到 33 个坐席")
    expect(answer).not.toContain("不等同于正式在职坐席")
  })

  it("answers active agent count questions directly from overview metrics", () => {
    const answer = composeAnswer(context({
      userQuestion: "今天有几个坐席有对话？",
      resolvedQuery: {
        window: { label: "today" },
      },
      metricResults: [
        {
          overview: {
            conversationCount: 3,
            activeAgentCount: 2,
          },
        },
      ],
      resultRefs: ["metric:local:today"],
    }))

    expect(answer).toContain("今天有 2 个坐席有对话")
    expect(answer).toContain("共 3 通会话")
    expect(answer).toContain("metric:local:today")
    expect(answer).not.toContain("异常：")
    expect(answer).not.toContain("建议动作：")
  })

  it("answers known agent count from metric results without anomaly wording", () => {
    const answer = composeAnswer(context({
      userQuestion: "我们有几个坐席",
      resolvedQuery: {
        window: { label: "all_available" },
        query_type: "overview",
        metrics: ["known_agent_count"],
      },
      metricResults: [
        {
          overview: {
            knownAgentCount: 33,
            activeAgentCount: 33,
            conversationCount: 4227,
          },
        },
      ],
      limitations: ["knownAgentCount is derived from cleaned conversation data, not roster data."],
      resultRefs: ["metric:hisensesentimentanalysis:all_available:overview"],
    }))

    expect(answer).toContain("33 个坐席")
    expect(answer).toContain("当前清洗数据资产")
    expect(answer).toContain("不等同于正式在职坐席")
    expect(answer).toContain("metric:hisensesentimentanalysis:all_available:overview")
    expect(answer).not.toContain("异常：")
    expect(answer).not.toContain("建议动作：")
  })
})
