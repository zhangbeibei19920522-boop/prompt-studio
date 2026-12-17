import type { AiProvider, ChatMessage, ChatOptions } from '@/types/ai'
import { proxyFetch } from './proxy-fetch'
import { isAbortError } from '@/lib/test-run-abort'

function matchesModelFamily(model: string, pattern: RegExp): boolean {
  const normalized = model.trim()
  return pattern.test(normalized) || pattern.test(normalized.replace(/^.*\//, ""))
}

function isCompletionTokenModel(model: string): boolean {
  return matchesModelFamily(model, /^(gpt-4o|gpt-5|5(?:[.-]|$)|o1|o3|o4)/i)
}

function isDefaultOnlyTemperatureModel(model: string): boolean {
  return matchesModelFamily(model, /^(gpt-5|5(?:[.-]|$)|o1|o3|o4)/i)
}

/**
 * Determine which token limit parameter to use.
 * Newer OpenAI models (gpt-4o, gpt-5, o1, o3, etc.) require max_completion_tokens.
 * Older/third-party models use max_tokens.
 */
function buildTokenLimit(model: string, maxTokens: number): Record<string, number> {
  const needsCompletionTokens = isCompletionTokenModel(model)
  return needsCompletionTokens
    ? { max_completion_tokens: maxTokens }
    : { max_tokens: maxTokens }
}

function buildTemperature(model: string, temperature: number | undefined): Record<string, number> {
  const defaultOnlyTemperature = isDefaultOnlyTemperatureModel(model)
  if (defaultOnlyTemperature) return {}
  return { temperature: temperature ?? 0.7 }
}

const CONNECTION_RETRY_LIMIT = 2
const CONNECTION_RETRY_BASE_MS = 400

function errorCauseDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = (error as NodeJS.ErrnoException).cause
  if (cause instanceof Error) {
    const code = (cause as NodeJS.ErrnoException).code
    return code ? `${cause.message} (${code})` : cause.message
  }
  if (cause) return String(cause)
  return error.message
}

// 连接层失败（代理抖动 / DNS / TLS / 连接重置）才重试；abort 与 HTTP 状态错误不重试。
function isRetriableConnectionError(error: unknown): boolean {
  if (isAbortError(error)) return false
  if (!(error instanceof Error)) return false
  const cause = (error as NodeJS.ErrnoException).cause as NodeJS.ErrnoException | undefined
  const code = cause?.code ?? (error as NodeJS.ErrnoException).code
  const retriableCodes = new Set([
    "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
  ])
  if (code && retriableCodes.has(code)) return true
  // undici 把代理/连接问题统一包成 "fetch failed"
  return /fetch failed/i.test(error.message)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"))
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error("aborted"))
    }, { once: true })
  })
}

/**
 * OpenAI-compatible provider.
 * Works with: OpenAI, Kimi, GLM, DeepSeek, Qwen, and any OpenAI-compatible API.
 */
export function createOpenAiCompatibleProvider(config: {
  apiKey: string
  model: string
  baseUrl: string
}): AiProvider {
  const { apiKey, model, baseUrl } = config

  async function chat(
    messages: ChatMessage[],
    options?: ChatOptions
  ): Promise<string> {
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
    const body = JSON.stringify({
      model,
      messages,
      ...buildTemperature(model, options?.temperature),
      ...buildTokenLimit(model, options?.maxTokens ?? 16384),
      stream: false,
    })

    let lastError: unknown
    for (let attempt = 0; attempt <= CONNECTION_RETRY_LIMIT; attempt += 1) {
      let res: Response
      try {
        res = await proxyFetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body,
          signal: options?.signal,
        })
      } catch (fetchError) {
        if (isAbortError(fetchError)) throw fetchError
        lastError = fetchError
        const detail = errorCauseDetail(fetchError)
        console.error('[OpenAI chat] fetch() threw:', {
          attempt: attempt + 1,
          error: fetchError instanceof Error ? fetchError.message : fetchError,
          cause: detail,
          url,
        })
        if (isRetriableConnectionError(fetchError) && attempt < CONNECTION_RETRY_LIMIT) {
          await delay(CONNECTION_RETRY_BASE_MS * (attempt + 1), options?.signal)
          continue
        }
        throw new Error(`AI API 连接失败: ${detail}. URL: ${url}`)
      }

      if (!res.ok) {
        const text = await res.text()
        throw new Error(`AI API error (${res.status}): ${text}`)
      }

      const data = await res.json()
      return data.choices?.[0]?.message?.content ?? ''
    }

    // 理论不可达：循环要么 return 要么 throw；兜底再抛一次最后的错误
    throw new Error(`AI API 连接失败: ${errorCauseDetail(lastError)}. URL: ${url}`)
  }

  async function* chatStream(
    messages: ChatMessage[],
    options?: ChatOptions
  ): AsyncGenerator<string> {
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`

    console.log('[OpenAI Stream] Request:', {
      url,
      model,
      messageCount: messages.length,
      firstMsgRole: messages[0]?.role,
      ...buildTemperature(model, options?.temperature),
      ...buildTokenLimit(model, options?.maxTokens ?? 16384),
    })

    let res: Response
    try {
      res = await proxyFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          ...buildTemperature(model, options?.temperature),
          ...buildTokenLimit(model, options?.maxTokens ?? 16384),
          stream: true,
        }),
        signal: options?.signal,
      }) as Response
    } catch (fetchError) {
      if (isAbortError(fetchError)) {
        throw fetchError
      }
      console.error('[OpenAI Stream] fetch() threw:', {
        error: fetchError instanceof Error ? fetchError.message : fetchError,
        stack: fetchError instanceof Error ? fetchError.stack : undefined,
        url,
        cause: fetchError instanceof Error ? (fetchError as NodeJS.ErrnoException).cause : undefined,
      })
      throw new Error(`AI API 连接失败: ${fetchError instanceof Error ? fetchError.message : '未知网络错误'}. URL: ${url}`)
    }

    console.log('[OpenAI Stream] Response:', {
      status: res.status,
      statusText: res.statusText,
      contentType: res.headers.get('content-type'),
    })

    if (!res.ok) {
      const text = await res.text()
      console.error('[OpenAI Stream] API error:', { status: res.status, body: text.slice(0, 500) })
      throw new Error(`AI API error (${res.status}): ${text}`)
    }

    const reader = res.body?.getReader()
    if (!reader) throw new Error('No response body')

    const decoder = new TextDecoder()
    let buffer = ''
    let chunkCount = 0

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed || !trimmed.startsWith('data: ')) continue
        const payload = trimmed.slice(6)
        if (payload === '[DONE]') {
          console.log('[OpenAI Stream] Done. Total chunks:', chunkCount)
          return
        }

        try {
          const json = JSON.parse(payload)
          const content = json.choices?.[0]?.delta?.content
          if (content) {
            chunkCount++
            yield content
          }
        } catch {
          console.warn('[OpenAI Stream] Malformed SSE payload:', payload.slice(0, 200))
        }
      }
    }
    console.log('[OpenAI Stream] Stream ended. Total chunks:', chunkCount)
  }

  return { chat, chatStream }
}
