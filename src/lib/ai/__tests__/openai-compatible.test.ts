import { createOpenAiCompatibleProvider } from "@/lib/ai/openai-compatible"
import { proxyFetch } from "@/lib/ai/proxy-fetch"

vi.mock("@/lib/ai/proxy-fetch", () => ({
  proxyFetch: vi.fn(),
}))

function okResponse(content = "ok") {
  return {
    ok: true,
    json: async () => ({
      choices: [{ message: { content } }],
    }),
  } as Response
}

describe("createOpenAiCompatibleProvider", () => {
  beforeEach(() => {
    vi.mocked(proxyFetch).mockReset()
    vi.mocked(proxyFetch).mockResolvedValue(okResponse())
  })

  it("omits temperature for gpt-5 family models", async () => {
    const provider = createOpenAiCompatibleProvider({
      apiKey: "test-key",
      model: "gpt-5",
      baseUrl: "https://api.openai.com/v1",
    })

    await provider.chat([{ role: "user", content: "hello" }])

    const init = vi.mocked(proxyFetch).mock.calls[0]?.[1] as RequestInit
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body.model).toBe("gpt-5")
    expect(body).not.toHaveProperty("temperature")
  })

  it("treats shorthand 5.x models like gpt-5 compatible models", async () => {
    const provider = createOpenAiCompatibleProvider({
      apiKey: "test-key",
      model: "5.5",
      baseUrl: "https://api.openai.com/v1",
    })

    await provider.chat([{ role: "user", content: "hello" }])

    const init = vi.mocked(proxyFetch).mock.calls[0]?.[1] as RequestInit
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body.model).toBe("5.5")
    expect(body).not.toHaveProperty("temperature")
    expect(body).not.toHaveProperty("max_tokens")
    expect(body.max_completion_tokens).toBe(16384)
  })

  it("keeps the existing default temperature for non-restricted compatible models", async () => {
    const provider = createOpenAiCompatibleProvider({
      apiKey: "test-key",
      model: "gpt-4.1",
      baseUrl: "https://api.openai.com/v1",
    })

    await provider.chat([{ role: "user", content: "hello" }])

    const init = vi.mocked(proxyFetch).mock.calls[0]?.[1] as RequestInit
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body.temperature).toBe(0.7)
  })

  it("retries a connection-layer 'fetch failed' then succeeds", async () => {
    vi.mocked(proxyFetch)
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(okResponse("recovered"))
    const provider = createOpenAiCompatibleProvider({
      apiKey: "k", model: "gpt-4.1", baseUrl: "https://api.openai.com/v1",
    })

    const result = await provider.chat([{ role: "user", content: "hi" }])
    expect(result).toBe("recovered")
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(2)
  })

  it("retries on ECONNRESET cause then succeeds", async () => {
    const err = new TypeError("fetch failed")
    ;(err as NodeJS.ErrnoException).cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })
    vi.mocked(proxyFetch).mockRejectedValueOnce(err).mockResolvedValueOnce(okResponse("ok2"))
    const provider = createOpenAiCompatibleProvider({
      apiKey: "k", model: "gpt-4.1", baseUrl: "https://api.openai.com/v1",
    })

    expect(await provider.chat([{ role: "user", content: "hi" }])).toBe("ok2")
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(2)
  })

  it("does NOT retry HTTP status errors (4xx)", async () => {
    vi.mocked(proxyFetch).mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => "rate limited",
    } as Response)
    const provider = createOpenAiCompatibleProvider({
      apiKey: "k", model: "gpt-4.1", baseUrl: "https://api.openai.com/v1",
    })

    await expect(provider.chat([{ role: "user", content: "hi" }])).rejects.toThrow(/429/)
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(1)
  })

  it("does NOT retry aborts", async () => {
    const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" })
    vi.mocked(proxyFetch).mockRejectedValue(abortErr)
    const provider = createOpenAiCompatibleProvider({
      apiKey: "k", model: "gpt-4.1", baseUrl: "https://api.openai.com/v1",
    })

    await expect(provider.chat([{ role: "user", content: "hi" }])).rejects.toThrow()
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(1)
  })

  it("throws with cause detail after exhausting connection retries", async () => {
    const err = new TypeError("fetch failed")
    ;(err as NodeJS.ErrnoException).cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    vi.mocked(proxyFetch).mockRejectedValue(err)
    const provider = createOpenAiCompatibleProvider({
      apiKey: "k", model: "gpt-4.1", baseUrl: "https://api.openai.com/v1",
    })

    await expect(provider.chat([{ role: "user", content: "hi" }])).rejects.toThrow(/连接失败.*ECONNREFUSED/)
    // 初次 + 2 次重试 = 3
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(3)
  })
})
