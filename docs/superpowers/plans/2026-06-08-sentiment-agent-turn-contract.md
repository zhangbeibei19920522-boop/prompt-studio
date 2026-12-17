# Sentiment Agent Turn Contract Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix five recurring Sentiment Agent failures through a shared turn contract, not one-off prompt patches.

**Architecture:** Introduce a deterministic turn contract layer that classifies each user turn by intent, scope inheritance, demo time mode, and evidence requirement. Feed that contract into planner normalization, analysis planning, critic coverage, fallback composition, and public progress rendering.

**Tech Stack:** TypeScript, Vitest, React server rendering tests, LangGraph-style runtime tests.

---

## Chunk 1: Contract and Planner Normalization

### Task 1: Add Turn Contract

**Files:**
- Create: `src/lib/sentiment-agent/planner/turn-contract.ts`
- Modify: `src/lib/sentiment-agent/planner/schemas.ts`
- Modify: `src/lib/sentiment-agent/planner/normalize-tool-query-params.ts`
- Test: `src/lib/sentiment-agent/planner/__tests__/turn-contract.test.ts`
- Test: `src/lib/sentiment-agent/planner/__tests__/normalize-tool-query-params.test.ts`

- [ ] Write failing tests for scope policy:
  - pronoun follow-up inherits agent
  - global words like "哪些坐席", "今天有哪些", "接线量最多" clear previous agent
  - explicit agent keeps that agent
- [ ] Write failing tests for intent policy:
  - "为什么 Allen 的负面率比较高" is `cause_analysis`, not compliance
  - "哪些坐席有违规发言，都说了些什么" is `compliance_review`
  - "今天是哪天" is `date_context`
- [ ] Implement `classifyTurnContract(question, rawInput, context)` with deterministic heuristics.
- [ ] Apply `scopeMode` in `normalizeToolQueryParams` before `resolveScope`.
- [ ] Apply date context metadata without changing existing resolved window shape.
- [ ] Run planner tests.

## Chunk 2: Analysis Plan and Critic Policy

### Task 2: Make Required Tools Intent-Aware

**Files:**
- Modify: `src/lib/sentiment-agent/analysis-plan.ts`
- Modify: `src/lib/sentiment-agent/answer-critic.ts`
- Modify: `src/lib/sentiment-agent/runtime/graph.ts`
- Test: `src/lib/sentiment-agent/__tests__/analysis-plan.test.ts`
- Test: `src/lib/sentiment-agent/__tests__/answer-critic.test.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/graph.test.ts`

- [ ] Write failing tests showing cause analysis does not require `analyze_knowledge_match`.
- [ ] Write failing tests showing compliance review still requires semantic rule checks.
- [ ] Pass turn contract intent into plan/critic input.
- [ ] Update critic planned-tool coverage so `analyze_knowledge_match` is mandatory only for compliance/training/rule review.
- [ ] Ensure deep reasoning questions retain at least one final-answer opportunity after extra tools.
- [ ] Run analysis-plan, answer-critic, graph tests.

## Chunk 3: Answer Composition and Date Context

### Task 3: Productize Fallbacks and Demo Dates

**Files:**
- Modify: `src/lib/sentiment-agent/runtime/answer-composer.ts`
- Modify: `src/lib/sentiment-agent/runtime/prompt.ts`
- Modify: `src/lib/sentiment-agent/local-runtime.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/answer-composer.test.ts`
- Test: `src/lib/sentiment-agent/runtime/__tests__/prompt.test.ts`
- Test: `src/lib/sentiment-agent/__tests__/local-runtime.test.ts`

- [ ] Write failing tests for date-context answer: real today vs demo latest data day.
- [ ] Write failing tests for cause-analysis fallback using metric summaries plus evidence snippets.
- [ ] Write failing tests for compliance fallback showing agent, conversation, snippet, and "candidate review" wording.
- [ ] Add runtime time context to prompts and answer context.
- [ ] Replace customer-facing "max iterations reached" with a neutral partial-analysis note.
- [ ] Run runtime answer tests.

## Chunk 4: Public Progress Rendering

### Task 4: Hide Internal Retry Failures from Main Bubble

**Files:**
- Modify: `src/components/sentiment-agent/sentiment-agent-panel.tsx`
- Test: `src/components/sentiment-agent/__tests__/sentiment-agent-panel.test.tsx`

- [ ] Write failing test where a failed grounding event followed by a completed grounding event displays only completed in the main progress list.
- [ ] Write failing test where a final failed run still displays failed.
- [ ] Collapse progress by public stage, keeping the latest terminal status.
- [ ] Keep raw internal event labels visible only in Debug drawer.
- [ ] Run component tests.

## Chunk 5: End-to-End Regression Set

### Task 5: Verify the Five User-Observed Failures

**Files:**
- Test: `src/lib/sentiment-agent/runtime/__tests__/graph.test.ts`
- Test: `src/lib/sentiment-agent/planner/__tests__/normalize-tool-query-params.test.ts`
- Test: `src/components/sentiment-agent/__tests__/sentiment-agent-panel.test.tsx`

- [ ] Add regression coverage for:
  - "我们有几个坐席" -> global all-available count
  - "负面率最高的坐席是谁" -> Allen
  - "他属于哪个 team" -> inherits Allen
  - "今天有哪些坐席/今天有多少对话" -> clears Allen, uses demo latest date, explains date
  - "为什么 Allen 负面率高" -> cause answer, no RuleCard hard failure
  - internal grounding retry failure hidden from main progress after final success
- [ ] Run targeted test suite with single worker.
- [ ] Run eslint and `git diff --check`.
