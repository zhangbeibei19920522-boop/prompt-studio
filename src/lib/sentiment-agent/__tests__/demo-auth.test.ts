import { describe, expect, it } from "vitest"

import { authorizeSentimentDemoRequest } from "@/lib/sentiment-agent/demo-auth"

describe("sentiment agent demo auth", () => {
  it("rejects demo requests when the demo token is not configured", () => {
    const result = authorizeSentimentDemoRequest(
      new Request("http://localhost/api/sentiment-agent-demo/chat"),
      {}
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(503)
      expect(result.error).toContain("SENTIMENT_AGENT_DEMO_TOKEN")
    }
  })

  it("accepts the configured token from the demo request header", () => {
    const result = authorizeSentimentDemoRequest(
      new Request("http://localhost/api/sentiment-agent-demo/chat", {
        headers: { "X-Sentiment-Demo-Token": "demo-secret" },
      }),
      { SENTIMENT_AGENT_DEMO_TOKEN: "demo-secret" }
    )

    expect(result).toEqual({ ok: true })
  })

  it("accepts the configured token from the URL query for the first demo page load", () => {
    const result = authorizeSentimentDemoRequest(
      new Request("http://localhost/sentiment-agent-demo?token=demo-secret"),
      { SENTIMENT_AGENT_DEMO_TOKEN: "demo-secret" }
    )

    expect(result).toEqual({ ok: true })
  })

  it("rejects missing or wrong tokens", () => {
    const result = authorizeSentimentDemoRequest(
      new Request("http://localhost/api/sentiment-agent-demo/chat", {
        headers: { "X-Sentiment-Demo-Token": "wrong" },
      }),
      { SENTIMENT_AGENT_DEMO_TOKEN: "demo-secret" }
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe(401)
    }
  })
})
