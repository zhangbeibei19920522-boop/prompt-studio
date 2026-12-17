# Sentiment Agent Local Runtime Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Switch the Sentiment Analysis Agent chat route from fixed demo data to the local SQLite Data & Metrics Store plus local Knowledge & Evidence Engine.

**Architecture:** The chat route will call a new local runtime entrypoint. That entrypoint wires prompt-studio's configured LLM provider, SQLite-backed sentiment data provider, wiki-grep knowledge provider, Tool Layer, and LangGraph Runtime. Runtime will enrich knowledge tool calls from previous tool results so the LLM does not need to pass full intermediate objects back manually.

**Tech Stack:** Next.js route handlers, TypeScript, Vitest, better-sqlite3, LangGraph Runtime, existing prompt-studio AI providers.

---

## Chunk 1: Local Chat Runtime

### Task 1: Route Uses Local Runtime

**Files:**
- Modify: `src/app/api/__tests__/sentiment-agent-chat-route.test.ts`
- Create: `src/lib/sentiment-agent/local-runtime.ts`
- Modify: `src/app/api/sentiment-agent/chat/route.ts`

- [ ] **Step 1: Write the failing test**

Assert that the chat route calls the local runtime entrypoint and does not return demo result refs.

- [ ] **Step 2: Run route test to verify it fails**

Run: `npx vitest run --exclude '.worktrees/**' src/app/api/__tests__/sentiment-agent-chat-route.test.ts`

- [ ] **Step 3: Implement local runtime entrypoint**

Create `runLocalSentimentAgent()` that:
- reads global model settings,
- creates the AI provider,
- creates `createSqliteSentimentDataStore().createProvider()`,
- creates `createKnowledgeEvidenceEngineProvider()`,
- creates the Tool Layer,
- calls `runSentimentRuntime()`.

- [ ] **Step 4: Switch route to local runtime**

Add `export const runtime = "nodejs"` and call `runLocalSentimentAgent()`.

- [ ] **Step 5: Run route test to verify it passes**

Run: `npx vitest run --exclude '.worktrees/**' src/app/api/__tests__/sentiment-agent-chat-route.test.ts`

## Chunk 2: Tool Dependency Enrichment

### Task 2: Runtime Enriches Knowledge Tool Inputs

**Files:**
- Modify: `src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`
- Modify: `src/lib/sentiment-agent/runtime/tools.ts`

- [ ] **Step 1: Write the failing tests**

Add tests for:
- `analyze_knowledge_match` receives latest `search_knowledge.data` and `query_conversations.evidence`.
- `generate_supervisor_guidance` receives latest `analyze_knowledge_match.data.matches`, `analyze_knowledge_match.data.links`, and evidence.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`

- [ ] **Step 3: Implement dependency enrichment**

Before executing a tool call, merge missing knowledge/evidence fields from `state.toolTrace`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`

## Chunk 3: Simple Quantity Answers

### Task 3: Answer Composer Handles Active Agent Count

**Files:**
- Modify: `src/lib/sentiment-agent/data-store/store.ts`
- Modify: `src/lib/sentiment-agent/runtime/__tests__/answer-composer.test.ts`
- Modify: `src/lib/sentiment-agent/runtime/answer-composer.ts`

- [ ] **Step 1: Write failing tests**

Add tests that:
- Data Store overview includes active agent count.
- Answer Composer answers "今天有几个坐席有对话？" as a direct quantity answer without forcing anomaly/cause/guidance structure.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent/data-store/__tests__/provider.test.ts src/lib/sentiment-agent/runtime/__tests__/answer-composer.test.ts`

- [ ] **Step 3: Implement active agent count**

Add `activeAgentCount` to overview metrics.

- [ ] **Step 4: Implement direct quantity answer**

Detect active-agent-count questions and render concise answer from `AnswerContext.metricResults`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent/data-store/__tests__/provider.test.ts src/lib/sentiment-agent/runtime/__tests__/answer-composer.test.ts`

## Chunk 4: Verification

### Task 4: End-to-End Local Verification

**Files:**
- No production files unless tests reveal a defect.

- [ ] **Step 1: Run sentiment-agent test suite**

Run: `npx vitest run --exclude '.worktrees/**' src/lib/sentiment-agent src/app/api/__tests__/sentiment-agent-chat-route.test.ts`

- [ ] **Step 2: Smoke test local API**

Run local API POST against `/api/sentiment-agent/chat` and verify:
- `runId` is not `sentiment-demo-*`,
- result refs are not demo refs,
- answer uses local data or proper local data-window fallback.
