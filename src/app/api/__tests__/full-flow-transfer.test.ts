import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'

const root = process.cwd()
let dir: string
let projectId: string
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const request = (body: unknown) => new NextRequest('http://localhost/api', {
  method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
})

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-full-flow-'))
  process.chdir(dir)
  vi.resetModules()
  const { createProject } = await import('@/lib/db/repositories/projects')
  projectId = createProject({ name: 'TV', description: '', businessDescription: '', businessGoal: '',
    businessBackground: '', customerKey: 'cdmtv' }).id
})
afterEach(async () => {
  const { getDb } = await import('@/lib/db')
  getDb().close()
  process.chdir(root)
  fs.rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function manualSuite() {
  const suites = await import('@/app/api/projects/[id]/test-suites/route')
  const res = await suites.POST(request({ name: 'Manual', section: 'full-flow', targetType: 'online-bot',
    config: { onlineBotCustomerClient: 'other', onlineBotBaseUrl: 'http://invalid.invalid' } }), params(projectId))
  const { data } = await res.json()
  expect(data.config.onlineBotCustomerClient).toBe('cdmtv')
  expect(data.config.onlineBotEnvironment).toBe('stg')
  expect(data.config.onlineBotBaseUrl).toBeFalsy()
  const cases = await import('@/app/api/test-suites/[id]/cases/route')
  const saved = await cases.POST(request({ title: 'Picture', input: 'User: No picture\nAssistant:\nUser: Yes\nAssistant:',
    expectedOutput: '', metadata: { onlineBotLivechatModel: '75U8QG' } }), params(data.id))
  expect(saved.status).toBe(201)
  const item = (await saved.json()).data
  expect(item.metadata.onlineBotLivechatModel).toBe('75U8QG')
  return { id: data.id, caseId: item.id }
}

describe('Full-flow Tests', () => {
  it('persists multiple turns, actual CID, run history and manual review independently of unit tests', async () => {
    const { id, caseId } = await manualSuite()
    const replies = ['Welcome', 'Check power', 'Done']
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: replies.shift() })))
    vi.stubGlobal('fetch', fetchMock)
    const run = await import('@/app/api/test-suites/[id]/run/route')
    const response = await run.POST(request({}), params(id))
    expect(await response.text()).toContain('test-complete')
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const { findLatestTestRun } = await import('@/lib/db/repositories/test-runs')
    const latest = findLatestTestRun(id)!
    expect(latest.results[0].actualOutput).toContain('Check power')
    expect(latest.results[0].cid).toBeTruthy()
    expect(latest.results[0].onlineBotTurns).toHaveLength(4)
    const review = await import('@/app/api/test-runs/[id]/review/route')
    expect((await review.POST(request({ caseId, passed: true }), params(latest.id))).ok).toBe(true)
    expect(findLatestTestRun(id)?.report?.passedCases).toBe(1)
    expect((await review.POST(request({ caseId: 'unknown', passed: true }), params(latest.id))).ok).toBe(false)
  })

  it('deduplicates CIDs, keeps user turns and creates no partial suite on failed import', async () => {
    const client = await import('@/lib/conversation-source/client')
    const lookup = vi.spyOn(client, 'fetchOnlineConversationInfo').mockResolvedValue({
      conversationId: 'cid1', customer: 'cdmtv', startedAt: null, endedAt: null,
      turns: [{ sender: 'user', message: 'First' }, { sender: 'bot', message: 'ignore' }, { sender: 'user', message: 'Second' }],
    } as Awaited<ReturnType<typeof client.fetchOnlineConversationInfo>>)
    const route = await import('@/app/api/projects/[id]/test-suites/import-conversations/route')
    const res = await route.POST(request({ name: 'Imported', conversationIds: ['cid1', 'cid1'] }), params(projectId))
    expect(res.status).toBe(201)
    expect(lookup).toHaveBeenCalledTimes(1)
    const { data } = await res.json()
    expect(data.cases[0].input).toBe('User: First\nUser: Second')
    expect(data.cases[0].metadata.sourceConversationId).toBe('cid1')
    lookup.mockRejectedValueOnce(new Error('offline'))
    expect((await route.POST(request({ name: 'Bad', conversationIds: ['bad'] }), params(projectId))).ok).toBe(false)
    const { findTestSuitesByProject } = await import('@/lib/db/repositories/test-suites')
    expect(findTestSuitesByProject(projectId)).toHaveLength(1)
  })
  it('stops a running request, rejects overlapping runs and allows a later rerun', async () => {
    const { id, caseId } = await manualSuite()
    const run = await import('@/app/api/test-suites/[id]/run/route')
    const stop = await import('@/app/api/test-suites/[id]/run/stop/route')
    const { findLatestTestRun } = await import('@/lib/db/repositories/test-runs')
    const { findTestSuiteById } = await import('@/lib/db/repositories/test-suites')
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })))
    const response = await run.POST(request({}), params(id))
    expect((await run.POST(request({}), params(id))).status).toBe(409)
    expect((await stop.POST(request({}), params(id))).ok).toBe(true)
    expect(await response.text()).toContain('Test stopped')
    expect(findTestSuiteById(id)?.status).toBe('ready')
    expect(findLatestTestRun(id)?.status).toBe('failed')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ text: 'ok' }))))
    expect((await run.POST(request({ caseId: 'bad' }), params(id))).status).toBe(404)
    const retry = await run.POST(request({ caseId }), params(id))
    expect(await retry.text()).toContain('test-complete')
    expect(findLatestTestRun(id)?.results[0].reviewStatus).toBe('pending')
  })

  it('only offers enabled LiveKit agents and rejects disabled targets when creating or running', async () => {
    vi.stubEnv('PROMPT_QA_STUDIO_LIVEKIT_AGENTS', JSON.stringify([
      { id: 'a', enabled: true, name: 'Test Agent', deploymentTarget: 'livekit_cloud' },
      { id: 'b', enabled: false, name: 'Disabled', deploymentTarget: 'livekit_cloud' },
    ]))
    const agents = await import('@/app/api/livekit-agents/route')
    const res = await agents.GET(new Request('http://localhost/api/livekit-agents?projectId=' + projectId))
    expect((await res.json()).data).toEqual([{ id: 'a', name: 'Test Agent' }])
    const suites = await import('@/app/api/projects/[id]/test-suites/route')
    const create = (onlineBotAgentId: string) => suites.POST(request({
      name: 'LiveKit', section: 'full-flow', targetType: 'online-bot', onlineBotAgentId,
    }), params(projectId))
    expect((await create('b')).status).toBe(400)
    const { data } = await (await create('a')).json()
    expect(data.config.onlineBotRuntime).toBe('livekit-cloud')
    const { createTestCase } = await import('@/lib/db/repositories/test-cases')
    createTestCase({ testSuiteId: data.id, title: 'Greeting', input: 'Hello', expectedOutput: '' })
    vi.stubEnv('PROMPT_QA_STUDIO_LIVEKIT_AGENTS', '[]')
    const run = await import('@/app/api/test-suites/[id]/run/route')
    expect((await run.POST(request({}), params(data.id))).status).toBe(400)
  })

  it('generates from saved project documents without a prompt and rejects foreign sources', async () => {
    const { createDocument } = await import('@/lib/db/repositories/documents')
    const { findTestCasesBySuite } = await import('@/lib/db/repositories/test-cases')
    const { findTestSuiteGenerationJobById } = await import('@/lib/db/repositories/test-suite-generation-jobs')
    const doc = createDocument({ projectId, name: 'business-rules.md', type: 'md', content: 'Check power.' })
    vi.doMock('@/lib/ai/agent', () => ({
      async *handleTestAgentChat() {
        yield { type: 'test-suite', data: {
          name: 'Power', description: 'Power check',
          cases: [{ title: 'No picture', context: '', input: 'Help', expectedOutput: 'Check power', sourceDocumentId: doc.id }],
        } }
      },
    }))
    const route = await import('@/app/api/projects/[id]/test-suites/generate/route')
    const input = (documentId: string) => ({
      section: 'full-flow', targetType: 'online-bot', structure: 'single', suiteLanguage: 'zh',
      suiteName: 'Power', promptId: null, routingConfig: null, caseCount: 1, conversationMode: 'single-turn',
      generationSourceIds: ['document:' + documentId],
      generationDocumentRouteModes: [{ documentId, routeMode: 'non-r' }],
    })
    const response = await route.POST(request(input(doc.id)), params(projectId))
    expect(response.status).toBe(202)
    const { data } = await response.json()
    expect(data.suite.config.targetType).toBe('online-bot')
    await vi.waitFor(() => expect(findTestSuiteGenerationJobById(data.job.id)?.status).toBe('completed'))
    expect(findTestCasesBySuite(data.suite.id)[0]?.expectedOutput).toBe('Check power')
    expect((await route.POST(request(input('foreign')), params(projectId))).status).toBe(400)
    vi.doUnmock('@/lib/ai/agent')
  })
})
