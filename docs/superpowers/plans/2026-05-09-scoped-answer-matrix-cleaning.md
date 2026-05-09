# Scoped Answer Matrix Cleaning Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make knowledge cleaning handle scoped answer matrix spreadsheets such as `Question | Alternative Saying | default | 65M550KU | 32V35KU`, and fix first-version conflict review so same-batch conflicts are shown as two current-upload contents instead of a fake historical knowledge version.

**Architecture:** Keep the existing Stage 1-11 artifact pipeline, parent/chunk format, SQLite repositories, and publish flow. Add a column classifier and a scoped matrix extractor before the legacy FAQ/matrix branches, write aliases into existing `question_aliases`, and preserve scope/tag metadata. For the UI, stop using the current candidate version as the fallback comparison version when a task has no reference version.

**Tech Stack:** Next.js App Router, TypeScript, `xlsx`, `better-sqlite3`, Vitest, React server rendering tests.

---

## Relevant Specs

- `docs/superpowers/specs/2026-05-09-scoped-answer-matrix-cleaning-design.md`
- `docs/superpowers/specs/2026-04-29-generic-knowledge-cleaning-scope-design.md`

## File Structure

- Modify: `src/lib/utils/parse-workbook.ts`
  - Preserve Excel row boundaries when cells contain newlines or pipe characters.
  - Keep the text content format readable and backward compatible enough for existing documents.
- Modify: `src/lib/utils/__tests__/parse-document.test.ts`
  - Add workbook parsing coverage for multiline cells and pipe characters.
- Create: `src/lib/knowledge/spreadsheet-column-classifier.ts`
  - Own header role detection: question, alias, default answer, explicit scope, answer variant, ignored.
  - Infer scope key/value for answer variant columns, including product model and platform.
- Create: `src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts`
  - Unit-test header classification independently from the full builder.
- Modify: `src/lib/knowledge/builder.ts`
  - Add `questionAliases` to stage records.
  - Add `scoped_answer_matrix` extraction before `faq_table` and legacy `faq_matrix`.
  - Add aliases to parent/chunk metadata and embedding text.
  - Preserve existing metadata fields while merging scope and answer source metadata.
- Modify: `src/lib/knowledge/__tests__/builder.test.ts`
  - Add end-to-end builder coverage for scoped answer matrix, default inheritance, aliases, scope, and conflict behavior.
- Modify: `src/components/knowledge-automation/detail-view.tsx`
  - Fix conflict comparison logic for first-version full builds with no reference version.
  - Allow conflict cards to label both sides as current document content when both sides came from this run.
- Modify: `src/components/knowledge-automation/__tests__/detail-view.test.tsx`
  - Add regression coverage for first-version conflict review text and source labels.

## Chunk 1: Preserve Workbook Rows

### Task 1: Make workbook text serialization row-safe

**Files:**
- Modify: `src/lib/utils/parse-workbook.ts`
- Test: `src/lib/utils/__tests__/parse-document.test.ts`

- [ ] **Step 1: Write failing workbook parser tests**

Add tests covering a workbook with multiline alias cells and pipe characters:

```ts
it('keeps multiline workbook cells on the same serialized row', async () => {
  const workbook = XLSX.utils.book_new()
  const worksheet = XLSX.utils.aoa_to_sheet([
    ['Question', 'Alternative Saying', 'default', '65M550KU'],
    ['How to use Alexa?', 'Set up Alexa\nConnect TV to Alexa', 'Default answer', 'Model answer'],
  ])
  XLSX.utils.book_append_sheet(workbook, worksheet, 'FAQ')
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer

  const result = await parseDocumentBuffer(buffer, 'xlsx')

  expect(result.split('\n')).toHaveLength(3)
  expect(result).toContain('Set up Alexa\\nConnect TV to Alexa')
})
```

Add a second assertion for pipe escaping:

```ts
expect(result).toContain('A\\|B')
```

- [ ] **Step 2: Run the failing parser tests**

Run:

```bash
npm test -- src/lib/utils/__tests__/parse-document.test.ts
```

Expected: FAIL because multiline cells are currently emitted as real newlines and pipe characters are not escaped.

- [ ] **Step 3: Implement escaping in `parse-workbook.ts`**

Update `normalizeCellValue` or a new helper:

```ts
function serializeCellValue(value: unknown): string {
  return normalizeCellValue(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/\|/g, '\\|')
}
```

Use `serializeCellValue` when joining workbook cells.

- [ ] **Step 4: Run parser tests**

Run:

```bash
npm test -- src/lib/utils/__tests__/parse-document.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit parser row safety**

```bash
git add src/lib/utils/parse-workbook.ts src/lib/utils/__tests__/parse-document.test.ts
git commit -m "fix: preserve workbook row boundaries"
```

## Chunk 2: Add Column Classifier

### Task 2: Create spreadsheet header classification

**Files:**
- Create: `src/lib/knowledge/spreadsheet-column-classifier.ts`
- Test: `src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts`

- [ ] **Step 1: Write failing classifier tests**

Create tests for the target table:

```ts
import { classifySpreadsheetColumns } from '@/lib/knowledge/spreadsheet-column-classifier'

it('classifies scoped answer matrix columns', () => {
  const result = classifySpreadsheetColumns([
    'Question',
    'Alternative Saying',
    'defalut',
    '65M550KU',
    '32V35KU',
  ])

  expect(result.questionIndex).toBe(0)
  expect(result.aliasIndexes).toEqual([1])
  expect(result.defaultAnswerIndex).toBe(2)
  expect(result.answerVariants).toEqual([
    expect.objectContaining({
      index: 3,
      label: '65M550KU',
      scope: { productModel: ['65M550KU'] },
      scopeSignature: 'productModel=65M550KU',
    }),
    expect.objectContaining({
      index: 4,
      label: '32V35KU',
      scope: { productModel: ['32V35KU'] },
      scopeSignature: 'productModel=32V35KU',
    }),
  ])
})
```

Add tests for platform columns:

```ts
expect(classifySpreadsheetColumns(['Question', 'Roku', 'Google']).answerVariants.map((item) => item.scope)).toEqual([
  { platform: ['Roku TV'] },
  { platform: ['Google TV'] },
])
```

- [ ] **Step 2: Run classifier tests to verify failure**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts
```

Expected: FAIL because the file does not exist.

- [ ] **Step 3: Implement classifier**

Create a focused classifier with exported types:

```ts
export type SpreadsheetColumnRole = 'question' | 'alias' | 'default_answer' | 'scope' | 'answer_variant' | 'ignored'

export interface SpreadsheetAnswerVariantColumn {
  index: number
  label: string
  scope: Record<string, string[]>
  scopeSignature: string
  scopeSource: Array<{ key: string; value: string; source: string }>
}

export interface SpreadsheetColumnClassification {
  questionIndex: number
  aliasIndexes: number[]
  defaultAnswerIndex: number | null
  explicitScopeIndexes: Array<{ index: number; key: string }>
  answerVariants: SpreadsheetAnswerVariantColumn[]
  unsupportedReasons: string[]
}
```

Detection rules:

- `Question`, `Q`, `MQ`, `Main Question`, `问题`, `主问题` -> question.
- `Alternative Saying`, `Alternative Sayings`, `Alias`, `Aliases`, `同义问`, `相似问法` -> alias.
- `default`, `defalut`, `fallback`, `默认答案`, `通用答案` -> default answer.
- `model`, `productModel`, `platform`, `region`, `channel`, `productCategory`, `deviceCategory`, `appVersion` -> explicit scope.
- Known platform labels -> `platform`.
- Model-like labels or unknown non-reserved answer variant labels -> default to `productModel` for now, but include `scopeSource` with `source: 'columnHeader'`.

- [ ] **Step 4: Run classifier tests**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit classifier**

```bash
git add src/lib/knowledge/spreadsheet-column-classifier.ts src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts
git commit -m "feat: classify scoped matrix columns"
```

## Chunk 3: Extract Scoped Answer Matrix Records

### Task 3: Add failing builder tests for scoped answer matrix

**Files:**
- Test: `src/lib/knowledge/__tests__/builder.test.ts`

- [ ] **Step 1: Add scoped answer matrix builder test**

Add a test:

```ts
it('extracts scoped answer matrix rows with aliases and default inheritance', () => {
  const artifacts = buildKnowledgeArtifacts({
    projectName: 'Toshiba',
    profileKey: 'generic_customer_service',
    sourceDocuments: [
      {
        id: 'doc-scoped-matrix-1',
        name: 'Toshiba FAQ.xlsx',
        type: 'xlsx',
        content: [
          'Sheet: FAQ',
          'Question | Alternative Saying | defalut | 65M550KU | 32V35KU',
          'Does it support Dolby Vision? | Can it play Dolby Vision?\\nIs Dolby Vision available? | Check product specs. | The 65M550KU supports Dolby Vision. |',
        ].join('\n'),
      },
    ],
  })

  expect(artifacts.parents).toHaveLength(2)

  const modelParent = artifacts.parents.find((parent) => parent.metadata.scopeSignature === 'productModel=65M550KU')
  expect(modelParent).toEqual(
    expect.objectContaining({
      question_clean: 'Does it support Dolby Vision?',
      question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
      answer: 'The 65M550KU supports Dolby Vision.',
      metadata: expect.objectContaining({
        sheetLayout: 'scoped_answer_matrix',
        answerSource: 'scope_column',
        variantLabel: '65M550KU',
        scope: { productModel: ['65M550KU'] },
      }),
    }),
  )

  const inheritedParent = artifacts.parents.find((parent) => parent.metadata.scopeSignature === 'productModel=32V35KU')
  expect(inheritedParent).toEqual(
    expect.objectContaining({
      answer: 'Check product specs.',
      question_aliases: ['Can it play Dolby Vision?', 'Is Dolby Vision available?'],
      metadata: expect.objectContaining({
        answerSource: 'default_inherited',
        inheritedForColumn: '32V35KU',
      }),
    }),
  )
})
```

- [ ] **Step 2: Add conflict behavior tests**

Add tests:

```ts
it('does not conflict when the same question has different scoped answers', () => {
  const artifacts = buildKnowledgeArtifacts({
    projectName: 'Toshiba',
    profileKey: 'generic_customer_service',
    sourceDocuments: [
      {
        id: 'doc-scoped-matrix-2',
        name: 'Toshiba FAQ.xlsx',
        type: 'xlsx',
        content: [
          'Sheet: FAQ',
          'Question | default | 65M550KU | 32V35KU',
          'How many HDMI ports? | Check specs. | The 65M550KU has 4 HDMI ports. | The 32V35KU has 2 HDMI ports.',
        ].join('\n'),
      },
    ],
  })

  expect(artifacts.stageSummary.conflictCount).toBe(0)
  expect(artifacts.parents).toHaveLength(2)
})
```

And duplicate same scope conflict:

```ts
it('blocks conflicting scoped records for the same question and scope', () => {
  const artifacts = buildKnowledgeArtifacts({
    projectName: 'Toshiba',
    profileKey: 'generic_customer_service',
    sourceDocuments: [
      {
        id: 'doc-scoped-matrix-3',
        name: 'Toshiba FAQ.xlsx',
        type: 'xlsx',
        content: [
          'Sheet: FAQ',
          'Question | default | 65M550KU',
          'How many HDMI ports? | Check specs. | It has 4 HDMI ports.',
          'How many HDMI ports? | Check specs. | It has 3 HDMI ports.',
        ].join('\n'),
      },
    ],
  })

  expect(artifacts.stageSummary.conflictCount).toBe(1)
})
```

- [ ] **Step 3: Run builder tests to verify failure**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/builder.test.ts
```

Expected: FAIL because aliases remain empty and scoped matrix extraction does not exist.

### Task 4: Implement scoped answer matrix in builder

**Files:**
- Modify: `src/lib/knowledge/builder.ts`
- Modify: `src/lib/knowledge/__tests__/builder.test.ts`

- [ ] **Step 1: Add stage record alias field**

Update `StageRecord`:

```ts
interface StageRecord {
  // existing fields...
  questionAliases?: string[]
}
```

Update `buildParentsAndChunks`:

```ts
const questionAliases = [...new Set(record.questionAliases ?? [])]
const questionAliasSignatures = questionAliases.map(normalizeQuestionKey).filter(Boolean)
```

Use these values in parent:

```ts
question_aliases: questionAliases,
metadata: {
  ...record.metadata,
  questionAliasSignatures,
  sourceParentQuestions: [record.canonicalQuestion || record.question, ...questionAliases].filter(Boolean),
}
```

And in chunk embedding:

```ts
const aliasLine = parent.question_aliases.length > 0
  ? `相似问法：${parent.question_aliases.join('；')}\n`
  : ''
embedding_text: `主问题：${parent.question_clean}\n${aliasLine}${scopeLine}...`
```

- [ ] **Step 2: Add escaped pipe cell splitting**

Replace `splitCells(row)` with escape-aware parsing:

```ts
function splitCells(row: string): string[] {
  const cells: string[] = []
  let current = ''
  let escaping = false
  for (const char of row) {
    if (escaping) {
      current += char === 'n' ? '\n' : char
      escaping = false
      continue
    }
    if (char === '\\') {
      escaping = true
      continue
    }
    if (char === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  cells.push(current.trim())
  return cells
}
```

- [ ] **Step 3: Add `scoped_answer_matrix` layout detection**

Use `classifySpreadsheetColumns(header)` in `detectSheetLayout`.

Rules:

- Return `scoped_answer_matrix` when `questionIndex >= 0`, `answerVariants.length > 0`, and either `aliasIndexes.length > 0` or `defaultAnswerIndex !== null`.
- Keep existing simple `faq_matrix` behavior for `Question | Roku | Google` if you want to minimize display changes, but route both layouts through the same extraction helper.

- [ ] **Step 4: Implement extraction helper**

Add:

```ts
function splitAliasCell(value: string): string[] {
  return normalizeWhitespace(value)
    .split('\n')
    .map((item) => normalizeWhitespace(item))
    .filter(Boolean)
}
```

Add extraction branch before `faq_table`:

```ts
if (layout === 'scoped_answer_matrix') {
  const classification = classifySpreadsheetColumns(header)
  const sheetScope = inferScopeFromSheetName(section.sheetName)
  for (const [offset, row] of section.rows.slice(1).entries()) {
    const cells = splitCells(row)
    const question = normalizeWhitespace(cells[classification.questionIndex] ?? '')
    if (!question) continue

    const aliases = classification.aliasIndexes.flatMap((index) => splitAliasCell(cells[index] ?? ''))
    const defaultAnswer = classification.defaultAnswerIndex === null
      ? ''
      : normalizeWhitespace(cells[classification.defaultAnswerIndex] ?? '')
    const rowScope = extractRowScope(header, cells)

    for (const variant of classification.answerVariants) {
      const scopedAnswer = normalizeWhitespace(cells[variant.index] ?? '')
      const answer = scopedAnswer || defaultAnswer
      if (!answer) {
        // add warning diagnostic and continue
        continue
      }

      const answerSource = scopedAnswer ? 'scope_column' : 'default_inherited'
      const scope = mergeScopes(sheetScope.scope, rowScope.scope, variant.scope)
      const directScope = [...sheetScope.direct, ...rowScope.direct, ...variant.scopeSource]

      const built = buildSpreadsheetRecord({
        document,
        section,
        rowOffset: offset + 2,
        answerIndex: variant.index,
        extractionKind: 'platform_variant',
        question,
        questionAliases: aliases,
        answer,
        suffixes,
        recordKind: 'explicit_spreadsheet_faq',
        sheetLayout: layout,
        metadata: {
          variantLabel: variant.label,
          answerSource,
          answerColumn: scopedAnswer ? variant.label : 'default',
          inheritedForColumn: scopedAnswer ? undefined : variant.label,
          defaultAnswerPreview: scopedAnswer && defaultAnswer ? defaultAnswer.slice(0, 240) : undefined,
        },
        scope,
        directScope,
        scopeRaw: {
          ...sheetScope.raw,
          rowScope: rowScope.raw,
          variantLabel: variant.label,
        },
        mappingLookup,
        mappingVersionId,
      })
      records.push(built.record)
      scopeDiagnostics.push(...built.scopeDiagnostics)
    }
  }
  continue
}
```

Adjust exact names to match the classifier exports.

- [ ] **Step 5: Preserve existing metadata**

Ensure `buildSpreadsheetRecord` still spreads `params.metadata` after base metadata:

```ts
metadata: {
  sourceType: 'document',
  documentId: params.document.id,
  documentType: params.document.type,
  sheetName: params.section.sheetName,
  sheetLayout: params.sheetLayout,
  rowIndex: params.rowOffset,
  ...params.metadata,
}
```

Do not overwrite existing `tags`, `scope_terms`, `labels`, or custom metadata from upstream stages.

- [ ] **Step 6: Run builder tests**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/builder.test.ts src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts
```

Expected: PASS.

- [ ] **Step 7: Commit scoped matrix extraction**

```bash
git add src/lib/knowledge/builder.ts src/lib/knowledge/__tests__/builder.test.ts
git commit -m "feat: clean scoped answer matrix faq"
```

## Chunk 4: Verify Index and Retrieval Compatibility

### Task 5: Add alias and scope regression for index ingest or retriever

**Files:**
- Modify: `src/lib/ai/rag/__tests__/retriever.test.ts` or `src/lib/knowledge/__tests__/index-ingest.test.ts`

- [ ] **Step 1: Find the smallest existing retriever alias test**

Search:

```bash
rg -n "alias|questionAliases|exact_alias|scope" src/lib/ai/rag/__tests__ src/lib/knowledge/__tests__
```

- [ ] **Step 2: Add a regression test**

Add a test that builds an ingest record with:

```ts
question_aliases: ['Can it play Dolby Vision?']
metadata: { scope: { productModel: ['65M550KU'] }, scopeSignature: 'productModel=65M550KU' }
```

Assert that querying the alias can retrieve the scoped parent/chunk and that result metadata still includes `scope`.

- [ ] **Step 3: Run retriever/index tests**

Run:

```bash
npm test -- src/lib/ai/rag/__tests__/retriever.test.ts src/lib/knowledge/__tests__/index-ingest.test.ts
```

Expected: PASS, or FAIL only where alias metadata is not propagated.

- [ ] **Step 4: Fix metadata propagation if needed**

If failing, update only the narrow propagation point:

- `src/lib/knowledge/index-ingest.ts` if aliases/scope are dropped while writing ingest.
- `src/lib/ai/rag/retriever.ts` if aliases/scope are not read from parent/chunk metadata.

- [ ] **Step 5: Commit compatibility coverage**

```bash
git add src/lib/ai/rag/__tests__/retriever.test.ts src/lib/knowledge/__tests__/index-ingest.test.ts src/lib/knowledge/index-ingest.ts src/lib/ai/rag/retriever.ts
git commit -m "test: cover scoped matrix retrieval metadata"
```

Only add files that actually changed.

## Chunk 5: Fix First-Version Conflict Review UI

### Task 6: Add first-version conflict UI regression

**Files:**
- Modify: `src/components/knowledge-automation/__tests__/detail-view.test.tsx`

- [ ] **Step 1: Write failing first-version conflict test**

Add a test where `task.baseVersionId` is `null`, `versions` only contains the current generated version, and the manifest has two conflicting records from the same build:

```tsx
it('labels first-version conflicts as current document content on both sides', () => {
  const task = {
    ...buildTask(),
    taskType: 'full' as const,
    baseVersionId: null,
  }
  const version = buildVersion()
  version.manifest.blockedRecords = [
    {
      id: 'blocked-1',
      question: 'What is HDMI 1.4?',
      reason: 'Conflicting answers were detected for the same normalized question',
      sourceFiles: ['CdmtoshibaQnADataset_4 27.xlsx'],
    },
  ]
  version.manifest.stageArtifacts.conflictRecords = [
    {
      id: 'winner-1',
      question: 'What is HDMI 1.4?',
      answerPreview: 'Answer from row 100.',
      sourceDocumentName: 'CdmtoshibaQnADataset_4 27.xlsx',
      sourceFiles: ['CdmtoshibaQnADataset_4 27.xlsx'],
      metadata: { sheetName: 'Generic', rowIndex: 100 },
    },
    {
      id: 'blocked-1',
      question: 'What is HDMI 1.4?',
      answerPreview: 'Answer from row 200.',
      sourceDocumentName: 'CdmtoshibaQnADataset_4 27.xlsx',
      sourceFiles: ['CdmtoshibaQnADataset_4 27.xlsx'],
      metadata: { sheetName: 'Generic', rowIndex: 200 },
      blockedReason: 'Conflicting answers were detected for the same normalized question',
    },
  ]

  const html = renderToStaticMarkup(
    <DetailView
      customer={{ ...customer, currentVersion: version.id }}
      detailState="risk"
      detailMode="candidate"
      activeTab="risk"
      task={task}
      version={version}
      versions={[version]}
      indexVersions={[buildIndexVersion()]}
      versionDetails={{ [version.id]: version }}
      onTabChange={() => undefined}
      onBack={() => undefined}
      onSetState={() => undefined}
      onLoadVersionDetail={() => Promise.resolve()}
    />,
  )

  expect(html).not.toContain('当前知识版本内容')
  expect(html).not.toContain('当前没有可直接对比的已发布知识版本内容')
  expect(html).toContain('本次文档库内容')
  expect(html).toContain('Answer from row 100.')
  expect(html).toContain('Answer from row 200.')
})
```

- [ ] **Step 2: Run the failing UI test**

Run:

```bash
npm test -- src/components/knowledge-automation/__tests__/detail-view.test.tsx
```

Expected: FAIL because `RiskConflictCard` hardcodes “当前知识版本内容” and `buildRuntimeConflictItems` falls back to the current candidate version.

### Task 7: Fix conflict item model and card labels

**Files:**
- Modify: `src/components/knowledge-automation/detail-view.tsx`

- [ ] **Step 1: Extend conflict item shape**

Add optional labels:

```ts
interface ConflictRiskItem {
  // existing fields...
  currentTitle?: string
  incomingTitle?: string
}
```

- [ ] **Step 2: Stop using current version as historical fallback**

Change:

```ts
const comparisonVersion = referenceVersion ?? version
```

to:

```ts
const comparisonVersion = referenceVersion ?? null
const hasReferenceVersion = Boolean(referenceVersion)
```

- [ ] **Step 3: Build same-run conflict comparison from conflict artifacts**

When no `referenceVersion`, pair the blocked record with a sibling conflict artifact from the same `version.manifest.stageArtifacts.conflictRecords`.

Set:

```ts
currentTitle: hasReferenceVersion ? '当前知识版本内容' : '本次文档库内容',
incomingTitle: '本次文档库内容',
currentSource: sibling source label,
currentText: sibling answerPreview,
incomingSource: blocked artifact source label,
incomingText: blocked artifact answerPreview,
```

If no sibling exists:

```ts
currentText = '本次文档库中没有可直接对比的另一条冲突内容。'
currentSource = '本次文档库'
```

- [ ] **Step 4: Use dynamic titles in card**

Replace hardcoded card titles:

```tsx
<RiskTextBox title={item.currentTitle ?? "当前知识版本内容"} ... />
<RiskTextBox title={item.incomingTitle ?? "本次文档库内容"} ... />
```

Update button copy only if necessary. If no reference version, “保留当前知识版本内容” should not appear; use “保留左侧内容”.

- [ ] **Step 5: Run UI tests**

Run:

```bash
npm test -- src/components/knowledge-automation/__tests__/detail-view.test.tsx
```

Expected: PASS.

- [ ] **Step 6: Commit UI fix**

```bash
git add src/components/knowledge-automation/detail-view.tsx src/components/knowledge-automation/__tests__/detail-view.test.tsx
git commit -m "fix: label first-build conflicts as current documents"
```

## Chunk 6: End-to-End Verification

### Task 8: Run focused test suite

**Files:**
- No source changes expected.

- [ ] **Step 1: Run all affected tests**

Run:

```bash
npm test -- \
  src/lib/utils/__tests__/parse-document.test.ts \
  src/lib/knowledge/__tests__/spreadsheet-column-classifier.test.ts \
  src/lib/knowledge/__tests__/builder.test.ts \
  src/lib/knowledge/__tests__/index-ingest.test.ts \
  src/lib/ai/rag/__tests__/retriever.test.ts \
  src/components/knowledge-automation/__tests__/detail-view.test.tsx
```

Expected: PASS.

- [ ] **Step 2: Run a local Toshiba fixture probe**

Use a one-off Node/Jiti command against a small fixture or existing uploaded file after re-uploading with the new parser. Expected checks:

- `question_aliases` is non-empty when `Alternative Saying` has values.
- `scope.productModel` is present for model columns.
- `answerSource` has `scope_column` and `default_inherited` counts.
- No no-scope default parent is generated.

Do not use the old uploaded `CdmtoshibaQnADataset_4 27.xlsx` document content as proof for multiline aliases; it was parsed with the old row-breaking format. Re-upload the file or use a new fixture.

- [ ] **Step 3: Run lint if available**

Run:

```bash
npm run lint
```

Expected: PASS or only pre-existing unrelated warnings. Record any unrelated failure in the final handoff.

- [ ] **Step 4: Commit verification-only docs if needed**

If any test fixture or docs were added during verification:

```bash
git add <changed-files>
git commit -m "test: verify scoped answer matrix cleaning"
```

Only commit if files changed.

## Rollout Notes

- Existing uploaded Excel documents that were parsed before the workbook row-safety fix may still have broken multiline cells in `documents.content`. They need to be re-uploaded before aliases can be recovered.
- Existing knowledge versions are immutable artifacts. Re-run cleaning to generate new scoped matrix parents/chunks.
- The new default inheritance policy intentionally does not generate no-scope default parents.
- Scope remains meaningful even for inherited answers because it expresses applicability, not answer uniqueness.
