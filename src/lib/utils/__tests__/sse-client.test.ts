import { streamSentimentAgentChat, streamTestRun } from "@/lib/utils/sse-client"

describe("streamTestRun", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("forwards the abort signal to the test-run fetch request", async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      new ReadableStream({
        start(streamController) {
          streamController.enqueue(
            new TextEncoder().encode('data: {"type":"test-complete","data":{"runId":"run-1","score":88}}\n\n')
          )
          streamController.close()
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
        },
      }
    ))

    vi.stubGlobal("fetch", fetchMock)

    const events = []
    for await (const event of streamTestRun("suite-1", "prompt-a", { signal: controller.signal })) {
      events.push(event)
    }

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/test-suites/suite-1/run",
      expect.objectContaining({
        method: "POST",
        signal: controller.signal,
      })
    )
    expect(events).toEqual([
      { type: "test-complete", data: { runId: "run-1", score: 88 } },
    ])
  })
})

describe("streamSentimentAgentChat", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("requests streaming sentiment chat events and parses progress before done", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      new ReadableStream({
        start(streamController) {
          streamController.enqueue(
            new TextEncoder().encode([
              'data: {"type":"runtime-event","event":{"eventType":"tool_call_started","toolName":"query_metrics"}}',
              'data: {"type":"done","sessionId":"session-1","data":{"finalAnswer":"结论：完成","events":[]}}',
              "",
            ].join("\n\n"))
          )
          streamController.close()
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
        },
      }
    ))

    vi.stubGlobal("fetch", fetchMock)

    const events = []
    for await (const event of streamSentimentAgentChat({
      apiBasePath: "/api/sentiment-agent-demo",
      sessionId: "session-1",
      content: "今天哪些坐席需要关注？",
      account: "hisensesentimentanalysis",
      headers: { "X-Sentiment-Demo-Token": "demo-token" },
    })) {
      events.push(event)
    }

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sentiment-agent-demo/chat",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          "X-Sentiment-Demo-Token": "demo-token",
        }),
        body: JSON.stringify({
          sessionId: "session-1",
          content: "今天哪些坐席需要关注？",
          account: "hisensesentimentanalysis",
          projectName: undefined,
          threadContext: undefined,
          stream: true,
        }),
      })
    )
    expect(events).toEqual([
      { type: "runtime-event", event: { eventType: "tool_call_started", toolName: "query_metrics" } },
      { type: "done", sessionId: "session-1", data: { finalAnswer: "结论：完成", events: [] } },
    ])
  })
})
