import type { ConversationAuditRunEvent, StreamEvent, TestRunEvent } from '@/types/ai'
import type { MessageReference, TestSuiteRoutingConfig } from '@/types/database'
import type { RuntimeEvent, SentimentRuntimeResult } from '@/lib/sentiment-agent/runtime'

export type SentimentAgentStreamEvent =
  | { type: 'runtime-event'; event: RuntimeEvent }
  | { type: 'done'; data: SentimentRuntimeResult; sessionId?: string }
  | { type: 'error'; message: string }

function joinApiPath(basePath: string, path: string): string {
  const joined = `${basePath.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
  // 用纯净 origin 解析成绝对 URL：demo 链接带 Basic Auth 凭证（user:pass@host）时，
  // 相对路径会被浏览器带上凭证，而 fetch/Request 规范禁止 URL 含凭证 → 直接抛错。
  if (typeof window !== 'undefined' && window.location?.origin) {
    return new URL(joined, window.location.origin).toString()
  }
  return joined
}

/**
 * Stream Sentiment Agent progress and final result via SSE.
 */
export async function* streamSentimentAgentChat(request: {
  apiBasePath?: string
  sessionId: string
  content: string
  account: string
  projectName?: string
  threadContext?: string
  headers?: Record<string, string>
}): AsyncGenerator<SentimentAgentStreamEvent> {
  const res = await fetch(joinApiPath(request.apiBasePath ?? '/api/sentiment-agent', 'chat'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(request.headers ?? {}),
    },
    body: JSON.stringify({
      sessionId: request.sessionId,
      content: request.content,
      account: request.account,
      projectName: request.projectName,
      threadContext: request.threadContext,
      stream: true,
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    yield { type: 'error', message: `Sentiment Agent 请求失败 (${res.status}): ${text}` }
    return
  }

  const reader = res.body?.getReader()
  if (!reader) {
    yield { type: 'error', message: '无法读取 Sentiment Agent 响应流' }
    return
  }

  const decoder = new TextDecoder()
  let buffer = ''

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
      try {
        const event: SentimentAgentStreamEvent = JSON.parse(payload)
        yield event
        if (event.type === 'done' || event.type === 'error') return
      } catch {
        // Skip malformed data
      }
    }
  }
}

/**
 * Stream chat with the Agent API via SSE.
 */
export async function* streamChat(request: {
  sessionId: string
  content: string
  references: MessageReference[]
}): AsyncGenerator<StreamEvent> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!res.ok) {
    const text = await res.text()
    yield { type: 'error', message: `请求失败 (${res.status}): ${text}` }
    return
  }

  const reader = res.body?.getReader()
  if (!reader) {
    yield { type: 'error', message: '无法读取响应流' }
    return
  }

  const decoder = new TextDecoder()
  let buffer = ''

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
      try {
        const event: StreamEvent = JSON.parse(payload)
        yield event
        if (event.type === 'done' || event.type === 'error') return
      } catch {
        // Skip malformed data
      }
    }
  }
}

/**
 * Apply a prompt modification via API.
 */
export async function applyPrompt(data: {
  action: 'create' | 'update'
  promptId?: string
  projectId: string
  title: string
  content: string
  description: string
  tags: string[]
  variables: Array<{ name: string; description: string; defaultValue?: string }>
  changeNote: string
  sessionId: string
}): Promise<{ success: boolean; error?: string }> {
  const res = await fetch('/api/ai/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })

  const json = await res.json()
  return json
}

/**
 * Stream test chat with the Agent API via SSE.
 */
export async function* streamTestChat(request: {
  sessionId: string
  content: string
  references: MessageReference[]
  routingConfig?: TestSuiteRoutingConfig | null
}): AsyncGenerator<StreamEvent> {
  const res = await fetch('/api/ai/test-chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!res.ok) {
    const text = await res.text()
    yield { type: 'error', message: `测试对话请求失败 (${res.status}): ${text}` }
    return
  }

  const reader = res.body?.getReader()
  if (!reader) {
    yield { type: 'error', message: '无法读取响应流' }
    return
  }

  const decoder = new TextDecoder()
  let buffer = ''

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
      try {
        const event: StreamEvent = JSON.parse(payload)
        yield event
        if (event.type === 'done' || event.type === 'error') return
      } catch {
        // Skip malformed data
      }
    }
  }
}

/**
 * Stream test run execution via SSE.
 */
export async function* streamTestRun(
  suiteId: string,
  promptId: string | null,
  options: { signal?: AbortSignal; caseId?: string } = {}
): AsyncGenerator<TestRunEvent> {
  const res = await fetch(`/api/test-suites/${suiteId}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ promptId, caseId: options.caseId }),
    signal: options.signal,
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`测试运行请求失败 (${res.status}): ${text}`)
  }

  const reader = res.body?.getReader()
  if (!reader) {
    throw new Error('无法读取响应流')
  }

  const decoder = new TextDecoder()
  let buffer = ''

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
      try {
        const event: TestRunEvent = JSON.parse(payload)
        yield event
        if (event.type === 'test-complete' || event.type === 'test-error') return
      } catch {
        // Skip malformed data
      }
    }
  }
}

export async function* streamConversationAuditRun(
  jobId: string
): AsyncGenerator<ConversationAuditRunEvent> {
  const res = await fetch(`/api/conversation-audit-jobs/${jobId}/run`, {
    method: 'POST',
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`会话质检运行请求失败 (${res.status}): ${text}`)
  }

  const reader = res.body?.getReader()
  if (!reader) {
    throw new Error('无法读取响应流')
  }

  const decoder = new TextDecoder()
  let buffer = ''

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
      try {
        const event: ConversationAuditRunEvent = JSON.parse(payload)
        yield event
        if (event.type === 'audit-complete' || event.type === 'audit-error') return
      } catch {
        // Skip malformed data
      }
    }
  }
}
