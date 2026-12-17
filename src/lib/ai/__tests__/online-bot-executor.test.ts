import { toTimestampNs, parseUsefulParameters } from './online-bot-test-utils'
import { describe, expect, it, vi, afterEach } from 'vitest'

import { executeOnlineBotForCase } from '@/lib/ai/online-bot-executor'

describe('executeOnlineBotForCase', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('posts the test case query to the customer-specific online bot webhook with generated session fields', async () => {
    const replies = ['Opening greeting', 'Bot answer']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'No picture',
        input: 'My TV has no picture',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        livechatModel: '75u8qg',
        callSid: 'call-1',
        cid: 'cid-1',
        waitForStreamCompletion: false,
      },
    )

    expect(output).toBe('User: My TV has no picture\nAssistant: Bot answer')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://cdmtv-cdm4o.stg.cicadaspeech.net/cdm/webhook',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }),
    )

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const startBody = fetchMock.mock.calls[0]![1]!.body as URLSearchParams
    const body = fetchMock.mock.calls[1]![1]!.body as URLSearchParams
    expect(startBody.get('SpeechResult')).toBe('get_stared')
    expect(body.get('CallSid')).toBe('call-1')
    expect(body.get('Cid')).toBe('cid-1')
    expect(body.get('customer_client')).toBe('cdmtv')
    expect(body.get('llm_scene')).toBe('enter_llm')
    expect(body.get('SpeechResult')).toBe('My TV has no picture')
    expect(body.get('is_tele')).toBe('false')

    expect(startBody.get('useful_parameters')).toContain('"success": True')
    expect(body.get('useful_parameters')).toContain('"success": True')
    const startUsefulParameters = parseUsefulParameters(startBody.get('useful_parameters'))
    const usefulParameters = parseUsefulParameters(body.get('useful_parameters'))
    expect(startBody.get('message_id')).toBe(startUsefulParameters.message_id)
    expect(body.get('message_id')).toBe(usefulParameters.message_id)
    expect(body.get('message_id')).toMatch(/^qa-msg-/)
    expect(body.get('message_id')).not.toBe(startBody.get('message_id'))
    expect(startUsefulParameters).toMatchObject({
      collected_info: {},
      upstream_info: {},
      message_id: expect.stringMatching(/^qa-msg-/),
      language_code: 'en',
      visitor_info: {
        success: true,
        visitor: {
          _id: expect.stringMatching(/^qa-user-/),
          username: expect.stringMatching(/^qa-guest-/),
          status: 'online',
          name: 'Prompt QA',
          token: expect.stringMatching(/^qa-token-/),
          visitorEmails: [{ address: 'prompt-qa@example.com' }],
          livechatData: {
            email: 'prompt-qa@example.com',
            model: '75u8qg',
            type_of_hisense_product: 'hisensetv',
            language: 'en',
          },
          lastChat: {
            _id: 'call-1',
          },
        },
      },
      user_id: expect.stringMatching(/^qa-user-/),
      conversation_start_timestamp: expect.any(Number),
      history_strategy: { code: 0, msg: 'user not found' },
    })
    expect(usefulParameters).toMatchObject({
      message_id: expect.stringMatching(/^qa-msg-/),
      user_id: startUsefulParameters.user_id,
      conversation_start_timestamp: startUsefulParameters.conversation_start_timestamp,
      livechatData: {
        email: 'prompt-qa@example.com',
        model: '75u8qg',
        type_of_hisense_product: 'hisensetv',
        language: 'en',
      },
      visitor_info: {
        visitor: {
          _id: startUsefulParameters.user_id,
          livechatData: {
            model: '75u8qg',
          },
        },
      },
    })
    expect(usefulParameters.livechatData).not.toHaveProperty('phone')
    expect(usefulParameters.livechatData).not.toHaveProperty('serial')
    expect(usefulParameters.livechatData).not.toHaveProperty('source_id')
  })

  it('keeps shared cdm4o customers on the shared online bot webhook', async () => {
    const replies = ['Opening greeting', 'Shared bot answer']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const output = await executeOnlineBotForCase(
      {
        id: 'case-shared',
        title: 'Appliance support',
        input: 'My refrigerator is not cooling',
        context: '',
      },
      {
        customerClient: 'cdmappliance',
        livechatModel: '75u8qg',
        callSid: 'call-shared',
        cid: 'cid-shared',
        waitForStreamCompletion: false,
      },
    )

    expect(output).toBe('User: My refrigerator is not cooling\nAssistant: Shared bot answer')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://cdm4o.stg.cicadaspeech.net/cdm/webhook',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('uses the in-cluster customer-specific cdm4o service URL when running inside Kubernetes', async () => {
    vi.stubEnv('KUBERNETES_SERVICE_HOST', '10.0.0.1')
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: 'Bot answer' })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Greeting',
        input: 'hello',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        waitForStreamCompletion: false,
      },
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'http://cdmtv-cdm4o.stg.svc.cluster.local/cdm/webhook',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('uses the in-cluster shared cdm4o service URL for hisensesoundbar', async () => {
    vi.stubEnv('KUBERNETES_SERVICE_HOST', '10.0.0.1')
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: 'Soundbar answer' })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await executeOnlineBotForCase(
      {
        id: 'case-soundbar',
        title: 'Soundbar order status',
        input: 'Where is my order?',
        context: '',
      },
      {
        customerClient: 'hisensesoundbar',
        livechatModel: 'soundbar-livechat',
        callSid: 'call-soundbar',
        cid: 'cid-soundbar',
        waitForStreamCompletion: false,
      },
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'http://cdm4o.stg.svc.cluster.local/cdm/webhook',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('normalizes event-stream webhook replies for any customer', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = init.body as URLSearchParams
      const speechResult = body.get('SpeechResult')

      return {
        ok: true,
        async text() {
          if (speechResult === 'get_stared') {
            return JSON.stringify({ text: 'Opening greeting' })
          }

          return [
            'event: message',
            'data: {"text":"First part"}',
            '',
            'data: {"choices":[{"delta":{"content":" second"}}]}',
            '',
            'data: {"content":" third"}',
            '',
            'data: [DONE]',
            '',
          ].join('\n')
        },
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const output = await executeOnlineBotForCase(
      {
        id: 'case-2',
        title: 'Hisense no picture',
        input: 'My TV has no picture',
        context: '',
      },
      {
        customerClient: 'hisensetvagent',
        livechatModel: '75u8qg',
        callSid: 'call-2',
        cid: 'cid-2',
        waitForStreamCompletion: false,
      },
    )

    expect(output).toBe('User: My TV has no picture\nAssistant: First part second third')

    const body = fetchMock.mock.calls[0]![1]!.body as URLSearchParams
    expect(body.get('customer_client')).toBe('hisensetvagent')
  })

  it('uses the prod webhook and prod Loki workloads when configured', async () => {
    const replies = ['Opening greeting', 'Partial prod answer']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const queryLokiRangeImpl = vi.fn<typeof import('@/lib/loki/query').queryLokiRange>(async () => [
      {
        timestampNs: toTimestampNs(Date.now()),
        labels: { workload: 'prod/cdm4o' },
        record: {
          message: 'call-1 bot_chuck_reply_all: Complete prod answer, [root]',
        },
      },
    ])

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Prod case',
        input: 'hello',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        environment: 'prod',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        lokiToken: 'grafana-token',
        queryLokiRangeImpl,
      },
    )

    expect(output).toBe('User: hello\nAssistant: Complete prod answer')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://cdmtv-cdm4o.prod.cicadaspeech.net/cdm/webhook',
      expect.objectContaining({ method: 'POST' }),
    )
    const lokiQuery = queryLokiRangeImpl.mock.calls[0]![0].query
    expect(lokiQuery).toContain('default/cdm4o')
    expect(lokiQuery).toContain('default/cdmtv-cdm4o')
    expect(lokiQuery).not.toContain('prod/cdm4o')
    expect(lokiQuery).not.toContain('stg/')
    expect(queryLokiRangeImpl.mock.calls[0]![0].limit).toBeGreaterThanOrEqual(500)
  })


  it('primes each online bot conversation without displaying the hidden get_stared reply', async () => {
    const replies = ['Opening greeting', 'Troubleshooting answer']
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: replies.shift() })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'No picture',
        input: 'User: My TV has no picture\nAssistant:',
        context: '',
      },
      {
        customerClient: 'cdmtv',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        waitForStreamCompletion: false,
      },
    )

    expect(output).toBe('User: My TV has no picture\nAssistant: Troubleshooting answer')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const startBody = fetchMock.mock.calls[0]![1]!.body as URLSearchParams
    const userBody = fetchMock.mock.calls[1]![1]!.body as URLSearchParams
    expect(startBody.get('SpeechResult')).toBe('get_stared')
    expect(userBody.get('SpeechResult')).toBe('My TV has no picture')
    expect(output).not.toContain('Opening greeting')
    expect(output).not.toContain('get_stared')
  })

  it('does not prime agent-assist customers with a get_stared turn', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "text">>>(async () => ({
      ok: true,
      async text() {
        return JSON.stringify({ text: 'Agent assist answer' })
      },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const output = await executeOnlineBotForCase(
      {
        id: 'case-1',
        title: 'Agent assist',
        input: 'Customer has a Hisense Google TV and says the screen keeps flickering.',
        context: '',
      },
      {
        customerClient: 'hisensetvagent',
        livechatModel: '',
        callSid: 'call-1',
        cid: 'cid-1',
        waitForStreamCompletion: false,
      },
    )

    expect(output).toBe(
      'User: Customer has a Hisense Google TV and says the screen keeps flickering.\n' +
      'Assistant: Agent assist answer',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = fetchMock.mock.calls[0]![1]!.body as URLSearchParams
    expect(body.get('SpeechResult')).toBe('Customer has a Hisense Google TV and says the screen keeps flickering.')
    expect(body.get('customer_client')).toBe('hisensetvagent')
  })

})
