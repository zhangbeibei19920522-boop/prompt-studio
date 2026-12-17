const undiciMock = vi.hoisted(() => ({
  ProxyAgent: vi.fn(function ProxyAgent(this: { url?: string }, url: string) {
    this.url = url
  }),
  fetch: vi.fn(),
}))

vi.mock("undici", () => undiciMock)

describe("proxyFetch", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    undiciMock.ProxyAgent.mockClear()
    undiciMock.fetch.mockReset()
    undiciMock.fetch.mockResolvedValue(new Response("ok"))
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("global"))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("prefers AI_PROXY_URL over generic proxy environment variables", async () => {
    vi.stubEnv("AI_PROXY_URL", "http://ai-proxy.example:8080")
    vi.stubEnv("HTTPS_PROXY", "http://generic-proxy.example:8080")

    const { proxyFetch } = await import("@/lib/ai/proxy-fetch")

    await proxyFetch("https://api.openai.com/v1/models")

    expect(undiciMock.ProxyAgent).toHaveBeenCalledWith("http://ai-proxy.example:8080")
    expect(undiciMock.fetch).toHaveBeenCalledTimes(1)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
