import { afterEach, describe, expect, it, vi } from 'vitest'

import { getLiveKitAgentsApiConfig } from '@/lib/livekit/agent-registry'
import {
  executeLiveKitOnlineBotForCaseWithMetadata,
  LiveKitOnlineBotExecutionError,
} from '@/lib/ai/livekit-online-bot-executor'

vi.mock('@/lib/livekit/agent-registry', () => ({
  getLiveKitAgentsApiConfig: vi.fn(),
}))

const getConfigMock = vi.mocked(getLiveKitAgentsApiConfig)

function jsonResponse(status: number, body: unknown): Response {
  const responseBody = status === 201 && body && typeof body === 'object' && !Array.isArray(body)
    && 'session_id' in body && !('initial_messages' in body)
    ? { ...body, initial_messages: [{ kind: 'assistant_message', text: 'How can I help?' }] }
    : body
  return new Response(JSON.stringify(responseBody), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function createConfig(fetchImpl: typeof fetch) {
  return {
    agentId: 'agent-tv-us',
    suiteId: 'suite-1',
    runId: 'run-1',
    fetchImpl,
  }
}

describe('executeLiveKitOnlineBotForCaseWithMetadata', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    getConfigMock.mockReset()
  })

  it('waits for and records every Bot opening before the first User turn without adding it to legacy actualOutput', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, {
          session_id: 'ses-1', status: 'ready',
          initial_messages: [
            { kind: 'assistant_message', text: 'Welcome.' },
            { kind: 'assistant_message', text: 'What model is your TV?' },
          ],
        })
      }
      if (init?.method === 'POST') return jsonResponse(200, {
        session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'Thanks for the model.',
      })
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Opening', input: 'User: It is a Roku TV.' }, createConfig(fetchImpl),
    )

    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ initial_message_timeout_seconds: 10 })
    expect(result.turns).toMatchObject([
      { role: 'assistant', content: 'Welcome.', initialMessage: true, sessionId: 'ses-1' },
      { role: 'assistant', content: 'What model is your TV?', initialMessage: true, sessionId: 'ses-1' },
      { role: 'user', content: 'It is a Roku TV.', sessionId: 'ses-1' },
      { role: 'assistant', content: 'Thanks for the model.', sessionId: 'ses-1' },
    ])
    expect(result.actualOutput).toBe('User: It is a Roku TV.\nAssistant: Thanks for the model.')
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE'])
  })

  it('closes a ready session when the opening is absent or malformed, without sending a User turn', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    for (const initialMessages of [[], [{ kind: 'assistant_message', text: '' }], [{ kind: 'user_message', text: 'hello' }]]) {
      const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.method === 'POST') return jsonResponse(201, {
          session_id: 'ses-1', status: 'ready', initial_messages: initialMessages,
        })
        return jsonResponse(200, { status: 'ended' })
      })

      await expect(executeLiveKitOnlineBotForCaseWithMetadata(
        { id: 'case-1', title: 'Opening', input: 'hello' }, createConfig(fetchImpl),
      )).rejects.toThrow(/initial_messages|opening/i)
      expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'DELETE'])
    }
  })

  it('accepts nine opening messages, matching the suite generation probe limit', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).endsWith('/text-test-sessions')) return jsonResponse(201, {
        session_id: 'ses-1', status: 'ready',
        initial_messages: Array.from({ length: 9 }, (_, index) => ({ kind: 'assistant_message', text: `Opening ${index + 1}` })),
      })
      if (init?.method === 'POST') return jsonResponse(200, {
        session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'Answer',
      })
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Many openings', input: 'hello' }, createConfig(fetchImpl),
    )
    expect(result.turns.filter((turn) => turn.initialMessage).map((turn) => turn.content))
      .toEqual(Array.from({ length: 9 }, (_, index) => `Opening ${index + 1}`))
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE'])
  })

  it('closes a created session when its status is not ready', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse(201, {
        session_id: 'ses-1', status: 'starting', initial_messages: [{ kind: 'assistant_message', text: 'Hello' }],
      })
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Not ready', input: 'hello' }, createConfig(fetchImpl),
    )).rejects.toThrow(/did not become ready/)
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'DELETE'])
  })

  it('closes a session_id included in a failed create response while preserving the API error', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse(503, {
        session_id: 'ses-503', detail: 'agent unavailable',
      })
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Create failure', input: 'hello' }, createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agents API create session failed (503): agent unavailable')
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'DELETE'])
    expect(String(fetchImpl.mock.calls[1]?.[0])).toContain('/text-test-sessions/ses-503')
  })

  it('rejects a blank opening even when another opening message is valid and closes the session', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return jsonResponse(201, {
        session_id: 'ses-1', status: 'ready', initial_messages: [
          { kind: 'assistant_message', text: 'Hello' }, { kind: 'assistant_message', text: ' ' },
        ],
      })
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Mixed blank', input: 'hello' }, createConfig(fetchImpl),
    )).rejects.toThrow(/initial_messages|opening/i)
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'DELETE'])
  })

  it('creates one session, sends multi-turn input serially, and closes it', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test/', token: 'secret-token' })
    const calls: string[] = []
    let firstTurnFinished = false
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method}:${url}`)
      if (init?.method === 'POST' && String(url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, {
          session_id: 'ses-1',
          status: 'ready',
          room_name: 'room-1',
          dispatch_id: 'dispatch-1',
        })
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init?.body))
        if (body.text === 'second question') {
          expect(firstTurnFinished).toBe(true)
        }
        if (body.text === 'first question') firstTurnFinished = true
        return jsonResponse(200, {
          session_id: 'ses-1',
          turn_id: body.text === 'first question' ? 'turn-1' : 'turn-2',
          status: 'completed',
          assistant_text: body.text === 'first question' ? 'first answer' : 'second answer',
          latency_seconds: 1.25,
          tool_calls: body.text === 'first question'
            ? [{ tool_name: 'search_knowledge', status: 'succeeded', arguments: { query: 'safe' } }]
            : [],
        })
      }
      return jsonResponse(200, { session_id: 'ses-1', status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      {
        id: 'case-1',
        title: 'Multi-turn',
        input: 'User: first question\nAssistant:\nUser: second question\nAssistant:',
      },
      createConfig(fetchImpl),
    )

    expect(calls).toEqual([
      'POST:https://agents.example.test/agents/agent-tv-us/text-test-sessions',
      'POST:https://agents.example.test/agents/agent-tv-us/text-test-sessions/ses-1/turns',
      'POST:https://agents.example.test/agents/agent-tv-us/text-test-sessions/ses-1/turns',
      'DELETE:https://agents.example.test/agents/agent-tv-us/text-test-sessions/ses-1',
    ])
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      metadata: { suite_id: 'suite-1', run_id: 'run-1', case_id: 'case-1' },
      idle_timeout_seconds: 180,
      connect_timeout_seconds: 20,
      ready_timeout_seconds: 20,
      initial_message_timeout_seconds: 10,
    })
    expect(result).toMatchObject({
      cid: 'ses-1',
      actualOutput: 'User: first question\nAssistant: first answer\nUser: second question\nAssistant: second answer',
      turns: [
        { role: 'assistant', content: 'How can I help?', initialMessage: true, sessionId: 'ses-1' },
        { role: 'user', content: 'first question', sessionId: 'ses-1' },
        {
          role: 'assistant', content: 'first answer', sessionId: 'ses-1', turnId: 'turn-1',
          executionStatus: 'completed', latencyMs: 1250, roomName: 'room-1', dispatchId: 'dispatch-1',
          toolCalls: [{ toolName: 'search_knowledge', status: 'succeeded', arguments: { query: 'safe' } }],
        },
        { role: 'user', content: 'second question', sessionId: 'ses-1' },
        { role: 'assistant', content: 'second answer', sessionId: 'ses-1', turnId: 'turn-2' },
      ],
    })
  })

  it('preserves a timed-out partial response, closes it, then retries the complete case once', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    let sessionCount = 0
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        sessionCount += 1
        return jsonResponse(201, { session_id: `ses-${sessionCount}`, status: 'ready' })
      }
      if (init?.method === 'POST') {
        if (sessionCount === 1) {
          return jsonResponse(200, {
            session_id: 'ses-1', turn_id: 'turn-timeout', status: 'timed_out', assistant_text: 'partial answer',
            latency_seconds: 5, warnings: ['Authorization: Bearer do-not-keep'],
            tool_calls: [{ tool_name: 'search', status: 'started', arguments: { api_key: 'private' } }],
          })
        }
        return jsonResponse(200, { session_id: 'ses-2', turn_id: 'turn-success', status: 'completed', assistant_text: 'complete answer' })
      }
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Failure', input: 'User: hello' },
      createConfig(fetchImpl),
    )

    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE', 'POST', 'POST', 'DELETE'])
    expect(result).toMatchObject({
      cid: 'ses-2',
      retryCount: 1,
      actualOutput: 'User: hello\nAssistant: complete answer',
      turns: [
        { role: 'assistant', content: 'How can I help?', initialMessage: true, sessionId: 'ses-1', attempt: 1 },
        { role: 'user', content: 'hello', sessionId: 'ses-1', attempt: 1 },
        {
          role: 'assistant', content: 'partial answer', sessionId: 'ses-1', turnId: 'turn-timeout',
          executionStatus: 'timed_out', latencyMs: 5000, httpStatus: 200, attempt: 1,
          warnings: ['Authorization: [redacted]'],
          toolCalls: [{ toolName: 'search', status: 'started', arguments: { api_key: '[redacted]' } }],
        },
        { role: 'assistant', content: 'How can I help?', initialMessage: true, sessionId: 'ses-2', attempt: 2 },
        { role: 'user', content: 'hello', sessionId: 'ses-2', attempt: 2 },
        { role: 'assistant', content: 'complete answer', sessionId: 'ses-2', turnId: 'turn-success', executionStatus: 'completed', attempt: 2 },
      ],
    })
    expect(JSON.stringify(result)).not.toContain('do-not-keep')
  })

  it('recreates the session and replays the full case once when a turn returns HTTP 410', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    let sessionCount = 0
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        sessionCount += 1
        return jsonResponse(201, { session_id: `ses-${sessionCount}`, status: 'ready' })
      }
      if (init?.method === 'POST' && sessionCount === 1) return jsonResponse(410, { detail: 'session expired' })
      if (init?.method === 'POST') return jsonResponse(200, { session_id: 'ses-2', turn_id: 'turn-2', status: 'completed', assistant_text: 'answer' })
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Expired', input: 'User: hello' }, createConfig(fetchImpl),
    )

    expect(result).toMatchObject({ cid: 'ses-2', retryCount: 1 })
    expect(result.turns).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: 'ses-1', executionStatus: 'session_expired', httpStatus: 410, attempt: 1 }),
      expect.objectContaining({ sessionId: 'ses-2', executionStatus: 'completed', attempt: 2 }),
    ]))
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE', 'POST', 'POST', 'DELETE'])
  })

  it('treats cleanup HTTP 410 as already closed and never replays a completed case', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    let sessionsCreated = 0
    let turnsSent = 0
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        sessionsCreated += 1
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') {
        turnsSent += 1
        return jsonResponse(200, { session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'answer' })
      }
      return jsonResponse(410, { detail: 'session already closed' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Already closed', input: 'hello' }, createConfig(fetchImpl),
    )
    expect(result).toMatchObject({ cid: 'ses-1' })
    expect(result).not.toHaveProperty('retryCount')
    expect(sessionsCreated).toBe(1)
    expect(turnsSent).toBe(1)
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE'])
  })

  it('replays the full case once when a turn reports disconnected', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    let sessionsCreated = 0
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        sessionsCreated += 1
        return jsonResponse(201, { session_id: `ses-${sessionsCreated}`, status: 'ready' })
      }
      if (init?.method === 'POST' && sessionsCreated === 1) {
        return jsonResponse(200, { session_id: 'ses-1', turn_id: 'turn-disconnected', status: 'disconnected', assistant_text: 'partial' })
      }
      if (init?.method === 'POST') {
        return jsonResponse(200, { session_id: 'ses-2', turn_id: 'turn-complete', status: 'completed', assistant_text: 'answer' })
      }
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Disconnected', input: 'hello' }, createConfig(fetchImpl),
    )).resolves.toMatchObject({ cid: 'ses-2', retryCount: 1 })
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE', 'POST', 'POST', 'DELETE'])
  })

  it('does not replay a case for an Agent error and exposes bounded diagnostics on the error', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') return jsonResponse(200, {
        session_id: 'ses-1', turn_id: 'turn-error', status: 'error', assistant_text: 'partial',
        warnings: ['token=private'], tool_calls: [{ tool_name: 'lookup', error: 'password=private' }],
      })
      return jsonResponse(200, { status: 'ended' })
    })

    const error = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Agent error', input: 'hello' }, createConfig(fetchImpl),
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(LiveKitOnlineBotExecutionError)
    expect(error).toMatchObject({ retryCount: 0 })
    expect((error as LiveKitOnlineBotExecutionError).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ executionStatus: 'error', warnings: ['token=[redacted]'] }),
    ]))
    expect(JSON.stringify(error)).not.toContain('private')
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE'])
  })

  it('uses a client timeout greater than the configured response timeout', async () => {
    vi.useFakeTimers()
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('request aborted')))
    }))

    const pending = executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Timeout', input: 'hello' },
      { ...createConfig(fetchImpl), responseTimeoutSeconds: 5 },
    ).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(75_001)
    await expect(pending).resolves.toMatchObject({ message: expect.stringContaining('create session client timeout') })
    vi.useRealTimers()
  })

  it('applies the create deadline to a stalled response body as well as the response headers', async () => {
    vi.useFakeTimers()
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { bodyController = controller },
    }), { status: 201 }))

    const pending = executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Stalled create body', input: 'hello' }, createConfig(fetchImpl),
    ).catch((error: unknown) => error)
    let settled = false
    void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(75_001)
    for (let index = 0; index < 20 && !settled; index += 1) await Promise.resolve()
    const settledBeforeRelease = settled
    if (!settledBeforeRelease) bodyController?.error(new Error('release stalled body'))
    const error = await pending
    vi.useRealTimers()

    expect(settledBeforeRelease).toBe(true)
    expect(error).toMatchObject({ message: expect.stringContaining('create session client timeout') })
  })

  it('uses an independent cleanup signal after the main operation was aborted', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const controller = new AbortController()
    let cleanupSignalAborted: boolean | undefined
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        controller.abort()
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      cleanupSignalAborted = init?.signal?.aborted
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Abort cleanup', input: 'hello' },
      { ...createConfig(fetchImpl), signal: controller.signal },
    )).rejects.toThrow(/abort/i)
    expect(cleanupSignalAborted).toBe(false)
  })

  it('surfaces a clear error for an unsuccessful HTTP response', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async () => jsonResponse(429, { detail: 'too many sessions' }))

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Rate limited', input: 'hello' },
      createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agents API create session failed (429): too many sessions')
  })

  it('surfaces transport failures and does not attempt cleanup without a session id', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async () => { throw new Error('network unavailable') })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Transport', input: 'hello' },
      createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agents API create session transport error: network unavailable')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('closes an established session when the run is aborted before its next turn', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const controller = new AbortController()
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        controller.abort()
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Abort', input: 'hello' },
      { ...createConfig(fetchImpl), signal: controller.signal },
    )).rejects.toThrow(/abort/i)
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'DELETE'])
  })

  it('does not return sensitive or unbounded tool payload values', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') {
        return jsonResponse(200, {
          session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'answer',
          tool_calls: [{
            tool_name: 'lookup', status: 'succeeded',
            arguments: { authorization: 'Bearer private', nested: { api_key: 'private', note: 'x'.repeat(1_100) } },
          }],
        })
      }
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Safe diagnostics', input: 'hello' }, createConfig(fetchImpl),
    )

    expect(result.turns[2]?.toolCalls?.[0]?.arguments).toEqual({
      authorization: '[redacted]',
      nested: { api_key: '[redacted]', note: expect.stringContaining('[truncated]') },
    })
    expect(JSON.stringify(result)).not.toContain('Bearer private')
  })

  it('closes an established session after a malformed turn response', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') return new Response('not-json', { status: 200 })
      return jsonResponse(200, { status: 'ended' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Malformed', input: 'hello' }, createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agents API turn returned malformed JSON')
    expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE'])
  })

  it('surfaces close failure after successful turns', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') {
        return jsonResponse(200, { session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'answer' })
      }
      return jsonResponse(503, { detail: 'cannot close' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Close', input: 'hello' },
      createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agents API close session failed (503): cannot close')
  })

  it('preserves a primary turn failure when closing that session also fails', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') {
        return jsonResponse(503, { detail: 'turn unavailable' })
      }
      return jsonResponse(503, { detail: 'close unavailable' })
    })

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Primary failure', input: 'hello' }, createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agents API turn failed (503): turn unavailable')
  })

  it('rejects inputs over the API limit without creating a session', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn()

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Too long', input: `User: ${'a'.repeat(1001)}` },
      createConfig(fetchImpl),
    )).rejects.toThrow('LiveKit Agent turn text exceeds the 1000 character limit')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects a turn timeout outside the documented 5 to 180 second range before creating a session', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn()

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Invalid timeout', input: 'hello' },
      { ...createConfig(fetchImpl), responseTimeoutSeconds: 4 },
    )).rejects.toThrow('LiveKit Agent response timeout must be between 5 and 180 seconds')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('bounds retained diagnostics and actual output', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') return jsonResponse(200, {
        session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'a'.repeat(25_000),
        tool_calls: Array.from({ length: 30 }, (_, index) => ({ tool_name: `tool-${index}`, result: { text: 'b'.repeat(2_000) } })),
      })
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Bounded', input: 'hello' }, createConfig(fetchImpl),
    )

    expect(result.actualOutput.length).toBeLessThanOrEqual(20_000 + '…[truncated]'.length)
    expect(result.turns).toHaveLength(3)
    expect(result.turns[2]?.toolCalls).toHaveLength(24)
    expect(JSON.stringify(result.turns[2]?.toolCalls)).toContain('[truncated]')
  })

  it('rejects an oversized streamed API response without consuming its full body', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const encoder = new TextEncoder()
    let chunksRead = 0
    let cancelled = false
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead += 1
        controller.enqueue(encoder.encode('x'.repeat(32 * 1024)))
        if (chunksRead === 20) controller.close()
      },
      cancel() { cancelled = true },
    }), { status: 201, headers: { 'Content-Type': 'application/json' } }))

    await expect(executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Oversized response', input: 'hello' }, createConfig(fetchImpl),
    )).rejects.toThrow(/create session response exceeds .* byte limit/)
    expect(chunksRead).toBeLessThan(20)
    expect(cancelled).toBe(true)
  })

  it('enforces one shared bounded diagnostic payload budget across tool arguments, requests, and results', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'secret-token' })
    const payload = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`field_${index}`, 'x'.repeat(1_200)]))
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') return jsonResponse(200, {
        session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'answer',
        tool_calls: Array.from({ length: 4 }, (_, index) => ({
          tool_name: `tool-${index}`,
          arguments: { authorization: 'Bearer private', ...payload },
          request: payload,
          result: payload,
        })),
      })
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Shared diagnostic budget', input: 'hello' }, createConfig(fetchImpl),
    )
    const persistedToolPayloads = result.turns[2]?.toolCalls?.map(({ arguments: args, request, result: toolResult }) => ({ args, request, result: toolResult }))
    expect(new TextEncoder().encode(JSON.stringify(persistedToolPayloads)).byteLength).toBeLessThanOrEqual(16 * 1024)
    expect(JSON.stringify(persistedToolPayloads)).toContain('[truncated]')
    expect(JSON.stringify(persistedToolPayloads)).not.toContain('private')
    expect(result.turns[2]?.warnings).toContain('LiveKit tool diagnostics were truncated to the safety budget')
  })

  it('does not include API credentials in results or logs', async () => {
    getConfigMock.mockReturnValue({ baseUrl: 'https://agents.example.test', token: 'do-not-expose-this-token' })
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && String(_url).endsWith('/text-test-sessions')) {
        return jsonResponse(201, { session_id: 'ses-1', status: 'ready' })
      }
      if (init?.method === 'POST') {
        return jsonResponse(200, { session_id: 'ses-1', turn_id: 'turn-1', status: 'completed', assistant_text: 'answer' })
      }
      return jsonResponse(200, { status: 'ended' })
    })

    const result = await executeLiveKitOnlineBotForCaseWithMetadata(
      { id: 'case-1', title: 'Credential safety', input: 'hello' },
      createConfig(fetchImpl),
    )

    expect(JSON.stringify(result)).not.toContain('do-not-expose-this-token')
    expect(consoleSpy).not.toHaveBeenCalled()
  })
})
