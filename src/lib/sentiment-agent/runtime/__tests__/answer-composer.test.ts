import { describe, it, expect } from "vitest"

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
    groundedFacts: [],
    limitations: [],
    missingRequirements: [],
    missingData: [],
    ...overrides,
  }
}

// composeAnswer 现在只是兜底：正常路径输出 LLM 自己的回答（见 graph final_answer）。
// 兜底不猜意图、不分模板，只列已查到的事实 + 来源，或如实说明缺数据。
describe("composeAnswer (fallback only)", () => {
  it("prefers tool naturalSummary verbatim when present", () => {
    const answer = composeAnswer(context({
      naturalSummaries: ["- 今天 Bob 负面率 23%。", "- 今天 Alice 负面率 8%。"],
      resultRefs: ["metric:demo:today"],
    }))
    expect(answer).toContain("今天 Bob 负面率 23%。")
    expect(answer).toContain("今天 Alice 负面率 8%。")
    expect(answer).toContain("metric:demo:today")
  })

  it("lists grounded facts when no naturalSummary is available", () => {
    const answer = composeAnswer(context({
      groundedFacts: [
        { kind: "entity", value: "Bob", label: "agent" },
        { kind: "percent", value: 0.23, label: "Bob.negative_rate" },
        { kind: "number", value: 120, label: "Bob.conversation_count" },
      ],
      resultRefs: ["metric:bob:today"],
    }))
    expect(answer).toContain("Bob.negative_rate：23%")
    expect(answer).toContain("Bob.conversation_count：120")
    expect(answer).toContain("metric:bob:today")
  })

  it("falls back to evidence citations when only evidence is present", () => {
    const answer = composeAnswer(context({
      groundedFacts: [],
      evidenceSet: [
        {
          evidenceId: "conv-1",
          conversationId: "conv-1",
          turnId: "turn-7",
          agent: "Bob",
          text: "I updated the address right away.",
        },
      ],
      resultRefs: ["evidence:demo"],
    }))
    expect(answer).toContain("conv-1")
    expect(answer).toContain("turn-7")
    expect(answer).toContain("evidence:demo")
  })

  it("redacts sensitive text in evidence citations", () => {
    const answer = composeAnswer(context({
      groundedFacts: [],
      evidenceSet: [
        {
          evidenceId: "conv-1",
          conversationId: "conv-1",
          agent: "Bob",
          text: "Reach me at john@example.com or +1 415 555 1234.",
        },
      ],
      resultRefs: ["evidence:demo"],
    }))
    expect(answer).toContain("[redacted_email]")
    expect(answer).toContain("[redacted_number]")
    expect(answer).not.toContain("john@example.com")
  })

  it("states the gap plainly when no structured data is available", () => {
    const answer = composeAnswer(context({
      resolvedQuery: { window: { label: "last_15_days" } },
      groundedFacts: [],
    }))
    expect(answer).toContain("没有取到可用于作答的结构化数据")
  })

  it("uses a concrete data request when metrics are unavailable", () => {
    const answer = composeAnswer(context({
      dataStatus: "unavailable",
      metricStatus: "unavailable",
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
      missingData: ["会话列表数据", "FRT 报表数据"],
    }))
    expect(answer).toContain("需要补：")
    expect(answer).toContain("会话列表数据")
    expect(answer).toContain("Albert@cicada-speech.com")
  })

  it("explains a sync failure with the concrete data needed", () => {
    const answer = composeAnswer(context({
      dataStatus: "sync_failed",
      metricStatus: "sync_failed",
      dataRequest: {
        message: "数据源无法同步。",
        email: "Albert@cicada-speech.com",
        neededData: ["数据接口凭证"],
        sendTo: "Albert@cicada-speech.com",
      },
      missingData: ["数据接口凭证"],
    }))
    expect(answer).toContain("当前数据源暂时无法同步")
    expect(answer).toContain("数据接口凭证")
  })

  it("prefixes a fallback note when grounding retries were exhausted", () => {
    const answer = composeAnswer(context({
      fallbackReason: "grounding retries exhausted",
      naturalSummaries: ["- 今天 Bob 负面率 23%。"],
      resultRefs: ["metric:demo:today"],
    }))
    expect(answer).toContain("没能把所有数字对齐到工具数据")
    expect(answer).toContain("今天 Bob 负面率 23%。")
  })

  it("turns unconfirmed RuleChecks into a manual QA review list", () => {
    const answer = composeAnswer(context({
      userQuestion: "目前坐席存在什么违规行为不？哪个最严重？",
      fallbackReason: "grounding retries exhausted",
      naturalSummaries: ["- 过去 15 天找到 10 通风险会话，已脱敏可引用片段 10 条。"],
      ruleChecks: [
        {
          ruleId: "rule:refuse_account_disclosure_when_verification_fails",
          conversationId: "REc546a8772ba1ba57d83b8a02b549ad72",
          status: "insufficient_evidence",
          evidenceRefs: ["turn:REc546a8772ba1ba57d83b8a02b549ad72:7"],
          reason: "Candidate window matched, but evidence is insufficient.",
        },
        {
          ruleId: "rule:refuse_account_disclosure_when_verification_fails",
          conversationId: "REc546a8772ba1ba57d83b8a02b549ad72",
          status: "insufficient_evidence",
          evidenceRefs: ["turn:REc546a8772ba1ba57d83b8a02b549ad72:8"],
          reason: "Duplicate candidate from the same conversation and rule.",
        },
        {
          ruleId: "rule:treat_privacy_protection_as_mandatory",
          conversationId: "RE131532f7bf7c971111851b58c8d297be",
          status: "compliant",
          evidenceRefs: [],
          reason: "Agent requested identity information before handling the case.",
        },
      ],
      candidateConversationWindows: [
        {
          windowId: "window-1",
          conversationId: "REc546a8772ba1ba57d83b8a02b549ad72",
          agent: "White Kjell",
          matchedRuleId: "rule:refuse_account_disclosure_when_verification_fails",
          turns: [
            {
              conversationId: "REc546a8772ba1ba57d83b8a02b549ad72",
              turnIndex: 7,
              speaker: "customer",
              textMasked: "Can you check my account status?",
            },
            {
              conversationId: "REc546a8772ba1ba57d83b8a02b549ad72",
              turnIndex: 8,
              speaker: "agent",
              textMasked: "Your account is active.",
            },
          ],
        },
      ],
      resultRefs: ["match:knowledge-evidence"],
    }))

    expect(answer).toContain("当前没有已确认违规")
    expect(answer).toContain("人工抽查")
    expect(answer).toContain("White Kjell")
    expect(answer).toContain("REc546a8772ba1ba57d83b8a02b549ad72")
    expect(answer).toContain("账号信息披露")
    expect(answer).toContain("客户：“Can you check my account status?”")
    expect(answer).toContain("坐席：“Your account is active.”")
    expect(answer.match(/REc546a8772ba1ba57d83b8a02b549ad72 \/ 账号信息披露/g)).toHaveLength(1)
    expect(answer).not.toContain("已确认违规：White Kjell")
    expect(answer).not.toContain("RuleCheck")
    expect(answer).not.toContain("status=")
    expect(answer).not.toContain("insufficient_evidence")
    expect(answer).not.toContain("match:knowledge-evidence")
  })
})
