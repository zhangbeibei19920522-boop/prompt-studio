# Sentiment Knowledge Evidence Engine Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build module 04, a Knowledge & Evidence Engine that powers the three knowledge tools through Markdown wiki search, knowledge/evidence matching, and supervisor guidance generation.

**Architecture:** Add `src/lib/sentiment-agent/knowledge-engine` as a focused server-side package. Keep wiki-grep as an internal provider, expose only a `KnowledgeEvidenceEngineProvider` compatible with the existing Tool Layer, and let Runtime/AnswerContext consume the same tool result shape as modules 01-05.

**Tech Stack:** TypeScript, Node `fs/promises`, Node `child_process.execFile`, Vitest.

---

## Chunk 1: Engine Core

### Task 1: Search And Parse Markdown Wiki

**Files:**
- Create: `src/lib/sentiment-agent/knowledge-engine/types.ts`
- Create: `src/lib/sentiment-agent/knowledge-engine/markdown.ts`
- Create: `src/lib/sentiment-agent/knowledge-engine/wiki-grep-provider.ts`
- Create: `src/lib/sentiment-agent/knowledge-engine/__tests__/knowledge-engine.test.ts`

- [ ] **Step 1: Write failing test**
  - Assert Markdown frontmatter is parsed into a knowledge asset.
  - Assert wiki search ranks a matching risk tag/title above a generic body hit.
  - Assert missing wiki directory returns a partial knowledge result with customer-facing data request metadata.

- [ ] **Step 2: Run targeted test and verify it fails**
  - Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent/knowledge-engine/__tests__/knowledge-engine.test.ts`
  - Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement minimal parser and wiki provider**
  - Parse simple YAML-like frontmatter without adding dependencies.
  - Search only Markdown files.
  - Use safe argv arrays for ripgrep and fall back to local file scanning if `rg` is unavailable.

- [ ] **Step 4: Run targeted test and verify it passes**

### Task 2: Match Knowledge To Evidence And Generate Guidance

**Files:**
- Create: `src/lib/sentiment-agent/knowledge-engine/engine.ts`
- Create: `src/lib/sentiment-agent/knowledge-engine/index.ts`
- Modify: `src/lib/sentiment-agent/tool-layer/demo-providers.ts`
- Modify: `src/lib/sentiment-agent/tool-layer/fallback.ts`

- [ ] **Step 1: Write failing test**
  - Assert `searchKnowledge` returns `knowledge_hits`.
  - Assert `analyzeKnowledgeMatch` creates `matches` and `links` from tag overlap.
  - Assert `generateSupervisorGuidance` emits coaching points, training topics, recommended actions, and refs.

- [ ] **Step 2: Run targeted test and verify it fails**

- [ ] **Step 3: Implement engine provider and wire demo provider to it**
  - Keep `search_knowledge`, `analyze_knowledge_match`, and `generate_supervisor_guidance` as Tool Layer methods.
  - Keep demo data store unchanged.
  - Use curated Markdown wiki path if available; otherwise return structured fallback.

- [ ] **Step 4: Run sentiment-agent tests**
  - Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent`

