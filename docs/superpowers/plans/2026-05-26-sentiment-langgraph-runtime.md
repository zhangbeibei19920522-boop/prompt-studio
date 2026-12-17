# Sentiment LangGraph Runtime Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Build the first standalone `LangGraph Runtime` module for the Sentiment Analysis Agent.

**Architecture:** Add an isolated `src/lib/sentiment-agent/runtime` package that owns runtime state, prompt assembly, model action parsing, tool execution, runtime events, and `AnswerContext` assembly. The first slice uses pluggable tool and model interfaces so 02-06 can be connected later without coupling this module to existing Prompt Agent code.

**Tech Stack:** TypeScript, Vitest, existing `AiProvider`, `@langchain/langgraph` for graph orchestration.

---

## Chunk 1: Runtime Core

### Task 1: Runtime Types and Prompt Contract

**Files:**
- Create: `src/lib/sentiment-agent/runtime/types.ts`
- Create: `src/lib/sentiment-agent/runtime/prompt.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/prompt.test.ts`

- [x] **Step 1: Write failing tests**
  - Verify the system prompt contains supervisor goal, mandatory grounding rules, available tool names, and JSON action protocol.

- [x] **Step 2: Run the prompt test and confirm RED**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/prompt.test.ts`
  - Expected: fail because files do not exist.

- [x] **Step 3: Implement runtime types and prompt builder**
  - Define `SentimentRuntimeState`, `RuntimeEvent`, `RuntimeTool`, `RuntimeToolResult`, `AnswerContext`, `ModelAction`.
  - Implement `buildSentimentSystemPrompt()`.

- [x] **Step 4: Run prompt test and confirm GREEN**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/prompt.test.ts`

### Task 2: Model Action Parser

**Files:**
- Create: `src/lib/sentiment-agent/runtime/model-action.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/model-action.test.ts`

- [x] **Step 1: Write failing tests**
  - Parse `tool_call` JSON from fenced and plain model output.
  - Parse `final_answer` JSON.
  - Fall back to `final_answer` when model returns plain text.
  - Return `error` for malformed action JSON.

- [x] **Step 2: Run parser tests and confirm RED**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/model-action.test.ts`

- [x] **Step 3: Implement parser**
  - Extract JSON blocks.
  - Validate action shape without introducing broad dependencies.

- [x] **Step 4: Run parser tests and confirm GREEN**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/model-action.test.ts`

### Task 3: Tool Execution and AnswerContext Assembly

**Files:**
- Create: `src/lib/sentiment-agent/runtime/tools.ts`
- Create: `src/lib/sentiment-agent/runtime/answer-context.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`

- [x] **Step 1: Write failing tests**
  - Unknown tool returns structured `unavailable` result.
  - Tool exception becomes structured tool result and runtime event.
  - Metrics, conversation, knowledge, match, and guidance tool results map into `AnswerContext`.

- [x] **Step 2: Run tests and confirm RED**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`

- [x] **Step 3: Implement execution helpers**
  - Implement `executeRuntimeToolCalls()`.
  - Implement `assembleAnswerContext()`.

- [x] **Step 4: Run tests and confirm GREEN**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/tools-and-context.test.ts`

### Task 4: LangGraph Runtime Loop

**Files:**
- Create: `src/lib/sentiment-agent/runtime/graph.ts`
- Create: `src/lib/sentiment-agent/runtime/index.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/graph.test.ts`

- [x] **Step 1: Write failing tests**
  - Runtime executes model-selected tool calls, appends tool results, then composes final answer.
  - Runtime stops with partial fallback when max iterations is reached.
  - Runtime emits productized events, not hidden reasoning.

- [x] **Step 2: Run graph tests and confirm RED**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/graph.test.ts`

- [x] **Step 3: Implement graph**
  - Use `StateGraph` if dependency is available.
  - Keep `runSentimentRuntime()` as the public entry point.
  - Keep existing Prompt Agent route untouched.

- [x] **Step 4: Run graph tests and confirm GREEN**
  - Run: `npm test -- src/lib/sentiment-agent/runtime/__tests__/graph.test.ts`

## Chunk 2: Verification

- [x] Run targeted runtime tests:
  - `npm test -- src/lib/sentiment-agent/runtime/__tests__`
- [ ] Run full TypeScript check:
  - `npx tsc --noEmit`
- [x] Run targeted runtime TypeScript check:
  - `npx tsc --noEmit --project tmp/sentiment-runtime-tsconfig.json`
  - Note: temporary config was removed after verification.
- [x] Full TypeScript check status:
  - Full `npx tsc --noEmit` currently fails on existing repository-wide test typing issues such as missing Vitest globals and unrelated pre-existing type mismatches.
- [x] Confirm no credentials were added to docs or source.
