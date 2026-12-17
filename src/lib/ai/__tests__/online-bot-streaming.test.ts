import { toTimestampNs, parseUsefulParameters } from './online-bot-test-utils'
import { describe, expect, it, vi, afterEach } from 'vitest'

import { executeOnlineBotForCase, executeOnlineBotForCaseWithMetadata } from '@/lib/ai/online-bot-executor'

describe('executeOnlineBotForCase', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('waits for the complete streamed bot reply before sending the next user query', async () => {
    const calls: string[] = []
    const replies = ['Opening greeting', 'First partial', 'Second partial']
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = init.body as URLSearchParams
      calls.push(`fetch:${body.get('SpeechResult')}`)
      return {
        ok: true,
        async text() {
          return JSON.stringify({ text: replies.shift() })
        },
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const completeReplies = ['Opening metadata poll', 'Complete first answer', 'Complete second answer']
    const queryLokiRangeImpl = vi.fn(async () => {
      const completeReply = completeReplies.shift() ?? 'Unexpected answer'
      calls.push(`loki:${completeReply}`)
      return [
        {
          timestampNs: toTimestampNs(Date.now()),
          labels: { workload: 'stg/cdm4o' },
          record: {
            message: `call-1 bot_chuck_reply_all: ${completeReply}, [root] [/src/backend/utils/cdm/async_calls_cdm.py - stream_llm_result_cdm - L690]`,
          },
        },
      ]
    })

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Multi-turn',
        input: 'User: My TV has no picture\nAssistant:\nUser: The model is 75u8qg\nAssistant:',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        lokiToken: 'grafana-token',
        queryLokiRangeImpl,
      },
    )

    expect(output).toBe(
      'User: My TV has no picture\n' +
      'Assistant: Complete first answer\n' +
      'User: The model is 75u8qg\n' +
      'Assistant: Complete second answer',
    )
    expect(calls).toEqual([
      'fetch:get_stared',
      'loki:Opening metadata poll',
      'fetch:My TV has no picture',
      'loki:Complete first answer',
      'fetch:The model is 75u8qg',
      'loki:Complete second answer',
    ])
    const messageIds = fetchMock.mock.calls.map(([, init]) => {
      const body = init!.body as URLSearchParams
      expect(body.get('useful_parameters')).toContain('"success": True')
      const usefulParameters = parseUsefulParameters(body.get('useful_parameters'))
      expect(usefulParameters).toMatchObject({
        collected_info: {},
        upstream_info: {},
        message_id: expect.stringMatching(/^qa-msg-/),
        visitor_info: {
          success: true,
          visitor: {
            _id: expect.stringMatching(/^qa-user-/),
          },
        },
        history_strategy: { code: 0, msg: 'user not found' },
      })
      expect(body.get('message_id')).toBe(usefulParameters.message_id)
      return usefulParameters.message_id
    })
    expect(new Set(messageIds).size).toBe(messageIds.length)
    expect(queryLokiRangeImpl).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.stringContaining('call-1'),
      token: 'grafana-token',
    }))
  })

  it('returns stage metadata for each completed online bot assistant turn', async () => {
    const replies = ['Opening greeting', 'Partial answer']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const queryLokiRangeImpl = vi.fn(async () => {
      const now = Date.now()
      return [
        {
          timestampNs: toTimestampNs(now),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_received',
            session_id: 'call-1',
            params: { SpeechResult: 'My TV has no picture' },
          },
        },
        {
          timestampNs: toTimestampNs(now + 1),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_completed',
            session_id: 'call-1',
            message_id: 'message-1',
          },
        },
        {
          timestampNs: toTimestampNs(now + 2),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.stage.llm_completed',
            session_id: 'call-1',
            message_id: 'message-1',
            stage: 'P-TV_Cdmtv_Model_Number_Precheck',
          },
        },
        {
          timestampNs: toTimestampNs(now + 3),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-1',
            chunk: 'Please share the model number.',
          },
        },
        {
          timestampNs: toTimestampNs(now + 4),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.final_chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-1',
            chunk: '',
          },
        },
        {
          timestampNs: toTimestampNs(now + 5),
          labels: { workload: 'stg/cdm4o' },
          record: {
            message: 'push kafka message: Please share the model number., message_id: message-1, new_stage: , master_q: enter_llm, customer_issue:',
          },
        },
      ]
    })

    const result = await executeOnlineBotForCaseWithMetadata(
      {
        id: 'case-1',
        title: 'No picture',
        input: 'My TV has no picture',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        lokiToken: 'grafana-token',
        queryLokiRangeImpl,
      },
    )

    expect(result.cid).toBe('call-1')
    expect(result.actualOutput).toContain('Assistant: Please share the model number.')
    expect(result.turns).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: 'My TV has no picture',
        sessionId: 'call-1',
      }),
      expect.objectContaining({
        role: 'assistant',
        content: 'Please share the model number.',
        sessionId: 'call-1',
        messageId: 'message-1',
        stageName: 'P-TV_Cdmtv_Model_Number_Precheck',
        masterQuestion: 'enter_llm',
      }),
    ]))
  })

  it('does not reuse a previous streamed reply while waiting for the current turn', async () => {
    const replies = ['Opening greeting', 'First partial', 'Second partial']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    let lokiCallCount = 0
    const queryLokiRangeImpl = vi.fn(async () => {
      lokiCallCount += 1
      const now = Date.now()

      if (lokiCallCount === 1) {
        return [
          {
            timestampNs: toTimestampNs(now),
            labels: { workload: 'stg/cdm4o' },
            record: {
              message: 'opening metadata unavailable',
            },
          },
        ]
      }

      if (lokiCallCount === 2) {
        return [
          {
            timestampNs: toTimestampNs(now),
            labels: { workload: 'stg/cdm4o' },
            record: {
              message: 'call-1 bot_chuck_reply_all: First complete answer, [root]',
            },
          },
        ]
      }

      if (lokiCallCount === 3) {
        return [
          {
            timestampNs: toTimestampNs(now),
            labels: { workload: 'stg/cdm4o' },
            record: {
              message: 'call-1 bot_chuck_reply_all: First complete answer, [root]',
            },
          },
          {
            timestampNs: toTimestampNs(now + 1),
            labels: { workload: 'stg/cdm4o' },
            record: {
              event_name: 'cdm4o.cdm_webhook.request_received',
              session_id: 'call-1',
              params: { SpeechResult: 'The model is 75u8qg' },
            },
          },
          {
            timestampNs: toTimestampNs(now + 2),
            labels: { workload: 'stg/cdm4o' },
            record: {
              event_name: 'cdm4o.cdm_webhook.request_completed',
              session_id: 'call-1',
              message_id: 'message-2',
            },
          },
          {
            timestampNs: toTimestampNs(now + 3),
            labels: { workload: 'stg/cdm4o' },
            record: {
              event_name: 'cdm4o.answer.chunk_emitted',
              session_id: 'call-1',
              message_id: 'message-2',
              chunk: 'Second partial answer',
            },
          },
        ]
      }

      return [
        {
          timestampNs: toTimestampNs(now),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_received',
            session_id: 'call-1',
            params: { SpeechResult: 'The model is 75u8qg' },
          },
        },
        {
          timestampNs: toTimestampNs(now + 1),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_completed',
            session_id: 'call-1',
            message_id: 'message-2',
          },
        },
        {
          timestampNs: toTimestampNs(now + 2),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-2',
            chunk: 'Second complete answer',
          },
        },
        {
          timestampNs: toTimestampNs(now + 3),
          labels: { workload: 'stg/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.final_chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-2',
            chunk: '',
          },
        },
      ]
    })

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Multi-turn',
        input: 'User: My TV has no picture\nAssistant:\nUser: The model is 75u8qg\nAssistant:',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        lokiToken: 'grafana-token',
        queryLokiRangeImpl,
      },
    )

    expect(output).toBe(
      'User: My TV has no picture\n' +
      'Assistant: First complete answer\n' +
      'User: The model is 75u8qg\n' +
      'Assistant: Second complete answer',
    )
    expect(queryLokiRangeImpl).toHaveBeenCalledTimes(4)
  })

  it('does not treat a delayed legacy finish log from a previous turn as the current streamed reply completion', async () => {
    const replies = ['Opening greeting', 'First webhook partial', 'Second webhook partial']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    let lokiCallCount = 0
    const queryLokiRangeImpl = vi.fn(async () => {
      lokiCallCount += 1
      const now = Date.now()

      if (lokiCallCount === 1) {
        return [
          {
            timestampNs: toTimestampNs(now),
            labels: { workload: 'default/cdm4o' },
            record: {
              message: 'opening metadata unavailable',
            },
          },
        ]
      }

      if (lokiCallCount === 2) {
        return [
          {
            timestampNs: toTimestampNs(now),
            labels: { workload: 'default/cdm4o' },
            record: {
              event_name: 'cdm4o.cdm_webhook.request_received',
              session_id: 'call-1',
              params: { SpeechResult: 'Customer has a Hisense Google TV and says the screen keeps flickering.' },
            },
          },
          {
            timestampNs: toTimestampNs(now + 1),
            labels: { workload: 'default/cdm4o' },
            record: {
              event_name: 'cdm4o.cdm_webhook.request_completed',
              session_id: 'call-1',
              message_id: 'message-1',
            },
          },
          {
            timestampNs: toTimestampNs(now + 2),
            labels: { workload: 'default/cdm4o' },
            record: {
              event_name: 'cdm4o.answer.chunk_emitted',
              session_id: 'call-1',
              message_id: 'message-1',
              chunk: 'First complete answer',
            },
          },
          {
            timestampNs: toTimestampNs(now + 3),
            labels: { workload: 'default/cdm4o' },
            record: {
              event_name: 'cdm4o.answer.final_chunk_emitted',
              session_id: 'call-1',
              message_id: 'message-1',
              chunk: '',
            },
          },
        ]
      }

      const partialSecondRecords = [
        {
          timestampNs: toTimestampNs(now),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_received',
            session_id: 'call-1',
            params: { SpeechResult: 'Use the US fault tree, file 2590 Google TV 2.9.26.' },
          },
        },
        {
          timestampNs: toTimestampNs(now + 1),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_completed',
            session_id: 'call-1',
            message_id: 'message-2',
          },
        },
        {
          timestampNs: toTimestampNs(now + 2),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-2',
            chunk: 'Second partial',
          },
        },
        {
          timestampNs: toTimestampNs(now + 3),
          labels: { workload: 'default/cdm4o' },
          record: {
            message: 'call-1, finish stream_llm_result thread',
          },
        },
      ]

      if (lokiCallCount === 3) {
        return partialSecondRecords
      }

      return [
        ...partialSecondRecords,
        {
          timestampNs: toTimestampNs(now + 4),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-2',
            chunk: ' complete answer',
          },
        },
        {
          timestampNs: toTimestampNs(now + 5),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.final_chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-2',
            chunk: '',
          },
        },
      ]
    })

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Agent assist multi-turn',
        input:
          'User: Customer has a Hisense Google TV and says the screen keeps flickering.\n' +
          'Assistant:\n' +
          'User: Use the US fault tree, file 2590 Google TV 2.9.26.\n' +
          'Assistant:',
        context: '',
      },
      {
        customerClient: 'hisensetvagent',
        environment: 'prod',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        lokiToken: 'grafana-token',
        queryLokiRangeImpl,
      },
    )

    expect(output).toBe(
      'User: Customer has a Hisense Google TV and says the screen keeps flickering.\n' +
      'Assistant: First complete answer\n' +
      'User: Use the US fault tree, file 2590 Google TV 2.9.26.\n' +
      'Assistant: Second partial complete answer',
    )
    expect(queryLokiRangeImpl).toHaveBeenCalledTimes(4)
  })

  it('waits for quiet structured chunks instead of returning an early legacy partial reply', async () => {
    vi.useFakeTimers()
    const baseTimestampMs = new Date('2026-06-16T10:02:30.000Z').getTime()
    vi.setSystemTime(baseTimestampMs)

    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: 'Webhook partial heading' })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const speechResult = 'Use the US fault tree, file 2590 Google TV 2.9.26.'
    let lokiCallCount = 0
    const queryLokiRangeImpl = vi.fn(async () => {
      lokiCallCount += 1
      const baseRecords = [
        {
          timestampNs: toTimestampNs(baseTimestampMs + 100),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_received',
            session_id: 'call-1',
            params: { SpeechResult: speechResult },
          },
        },
        {
          timestampNs: toTimestampNs(baseTimestampMs + 200),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-1',
            chunk: '## US Fault Tree — File 2590 (Google TV 2.',
          },
        },
        {
          timestampNs: toTimestampNs(baseTimestampMs + 300),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.cdm_webhook.request_completed',
            session_id: 'call-1',
            message_id: 'message-1',
          },
        },
        {
          timestampNs: toTimestampNs(baseTimestampMs + 400),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-1',
            chunk: '9.26): Screen Flickering (Hisense Google TV)',
          },
        },
        {
          timestampNs: toTimestampNs(baseTimestampMs + 450),
          labels: { workload: 'default/cdm4o' },
          record: {
            message: 'call-1 bot_chuck_reply_all: ## US Fault Tree — File 2590 (Google TV 2.9.26): Screen Flickering (Hisense Google TV), [root]',
          },
        },
      ]

      if (lokiCallCount === 1) {
        return baseRecords
      }

      return [
        ...baseRecords,
        {
          timestampNs: toTimestampNs(baseTimestampMs + 500),
          labels: { workload: 'default/cdm4o' },
          record: {
            event_name: 'cdm4o.answer.chunk_emitted',
            session_id: 'call-1',
            message_id: 'message-1',
            chunk: '\n\n### 1) Verify symptom / scope\n1. Confirm flicker type.',
          },
        },
      ]
    })

    const outputPromise = executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Agent assist fault tree',
        input: speechResult,
        context: '',
      },
      {
        customerClient: 'hisensetvagent',
        environment: 'prod',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        lokiToken: 'grafana-token',
        queryLokiRangeImpl,
      },
    )
    await vi.advanceTimersByTimeAsync(6_000)
    const output = await outputPromise

    expect(output).toBe(
      'User: Use the US fault tree, file 2590 Google TV 2.9.26.\n' +
      'Assistant: ## US Fault Tree — File 2590 (Google TV 2.9.26): Screen Flickering (Hisense Google TV)\n\n' +
      '### 1) Verify symptom / scope\n' +
      '1. Confirm flicker type.',
    )
    expect(queryLokiRangeImpl.mock.calls.length).toBeGreaterThan(1)
  })

})
