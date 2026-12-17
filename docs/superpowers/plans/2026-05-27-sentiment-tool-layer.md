# Sentiment Tool Layer Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build module 05 as a standalone Tool Layer that exposes the five Sentiment Analysis Agent tools through stable `RuntimeTool` adapters.

**Architecture:** Add a `src/lib/sentiment-agent/tool-layer` package with provider ports for `Data & Metrics Store` and `Knowledge & Evidence Engine`. The package returns five runtime tools, normalizes tool results, and emits consistent customer-facing fallback metadata when data is missing. The current demo will consume this package instead of defining inline tools.

**Tech Stack:** TypeScript, Vitest, existing `RuntimeTool` / `AnswerContext` runtime contracts.

---

### Task 1: Tool Layer Contract

**Files:**
- Create: `src/lib/sentiment-agent/tool-layer/types.ts`
- Create: `src/lib/sentiment-agent/tool-layer/__tests__/tool-layer.test.ts`
- Modify: `src/lib/sentiment-agent/runtime/types.ts`
- Modify: `src/lib/sentiment-agent/runtime/tools.ts`

- [x] Write failing tests for the five exported tool names and provider dispatch.
- [x] Add `toolCall` to `RuntimeToolContext` so adapters can preserve the original call id.
- [x] Define provider ports and shared tool result metadata.
- [x] Run the Tool Layer tests and verify they pass.

### Task 2: Fallback and AnswerContext Metadata

**Files:**
- Create: `src/lib/sentiment-agent/tool-layer/fallback.ts`
- Modify: `src/lib/sentiment-agent/runtime/answer-context.ts`
- Modify: `src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`

- [x] Write failing tests for unavailable data requests flowing into `AnswerContext`.
- [x] Implement standardized missing-data fallback with `Albert@cicada-speech.com`.
- [x] Map tool-level `dataRequest`, `userMessage`, and limitations into `AnswerContext`.
- [x] Run runtime context tests and verify they pass.

### Task 3: Demo Provider Integration

**Files:**
- Create: `src/lib/sentiment-agent/tool-layer/demo-providers.ts`
- Create: `src/lib/sentiment-agent/tool-layer/index.ts`
- Modify: `src/lib/sentiment-agent/demo-runtime.ts`
- Modify: `src/app/api/__tests__/sentiment-agent-chat-route.test.ts`

- [x] Write or update tests that the demo API still returns metrics, evidence, knowledge, match, and guidance refs.
- [x] Move demo data into Tool Layer demo providers.
- [x] Replace inline runtime tools with `createSentimentToolLayer`.
- [x] Run the Sentiment Agent test slice.
