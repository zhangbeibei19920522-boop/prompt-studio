import { buildKnowledgeArtifacts } from '@/lib/knowledge/builder'

describe('knowledge builder', () => {
  it('extracts multiple faq records from workbook-style content instead of collapsing one spreadsheet into one parent', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-xlsx-1',
          name: 'model-spec.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: model - 85QD7N',
            'Question | answer',
            'How long is the Warranty? | The warranty is 1 year.',
            'How many HDMI does it have? | It has a total of 4 HDMI ports.',
            'Sheet: Top Question',
            'MQ | Roku | Google',
            'The TV will not turn on | Check the power cable first. | Hold the power button for 10 seconds and try again.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.sourceCount).toBe(1)
    expect(artifacts.stageSummary.rawRecordCount).toBeGreaterThanOrEqual(4)
    expect(artifacts.parents.length).toBeGreaterThanOrEqual(4)
    expect(artifacts.parents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question_clean: 'How long is the Warranty?',
          source_files: ['model-spec.xlsx'],
        }),
        expect.objectContaining({
          question_clean: 'How many HDMI does it have?',
          source_files: ['model-spec.xlsx'],
        }),
        expect.objectContaining({
          question_clean: 'The TV will not turn on',
          metadata: expect.objectContaining({
            sheetName: 'Top Question',
            variantLabel: 'Roku',
          }),
        }),
        expect.objectContaining({
          question_clean: 'The TV will not turn on',
          metadata: expect.objectContaining({
            sheetName: 'Top Question',
            variantLabel: 'Google',
          }),
        }),
      ]),
    )
  })

  it('records explicit Stage 1-11 artifacts in the manifest instead of only emitting flattened parents and chunks', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-1',
          name: 'router-faq.txt',
          type: 'txt',
          content: 'Q: How do I reset the router?\nA: Hold the reset button for 10 seconds.\n',
        },
      ],
    })

    expect(artifacts.manifest.stageArtifacts).toBeDefined()
    expect(artifacts.manifest.stageArtifacts).toEqual(
      expect.objectContaining({
        sourceManifest: expect.any(Array),
        rawRecords: expect.any(Array),
        cleanedRecords: expect.any(Array),
        routedRecords: expect.any(Array),
        structuredRecords: expect.any(Array),
        promotedRecords: expect.any(Array),
        mergedRecords: expect.any(Array),
        conflictRecords: expect.any(Array),
        gatedRecords: expect.any(Array),
        parents: expect.any(Array),
        chunks: expect.any(Array),
      }),
    )
    expect(artifacts.stageSummary.stageCounts.map((entry) => entry.stage)).toEqual([
      'stage1_source_manifest',
      'stage2_raw_records',
      'stage3_cleaned_records',
      'stage4_routing',
      'stage5_structure',
      'stage6_promotion',
      'stage7_merge',
      'stage8_conflict_detection',
      'stage9_release_gating',
      'stage10_parents',
      'stage11_coverage_audit',
    ])
  })

  it('keeps large manifest stage artifacts lightweight while preserving stage counts', () => {
    const longAnswer = 'Use this answer for the published FAQ. '.repeat(80)
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-large-answer',
          name: 'large-answer.txt',
          type: 'txt',
          content: `Q: How do I update HDMI settings?\nA: ${longAnswer}`,
        },
      ],
    })

    expect(artifacts.manifest.stageArtifactCounts).toEqual(
      expect.objectContaining({
        rawRecords: 1,
        promotedRecords: 1,
        parents: 1,
      }),
    )
    expect(artifacts.manifest.stageArtifacts.rawRecords[0]).toEqual(
      expect.not.objectContaining({
        answer: longAnswer,
      }),
    )
    expect(artifacts.manifest.stageArtifacts.promotedRecords[0]).toEqual(
      expect.not.objectContaining({
        answer: longAnswer,
      }),
    )
    expect(artifacts.manifest.stageArtifacts.parents[0]).toEqual(
      expect.not.objectContaining({
        answer: longAnswer,
        metadata: expect.objectContaining({ answer: longAnswer }),
      }),
    )
  })

  it('splits long dirty answers into retrieval chunks with local context', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-hdmi-1',
          name: 'hdmi-faq.txt',
          type: 'txt',
          content: [
            'Q: What is HDMI 1.4?',
            'A: HDMI 1.4:',
            '* Support for increased resolutions up to 3840 x 2160p at 25/30Hz and 4096 x 2160p at 24Hz, with notes that vary by model and input source.',
            '* Support for the audio return channel ARC, allowing the TV to send audio from an HDMI connection to an AV receiver or soundbar without a separate audio cable.',
            '* Support for 3D video formats used by compatible sources, including frame packing and side-by-side modes when the connected player and content support them.',
            '* Support for Ethernet channel behavior on compatible devices, depending on the source device, cable, and TV model configuration.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.chunks.length).toBeGreaterThan(1)
    expect(artifacts.chunks[0]?.chunk_text).toContain('HDMI 1.4')
    expect(artifacts.chunks[0]?.chunk_text).not.toBe('HDMI 1.')
    expect(artifacts.chunks[1]).toEqual(
      expect.objectContaining({
        context_text: expect.stringContaining('HDMI 1.4'),
        embedding_text: expect.stringContaining('\nAnswer: '),
      }),
    )
    expect(artifacts.chunks[1]?.embedding_text).not.toContain('\nContext: ')
  })

  it('promotes composite policy sections into separate stage-6 faq records when headings are present', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-policy-1',
          name: 'rv-fridge-guide.docx',
          type: 'docx',
          content: [
            'RV Fridge Guide',
            '',
            'Level 1 Repair',
            'Services completed at local site depending on tech availability.',
            'If no tech is available, the unit needs to be taken to a servicing dealer.',
            '',
            'Level 2 Repair',
            'Address of servicing dealer provided by customer.',
            'Confirmed date of drop off and complete service based on fridge removal date.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.stageCounts.find((entry) => entry.stage === 'stage6_promotion')?.value).toBe('2')
    expect(artifacts.parents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question_clean: 'rv fridge Level 1 Repair',
          record_kind: 'promoted_composite_faq',
        }),
        expect.objectContaining({
          question_clean: 'rv fridge Level 2 Repair',
          record_kind: 'promoted_composite_faq',
        }),
      ]),
    )
  })

  it('builds generic artifacts and keeps high-risk or conflicting records out of approved output', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-1',
          name: 'Router Password Reset.txt',
          type: 'txt',
          content: 'Reset the router by holding the Reset button for 10 seconds, then log in again.',
        },
        {
          id: 'doc-2',
          name: 'Refund Policy 2026.txt',
          type: 'txt',
          content: 'Refunds are available within 7 days of purchase. This policy is valid through 2026-12-31.',
        },
        {
          id: 'doc-3',
          name: 'Router Password Reset Legacy.txt',
          type: 'txt',
          content: 'Reset the router by holding the Reset button for 5 seconds.',
        },
      ],
      manualDrafts: [
        {
          title: 'How to contact customer support',
          content: 'Email support@example.com for help.',
          source: 'manual',
        },
      ],
      repairQuestions: [
        {
          query: 'How to restore factory settings?',
          problem: 'Existing content is missing the button hold duration.',
          direction: 'Keep the full procedure and warnings.',
        },
      ],
    })

    expect(artifacts.parents.length).toBeGreaterThanOrEqual(2)
    expect(artifacts.chunks.length).toBeGreaterThanOrEqual(artifacts.parents.length)
    expect(artifacts.stageSummary.sourceCount).toBe(5)
    expect(artifacts.stageSummary.highRiskCount).toBe(1)
    expect(artifacts.stageSummary.blockedCount).toBe(1)
    expect(artifacts.stageSummary.approvedCount).toBe(artifacts.parents.length)
    expect(artifacts.coverageAudit.coverage).toBeLessThan(100)
    expect(artifacts.parents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question_clean: 'Router Password Reset',
          source_files: ['Router Password Reset.txt'],
        }),
        expect.objectContaining({
          question_clean: 'How to contact customer support',
          source_files: ['manual'],
        }),
      ]),
    )
    expect(artifacts.chunks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          parent_id: expect.any(String),
          chunk_text: expect.stringContaining('Reset'),
          embedding_text: expect.stringContaining('Question:'),
        }),
      ]),
    )
    expect(artifacts.manifest.snapshotHash).toHaveLength(64)
  })

  it('keeps high-risk records out of pending follow-up buckets', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-risk-1',
          name: 'gift-card-policy.txt',
          type: 'txt',
          content: 'Gift card refunds require manager approval and compliance review.',
        },
      ],
    })

    expect(artifacts.stageSummary.highRiskCount).toBe(1)
    expect(artifacts.stageSummary.pendingCount).toBe(0)
    expect(artifacts.manifest.highRiskRecords).toEqual([
      expect.objectContaining({
        question: 'gift card policy',
        answer: 'Gift card refunds require manager approval and compliance review.',
        answerPreview: 'Gift card refunds require manager approval and compliance review.',
        reason: 'Matched high-risk keywords: compliance, gift card',
      }),
    ])
    expect(artifacts.manifest.pendingRecords).toEqual([])
    expect(artifacts.coverageAudit.orphanRecords).toEqual([])
  })

  it('does not classify generic payment-and-fees faqs as high risk by default', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-payment-1',
          name: 'streaming-faq.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: subscriptions',
            'Question | Answer',
            'Netflix payment and fees | Open Netflix settings to review your subscription charge and billing date.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.highRiskCount).toBe(0)
    expect(artifacts.manifest.highRiskRecords).toEqual([])
    expect(artifacts.parents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question_clean: 'Netflix payment and fees',
        }),
      ]),
    )
  })

  it('collapses duplicate conflicting rows with the same answer into one conflict item', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-conflict-1',
          name: 'agent-assist.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Top Question',
            'Question | Answer',
            'If the TV still does not turn on | Check the power cable and try again.',
            'If the TV still does not turn on | Perform a hard reset by unplugging the power cord for 30 seconds, then plug it back in and try again.',
            'If the TV still does not turn on | Perform a hard reset by unplugging the power cord for 30 seconds, then plug it back in and try again.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.conflictCount).toBe(1)
    expect(artifacts.manifest.blockedRecords).toHaveLength(1)
    expect(artifacts.manifest.stageArtifacts.conflictRecords).toHaveLength(1)
  })

  it('emits generic retrieval metadata and a retrieval manifest contract', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-faq-1',
          name: 'router-faq.txt',
          type: 'txt',
          content: 'Q: How do I reset the router?\nA: Hold the reset button for 10 seconds.\n',
        },
      ],
    })

    expect(artifacts.manifest.retrievalContract).toEqual(
      expect.objectContaining({
        version: 1,
        supportsRagRoute: true,
        supportsEvidenceAssembly: true,
        enrichedMetadataKeys: expect.arrayContaining([
          'questionNormalized',
          'questionSignature',
          'sourceParentQuestions',
          'isExactFaq',
          'chunkKind',
        ]),
      }),
    )
    expect(artifacts.parents[0]?.metadata).toEqual(
      expect.objectContaining({
        questionNormalized: 'howdoiresettherouter',
        questionSignature: expect.any(String),
        sourceParentQuestions: ['How do I reset the router?'],
        isExactFaq: true,
      }),
    )
    expect(artifacts.chunks[0]?.metadata).toEqual(
      expect.objectContaining({
        questionNormalized: 'howdoiresettherouter',
        questionSignature: expect.any(String),
        sourceParentQuestions: ['How do I reset the router?'],
        isExactFaq: true,
        chunkKind: expect.any(String),
      }),
    )
  })

  it('turns matrix answer columns into platform scope and keeps chunks inheriting parent scope', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-matrix-1',
          name: 'agent-assist.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: CDMTV Top Question',
            'MQ | Roku | Google',
            'The TV will not turn on | Check Roku TV power settings. | Check Google TV power settings.',
          ].join('\n'),
        },
      ],
    })

    const rokuParent = artifacts.parents.find((parent) => parent.answer.includes('Roku TV'))
    expect(rokuParent?.metadata).toEqual(
      expect.objectContaining({
        sheetLayout: 'faq_matrix',
        scope: {
          platform: ['Roku TV'],
        },
        scopeSignature: 'platform=Roku TV',
        scopeRaw: expect.objectContaining({
          variantLabel: 'Roku',
        }),
      }),
    )
    expect(rokuParent?.source_record_ids).toEqual(['doc-matrix-1:sheet:CDMTV Top Question:2'])

    const rokuChunk = artifacts.chunks.find((chunk) => chunk.parent_id === rokuParent?.id)
    expect(rokuChunk?.metadata).toEqual(
      expect.objectContaining({
        scope: {
          platform: ['Roku TV'],
        },
        scopeSignature: 'platform=Roku TV',
      }),
    )
    expect(rokuChunk?.embedding_text).toContain('Scope: Applicable platform: Roku TV')
  })

  it('extracts alternative sayings as aliases from regular FAQ tables', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-faq-alias-1',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Generic',
            'Question | Alternative Saying | Answer',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision?\\nIs Dolby Vision available? | Please check product specifications.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
        question_alias_signatures: ['can it play dolby vision', 'is dolby vision available'],
        source_parent_questions: [
          'Does this TV support Dolby Vision?',
          'Can it play Dolby Vision?',
          'Is Dolby Vision available?',
        ],
        metadata: expect.objectContaining({
          sheetName: 'Generic',
          rowIndex: 2,
          answerColumn: 'Answer',
          answerColumnIndex: 3,
        }),
      }),
    )
    const answerChunk = artifacts.chunks.find((chunk) => chunk.chunk_type === 'answer')
    const questionChunk = artifacts.chunks.find((chunk) => chunk.chunk_type === 'question')

    expect(answerChunk?.question_aliases).toEqual(['Can it play Dolby Vision?', 'Is Dolby Vision available?'])
    expect(answerChunk?.embedding_text).toBe(
      [
        'Question: Does this TV support Dolby Vision?',
        'Aliases: Can it play Dolby Vision? | Is Dolby Vision available?',
        'Answer: Please check product specifications.',
      ].join('\n'),
    )
    expect(answerChunk?.embedding_text).not.toContain('Strong phrases:')
    expect(questionChunk).toEqual(
      expect.objectContaining({
        chunk_type: 'question',
        chunk_order: 0,
        section_title: 'Question',
        chunk_text: 'Does this TV support Dolby Vision?',
        embedding_text: [
          'Question: Does this TV support Dolby Vision?',
          'Aliases: Can it play Dolby Vision? | Is Dolby Vision available?',
          'Answer: Please check product specifications.',
        ].join('\n'),
        question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
      }),
    )
  })

  it('emits v3.13.1 retrieval fields on every chunk while keeping the existing chunk size strategy', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-v313-chunks',
          name: 'Cdmtv rag data.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Generic',
            'Question | Alternative Saying | Answer',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision?\\nIs Dolby Vision available? | Please check product specifications.',
          ].join('\n'),
        },
      ],
    })

    const chunks = artifacts.chunks.filter((chunk) => chunk.parent_id === artifacts.parents[0]?.doc_id)
    expect(chunks.map((chunk) => [chunk.chunk_type, chunk.chunk_order])).toEqual([
      ['question', 0],
      ['answer', 1],
    ])

    for (const chunk of chunks) {
      expect(chunk.answer_preview).toBe('Please check product specifications.')
      expect(chunk.tokenized_text).toContain('Does this TV support Dolby Vision?')
      expect(chunk.tokenized_text).toContain('Can it play Dolby Vision?')
      expect(chunk.tokenized_text).toContain('Please check product specifications.')
      expect(chunk.embedding_text).toBe(
        [
          'Question: Does this TV support Dolby Vision?',
          'Aliases: Can it play Dolby Vision? | Is Dolby Vision available?',
          'Answer: Please check product specifications.',
        ].join('\n'),
      )
    }
  })

  it('converges intent and answer_type to the v3.13.1 delivery enums', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-v313-enums',
          name: 'Cdmtv rag data.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Generic',
            'Question | Answer',
            'Does this TV support Dolby Vision? | Yes, this TV supports Dolby Vision.',
            'What is the Wall mount screw size? | The wall mount screw size is VESA 600 x 400.',
          ].join('\n'),
        },
      ],
    })

    const supportParent = artifacts.parents.find((parent) => parent.question_clean === 'Does this TV support Dolby Vision?')
    const specParent = artifacts.parents.find((parent) => parent.question_clean === 'What is the Wall mount screw size?')

    expect(supportParent).toEqual(expect.objectContaining({ intent: 'feature', answer_type: 'yes_no' }))
    expect(supportParent?.metadata).toEqual(expect.objectContaining({ intent: 'feature', answer_type: 'yes_no' }))
    expect(specParent).toEqual(expect.objectContaining({ intent: 'spec', answer_type: 'spec_value' }))
    expect(specParent?.metadata).toEqual(expect.objectContaining({ intent: 'spec', answer_type: 'spec_value' }))
  })

  it('keeps parent doc_id stable across full rebuilds of the same source data', () => {
    const input = {
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-stable-id',
          name: 'Cdmtv rag data.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: model - 65M550KU',
            'Question | Alternative Saying | Answer',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision? | The 65M550KU supports Dolby Vision.',
          ].join('\n'),
        },
      ],
    } as const

    const first = buildKnowledgeArtifacts(input)
    const second = buildKnowledgeArtifacts(input)

    expect(first.parents[0]?.doc_id).toBe(second.parents[0]?.doc_id)
    expect(first.parents[0]?.id).toBe(first.parents[0]?.doc_id)
    expect(first.chunks.every((chunk) => chunk.parent_id === first.parents[0]?.doc_id)).toBe(true)
    expect(second.chunks.every((chunk) => chunk.parent_id === second.parents[0]?.doc_id)).toBe(true)
  })

  it('keeps aliases on sheet-scoped FAQ records', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-sheet-scoped-alias-1',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: model - 65M550KU',
            'Question | Alternative Saying | Answer',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision? | The 65M550KU supports Dolby Vision.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        question_aliases: ['Can it play Dolby Vision?'],
        scope_terms: ['product_model:65m550ku'],
        metadata: expect.objectContaining({
          sheetLayout: 'sheet_scoped_faq',
          scopeSignature: 'productModel=65M550KU',
        }),
      }),
    )
  })

  it('recognizes platform-scoped FAQ sheets and keeps aliases', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-platform-sheet-alias-1',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: platform - Fire TV',
            'Question | Alternative Saying | Answer',
            'How do I install apps? | Add apps on Fire TV | Open the Appstore on Fire TV.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        question_aliases: ['Add apps on Fire TV'],
        scope_terms: ['platform:fire_tv'],
        scope_text: 'Applicable platform: Fire TV',
        metadata: expect.objectContaining({
          sheetLayout: 'sheet_scoped_faq',
          scope: { platform: ['Fire TV'] },
          scopeSignature: 'platform=Fire TV',
        }),
      }),
    )
  })

  it('extracts scoped answer matrix records with flattened ingest fields and aliases', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-1',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | defalut | 65M550KU | 32V35KU',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision?\\nIs Dolby Vision available? | Please check product specifications. | The 65M550KU supports Dolby Vision. |',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    const parent = artifacts.parents[0]
    expect(parent).toEqual(
      expect.objectContaining({
        doc_id: parent?.id,
        question_raw: 'Does this TV support Dolby Vision?',
        question_clean: 'Does this TV support Dolby Vision?',
        question_normalized: 'doesthistvsupportdolbyvision',
        question_signature: 'does this tv support dolby vision',
        question_strong_phrases: [
          'support Dolby Vision',
          'play Dolby Vision',
          'Dolby Vision available',
        ],
        question_strong_phrase_signatures: [
          'supportdolbyvision',
          'playdolbyvision',
          'dolbyvisionavailable',
        ],
        question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
        question_alias_signatures: ['can it play dolby vision', 'is dolby vision available'],
        answer_raw: 'The 65M550KU supports Dolby Vision.',
        answer_clean: 'The 65M550KU supports Dolby Vision.',
        scope_terms: ['product_model:65m550ku'],
        scope_text: 'Applicable product model: 65M550KU',
        intent: parent?.metadata.intent,
        subject: parent?.metadata.subject,
        device: parent?.metadata.device,
        domain: parent?.metadata.domain,
        answer_type: 'yes_no',
        answer_type_source: 'rule',
        answer_type_confidence: 0.95,
        answer_type_reason: 'primary_question_pattern:yes_no',
        answer_type_review_required: false,
        source_parent_questions: [
          'Does this TV support Dolby Vision?',
          'Can it play Dolby Vision?',
          'Is Dolby Vision available?',
        ],
        source_files: ['CdmtoshibaQnADataset_4 27.xlsx'],
        source_record_ids: ['doc-scoped-matrix-1:sheet:FAQ:2:65M550KU'],
        record_kind: 'explicit_spreadsheet_faq',
        is_exact_faq: true,
        review_status: 'approved',
        metadata: expect.objectContaining({
          sheetLayout: 'scoped_answer_matrix',
          variantLabel: '65M550KU',
          answerColumn: '65M550KU',
          answerColumnIndex: 4,
          answerSource: 'scope_column',
          scope: { productModel: ['65M550KU'] },
          scopeSignature: 'productModel=65M550KU',
          defaultAnswerPreview: 'Please check product specifications.',
          answer_type: 'yes_no',
          answer_type_source: 'rule',
          answer_type_confidence: 0.95,
          answer_type_reason: 'primary_question_pattern:yes_no',
          answer_type_review_required: false,
          question_strong_phrases: [
            'support Dolby Vision',
            'play Dolby Vision',
            'Dolby Vision available',
          ],
          questionStrongPhrases: [
            'support Dolby Vision',
            'play Dolby Vision',
            'Dolby Vision available',
          ],
          question_strong_phrase_signatures: [
            'supportdolbyvision',
            'playdolbyvision',
            'dolbyvisionavailable',
          ],
          questionStrongPhraseSignatures: [
            'supportdolbyvision',
            'playdolbyvision',
            'dolbyvisionavailable',
          ],
        }),
      }),
    )
    expect(parent).not.toHaveProperty('product_model')

    const chunk = artifacts.chunks.find((item) => item.parent_id === parent?.id && item.chunk_type === 'answer')
    const questionChunk = artifacts.chunks.find((item) => item.parent_id === parent?.id && item.chunk_type === 'question')
    expect(chunk).toEqual(
      expect.objectContaining({
        chunk_id: chunk?.id,
        doc_id: parent?.id,
        parent_id: parent?.id,
        chunk_order: 1,
        question_raw: 'Does this TV support Dolby Vision?',
        question_clean: 'Does this TV support Dolby Vision?',
        question_normalized: 'doesthistvsupportdolbyvision',
        question_signature: 'does this tv support dolby vision',
        question_strong_phrases: [
          'support Dolby Vision',
          'play Dolby Vision',
          'Dolby Vision available',
        ],
        question_strong_phrase_signatures: [
          'supportdolbyvision',
          'playdolbyvision',
          'dolbyvisionavailable',
        ],
        question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
        question_alias_signatures: ['can it play dolby vision', 'is dolby vision available'],
        chunk_type: 'answer',
        section_title: 'Overview',
        chunk_text: 'The 65M550KU supports Dolby Vision.',
        scope_terms: ['product_model:65m550ku'],
        scope_text: 'Applicable product model: 65M550KU',
        intent: parent?.metadata.intent,
        subject: parent?.metadata.subject,
        device: parent?.metadata.device,
        domain: parent?.metadata.domain,
        answer_type: 'yes_no',
        answer_type_source: 'rule',
        answer_type_confidence: 0.95,
        answer_type_reason: 'primary_question_pattern:yes_no',
        answer_type_review_required: false,
        source_files: ['CdmtoshibaQnADataset_4 27.xlsx'],
        source_record_ids: ['doc-scoped-matrix-1:sheet:FAQ:2:65M550KU'],
        source_parent_questions: [
          'Does this TV support Dolby Vision?',
          'Can it play Dolby Vision?',
          'Is Dolby Vision available?',
        ],
        record_kind: 'explicit_spreadsheet_faq',
        is_exact_faq: true,
      }),
    )
    expect(chunk).not.toHaveProperty('product_model')
    expect(chunk?.embedding_text).toBe(
      [
        'Question: Does this TV support Dolby Vision?',
        'Aliases: Can it play Dolby Vision? | Is Dolby Vision available?',
        'Scope: Applicable product model: 65M550KU',
        'Answer: The 65M550KU supports Dolby Vision.',
      ].join('\n'),
    )
    expect(chunk?.embedding_text).not.toContain('Strong phrases:')
    expect(questionChunk).toEqual(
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
        question_strong_phrases: [
          'support Dolby Vision',
          'play Dolby Vision',
          'Dolby Vision available',
        ],
      }),
    )
    expect(chunk?.embedding_text).not.toContain('Answer type:')
    expect(chunk?.metadata).toEqual(
      expect.objectContaining({
        answer_type: 'yes_no',
        answer_type_source: 'rule',
        answer_type_confidence: 0.95,
        answer_type_reason: 'primary_question_pattern:yes_no',
        answer_type_review_required: false,
        question_strong_phrases: [
          'support Dolby Vision',
          'play Dolby Vision',
          'Dolby Vision available',
        ],
        questionStrongPhrases: [
          'support Dolby Vision',
          'play Dolby Vision',
          'Dolby Vision available',
        ],
        question_strong_phrase_signatures: [
          'supportdolbyvision',
          'playdolbyvision',
          'dolbyvisionavailable',
        ],
        questionStrongPhraseSignatures: [
          'supportdolbyvision',
          'playdolbyvision',
          'dolbyvisionavailable',
        ],
      }),
    )
  })

  it('emits one unscoped default-only record only when every scoped matrix answer is empty', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-default',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | default | 65M550KU | 32V35KU',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision? | Please check product specifications. | |',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        answer_raw: 'Please check product specifications.',
        answer_clean: 'Please check product specifications.',
        scope_terms: [],
        scope_text: '',
        intent: artifacts.parents[0]?.metadata.intent,
        subject: artifacts.parents[0]?.metadata.subject,
        device: artifacts.parents[0]?.metadata.device,
        domain: artifacts.parents[0]?.metadata.domain,
        answer_type: 'yes_no',
        answer_type_source: 'rule',
        answer_type_confidence: 0.95,
        answer_type_reason: 'primary_question_pattern:yes_no',
        answer_type_review_required: false,
        question_strong_phrases: ['support Dolby Vision', 'play Dolby Vision'],
        question_strong_phrase_signatures: ['supportdolbyvision', 'playdolbyvision'],
        source_record_ids: ['doc-scoped-matrix-default:sheet:FAQ:2:default'],
        metadata: expect.objectContaining({
          variantLabel: 'default',
          answerColumn: 'default',
          answerColumnIndex: 3,
          answerSource: 'default_only',
          scope: {},
          scopeSignature: '',
          answer_type: 'yes_no',
          answer_type_source: 'rule',
          answer_type_confidence: 0.95,
          answer_type_reason: 'primary_question_pattern:yes_no',
          answer_type_review_required: false,
        }),
      }),
    )
    const answerChunk = artifacts.chunks.find((chunk) => chunk.chunk_type === 'answer')
    expect(answerChunk).toEqual(
      expect.objectContaining({
        doc_id: artifacts.parents[0]?.id,
        parent_id: artifacts.parents[0]?.id,
        chunk_text: 'Please check product specifications.',
        scope_terms: [],
        scope_text: '',
        intent: artifacts.parents[0]?.metadata.intent,
        subject: artifacts.parents[0]?.metadata.subject,
        device: artifacts.parents[0]?.metadata.device,
        domain: artifacts.parents[0]?.metadata.domain,
        answer_type: 'yes_no',
        answer_type_source: 'rule',
        answer_type_confidence: 0.95,
        answer_type_reason: 'primary_question_pattern:yes_no',
        answer_type_review_required: false,
        question_strong_phrases: ['support Dolby Vision', 'play Dolby Vision'],
        question_strong_phrase_signatures: ['supportdolbyvision', 'playdolbyvision'],
        source_record_ids: ['doc-scoped-matrix-default:sheet:FAQ:2:default'],
      }),
    )
    expect(artifacts.chunks[0]?.embedding_text).not.toContain('Answer type:')
    expect(artifacts.parents[0]).not.toHaveProperty('product_model')
    expect(artifacts.chunks[0]).not.toHaveProperty('product_model')
    expect(artifacts.chunks[0]?.embedding_text).not.toContain('Scope:')
  })

  it('adds chunk doc_id and typo variants for strong phrases without rewriting the source question', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-strong-phrase-typo',
          name: 'toshiba2_data.matrix_123.cleaned.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Matrix FAQ',
            'Question | Alternative Saying | default | 65M550KU',
            'Does this tv support multichannel lpcm pass though? | | Check technical specifications. | You can check the technical specifications of the 65M550KU for more details.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    const parent = artifacts.parents[0]
    const chunk = artifacts.chunks[0]

    expect(parent?.question_clean).toBe('Does this tv support multichannel lpcm pass though?')
    expect(parent?.question_aliases).toEqual([
      'Does this tv support multichannel lpcm pass through?',
    ])
    expect(parent?.question_alias_signatures).toEqual([
      'does this tv support multichannel lpcm pass through',
    ])
    expect(parent?.question_strong_phrases).toEqual([
      'support multichannel lpcm pass though',
      'support multichannel lpcm pass through',
    ])
    expect(parent?.question_strong_phrase_signatures).toEqual([
      'supportmultichannellpcmpassthough',
      'supportmultichannellpcmpassthrough',
    ])
    expect(chunk).toEqual(
      expect.objectContaining({
        doc_id: parent?.id,
        parent_id: parent?.id,
        question_clean: 'Does this tv support multichannel lpcm pass though?',
        question_aliases: [
          'Does this tv support multichannel lpcm pass through?',
        ],
        question_alias_signatures: [
          'does this tv support multichannel lpcm pass through',
        ],
        question_strong_phrases: [
          'support multichannel lpcm pass though',
          'support multichannel lpcm pass through',
        ],
        question_strong_phrase_signatures: [
          'supportmultichannellpcmpassthough',
          'supportmultichannellpcmpassthrough',
        ],
      }),
    )
  })

  it('uses source Answer Type as parent metadata instead of treating it as a scoped answer column', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-answer-type',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | default | 65M550KU | Answer Type',
            'How to adjust the Noise reduction | Change noise reduction level | Use Picture settings to adjust noise reduction. | Press Menu and adjust Noise Reduction. | procedure',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        answer_clean: 'Press Menu and adjust Noise Reduction.',
        scope_terms: ['product_model:65m550ku'],
        answer_type: 'procedure',
        answer_type_source: 'manual',
        answer_type_confidence: 1,
        answer_type_reason: 'source_metadata:answer_type',
        metadata: expect.objectContaining({
          answerColumn: '65M550KU',
          answerSource: 'scope_column',
          answer_type: 'procedure',
          answer_type_source: 'manual',
          answer_type_confidence: 1,
          answer_type_reason: 'source_metadata:answer_type',
        }),
      }),
    )
    expect(artifacts.chunks).toHaveLength(2)
    expect(artifacts.chunks.find((chunk) => chunk.chunk_type === 'answer')).toEqual(
      expect.objectContaining({
        answer_type: 'procedure',
        answer_type_source: 'manual',
        answer_type_confidence: 1,
        answer_type_reason: 'source_metadata:answer_type',
      }),
    )
    expect(artifacts.chunks.find((chunk) => chunk.chunk_type === 'answer')?.embedding_text).not.toContain('Answer type:')
  })

  it('does not treat alias and default-only headers as matrix answer variants when no model columns exist', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-default-only',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | default',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision? | Please check product specifications.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        question_aliases: ['Can it play Dolby Vision?'],
        answer_clean: 'Please check product specifications.',
        scope_terms: [],
        metadata: expect.objectContaining({
          sheetLayout: 'scoped_answer_matrix',
          answerSource: 'default_only',
        }),
      }),
    )
  })

  it('emits scoped parents while flagging default answers that differ from scoped overrides', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-multi',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | default | 65M550KU | 32V35KU',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision? | Please check product specifications. | 65M answer. | 32V answer.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.conflictCount).toBe(2)
    expect(artifacts.parents).toHaveLength(2)
    expect(artifacts.parents.map((parent) => parent.answer_clean).sort()).toEqual(['32V answer.', '65M answer.'])
    expect(artifacts.parents.map((parent) => parent.metadata.scopeSignature).sort()).toEqual([
      'productModel=32V35KU',
      'productModel=65M550KU',
    ])
    expect(artifacts.parents.every((parent) => parent.metadata.answerSource === 'scope_column')).toBe(true)
    expect(artifacts.parents.some((parent) => parent.answer_clean === 'Please check product specifications.')).toBe(false)
    expect(artifacts.manifest.blockedRecords).toHaveLength(2)
    expect(artifacts.manifest.stageArtifacts.conflictRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question: 'Does this TV support Dolby Vision?',
          answer: 'Please check product specifications.',
          blockedReason: 'Default answer differs from a scoped answer for the same matrix row',
          metadata: expect.objectContaining({
            answerSource: 'default_scope_conflict',
            conflictingAnswerSource: 'scope_column',
            conflictingAnswer: '65M answer.',
            conflictingAnswerPreview: '65M answer.',
            scopeSignature: 'productModel=65M550KU',
          }),
          sourceRecordIds: [
            'doc-scoped-matrix-multi:sheet:FAQ:2:default',
            'doc-scoped-matrix-multi:sheet:FAQ:2:65M550KU',
          ],
        }),
        expect.objectContaining({
          question: 'Does this TV support Dolby Vision?',
          answer: 'Please check product specifications.',
          blockedReason: 'Default answer differs from a scoped answer for the same matrix row',
          metadata: expect.objectContaining({
            answerSource: 'default_scope_conflict',
            conflictingAnswerSource: 'scope_column',
            conflictingAnswer: '32V answer.',
            conflictingAnswerPreview: '32V answer.',
            scopeSignature: 'productModel=32V35KU',
          }),
          sourceRecordIds: [
            'doc-scoped-matrix-multi:sheet:FAQ:2:default',
            'doc-scoped-matrix-multi:sheet:FAQ:2:32V35KU',
          ],
        }),
      ]),
    )
  })

  it('adds generic metadata to scoped answer matrix parents and chunks without treating metadata columns as answers', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-metadata',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | default | 65M550KU | subject',
            'What is HDMI 1.4? | Tell me about HDMI 1.4 | HDMI 1.4 is a connection standard. | The 65M550KU supports HDMI 1.4 features. | Source HDMI',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]?.metadata).toEqual(
      expect.objectContaining({
        sheetLayout: 'scoped_answer_matrix',
        intent: 'definition',
        subject: 'Source HDMI',
        domain: 'connectivity',
        device: 'tv',
        product_model: '65M550KU',
        metadataSource: 'source',
        answerSource: 'scope_column',
        scopeSignature: 'productModel=65M550KU',
      }),
    )
    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        intent: 'definition',
        subject: 'Source HDMI',
        domain: 'connectivity',
        device: 'tv',
      }),
    )
    expect(artifacts.parents[0]).not.toHaveProperty('product_model')
    expect(artifacts.chunks[0]?.metadata).toEqual(
      expect.objectContaining({
        intent: 'definition',
        subject: 'Source HDMI',
        domain: 'connectivity',
        product_model: '65M550KU',
      }),
    )
    expect(artifacts.chunks[0]).toEqual(
      expect.objectContaining({
        intent: 'definition',
        subject: 'Source HDMI',
        domain: 'connectivity',
        device: 'tv',
      }),
    )
    expect(artifacts.chunks[0]).not.toHaveProperty('product_model')
    expect(artifacts.chunks[0]?.embedding_text).toContain('Scope: Applicable product model: 65M550KU')
  })

  it('preserves source metadata columns on regular FAQ tables', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-faq-source-metadata',
          name: 'source-metadata.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Answer | intent | subject | domain | device',
            'How do I connect HDMI ARC? | Use the HDMI ARC port and enable ARC in settings. | source_how_to | Source HDMI ARC | Source Domain | Source Device',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]?.metadata).toEqual(
      expect.objectContaining({
        intent: 'how_to',
        subject: 'Source HDMI ARC',
        domain: 'Source Domain',
        device: 'Source Device',
        metadataSource: 'source',
      }),
    )
    expect(artifacts.chunks[0]?.metadata).toEqual(
      expect.objectContaining({
        intent: 'how_to',
        subject: 'Source HDMI ARC',
        domain: 'Source Domain',
        device: 'Source Device',
      }),
    )
  })

  it('blocks conflicting scoped matrix records for the same question and model scope', () => {
    const longConflictAnswer = [
      'HDMI 1.4 supports increased resolutions up to 3840 x 2160p at 25/30Hz and 4096 x 2160p at 24Hz.',
      'It also supports the audio return channel, allowing the TV to send audio from an HDMI connection to an AV receiver or soundbar.',
      'Therefore, the full support description must remain available in conflict review instead of stopping at a preview boundary.',
    ].join(' ')
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scoped-matrix-conflict',
          name: 'CdmtoshibaQnADataset_4 27.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Alternative Saying | default | 65M550KU',
            'Does this TV support Dolby Vision? | Can it play Dolby Vision? | | 65M answer A.',
            `Does this TV support Dolby Vision? | Is Dolby Vision available? | | ${longConflictAnswer}`,
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.conflictCount).toBe(1)
    expect(artifacts.parents).toHaveLength(1)
    expect(artifacts.parents[0]?.metadata.scopeSignature).toBe('productModel=65M550KU')
    expect(artifacts.manifest.stageArtifacts.conflictRecords).toEqual([
      expect.objectContaining({
        answer: longConflictAnswer,
        answerPreview: longConflictAnswer.slice(0, 240),
        metadata: expect.objectContaining({
          sheetLayout: 'scoped_answer_matrix',
          scopeSignature: 'productModel=65M550KU',
          answerSource: 'scope_column',
        }),
      }),
    ])
  })

  it('keeps panel plus and minus button questions separate during merge', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-panel-buttons',
          name: 'panel-buttons.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Matrix FAQ',
            'Question | Alternative Saying | default',
            'Function of Channel + panel button | What does Channel + button do on the TV? | Moves the highlighted item up in the current menu.',
            'Function of Channel – panel button | What does Channel – button do on the TV? | Moves the highlighted item down in the current menu.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.conflictCount).toBe(0)
    expect(artifacts.parents).toHaveLength(2)
    expect(artifacts.parents.map((parent) => parent.question_signature).sort()).toEqual([
      'function of channel minus panel button',
      'function of channel plus panel button',
    ])
  })

  it('enriches sheet-scoped FAQ records with optional mapping scope', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      mappingVersionId: 'mapping-tv-v1',
      mappingRecords: [
        {
          lookupKey: '85QD7N',
          scope: {
            platform: ['Google TV'],
            productCategory: ['TV'],
          },
        },
      ],
      sourceDocuments: [
        {
          id: 'doc-model-1',
          name: 'Cdmtv Model Spec.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: model - 85QD7N',
            'Question | answer',
            'How long is the Warranty? | The warranty is 1 year.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents[0]?.metadata).toEqual(
      expect.objectContaining({
        sheetLayout: 'sheet_scoped_faq',
        scope: {
          productModel: ['85QD7N'],
          platform: ['Google TV'],
          productCategory: ['TV'],
        },
        scopeSignature: 'platform=Google TV|productCategory=TV|productModel=85QD7N',
        scopeSource: expect.objectContaining({
          mappingVersionId: 'mapping-tv-v1',
          lookupKey: '85QD7N',
          matched: true,
        }),
      }),
    )
  })

  it('keeps explicit product category and device category scope fields separate', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-device-category-1',
          name: 'product-faq.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: FAQ',
            'Question | Answer | product | deviceCategory',
            'How do I clean the filter? | Clean the filter every month. | Refrigerator | appliance',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents[0]?.metadata.scope).toEqual({
      productCategory: ['Refrigerator'],
      deviceCategory: ['appliance'],
    })
  })

  it('does not treat same question with different scope as a conflict', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-scope-conflict-1',
          name: 'agent-assist.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: CDMTV Platform',
            'Question | Roku | Google',
            'How do I update apps? | Open Roku Channel Store. | Open Google Play Store.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.stageSummary.conflictCount).toBe(0)
    expect(artifacts.parents).toHaveLength(2)
    expect(artifacts.parents.map((parent) => parent.metadata.scopeSignature).sort()).toEqual([
      'platform=Google TV',
      'platform=Roku TV',
    ])
  })

  it('supports common answer aliases such as exp_voice_answer', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-alias-1',
          name: 'Refrigerator_Agent Assist.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Refrigerator_default',
            'Question | exp_voice_answer',
            'How do I adjust temperature? | Press Fridge and Freezer buttons to set the temperature.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question_clean: 'How do I adjust temperature?',
          answer: 'Press Fridge and Freezer buttons to set the temperature.',
          scope_terms: ['product_category:refrigerator'],
          scope_text: 'Applicable product category: Refrigerator',
          metadata: expect.objectContaining({
            sheetLayout: 'sheet_scoped_faq',
            scope: {
              productCategory: ['Refrigerator'],
            },
            scopeSignature: 'productCategory=Refrigerator',
          }),
        }),
      ]),
    )
  })

  it('converts model spec tables into scoped parent records', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-spec-1',
          name: 'Refrigerator_Agent Assist.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Refrigerator_model',
            'model | spec_term | spec_value',
            'FU140N3SWEL | Garage Ready | This model is designed for garage use.',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents[0]).toEqual(
      expect.objectContaining({
        question_clean: 'FU140N3SWEL - Garage Ready',
        answer: 'This model is designed for garage use.',
        record_kind: 'spec_table_record',
        metadata: expect.objectContaining({
          sheetLayout: 'spec_table',
          scope: {
            productModel: ['FU140N3SWEL'],
            productCategory: ['Refrigerator'],
          },
        }),
      }),
    )
  })

  it('keeps unsupported spreadsheet sheets out of parents and writes parse diagnostics', () => {
    const artifacts = buildKnowledgeArtifacts({
      projectName: 'Project 1',
      profileKey: 'generic_customer_service',
      sourceDocuments: [
        {
          id: 'doc-unsupported-1',
          name: 'Agent Assist.xlsx',
          type: 'xlsx',
          content: [
            'Sheet: Toshiba',
            'random | empty | notes',
            'only one useful value',
          ].join('\n'),
        },
      ],
    })

    expect(artifacts.parents).toHaveLength(0)
    expect(artifacts.manifest.documentDiagnostics).toEqual([
      expect.objectContaining({
        documentId: 'doc-unsupported-1',
        sourceName: 'Agent Assist.xlsx',
        sheetName: 'Toshiba',
        status: 'unsupported',
        message: 'Agent Assist.xlsx 中的 Toshiba 工作表暂时无法解析',
      }),
    ])
    expect(artifacts.coverageAudit.reasons).toContain('Some spreadsheet sheets could not be parsed')
  })
})
