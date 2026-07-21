import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

async function setupKnowledgeRouteTest() {
  const originalCwd = process.cwd()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-routes-'))

  process.chdir(tempDir)
  vi.resetModules()

  const { getDb } = await import('@/lib/db')
  const db = getDb()
  const now = '2026-04-21T00:00:00.000Z'

  db.prepare(`
    INSERT INTO projects (
      id,
      name,
      description,
      business_description,
      business_goal,
      business_background,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('project-1', 'Project 1', '', '', '', '', now, now)

  db.prepare(`
    INSERT INTO documents (
      id,
      project_id,
      name,
      type,
      content,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    'doc-1',
    'project-1',
    'Router Password Reset.txt',
    'txt',
    'Reset the router by holding the Reset button for 10 seconds, then log in again.',
    now,
  )

  db.prepare(`
    INSERT INTO documents (
      id,
      project_id,
      name,
      type,
      content,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    'doc-2',
    'project-1',
    'Refund Policy 2026.txt',
    'txt',
    'Refunds are available within 7 days of purchase. This policy is valid through 2026-12-31.',
    now,
  )

  return {
    db,
    cleanup() {
      db.close()
      process.chdir(originalCwd)
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
  }
}

describe('knowledge routes', () => {
  it('creates a knowledge base, builds a draft version, and lists versions for the project', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const projectVersionsRoute = await import('@/app/api/projects/[id]/knowledge-versions/route')
      const versionRoute = await import('@/app/api/knowledge-versions/[id]/route')
      const taskRoute = await import('@/app/api/knowledge-build-tasks/[id]/route')

      const createBaseResponse = await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Customer Support KB',
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createBasePayload = await createBaseResponse.json()

      expect(createBaseResponse.status).toBe(201)
      expect(createBasePayload.data).toMatchObject({
        projectId: 'project-1',
        name: 'Customer Support KB',
        profileKey: 'generic_customer_service',
      })

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Batch Update 1',
            taskType: 'batch',
            documentIds: ['doc-1', 'doc-2'],
            manualDrafts: [
              {
                title: 'How to contact customer support',
                content: 'Email support@example.com for help.',
                source: 'manual',
              },
            ],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()

      expect(createTaskResponse.status).toBe(201)
      expect(createTaskPayload.data.task).toMatchObject({
        name: 'Batch Update 1',
        status: 'succeeded',
        taskType: 'batch',
      })
      expect(createTaskPayload.data.version).toMatchObject({
        status: 'draft',
        qaPairCount: expect.any(Number),
        parentsFilePath: expect.stringContaining(path.join('data', 'knowledge')),
      })

      const versionsResponse = await projectVersionsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const versionsPayload = await versionsResponse.json()

      expect(versionsPayload.data).toHaveLength(1)
      expect(versionsPayload.data[0]).toMatchObject({
        id: createTaskPayload.data.version.id,
        status: 'draft',
      })

      const versionDetailResponse = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: createTaskPayload.data.version.id }),
      })
      const versionDetailPayload = await versionDetailResponse.json()

      expect(versionDetailPayload.data).toMatchObject({
        id: createTaskPayload.data.version.id,
        parents: expect.arrayContaining([
          expect.objectContaining({
            question: expect.any(String),
          }),
        ]),
        chunks: expect.arrayContaining([
          expect.objectContaining({
            chunkText: expect.any(String),
          }),
        ]),
      })

      const taskDetailResponse = await taskRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: createTaskPayload.data.task.id }),
      })
      const taskDetailPayload = await taskDetailResponse.json()

      expect(taskDetailPayload.data).toMatchObject({
        id: createTaskPayload.data.task.id,
        knowledgeVersionId: createTaskPayload.data.version.id,
      })
    } finally {
      testContext.cleanup()
    }
  })

  it('resolves task customer mappings from global settings by project customerKey', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const now = '2026-04-21T00:00:00.000Z'
      testContext.db
        .prepare('UPDATE projects SET customer_key = ? WHERE id = ?')
        .run('customer-a', 'project-1')
      testContext.db
        .prepare('UPDATE global_settings SET customer_mappings_json = ? WHERE id = ?')
        .run(
          JSON.stringify([
            {
              id: 'mapping-customer-a',
              customerKey: 'customer-a',
              name: 'Customer A Mapping',
              sourceFileName: 'customer-a.xlsx',
              sourceFileHash: 'hash-a',
              keyField: 'model',
              scopeFields: ['series'],
              rowCount: 1,
              diagnostics: [],
              records: [
                {
                  id: 'record-a',
                  lookupKey: '65M550KU',
                  scope: { series: 'M550' },
                  createdAt: now,
                  updatedAt: now,
                },
              ],
              createdAt: now,
              updatedAt: now,
            },
            {
              id: 'mapping-customer-b',
              customerKey: 'customer-b',
              name: 'Customer B Mapping',
              sourceFileName: 'customer-b.xlsx',
              sourceFileHash: 'hash-b',
              keyField: 'model',
              scopeFields: ['series'],
              rowCount: 1,
              diagnostics: [],
              records: [
                {
                  id: 'record-b',
                  lookupKey: 'Other',
                  scope: { series: 'Other' },
                  createdAt: now,
                  updatedAt: now,
                },
              ],
              createdAt: now,
              updatedAt: now,
            },
          ]),
          'default',
        )

      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const projectCustomerMappingsRoute = await import('@/app/api/projects/[id]/customer-mappings/route')

      await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )

      const mappingsResponse = await projectCustomerMappingsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const mappingsPayload = await mappingsResponse.json()

      expect(mappingsResponse.status).toBe(200)
      expect(mappingsPayload.data).toEqual([
        expect.objectContaining({
          id: 'mapping-customer-a',
          customerKey: 'customer-a',
          name: 'Customer A Mapping',
        }),
      ])

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Mapped Batch Update',
            taskType: 'batch',
            mappingId: 'mapping-customer-a',
            documentIds: ['doc-1'],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()

      expect(createTaskResponse.status).toBe(201)
      expect(createTaskPayload.data.task.input).toMatchObject({
        mappingId: 'mapping-customer-a',
        mappingRecords: [
          expect.objectContaining({
            id: 'record-a',
            mappingId: 'mapping-customer-a',
            lookupKey: '65M550KU',
            scope: { series: 'M550' },
          }),
        ],
      })

      const rejectedTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Wrong Customer Mapping',
            taskType: 'batch',
            mappingId: 'mapping-customer-b',
            documentIds: ['doc-1'],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const rejectedTaskPayload = await rejectedTaskResponse.json()
      const taskCount = testContext.db
        .prepare('SELECT COUNT(*) as count FROM knowledge_build_tasks')
        .get() as { count: number }

      expect(rejectedTaskResponse.status).toBe(404)
      expect(rejectedTaskPayload.error).toContain('mapping-customer-b')
      expect(taskCount.count).toBe(1)
    } finally {
      testContext.cleanup()
    }
  })

  it('pushes a version to stg, promotes it to prod, and rolls back to a historical version', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const pushStgRoute = await import('@/app/api/knowledge-versions/[id]/push-stg/route')
      const pushProdRoute = await import('@/app/api/knowledge-versions/[id]/push-prod/route')
      const rollbackRoute = await import('@/app/api/knowledge-versions/[id]/rollback/route')
      const projectVersionsRoute = await import('@/app/api/projects/[id]/knowledge-versions/route')

      const baseResponse = await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const basePayload = await baseResponse.json()
      const knowledgeBaseId = basePayload.data.id as string

      const firstTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Batch Update 1',
            taskType: 'batch',
            documentIds: ['doc-1'],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const firstPayload = await firstTaskResponse.json()
      const firstVersionId = firstPayload.data.version.id as string

      const stgResponse = await pushStgRoute.POST(new Request('http://localhost', { method: 'POST' }), {
        params: Promise.resolve({ id: firstVersionId }),
      })
      const stgPayload = await stgResponse.json()
      expect(stgPayload.data.version).toMatchObject({
        id: firstVersionId,
        status: 'stg',
      })
      expect(stgPayload.data.indexVersion).toMatchObject({
        knowledgeVersionId: firstVersionId,
        status: 'stg',
      })

      const prodResponse = await pushProdRoute.POST(new Request('http://localhost', { method: 'POST' }), {
        params: Promise.resolve({ id: firstVersionId }),
      })
      const prodPayload = await prodResponse.json()
      expect(prodPayload.data.version).toMatchObject({
        id: firstVersionId,
        status: 'prod',
      })

      const secondTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Batch Update 2',
            taskType: 'manual',
            manualDrafts: [
              {
                title: 'How to contact customer support',
                content: 'Email support@example.com for help.',
                source: 'manual',
              },
            ],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const secondPayload = await secondTaskResponse.json()
      const secondVersionId = secondPayload.data.version.id as string

      await pushStgRoute.POST(new Request('http://localhost', { method: 'POST' }), {
        params: Promise.resolve({ id: secondVersionId }),
      })
      await pushProdRoute.POST(new Request('http://localhost', { method: 'POST' }), {
        params: Promise.resolve({ id: secondVersionId }),
      })

      const rollbackResponse = await rollbackRoute.POST(new Request('http://localhost', { method: 'POST' }), {
        params: Promise.resolve({ id: firstVersionId }),
      })
      const rollbackPayload = await rollbackResponse.json()
      expect(rollbackPayload.data.version).toMatchObject({
        id: firstVersionId,
        status: 'prod',
      })
      expect(rollbackPayload.data.knowledgeBase).toMatchObject({
        id: knowledgeBaseId,
        currentProdVersionId: firstVersionId,
      })

      const versionsResponse = await projectVersionsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const versionsPayload = await versionsResponse.json()
      expect(versionsPayload.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: firstVersionId, status: 'prod' }),
          expect.objectContaining({ id: secondVersionId, status: 'archived' }),
        ]),
      )
    } finally {
      testContext.cleanup()
    }
  })
})
