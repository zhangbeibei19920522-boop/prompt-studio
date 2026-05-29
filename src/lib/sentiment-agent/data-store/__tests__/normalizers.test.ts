import { normalizeSentimentConversation, normalizeSentimentDetail } from "@/lib/sentiment-agent/data-store"

describe("sentiment data normalizers", () => {
  it("cleans monorepo sentimentSearch rows without exposing raw phone numbers", () => {
    const conversation = normalizeSentimentConversation({
      conversation_id: "conv-1",
      account: "hisensesentimentanalysis",
      conversation_title: "Warranty claim",
      date: "2026-05-27 08:15:00",
      agent: " Bob ",
      team: " Tier 1 ",
      phone: "+1 (555) 123-4567",
      areas: "CA (US)",
      duration: "00:02:30",
      sentiment: "negative",
      score: "82",
      category: ["warranty"],
      frt: "35",
      agent_quality_score: "78.5",
      agent_performance_score: "81",
    })

    expect(conversation).toMatchObject({
      conversationId: "conv-1",
      account: "hisensesentimentanalysis",
      title: "Warranty claim",
      agent: "Bob",
      agentNormalized: "bob",
      team: "Tier 1",
      teamNormalized: "tier 1",
      localDate: "2026-05-27",
      durationSeconds: 150,
      firstResponseTimeSeconds: 35,
      legacySentimentLabel: "negative",
      legacySentimentScore: 82,
      legacyQualityScore: 78.5,
      legacyPerformanceScore: 81,
    })
    expect(conversation.phoneMasked).toBe("+1******67")
    expect(conversation.phoneHash).toHaveLength(64)
    expect(JSON.stringify(conversation)).not.toContain("555")
  })

  it("cleans sentimentDetail turns with stable turn indexes and speaker roles", () => {
    const detail = normalizeSentimentDetail({
      conversation_id: "conv-1",
      account: "hisensesentimentanalysis",
      message: [
        { event: "user", text: "I waited too long.", time: "00:00:04", label: "negative", score: "0.2" },
        { event: "agent", text: "Please provide the model number.", time: "00:00:12", label: "neutral", score: "0.5" },
      ],
    })

    expect(detail.turns).toEqual([
      expect.objectContaining({
        conversationId: "conv-1",
        turnIndex: 0,
        role: "user",
        text: "I waited too long.",
        timeOffsetSeconds: 4,
        legacySentimentLabel: "negative",
        legacySentimentScore: 0.2,
      }),
      expect.objectContaining({
        conversationId: "conv-1",
        turnIndex: 1,
        role: "agent",
        text: "Please provide the model number.",
        timeOffsetSeconds: 12,
      }),
    ])
  })
})
