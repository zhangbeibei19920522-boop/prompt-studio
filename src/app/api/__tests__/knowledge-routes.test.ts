import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

async function waitForTaskCompletion(taskRouteModule: typeof import('@/app/api/knowledge-build-tasks/[id]/route'), taskId: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const taskDetailResponse = await taskRouteModule.GET(new Request('http://localhost'), {
      params: Promise.resolve({ id: taskId }),
    })
    const taskDetailPayload = await taskDetailResponse.json()
    const task = taskDetailPayload.data
    if (task && task.status !== 'running' && task.currentStep !== 'queued' && task.currentStep !== 'building_artifacts') {
      return task
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  throw new Error(`Timed out waiting for knowledge build task ${taskId}`)
}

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
  it('hydrates legacy manifests without stage artifacts so task detail pages can still render', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const taskRoute = await import('@/app/api/knowledge-build-tasks/[id]/route')
      const versionRoute = await import('@/app/api/knowledge-versions/[id]/route')

      await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Legacy Batch Update',
            taskType: 'batch',
            documentIds: ['doc-1', 'doc-2'],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()
      expect(createTaskResponse.status).toBe(202)
      expect(createTaskPayload.data.task.status).toBe('running')
      const completedTask = await waitForTaskCompletion(taskRoute, createTaskPayload.data.task.id as string)
      const versionId = completedTask.knowledgeVersionId as string
      expect(versionId).toBeTruthy()
      const versionPathResponse = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: versionId }),
      })
      const versionPathPayload = await versionPathResponse.json()
      const manifestPath = versionPathPayload.data.manifestFilePath as string

      const legacyManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>
      delete legacyManifest.stageArtifacts
      fs.writeFileSync(manifestPath, JSON.stringify(legacyManifest, null, 2))

      const versionDetailResponse = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: versionId }),
      })
      const versionDetailPayload = await versionDetailResponse.json()

      expect(versionDetailResponse.status).toBe(200)
      expect(versionDetailPayload.data.manifest.stageArtifacts).toMatchObject({
        sourceManifest: [],
        rawRecords: [],
        cleanedRecords: [],
        routedRecords: [],
        structuredRecords: [],
        promotedRecords: [],
        mergedRecords: [],
        conflictRecords: [],
        gatedRecords: [],
        parents: [],
        chunks: [],
      })
    } finally {
      testContext.cleanup()
    }
  })

  it('hydrates review parents for blocked conflicts without returning the full parent list', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const now = '2026-04-21T00:00:00.000Z'
      testContext.db.prepare(`
        INSERT INTO knowledge_bases (
          id,
          project_id,
          name,
          profile_key,
          profile_config_json,
          repair_config_json,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'kb-review-detail',
        'project-1',
        'Review Detail KB',
        'generic_customer_service',
        '{"sourceAdapters":{},"cleaningRules":{},"riskRules":{},"promotionRules":{},"mergeRules":{},"conflictRules":{},"metadataSchema":[],"entityDictionary":{}}',
        '{}',
        now,
        now,
      )

      const manifestFilePath = path.join(process.cwd(), 'review-detail-manifest.json')
      const parentsFilePath = path.join(process.cwd(), 'review-detail-parents.jsonl')
      const chunksFilePath = path.join(process.cwd(), 'review-detail-chunks.jsonl')
      fs.writeFileSync(
        manifestFilePath,
        JSON.stringify({
          pendingRecords: [],
          blockedRecords: [
            {
              id: 'blocked-hdmi',
              question: 'What Is an Ultra High-Speed HDMI Cable?',
              reason: 'Conflicting answers were detected for the same normalized question',
              sourceFiles: ['toshiba.xlsx'],
            },
          ],
          highRiskRecords: [],
          stageArtifacts: {
            conflictRecords: [
              {
                id: 'blocked-hdmi',
                question: 'What Is an Ultra High-Speed HDMI Cable?',
                answer: 'Ultra High-Speed HDMI cables are a new cable type released for the HDMI 2.1 specification.',
                sourceDocumentName: 'toshiba.xlsx',
              },
            ],
          },
          snapshotHash: 'hash-review-detail',
        }),
      )
      fs.writeFileSync(parentsFilePath, '')
      fs.writeFileSync(chunksFilePath, '')

      const {
        createKnowledgeVersion,
        replaceKnowledgeParents,
      } = await import('@/lib/db/repositories/knowledge-versions')
      const versionRoute = await import('@/app/api/knowledge-versions/[id]/route')

      createKnowledgeVersion({
        id: 'kv-review-detail',
        knowledgeBaseId: 'kb-review-detail',
        taskId: null,
        name: 'Review Detail Version',
        buildProfile: 'generic_customer_service',
        sourceSummary: {},
        stageSummary: {
          sourceCount: 1,
          excludedCount: 0,
          rawRecordCount: 2,
          cleanedCount: 2,
          includeCount: 1,
          highRiskCount: 0,
          conflictCount: 1,
          pendingCount: 0,
          blockedCount: 1,
          approvedCount: 1,
          parentCount: 2,
          chunkCount: 0,
          coverage: 100,
          orphanCount: 0,
          ambiguityCount: 0,
          stageCounts: [],
        },
        coverageAudit: {
          coverage: 100,
          auditStatus: 'pass',
          reasons: [],
          orphanRecords: [],
          ambiguityRecords: [],
        },
        qaPairCount: 2,
        parentCount: 2,
        chunkCount: 0,
        pendingCount: 0,
        blockedCount: 1,
        parentsFilePath,
        chunksFilePath,
        manifestFilePath,
      })
      replaceKnowledgeParents('kv-review-detail', [
        {
          id: 'parent-hdmi',
          question: 'What is an ultra high speed HDMI cable?',
          answer: 'This is an Ultra High-Speed category 3 HDMI Cable tested at data transfer rates up to 48 Gb/s.',
          questionAliases: [],
          metadata: { rowIndex: 440 },
          sourceFiles: ['toshiba.xlsx'],
          sourceRecordIds: ['toshiba:440:default'],
          reviewStatus: 'approved',
          recordKind: 'explicit_faq',
          isHighRisk: false,
          inheritedRiskReason: '',
        },
        {
          id: 'parent-unrelated',
          question: 'How do I reset the TV?',
          answer: 'Open settings and choose reset.',
          questionAliases: [],
          metadata: { rowIndex: 100 },
          sourceFiles: ['toshiba.xlsx'],
          sourceRecordIds: ['toshiba:100:default'],
          reviewStatus: 'approved',
          recordKind: 'explicit_faq',
          isHighRisk: false,
          inheritedRiskReason: '',
        },
      ])

      const response = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'kv-review-detail' }),
      })
      const payload = await response.json()

      expect(response.status).toBe(200)
      expect(payload.data.parents).toBeUndefined()
      expect(payload.data.chunks).toBeUndefined()
      expect(payload.data.reviewParents).toEqual([
        expect.objectContaining({
          id: 'parent-hdmi',
          answer: 'This is an Ultra High-Speed category 3 HDMI Cable tested at data transfer rates up to 48 Gb/s.',
        }),
      ])
    } finally {
      testContext.cleanup()
    }
  })

  it('creates a knowledge base, builds a draft version, and lists versions for the project', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const projectVersionsRoute = await import('@/app/api/projects/[id]/knowledge-versions/route')
      const versionRoute = await import('@/app/api/knowledge-versions/[id]/route')
      const versionParentsRoute = await import('@/app/api/knowledge-versions/[id]/parents/route')
      const versionChunksRoute = await import('@/app/api/knowledge-versions/[id]/chunks/route')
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

      expect(createTaskResponse.status).toBe(202)
      expect(createTaskPayload.data.task).toMatchObject({
        name: 'Batch Update 1',
        status: 'running',
        currentStep: 'queued',
        taskType: 'batch',
      })
      expect(createTaskPayload.data.version).toBeNull()

      const completedTask = await waitForTaskCompletion(taskRoute, createTaskPayload.data.task.id as string)
      expect(completedTask).toMatchObject({
        id: createTaskPayload.data.task.id,
        knowledgeVersionId: expect.any(String),
      })

      const versionsResponse = await projectVersionsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const versionsPayload = await versionsResponse.json()

      expect(versionsPayload.data).toHaveLength(1)
      expect(versionsPayload.data[0]).toMatchObject({
        id: completedTask.knowledgeVersionId,
        status: 'draft',
      })

      const versionDetailResponse = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: completedTask.knowledgeVersionId }),
      })
      const versionDetailPayload = await versionDetailResponse.json()

      expect(versionDetailPayload.data).toMatchObject({
        id: completedTask.knowledgeVersionId,
      })
      expect(versionDetailPayload.data.parents).toBeUndefined()
      expect(versionDetailPayload.data.reviewParents).toEqual(expect.any(Array))
      expect(versionDetailPayload.data.chunks).toBeUndefined()

      const parentsPageResponse = await versionParentsRoute.GET(
        new Request('http://localhost/api/knowledge-versions/version-1/parents?page=1&pageSize=2'),
        { params: Promise.resolve({ id: completedTask.knowledgeVersionId }) },
      )
      const parentsPagePayload = await parentsPageResponse.json()
      expect(parentsPagePayload.data).toMatchObject({
        page: 1,
        pageSize: 2,
        total: expect.any(Number),
        items: expect.arrayContaining([
          expect.objectContaining({
            question: expect.any(String),
          }),
        ]),
      })

      const firstParentId = parentsPagePayload.data.items[0].id as string
      const chunksResponse = await versionChunksRoute.GET(
        new Request(`http://localhost/api/knowledge-versions/version-1/chunks?parentId=${firstParentId}`),
        { params: Promise.resolve({ id: completedTask.knowledgeVersionId }) },
      )
      const chunksPayload = await chunksResponse.json()
      expect(chunksPayload.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            parentId: firstParentId,
            chunkText: expect.any(String),
          }),
        ]),
      )

      const taskDetailResponse = await taskRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: createTaskPayload.data.task.id }),
      })
      const taskDetailPayload = await taskDetailResponse.json()

      expect(taskDetailPayload.data).toMatchObject({
        id: createTaskPayload.data.task.id,
        knowledgeVersionId: completedTask.knowledgeVersionId,
      })
    } finally {
      testContext.cleanup()
    }
  })

  it('writes online-ready scoped answer matrix parent and chunk jsonl artifacts from a cleaning task', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      testContext.db.prepare(`
        INSERT INTO documents (
          id,
          project_id,
          name,
          type,
          content,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'doc-matrix-jsonl',
        'project-1',
        'CdmtoshibaQnADataset_4 27.processed.xlsx',
        'xlsx',
        [
          'Sheet: Matrix FAQ',
          'Question | Alternative Saying | default | model - 65M550KU | model - 32V35KU | subject',
          'Does this TV support Dolby Vision? | Can it play Dolby Vision?\\nIs Dolby Vision available? | Please check product specifications. | The 65M550KU supports Dolby Vision. | | Dolby Vision',
          'What is HDMI 1.4? | Tell me about HDMI 1.4 | HDMI 1.4 is a connection standard. | | | Source HDMI',
        ].join('\n'),
        '2026-04-21T00:00:00.000Z',
      )

      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const taskRoute = await import('@/app/api/knowledge-build-tasks/[id]/route')
      const versionRoute = await import('@/app/api/knowledge-versions/[id]/route')

      await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Scoped Matrix Cleaning',
            taskType: 'batch',
            documentIds: ['doc-matrix-jsonl'],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()
      const completedTask = await waitForTaskCompletion(taskRoute, createTaskPayload.data.task.id as string)

      const versionResponse = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: completedTask.knowledgeVersionId as string }),
      })
      const versionPayload = await versionResponse.json()
      const parentsFilePath = versionPayload.data.parentsFilePath as string
      const chunksFilePath = versionPayload.data.chunksFilePath as string
      const parents = fs.readFileSync(parentsFilePath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
      const chunks = fs.readFileSync(chunksFilePath, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)

      expect(parents).toHaveLength(2)
      expect(chunks).toHaveLength(4)

      const deliveryDir = path.join(path.dirname(parentsFilePath), 'delivery')
      const deliveryParentsPath = path.join(deliveryDir, 'parents.jsonl.gz')
      const deliveryChunksPath = path.join(deliveryDir, 'chunks.jsonl.gz')
      const deliveryManifestPath = path.join(deliveryDir, 'delivery_manifest.json')
      const qaReportPath = path.join(deliveryDir, 'QA_REPORT.md')
      expect(fs.existsSync(deliveryParentsPath)).toBe(true)
      expect(fs.existsSync(deliveryChunksPath)).toBe(true)
      expect(fs.existsSync(qaReportPath)).toBe(true)
      const deliveryParents = zlib.gunzipSync(fs.readFileSync(deliveryParentsPath),).toString('utf-8').trim().split('\n')
      const deliveryChunks = zlib.gunzipSync(fs.readFileSync(deliveryChunksPath),).toString('utf-8').trim().split('\n')
      const deliveryManifest = JSON.parse(fs.readFileSync(deliveryManifestPath, 'utf-8')) as Record<string, unknown>
      expect(deliveryParents).toHaveLength(parents.length)
      expect(deliveryChunks).toHaveLength(chunks.length)
      expect(deliveryParents.every((line) => JSON.parse(line).review_status === 'approved')).toBe(true)
      expect(deliveryChunks.some((line) => Object.prototype.hasOwnProperty.call(JSON.parse(line), 'review_status'))).toBe(false)
      expect(deliveryManifest).toEqual(
        expect.objectContaining({
          customer: 'generic_customer_service',
          parents_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          chunks_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          bm25_synonyms_sha256: null,
          model_catalog_sha256: null,
          record_counts: { parents: parents.length, chunks: chunks.length },
        }),
      )

      const scopedParent = parents.find((parent) => parent.answer_clean === 'The 65M550KU supports Dolby Vision.')
      const scopedChunk = chunks.find((chunk) => chunk.parent_id === scopedParent?.doc_id && chunk.chunk_type === 'answer')
      const scopedQuestionChunk = chunks.find((chunk) => chunk.parent_id === scopedParent?.doc_id && chunk.chunk_type === 'question')
      expect(scopedParent).toEqual(
        expect.objectContaining({
          id: scopedParent?.doc_id,
          question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
          question_alias_signatures: ['can it play dolby vision', 'is dolby vision available'],
          scope_terms: ['product_model:65m550ku'],
          scope_text: 'Applicable product model: 65M550KU',
          source_parent_questions: [
            'Does this TV support Dolby Vision?',
            'Can it play Dolby Vision?',
            'Is Dolby Vision available?',
          ],
          source_files: ['CdmtoshibaQnADataset_4 27.processed.xlsx'],
          source_record_ids: ['doc-matrix-jsonl:sheet:Matrix FAQ:2:model - 65M550KU'],
          record_kind: 'explicit_spreadsheet_faq',
          review_status: 'approved',
          is_exact_faq: true,
          intent: expect.any(String),
          subject: 'Dolby Vision',
          device: expect.any(String),
          domain: expect.any(String),
          metadata: expect.objectContaining({
            sheetLayout: 'scoped_answer_matrix',
            rowIndex: 2,
            variantLabel: 'model - 65M550KU',
            answerColumn: 'model - 65M550KU',
            answerColumnIndex: 4,
            answerSource: 'scope_column',
            scope: { productModel: ['65M550KU'] },
            scopeSignature: 'productModel=65M550KU',
            scopeRaw: expect.objectContaining({
              variantLabel: 'model - 65M550KU',
              answerColumn: 'model - 65M550KU',
            }),
            scope_terms: ['product_model:65m550ku'],
            scope_text: 'Applicable product model: 65M550KU',
          }),
        }),
      )
      expect(scopedParent).not.toHaveProperty('product_model')
      expect(scopedChunk).toEqual(
        expect.objectContaining({
          id: scopedChunk?.chunk_id,
          parent_id: scopedParent?.doc_id,
          chunk_type: 'answer',
          scope_terms: ['product_model:65m550ku'],
          scope_text: 'Applicable product model: 65M550KU',
          source_record_ids: ['doc-matrix-jsonl:sheet:Matrix FAQ:2:model - 65M550KU'],
          intent: scopedParent?.intent,
          subject: scopedParent?.subject,
          device: scopedParent?.device,
          domain: scopedParent?.domain,
          is_exact_faq: true,
        }),
      )
      expect(scopedChunk).not.toHaveProperty('product_model')
      expect(scopedChunk?.embedding_text).toBe(
        [
          'Question: Does this TV support Dolby Vision?',
          'Aliases: Can it play Dolby Vision? | Is Dolby Vision available?',
          'Scope: Applicable product model: 65M550KU',
          'Answer: The 65M550KU supports Dolby Vision.',
        ].join('\n'),
      )
      expect(scopedChunk?.embedding_text).not.toContain('Strong phrases:')
      expect(scopedChunk?.embedding_text).not.toContain('Scope:\n')
      expect(scopedQuestionChunk).toEqual(
        expect.objectContaining({
          chunk_type: 'question',
          chunk_order: 0,
          section_title: 'Question',
          chunk_text: 'Does this TV support Dolby Vision?',
          embedding_text: [
            'Question: Does this TV support Dolby Vision?',
            'Aliases: Can it play Dolby Vision? | Is Dolby Vision available?',
            'Scope: Applicable product model: 65M550KU',
            'Answer: The 65M550KU supports Dolby Vision.',
          ].join('\n'),
          question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
        }),
      )

      const defaultParent = parents.find((parent) => (parent.metadata as Record<string, unknown>).answerSource === 'default_only')
      const defaultChunk = chunks.find((chunk) => chunk.parent_id === defaultParent?.doc_id && chunk.chunk_type === 'answer')
      const defaultQuestionChunk = chunks.find((chunk) => chunk.parent_id === defaultParent?.doc_id && chunk.chunk_type === 'question')
      expect(defaultParent).toEqual(
        expect.objectContaining({
          id: defaultParent?.doc_id,
          answer_clean: 'HDMI 1.4 is a connection standard.',
          scope_terms: [],
          scope_text: '',
          source_record_ids: ['doc-matrix-jsonl:sheet:Matrix FAQ:3:default'],
          intent: expect.any(String),
          subject: 'Source HDMI',
          device: expect.any(String),
          domain: expect.any(String),
          metadata: expect.objectContaining({
            sheetLayout: 'scoped_answer_matrix',
            rowIndex: 3,
            variantLabel: 'default',
            answerColumn: 'default',
            answerColumnIndex: 3,
            answerSource: 'default_only',
            scope: {},
            scopeSignature: '',
            scope_terms: [],
            scope_text: '',
          }),
        }),
      )
      expect(defaultParent).not.toHaveProperty('product_model')
      expect(defaultChunk).toEqual(
        expect.objectContaining({
          id: defaultChunk?.chunk_id,
          parent_id: defaultParent?.doc_id,
          scope_terms: [],
          scope_text: '',
          source_record_ids: ['doc-matrix-jsonl:sheet:Matrix FAQ:3:default'],
          intent: defaultParent?.intent,
          subject: defaultParent?.subject,
          device: defaultParent?.device,
          domain: defaultParent?.domain,
        }),
      )
      expect(defaultChunk).not.toHaveProperty('product_model')
      expect(defaultChunk?.embedding_text).toBe(
        [
          'Question: What is HDMI 1.4?',
          'Aliases: Tell me about HDMI 1.4',
          'Answer: HDMI 1.4 is a connection standard.',
        ].join('\n'),
      )
      expect(defaultChunk?.embedding_text).not.toContain('Scope:')
      expect(defaultQuestionChunk).toEqual(
        expect.objectContaining({
          chunk_type: 'question',
          chunk_order: 0,
          section_title: 'Question',
          chunk_text: 'What is HDMI 1.4?',
          embedding_text: [
            'Question: What is HDMI 1.4?',
            'Aliases: Tell me about HDMI 1.4',
            'Answer: HDMI 1.4 is a connection standard.',
          ].join('\n'),
          question_aliases: ['Tell me about HDMI 1.4'],
        }),
      )

      for (const parent of parents) {
        expect(parent.id).toBe(parent.doc_id)
        expect(String((parent.metadata as Record<string, unknown>).answerSource)).toBe(String((parent.metadata as Record<string, unknown>).answerSource).trim())
        expect(String(parent.intent).trim()).not.toBe('')
        expect(String(parent.subject).trim()).not.toBe('')
        expect(String(parent.device).trim()).not.toBe('')
        expect(String(parent.domain).trim()).not.toBe('')
        for (const term of parent.scope_terms as string[]) {
          expect(term).toMatch(/^[a-z0-9_]+:[a-z0-9_\u4e00-\u9fa5]+$/)
          expect(term).toBe(term.trim())
        }
      }
      for (const chunk of chunks) {
        expect(chunk.id).toBe(chunk.chunk_id)
        expect(parents.some((parent) => parent.doc_id === chunk.parent_id)).toBe(true)
        expect(String(chunk.chunk_type)).toBe(String(chunk.chunk_type).trim())
        expect(String(chunk.intent).trim()).not.toBe('')
        expect(String(chunk.subject).trim()).not.toBe('')
        expect(String(chunk.device).trim()).not.toBe('')
        expect(String(chunk.domain).trim()).not.toBe('')
        for (const term of chunk.scope_terms as string[]) {
          expect(term).toMatch(/^[a-z0-9_]+:[a-z0-9_\u4e00-\u9fa5]+$/)
          expect(term).toBe(term.trim())
        }
      }
    } finally {
      testContext.cleanup()
    }
  })

  it('pushes a version to stg, promotes it to prod, and rolls back to a historical version', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const taskRoute = await import('@/app/api/knowledge-build-tasks/[id]/route')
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
      const firstCompletedTask = await waitForTaskCompletion(taskRoute, firstPayload.data.task.id as string)
      const firstVersionId = firstCompletedTask.knowledgeVersionId as string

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
      const secondCompletedTask = await waitForTaskCompletion(taskRoute, secondPayload.data.task.id as string)
      const secondVersionId = secondCompletedTask.knowledgeVersionId as string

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

  it('generates an index without promoting the knowledge version to an environment', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const taskRoute = await import('@/app/api/knowledge-build-tasks/[id]/route')
      const indexRoute = await import('@/app/api/knowledge-versions/[id]/index/route')
      const projectIndexVersionsRoute = await import('@/app/api/projects/[id]/knowledge-index-versions/route')
      const projectVersionsRoute = await import('@/app/api/projects/[id]/knowledge-versions/route')

      await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )

      const taskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Generate Index Only',
            taskType: 'batch',
            documentIds: ['doc-1'],
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const taskPayload = await taskResponse.json()
      const completedTask = await waitForTaskCompletion(taskRoute, taskPayload.data.task.id as string)
      const versionId = completedTask.knowledgeVersionId as string

      const indexResponse = await indexRoute.POST(new Request('http://localhost', { method: 'POST' }), {
        params: Promise.resolve({ id: versionId }),
      })
      const indexPayload = await indexResponse.json()

      expect(indexPayload.data.version).toMatchObject({
        id: versionId,
        status: 'draft',
      })
      expect(indexPayload.data.indexVersion).toMatchObject({
        knowledgeVersionId: versionId,
        status: 'ready',
      })

      const taskDetailResponse = await taskRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: taskPayload.data.task.id as string }),
      })
      const taskDetailPayload = await taskDetailResponse.json()
      expect(taskDetailPayload.data).toMatchObject({
        status: 'succeeded',
        currentStep: 'index_generated',
        knowledgeIndexVersionId: indexPayload.data.indexVersion.id,
      })

      const versionsResponse = await projectVersionsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const versionsPayload = await versionsResponse.json()
      expect(versionsPayload.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: versionId, status: 'draft' }),
        ]),
      )

      const indexVersionsResponse = await projectIndexVersionsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const indexVersionsPayload = await indexVersionsResponse.json()
      expect(indexVersionsPayload.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: indexPayload.data.indexVersion.id, knowledgeVersionId: versionId }),
        ]),
      )
    } finally {
      testContext.cleanup()
    }
  })

  it('persists risk review decisions and advances the task to cleaned result review', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const now = '2026-04-21T00:00:00.000Z'
      testContext.db.prepare(`
        INSERT INTO knowledge_bases (
          id,
          project_id,
          name,
          profile_key,
          profile_config_json,
          repair_config_json,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'kb-risk-review',
        'project-1',
        'Risk Review KB',
        'generic_customer_service',
        '{"sourceAdapters":{},"cleaningRules":{},"riskRules":{},"promotionRules":{},"mergeRules":{},"conflictRules":{},"metadataSchema":[],"entityDictionary":{}}',
        '{}',
        now,
        now,
      )

      const { createKnowledgeBuildTask, updateKnowledgeBuildTask } = await import('@/lib/db/repositories/knowledge-build-tasks')
      const riskReviewRoute = await import('@/app/api/knowledge-build-tasks/[id]/risk-review/route')

      const task = createKnowledgeBuildTask({
        projectId: 'project-1',
        knowledgeBaseId: 'kb-risk-review',
        name: 'Risk Review Task',
        taskType: 'batch',
        baseVersionId: null,
        input: {
          documentIds: ['doc-2'],
          manualDrafts: [],
          repairQuestions: [],
        },
      })
      updateKnowledgeBuildTask(task.id, {
        status: 'pending',
        currentStep: 'risk_review',
        progress: 100,
      })

      const response = await riskReviewRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            decisions: [
              {
                itemId: 'risk-delete-1',
                itemType: 'delete',
                result: '已保持删除',
                content: 'Destroy the panel and issue a gift card.',
              },
            ],
          }),
        }),
        { params: Promise.resolve({ id: task.id }) },
      )
      const payload = await response.json()

      expect(response.status).toBe(200)
      expect(payload.data.currentStep).toBe('result_review')
      expect(payload.data.input.riskReviewDecisions).toEqual([
        expect.objectContaining({
          itemId: 'risk-delete-1',
          itemType: 'delete',
          result: '已保持删除',
          content: 'Destroy the panel and issue a gift card.',
        }),
      ])
    } finally {
      testContext.cleanup()
    }
  })

  it('persists interim risk review decisions without rewriting knowledge artifacts', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const now = '2026-04-21T00:00:00.000Z'
      testContext.db.prepare(`
        INSERT INTO knowledge_bases (
          id,
          project_id,
          name,
          profile_key,
          profile_config_json,
          repair_config_json,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'kb-risk-interim',
        'project-1',
        'Risk Interim KB',
        'generic_customer_service',
        '{"sourceAdapters":{},"cleaningRules":{},"riskRules":{},"promotionRules":{},"mergeRules":{},"conflictRules":{},"metadataSchema":[],"entityDictionary":{}}',
        '{}',
        now,
        now,
      )

      const parentsFilePath = path.join(process.cwd(), 'interim-parents.jsonl')
      const chunksFilePath = path.join(process.cwd(), 'interim-chunks.jsonl')
      const manifestFilePath = path.join(process.cwd(), 'interim-manifest.json')

      fs.writeFileSync(
        parentsFilePath,
        `${JSON.stringify({
          id: 'parent-refund',
          doc_id: 'parent-refund',
          question: 'Refund policy',
          question_raw: 'Refund policy',
          question_clean: 'Refund policy',
          question_normalized: 'refund policy',
          question_signature: 'refund_policy',
          answer: 'Refunds are not available.',
          answer_raw: 'Refunds are not available.',
          answer_clean: 'Refunds are not available.',
          question_aliases: [],
          question_alias_signatures: [],
          scope_terms: [],
          scope_text: '',
          source_parent_questions: ['Refund policy'],
          is_exact_faq: true,
          metadata: { questionSignature: 'refund_policy' },
          source_files: ['Refund Policy 2026.txt'],
          source_record_ids: ['doc-2:1'],
          review_status: 'approved',
          record_kind: 'explicit_faq',
          is_high_risk: false,
          inherited_risk_reason: '',
        })}\n`,
      )
      fs.writeFileSync(
        chunksFilePath,
        `${JSON.stringify({
          id: 'chunk-refund',
          chunk_id: 'chunk-refund',
          parent_id: 'parent-refund',
          chunk_order: 1,
          section_title: 'Overview',
          chunk_text: 'Refunds are not available.',
          embedding_text: 'Question: Refund policy\nAnswer: Refunds are not available.',
          chunk_type: 'answer',
          metadata: { question: 'Refund policy' },
        })}\n`,
      )
      fs.writeFileSync(
        manifestFilePath,
        JSON.stringify({
          generatedAt: now,
          profileKey: 'generic_customer_service',
          projectName: 'Project 1',
          sourceSummary: {},
          stageSummary: {
            sourceCount: 1,
            excludedCount: 0,
            rawRecordCount: 1,
            cleanedCount: 1,
            includeCount: 1,
            highRiskCount: 1,
            conflictCount: 0,
            pendingCount: 0,
            blockedCount: 0,
            approvedCount: 1,
            parentCount: 1,
            chunkCount: 1,
            coverage: 50,
            orphanCount: 0,
            ambiguityCount: 0,
            stageCounts: [],
          },
          coverageAudit: {
            coverage: 50,
            auditStatus: 'warning',
            reasons: ['High-risk records require manual review before release'],
            orphanRecords: [],
            ambiguityRecords: [],
          },
          pendingRecords: [],
          blockedRecords: [],
          highRiskRecords: [
            {
              id: 'risk-refund',
              question: 'Refund policy',
              sourceFiles: ['Refund Policy 2026.txt'],
              sourceRecordIds: ['doc-2:1'],
            },
          ],
          stageArtifacts: {},
          snapshotHash: 'hash-risk-interim',
        }),
      )

      const {
        createKnowledgeBuildTask,
        updateKnowledgeBuildTask,
      } = await import('@/lib/db/repositories/knowledge-build-tasks')
      const {
        createKnowledgeVersion,
        replaceKnowledgeParents,
        replaceKnowledgeChunks,
      } = await import('@/lib/db/repositories/knowledge-versions')
      const riskReviewRoute = await import('@/app/api/knowledge-build-tasks/[id]/risk-review/route')

      const task = createKnowledgeBuildTask({
        projectId: 'project-1',
        knowledgeBaseId: 'kb-risk-interim',
        name: 'Risk Interim Task',
        taskType: 'batch',
        baseVersionId: null,
        input: {
          documentIds: ['doc-2'],
          manualDrafts: [],
          repairQuestions: [],
        },
      })
      createKnowledgeVersion({
        id: 'kv-risk-interim',
        knowledgeBaseId: 'kb-risk-interim',
        taskId: task.id,
        name: 'Risk Interim Version',
        buildProfile: 'generic_customer_service',
        sourceSummary: {},
        stageSummary: {
          sourceCount: 1,
          excludedCount: 0,
          rawRecordCount: 1,
          cleanedCount: 1,
          includeCount: 1,
          highRiskCount: 1,
          conflictCount: 0,
          pendingCount: 0,
          blockedCount: 0,
          approvedCount: 1,
          parentCount: 1,
          chunkCount: 1,
          coverage: 50,
          orphanCount: 0,
          ambiguityCount: 0,
          stageCounts: [],
        },
        coverageAudit: {
          coverage: 50,
          auditStatus: 'warning',
          reasons: ['High-risk records require manual review before release'],
          orphanRecords: [],
          ambiguityRecords: [],
        },
        qaPairCount: 1,
        parentCount: 1,
        chunkCount: 1,
        pendingCount: 0,
        blockedCount: 0,
        parentsFilePath,
        chunksFilePath,
        manifestFilePath,
      })
      replaceKnowledgeParents('kv-risk-interim', [
        {
          id: 'parent-refund',
          question: 'Refund policy',
          answer: 'Refunds are not available.',
          questionAliases: [],
          metadata: { questionSignature: 'refund_policy' },
          sourceFiles: ['Refund Policy 2026.txt'],
          sourceRecordIds: ['doc-2:1'],
          reviewStatus: 'approved',
          recordKind: 'explicit_faq',
          isHighRisk: false,
          inheritedRiskReason: '',
        },
      ])
      replaceKnowledgeChunks('kv-risk-interim', [
        {
          id: 'chunk-refund',
          parentId: 'parent-refund',
          chunkOrder: 1,
          sectionTitle: 'Overview',
          chunkText: 'Refunds are not available.',
          embeddingText: 'Question: Refund policy\nAnswer: Refunds are not available.',
          chunkType: 'answer',
          metadata: { question: 'Refund policy' },
        },
      ])
      updateKnowledgeBuildTask(task.id, {
        status: 'pending',
        currentStep: 'risk_review',
        progress: 100,
        knowledgeVersionId: 'kv-risk-interim',
      })

      const originalParentRows = fs.readFileSync(parentsFilePath, 'utf-8')
      const originalChunkRows = fs.readFileSync(chunksFilePath, 'utf-8')

      const response = await riskReviewRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            complete: false,
            decisions: [
              {
                itemId: 'risk-refund',
                itemType: 'delete',
                result: '已恢复到本轮内容',
                content: 'Refunds are available within 7 days.',
              },
            ],
          }),
        }),
        { params: Promise.resolve({ id: task.id }) },
      )
      const payload = await response.json()

      expect(response.status).toBe(200)
      expect(payload.data.currentStep).toBe('risk_review')
      expect(payload.data.input.riskReviewDecisions).toEqual([
        expect.objectContaining({
          itemId: 'risk-refund',
          itemType: 'delete',
          result: '已恢复到本轮内容',
          content: 'Refunds are available within 7 days.',
        }),
      ])
      expect(fs.readFileSync(parentsFilePath, 'utf-8')).toBe(originalParentRows)
      expect(fs.readFileSync(chunksFilePath, 'utf-8')).toBe(originalChunkRows)
      expect(
        testContext.db
          .prepare('SELECT answer FROM knowledge_parents WHERE id = ?')
          .get('parent-refund'),
      ).toEqual({ answer: 'Refunds are not available.' })
      expect(
        testContext.db
          .prepare('SELECT chunk_text FROM knowledge_chunks WHERE id = ?')
          .get('chunk-refund'),
      ).toEqual({ chunk_text: 'Refunds are not available.' })
    } finally {
      testContext.cleanup()
    }
  })

  it('applies changed risk review content to parent and chunk jsonl artifacts', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const now = '2026-04-21T00:00:00.000Z'
      testContext.db.prepare(`
        INSERT INTO knowledge_bases (
          id,
          project_id,
          name,
          profile_key,
          profile_config_json,
          repair_config_json,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'kb-risk-artifacts',
        'project-1',
        'Risk Artifact KB',
        'generic_customer_service',
        '{"sourceAdapters":{},"cleaningRules":{},"riskRules":{},"promotionRules":{},"mergeRules":{},"conflictRules":{},"metadataSchema":[],"entityDictionary":{}}',
        '{}',
        now,
        now,
      )

      const parentsFilePath = path.join(process.cwd(), 'parents.jsonl')
      const chunksFilePath = path.join(process.cwd(), 'chunks.jsonl')
      const manifestFilePath = path.join(process.cwd(), 'manifest.json')

      fs.writeFileSync(
        parentsFilePath,
        `${JSON.stringify({
          id: 'parent-refund',
          doc_id: 'parent-refund',
          question: 'Refund policy',
          question_raw: 'Refund policy',
          question_clean: 'Refund policy',
          question_normalized: 'refund policy',
          question_signature: 'refund_policy',
          answer: 'Refunds are not available.',
          answer_raw: 'Refunds are not available.',
          answer_clean: 'Refunds are not available.',
          question_aliases: [],
          question_alias_signatures: [],
          scope_terms: [],
          scope_text: '',
          source_parent_questions: ['Refund policy'],
          is_exact_faq: true,
          metadata: {
            questionSignature: 'refund_policy',
            intent: 'policy',
            subject: 'Refund policy',
            device: 'tv',
            domain: 'warranty',
            questionAliases: ['Return policy'],
            question_aliases: ['Return policy'],
            sourceParentQuestions: ['Refund policy', 'Return policy'],
            source_parent_questions: ['Refund policy', 'Return policy'],
            scope_terms: ['product_model:65m550ku'],
            scope_text: 'Applicable product model: 65M550KU',
            isExactFaq: true,
            is_exact_faq: true,
          },
          source_files: ['Refund Policy 2026.txt'],
          source_record_ids: ['doc-2:1'],
          review_status: 'approved',
          record_kind: 'explicit_faq',
          is_high_risk: false,
          inherited_risk_reason: '',
        })}\n`,
      )
      fs.writeFileSync(
        chunksFilePath,
        `${JSON.stringify({
          id: 'chunk-refund',
          chunk_id: 'chunk-refund',
          parent_id: 'parent-refund',
          chunk_order: 1,
          section_title: 'Overview',
          chunk_text: 'Refunds are not available.',
          embedding_text: 'Question: Refund policy\nAnswer: Refunds are not available.',
          chunk_type: 'answer',
          question_raw: 'Refund policy',
          question_clean: 'Refund policy',
          question_normalized: 'refund policy',
          question_signature: 'refund_policy',
          question_aliases: [],
          question_alias_signatures: [],
          scope_terms: [],
          scope_text: '',
          source_files: ['Refund Policy 2026.txt'],
          source_record_ids: ['doc-2:1'],
          source_parent_questions: ['Refund policy'],
          record_kind: 'explicit_faq',
          is_exact_faq: true,
          metadata: {
            question: 'Refund policy',
            intent: 'policy',
            subject: 'Refund policy',
            device: 'tv',
            domain: 'warranty',
            questionAliases: ['Return policy'],
            question_aliases: ['Return policy'],
            sourceParentQuestions: ['Refund policy', 'Return policy'],
            source_parent_questions: ['Refund policy', 'Return policy'],
            scope_terms: ['product_model:65m550ku'],
            scope_text: 'Applicable product model: 65M550KU',
            isExactFaq: true,
            is_exact_faq: true,
          },
        })}\n`,
      )
      fs.writeFileSync(
        manifestFilePath,
        JSON.stringify({
          generatedAt: now,
          profileKey: 'generic_customer_service',
          projectName: 'Project 1',
          sourceSummary: {},
          stageSummary: {
            sourceCount: 1,
            excludedCount: 0,
            rawRecordCount: 1,
            cleanedCount: 1,
            includeCount: 1,
            highRiskCount: 1,
            conflictCount: 0,
            pendingCount: 0,
            blockedCount: 0,
            approvedCount: 1,
            parentCount: 1,
            chunkCount: 1,
            coverage: 50,
            orphanCount: 0,
            ambiguityCount: 0,
            stageCounts: [],
          },
          coverageAudit: {
            coverage: 50,
            auditStatus: 'warning',
            reasons: ['High-risk records require manual review before release'],
            orphanRecords: [],
            ambiguityRecords: [],
          },
          pendingRecords: [],
          blockedRecords: [],
          highRiskRecords: [
            {
              id: 'risk-refund',
              question: 'Refund policy',
              reason: 'Matched high-risk keywords: refund',
              sourceFiles: ['Refund Policy 2026.txt'],
            },
          ],
          stageArtifacts: {
            promotedRecords: [
              {
                id: 'risk-refund',
                question: 'Refund policy',
                answer: 'Refunds are available within 7 days.',
                sourceDocumentName: 'Refund Policy 2026.txt',
                sourceFiles: ['Refund Policy 2026.txt'],
                sourceRecordIds: ['doc-2:1'],
                metadata: {
                  questionSignature: 'refund_policy',
                  intent: 'policy',
                  subject: 'Refund policy',
                  device: 'tv',
                  domain: 'warranty',
                  questionAliases: ['Return policy'],
                  question_aliases: ['Return policy'],
                  sourceParentQuestions: ['Refund policy', 'Return policy'],
                  source_parent_questions: ['Refund policy', 'Return policy'],
                  scope_terms: ['product_model:65m550ku'],
                  scope_text: 'Applicable product model: 65M550KU',
                  isExactFaq: true,
                  is_exact_faq: true,
                },
              },
            ],
          },
          snapshotHash: 'hash-risk',
        }),
      )

      const {
        createKnowledgeBuildTask,
        updateKnowledgeBuildTask,
      } = await import('@/lib/db/repositories/knowledge-build-tasks')
      const {
        createKnowledgeVersion,
        replaceKnowledgeParents,
        replaceKnowledgeChunks,
      } = await import('@/lib/db/repositories/knowledge-versions')
      const riskReviewRoute = await import('@/app/api/knowledge-build-tasks/[id]/risk-review/route')

      const task = createKnowledgeBuildTask({
        projectId: 'project-1',
        knowledgeBaseId: 'kb-risk-artifacts',
        name: 'Risk Artifact Task',
        taskType: 'batch',
        baseVersionId: null,
        input: {
          documentIds: ['doc-2'],
          manualDrafts: [],
          repairQuestions: [],
        },
      })
      createKnowledgeVersion({
        id: 'kv-risk-artifacts',
        knowledgeBaseId: 'kb-risk-artifacts',
        taskId: task.id,
        name: 'Risk Artifact Version',
        buildProfile: 'generic_customer_service',
        sourceSummary: {},
        stageSummary: {
          sourceCount: 1,
          excludedCount: 0,
          rawRecordCount: 1,
          cleanedCount: 1,
          includeCount: 1,
          highRiskCount: 1,
          conflictCount: 0,
          pendingCount: 0,
          blockedCount: 0,
          approvedCount: 1,
          parentCount: 1,
          chunkCount: 1,
          coverage: 50,
          orphanCount: 0,
          ambiguityCount: 0,
          stageCounts: [],
        },
        coverageAudit: {
          coverage: 50,
          auditStatus: 'warning',
          reasons: ['High-risk records require manual review before release'],
          orphanRecords: [],
          ambiguityRecords: [],
        },
        qaPairCount: 1,
        parentCount: 1,
        chunkCount: 1,
        pendingCount: 0,
        blockedCount: 0,
        parentsFilePath,
        chunksFilePath,
        manifestFilePath,
      })
      replaceKnowledgeParents('kv-risk-artifacts', [
        {
          id: 'parent-refund',
          question: 'Refund policy',
          answer: 'Refunds are not available.',
          questionAliases: [],
          metadata: { questionSignature: 'refund_policy' },
          sourceFiles: ['Refund Policy 2026.txt'],
          sourceRecordIds: ['doc-2:1'],
          reviewStatus: 'approved',
          recordKind: 'explicit_faq',
          isHighRisk: false,
          inheritedRiskReason: '',
        },
      ])
      replaceKnowledgeChunks('kv-risk-artifacts', [
        {
          id: 'chunk-refund',
          parentId: 'parent-refund',
          chunkOrder: 1,
          sectionTitle: 'Overview',
          chunkText: 'Refunds are not available.',
          embeddingText: 'Question: Refund policy\nAnswer: Refunds are not available.',
          chunkType: 'answer',
          metadata: { question: 'Refund policy' },
        },
      ])
      updateKnowledgeBuildTask(task.id, {
        status: 'pending',
        currentStep: 'risk_review',
        progress: 100,
        knowledgeVersionId: 'kv-risk-artifacts',
      })

      await riskReviewRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            decisions: [
              {
                itemId: 'risk-refund',
                itemType: 'delete',
                result: '已恢复到本轮内容',
                content: 'Refunds are available within 7 days.',
              },
            ],
          }),
        }),
        { params: Promise.resolve({ id: task.id }) },
      )

      const parentRows = fs.readFileSync(parentsFilePath, 'utf-8')
      const chunkRows = fs.readFileSync(chunksFilePath, 'utf-8')
      expect(parentRows).toContain('Refunds are available within 7 days.')
      expect(parentRows).not.toContain('Refunds are not available.')
      expect(chunkRows).toContain('Refunds are available within 7 days.')
      expect(chunkRows).not.toContain('Refunds are not available.')
      const restoredParent = JSON.parse(parentRows.trim().split('\n')[0] ?? '{}') as Record<string, unknown>
      const restoredChunks = chunkRows.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
      const restoredChunk = restoredChunks.find((chunk) => chunk.chunk_type === 'answer') ?? {}
      const restoredQuestionChunk = restoredChunks.find((chunk) => chunk.chunk_type === 'question') ?? {}
      expect(restoredParent).toEqual(
        expect.objectContaining({
          intent: 'policy',
          subject: 'Refund policy',
          device: 'tv',
          domain: 'warranty',
          question_aliases: ['Return policy'],
          source_parent_questions: ['Refund policy', 'Return policy'],
          scope_terms: ['product_model:65m550ku'],
          scope_text: 'Applicable product model: 65M550KU',
          is_exact_faq: true,
        }),
      )
      expect(restoredParent).not.toHaveProperty('product_model')
      expect(restoredChunk).toEqual(
        expect.objectContaining({
          parent_id: restoredParent.id,
          intent: 'policy',
          subject: 'Refund policy',
          device: 'tv',
          domain: 'warranty',
          question_aliases: ['Return policy'],
          source_parent_questions: ['Refund policy', 'Return policy'],
          scope_terms: ['product_model:65m550ku'],
          scope_text: 'Applicable product model: 65M550KU',
          is_exact_faq: true,
        }),
      )
      expect(restoredChunk).not.toHaveProperty('product_model')
      expect(restoredChunk.embedding_text).toBe(
        [
          'Question: Refund policy',
          'Aliases: Return policy',
          'Scope: Applicable product model: 65M550KU',
          'Answer: Refunds are available within 7 days.',
        ].join('\n'),
      )
      expect(restoredQuestionChunk).toEqual(
        expect.objectContaining({
          chunk_type: 'question',
          chunk_order: 0,
          section_title: 'Question',
          chunk_text: 'Refund policy',
          embedding_text: [
            'Question: Refund policy',
            'Aliases: Return policy',
            'Scope: Applicable product model: 65M550KU',
            'Answer: Refunds are available within 7 days.',
          ].join('\n'),
          question_aliases: ['Return policy'],
        }),
      )
    } finally {
      testContext.cleanup()
    }
  })

  it('creates a scope mapping version and applies it when building a knowledge version', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      testContext.db.prepare(`
        INSERT INTO documents (
          id,
          project_id,
          name,
          type,
          content,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'doc-model-faq',
        'project-1',
        'Cdmtv Model Spec.xlsx',
        'xlsx',
        [
          'Sheet: model - 85QD7N',
          'Question | answer',
          'How long is the Warranty? | The warranty is 1 year.',
        ].join('\n'),
        '2026-04-21T00:00:00.000Z',
      )

      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const projectMappingRoute = await import('@/app/api/projects/[id]/knowledge-mapping-versions/route')
      const taskRoute = await import('@/app/api/knowledge-build-tasks/[id]/route')
      const versionRoute = await import('@/app/api/knowledge-versions/[id]/route')
      const versionParentsRoute = await import('@/app/api/knowledge-versions/[id]/parents/route')

      await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )

      const mappingResponse = await projectMappingRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'TV model platform mapping',
            fileName: 'tv-model-platform.xlsx',
            content: [
              'model | platform | product',
              '85QD7N | Google | TV',
            ].join('\n'),
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const mappingPayload = await mappingResponse.json()
      expect(mappingResponse.status).toBe(201)
      expect(mappingPayload.data).toMatchObject({
        name: 'TV model platform mapping',
        rowCount: 1,
        keyField: 'productModel',
      })

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Mapped Batch Update',
            taskType: 'batch',
            documentIds: ['doc-model-faq'],
            mappingVersionId: mappingPayload.data.id,
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()
      expect(createTaskResponse.status).toBe(202)

      const completedTask = await waitForTaskCompletion(taskRoute, createTaskPayload.data.task.id as string)
      expect(completedTask.input).toEqual(
        expect.objectContaining({
          mappingVersionId: mappingPayload.data.id,
          mappingRecords: [
            expect.objectContaining({
              lookupKey: '85QD7N',
            }),
          ],
        }),
      )

      const versionDetailResponse = await versionRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: completedTask.knowledgeVersionId as string }),
      })
      const versionDetailPayload = await versionDetailResponse.json()
      const parentsPageResponse = await versionParentsRoute.GET(
        new Request('http://localhost/api/knowledge-versions/version-1/parents?page=1&pageSize=1'),
        { params: Promise.resolve({ id: completedTask.knowledgeVersionId as string }) },
      )
      const parentsPagePayload = await parentsPageResponse.json()

      expect(parentsPagePayload.data.items[0].metadata.scope).toEqual({
        productModel: ['85QD7N'],
        platform: ['Google TV'],
        productCategory: ['TV'],
      })
      expect(versionDetailPayload.data.manifest.sourceSummary).toEqual(
        expect.objectContaining({
          mappingVersionId: mappingPayload.data.id,
          mappingRecordCount: 1,
        }),
      )
    } finally {
      testContext.cleanup()
    }
  })

  it('manages scope mappings through standalone backend APIs without using them as task mappings', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      testContext.db.prepare(`
        INSERT INTO documents (
          id,
          project_id,
          name,
          type,
          content,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'doc-managed-model-faq',
        'project-1',
        'Cdmtv Model Spec.xlsx',
        'xlsx',
        [
          'Sheet: model - 85QD7N',
          'Question | answer',
          'How long is the Warranty? | The warranty is 1 year.',
        ].join('\n'),
        '2026-04-21T00:00:00.000Z',
      )

      const projectBaseRoute = await import('@/app/api/projects/[id]/knowledge-base/route')
      const projectTaskRoute = await import('@/app/api/projects/[id]/knowledge-build-tasks/route')
      const projectMappingRoute = await import('@/app/api/projects/[id]/knowledge-scope-mappings/route')
      const mappingDetailRoute = await import('@/app/api/knowledge-scope-mappings/[id]/route')
      const mappingRecordsRoute = await import('@/app/api/knowledge-scope-mappings/[id]/records/route')
      const mappingRecordRoute = await import('@/app/api/knowledge-scope-mapping-records/[id]/route')

      await projectBaseRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ name: 'Customer Support KB' }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )

      const createMappingResponse = await projectMappingRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'TV model scope mapping',
            fileName: 'tv-model-platform.xlsx',
            content: [
              'model | platform | product',
              '85QD7N | Google | TV',
            ].join('\n'),
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createMappingPayload = await createMappingResponse.json()
      expect(createMappingResponse.status).toBe(201)
      expect(createMappingPayload.data).toMatchObject({
        name: 'TV model scope mapping',
        rowCount: 1,
        keyField: 'productModel',
        records: [
          expect.objectContaining({
            lookupKey: '85QD7N',
            scope: expect.objectContaining({
              platform: ['Google TV'],
            }),
          }),
        ],
      })

      const mappingId = createMappingPayload.data.id as string
      const createdRecordId = createMappingPayload.data.records[0].id as string
      const duplicateRecordResponse = await mappingRecordsRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            lookupKey: '85 QD7N',
            scope: {
              productModel: ['85 QD7N'],
              platform: ['Fire TV'],
            },
          }),
        }),
        { params: Promise.resolve({ id: mappingId }) },
      )
      const duplicateRecordPayload = await duplicateRecordResponse.json()
      expect(duplicateRecordResponse.status).toBe(409)
      expect(duplicateRecordPayload.error).toContain('already exists')

      const updateRecordResponse = await mappingRecordRoute.PATCH(
        new Request('http://localhost', {
          method: 'PATCH',
          body: JSON.stringify({
            scope: {
              productModel: ['85QD7N'],
              platform: ['Roku TV'],
              productCategory: ['TV'],
            },
          }),
        }),
        { params: Promise.resolve({ id: createdRecordId }) },
      )
      expect(updateRecordResponse.status).toBe(200)

      const addRecordResponse = await mappingRecordsRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            lookupKey: '55R6G',
            scope: {
              productModel: ['55R6G'],
              platform: ['Google TV'],
            },
          }),
        }),
        { params: Promise.resolve({ id: mappingId }) },
      )
      const addRecordPayload = await addRecordResponse.json()
      expect(addRecordResponse.status).toBe(201)

      const duplicateUpdateResponse = await mappingRecordRoute.PATCH(
        new Request('http://localhost', {
          method: 'PATCH',
          body: JSON.stringify({
            lookupKey: '85QD7N',
          }),
        }),
        { params: Promise.resolve({ id: addRecordPayload.data.id as string }) },
      )
      const duplicateUpdatePayload = await duplicateUpdateResponse.json()
      expect(duplicateUpdateResponse.status).toBe(409)
      expect(duplicateUpdatePayload.error).toContain('already exists')

      const deleteRecordResponse = await mappingRecordRoute.DELETE(new Request('http://localhost', { method: 'DELETE' }), {
        params: Promise.resolve({ id: addRecordPayload.data.id as string }),
      })
      expect(deleteRecordResponse.status).toBe(200)

      const renameResponse = await mappingDetailRoute.PATCH(
        new Request('http://localhost', {
          method: 'PATCH',
          body: JSON.stringify({ name: 'Updated TV model scope mapping' }),
        }),
        { params: Promise.resolve({ id: mappingId }) },
      )
      expect(renameResponse.status).toBe(200)

      const detailResponse = await mappingDetailRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: mappingId }),
      })
      const detailPayload = await detailResponse.json()
      expect(detailPayload.data).toMatchObject({
        id: mappingId,
        name: 'Updated TV model scope mapping',
        rowCount: 1,
        records: [
          expect.objectContaining({
            lookupKey: '85QD7N',
            scope: {
              productModel: ['85QD7N'],
              platform: ['Roku TV'],
              productCategory: ['TV'],
            },
          }),
        ],
      })

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Managed Mapping Build',
            taskType: 'batch',
            documentIds: ['doc-managed-model-faq'],
            mappingId,
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()
      expect(createTaskResponse.status).toBe(404)
      expect(createTaskPayload.error).toContain(mappingId)
      expect(
        testContext.db
          .prepare('SELECT COUNT(*) AS count FROM knowledge_build_tasks WHERE project_id = ?')
          .get('project-1'),
      ).toMatchObject({ count: 0 })
    } finally {
      testContext.cleanup()
    }
  })

  it('resolves task mappings from global customer mappings and rejects another customer key', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const now = '2026-04-21T00:00:00.000Z'
      testContext.db.prepare('UPDATE projects SET customer_key = ? WHERE id = ?').run('customer-a', 'project-1')
      testContext.db.prepare(`
        INSERT INTO projects (
          id,
          name,
          description,
          business_description,
          business_goal,
          business_background,
          customer_key,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('project-2', 'Project 2', '', '', '', '', 'customer-b', now, now)
      testContext.db
        .prepare('UPDATE global_settings SET customer_mappings_json = ? WHERE id = ?')
        .run(
          JSON.stringify([
            {
              id: 'mapping-customer-a',
              customerKey: 'customer-a',
              name: 'Customer A TV mapping',
              sourceFileName: 'customer-a.xlsx',
              sourceFileHash: 'hash-a',
              keyField: 'productModel',
              scopeFields: ['productModel', 'platform'],
              rowCount: 1,
              diagnostics: [],
              records: [
                {
                  id: 'record-customer-a',
                  lookupKey: '85QD7N',
                  scope: {
                    productModel: ['85QD7N'],
                    platform: ['Google TV'],
                  },
                },
              ],
              createdAt: now,
              updatedAt: now,
            },
            {
              id: 'mapping-customer-b',
              customerKey: 'customer-b',
              name: 'Customer B TV mapping',
              sourceFileName: 'customer-b.xlsx',
              sourceFileHash: 'hash-b',
              keyField: 'productModel',
              scopeFields: ['productModel', 'platform'],
              rowCount: 1,
              diagnostics: [],
              records: [
                {
                  id: 'record-customer-b',
                  lookupKey: '55R6G',
                  scope: {
                    productModel: ['55R6G'],
                    platform: ['Fire TV'],
                  },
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

      const customerMappingsResponse = await projectCustomerMappingsRoute.GET(new Request('http://localhost'), {
        params: Promise.resolve({ id: 'project-1' }),
      })
      const customerMappingsPayload = await customerMappingsResponse.json()
      expect(customerMappingsResponse.status).toBe(200)
      expect(customerMappingsPayload.data).toEqual([
        expect.objectContaining({
          id: 'mapping-customer-a',
          customerKey: 'customer-a',
          name: 'Customer A TV mapping',
        }),
      ])

      const createTaskResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Customer Mapping Build',
            taskType: 'batch',
            documentIds: ['doc-1'],
            mappingId: 'mapping-customer-a',
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const createTaskPayload = await createTaskResponse.json()
      expect(createTaskResponse.status).toBe(202)
      expect(createTaskPayload.data.task.input).toEqual(
        expect.objectContaining({
          mappingId: 'mapping-customer-a',
          mappingRecords: [
            expect.objectContaining({
              lookupKey: '85QD7N',
              scope: expect.objectContaining({
                platform: ['Google TV'],
              }),
            }),
          ],
        }),
      )

      const wrongCustomerResponse = await projectTaskRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Wrong Customer Mapping Build',
            taskType: 'batch',
            documentIds: ['doc-1'],
            mappingId: 'mapping-customer-b',
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const wrongCustomerPayload = await wrongCustomerResponse.json()
      expect(wrongCustomerResponse.status).toBe(404)
      expect(wrongCustomerPayload.error).toContain('mapping-customer-b')
      expect(
        testContext.db
          .prepare('SELECT COUNT(*) AS count FROM knowledge_build_tasks WHERE project_id = ?')
          .get('project-1'),
      ).toMatchObject({ count: 1 })
    } finally {
      testContext.cleanup()
    }
  })

  it('rejects mapping version content that cannot be parsed into scope records', async () => {
    const testContext = await setupKnowledgeRouteTest()

    try {
      const projectMappingRoute = await import('@/app/api/projects/[id]/knowledge-mapping-versions/route')

      const mappingResponse = await projectMappingRoute.POST(
        new Request('http://localhost', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Invalid mapping',
            fileName: 'invalid-mapping.xlsx',
            content: [
              'random | notes',
              'only text | no scope fields',
            ].join('\n'),
          }),
        }),
        { params: Promise.resolve({ id: 'project-1' }) },
      )
      const mappingPayload = await mappingResponse.json()

      expect(mappingResponse.status).toBe(400)
      expect(mappingPayload.error).toContain('映射表暂时无法解析')
    } finally {
      testContext.cleanup()
    }
  })
})
