# Scoped Answer Matrix Retrieval Contract Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make scoped answer matrix parent/chunk JSONL records match `docs/superpowers/specs/2026-05-11-scoped-answer-matrix-jsonl-retrieval-contract.md`.

**Architecture:** Keep scoped matrix extraction rules in `src/lib/knowledge/builder.ts`, but make the final parent/chunk projection expose retrieval-critical metadata at the top level. Mirror the same top-level contract in risk-review artifact recovery in `src/lib/knowledge/service.ts` so restored high-risk content does not regress. Tests live in the existing Vitest suites.

**Tech Stack:** TypeScript, Vitest, existing knowledge builder/service modules.

---

### Task 1: Lock the builder JSONL contract with failing tests

**Files:**
- Modify: `src/lib/knowledge/__tests__/builder.test.ts`

- [ ] **Step 1: Add scoped matrix top-level retrieval field assertions**

Extend the scoped answer matrix test to assert parent and chunk both include the same values as enriched metadata:

```ts
intent: parent.metadata.intent,
subject: parent.metadata.subject,
device: parent.metadata.device,
domain: parent.metadata.domain
```

Also assert `product_model` is not present at the parent/chunk top level.

- [ ] **Step 2: Add source metadata top-level sync assertions**

Extend the metadata-column scoped matrix test to assert parent and chunk both expose source/inferred fields at top level:

```ts
intent: 'definition',
subject: 'Source HDMI',
domain: 'connectivity',
device: 'tv'
```

And still do not expose top-level `product_model`.

- [ ] **Step 3: Add default-only contract assertions**

Extend the default-only scoped matrix test to assert parent/chunk have top-level retrieval fields, empty scope, no `Scope:` line in `embedding_text`, and no top-level `product_model`.

- [ ] **Step 4: Run the builder test and verify RED**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/builder.test.ts --run
```

Expected: FAIL because parent/chunk do not yet expose `intent`, `subject`, `device`, and `domain` at the top level.

### Task 2: Implement builder top-level retrieval fields

**Files:**
- Modify: `src/lib/knowledge/builder.ts`

- [ ] **Step 1: Extend artifact record types**

Add `intent`, `subject`, `device`, and `domain` string fields to both `KnowledgeArtifactParentRecord` and `KnowledgeArtifactChunkRecord`.

- [ ] **Step 2: Derive normalized top-level metadata values**

After `enrichKnowledgeMetadata`, read trimmed string values for `intent`, `subject`, `device`, and `domain`.

- [ ] **Step 3: Write values to parent and chunk top level**

Set the four fields on parent records and copy them to chunk records. Do not add top-level `product_model`.

- [ ] **Step 4: Align answer chunk metadata kind**

For generated answer chunks, keep `chunk_type: 'answer'` and set compatibility metadata fields such as `chunkKind` and `chunk_kind` to `'answer'`.

- [ ] **Step 5: Run the builder test and verify GREEN**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/builder.test.ts --run
```

Expected: PASS.

### Task 3: Preserve the contract in risk-review restored artifacts

**Files:**
- Modify: `src/lib/knowledge/service.ts`
- Modify: `src/app/api/__tests__/knowledge-routes.test.ts` if existing risk-review tests need contract assertions

- [ ] **Step 1: Add or extend a risk-review artifact test**

Assert restored approved parents/chunks include top-level `intent`, `subject`, `device`, `domain`, `scope_terms`, `scope_text`, aliases, exact FAQ flags, and `embedding_text` scope formatting.

- [ ] **Step 2: Run the risk-review test and verify RED**

Run the narrow relevant Vitest test file:

```bash
npm test -- src/app/api/__tests__/knowledge-routes.test.ts --run
```

Expected: FAIL if restored artifacts do not expose the new top-level fields.

- [ ] **Step 3: Copy retrieval fields from parent metadata into restored parent/chunk top level**

Update `createReviewedParent` and `buildReviewedChunksForParent` to populate the same top-level fields, with metadata remaining as trace/debug data.

- [ ] **Step 4: Run the risk-review test and verify GREEN**

Run:

```bash
npm test -- src/app/api/__tests__/knowledge-routes.test.ts --run
```

Expected: PASS.

### Task 4: Final verification

**Files:**
- No new files expected beyond this plan and implementation files.

- [ ] **Step 1: Run focused knowledge tests**

Run:

```bash
npm test -- src/lib/knowledge/__tests__/builder.test.ts src/app/api/__tests__/knowledge-routes.test.ts --run
```

Expected: PASS.

- [ ] **Step 2: Inspect diff for contract drift**

Run:

```bash
git diff -- src/lib/knowledge/builder.ts src/lib/knowledge/service.ts src/lib/knowledge/__tests__/builder.test.ts src/app/api/__tests__/knowledge-routes.test.ts docs/superpowers/plans/2026-05-11-scoped-answer-matrix-retrieval-contract.md
```

Expected: only scoped answer matrix retrieval contract changes.
