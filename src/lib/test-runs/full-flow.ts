import { NextResponse } from 'next/server'
import { createAiProvider } from '@/lib/ai/provider'
import { evaluateTestCase } from '@/lib/ai/test-evaluator'
import { executeConfiguredOnlineBotCase } from './online-bot-runtime-executor'
import { getDb } from '@/lib/db'
import { getSettings } from '@/lib/db/repositories/settings'
import { createTestRun, findLatestTestRun, updateTestRun } from '@/lib/db/repositories/test-runs'
import { findTestSuiteById, updateTestSuite } from '@/lib/db/repositories/test-suites'
import { resolveOnlineBotSuiteConfig, OnlineBotBindingError } from '@/lib/test-suite-generation/online-bot-binding'
import { throwIfAborted } from '@/lib/test-run-abort'
import type { TestCase, TestCaseResult, TestReport, TestSuite } from '@/types/database'
import type { TestRunEvent } from '@/types/ai'

// Next bundles the start and stop routes separately. Keep ownership per run in this process.
const shared = globalThis as typeof globalThis & { fullFlowRuns?: Map<string, AbortController> }
const controllers = shared.fullFlowRuns ??= new Map<string, AbortController>()

export function summarizeResults(results: TestCaseResult[]): TestReport {
  const pending = results.filter(item => item.reviewStatus === 'pending').length
  const reviewed = results.length - pending
  const passedCases = results.filter(item => item.passed).length
  const score = reviewed ? Math.round(results.reduce((sum, item) => sum + item.score, 0) / reviewed) : 0
  return {
    summary: passedCases + ' passed, ' + (reviewed - passedCases) + ' failed, ' + pending + ' pending review',
    totalCases: results.length, passedCases, score, improvements: [],
    details: results.map(item => item.reason).join('\n'),
  }
}

export function stopFullFlow(suiteId: string) {
  const suite = findTestSuiteById(suiteId)
  if (suite?.config.targetType !== 'online-bot') return false
  const run = findLatestTestRun(suiteId)
  if (!run || run.status !== 'running') return false
  controllers.get(run.id)?.abort()
  getDb().transaction(() => {
    updateTestRun(run.id, { status: 'failed' })
    updateTestSuite(suiteId, { status: 'ready' })
  })()
  return true
}

export function startFullFlow(suite: TestSuite, cases: TestCase[], requestedCaseId?: string) {
  const fail = (error: string, status: number) => NextResponse.json({ success: false, data: null, error }, { status })
  if (suite.section !== 'full-flow') return fail('Invalid test suite', 400)
  if (suite.status === 'running') return fail('This suite is already running', 409)
  const selected = requestedCaseId ? cases.filter(item => item.id === requestedCaseId) : cases
  if (!selected.length) return fail('Test case not found', 404)
  let config: TestSuite['config']
  try {
    config = resolveOnlineBotSuiteConfig(suite.projectId, suite.config.onlineBotAgentId)
  } catch (error) {
    if (error instanceof OnlineBotBindingError) return fail(error.message, 400)
    throw error
  }
  if (suite.config.onlineBotRuntime !== config.onlineBotRuntime
      || suite.config.onlineBotCustomerClient !== config.onlineBotCustomerClient) {
    return fail('项目绑定的客户已变更，请重新创建测试集以免发到其他客户。', 409)
  }
  const run = getDb().transaction(() => {
    updateTestSuite(suite.id, { status: 'running' })
    return createTestRun(suite.id)
  })()
  const control = new AbortController()
  const signal = control.signal
  controllers.set(run.id, control)
  const encoder = new TextEncoder()
  let connected = true
  const stream = new ReadableStream({
    async start(controller) {
      function send(event: TestRunEvent) {
        if (!connected) return
        try {
          controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
        } catch {
          connected = false
        }
      }
      const results: TestCaseResult[] = []
      try {
        send({ type: 'test-start', data: { totalCases: selected.length } })
        for (const [index, item] of selected.entries()) {
          throwIfAborted(signal)
          send({ type: 'test-case-start', data: { caseId: item.id, index, title: item.title } })
          const response = await executeConfiguredOnlineBotCase({
            testCase: item, suite: { ...suite, config }, runId: run.id,
            signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
          })
          throwIfAborted(signal)
          results.push({
            testCaseId: item.id, testCaseSnapshot: item, actualOutput: response.actualOutput, cid: response.cid,
            onlineBotTurns: response.turns, reviewStatus: 'pending',
            passed: false, score: 0, reason: 'Pending manual review',
          })
          updateTestRun(run.id, { results })
          send({ type: 'test-case-done', data: { caseId: item.id, actualOutput: response.actualOutput } })
        }
        send({ type: 'eval-start' })
        const settings = getSettings()
        const judge = settings.apiKey && settings.model && selected.some(item => item.expectedOutput.trim())
          ? createAiProvider(settings) : null
        for (const [index, item] of selected.entries()) {
          throwIfAborted(signal)
          const result = results[index]
          if (judge && item.expectedOutput.trim()) {
            const evaluation = await evaluateTestCase(judge, {
              ...item, actualOutput: result.actualOutput,
            }, { signal })
            throwIfAborted(signal)
            Object.assign(result, evaluation, { reviewStatus: 'evaluated' })
            updateTestRun(run.id, { results })
          }
          send({ type: 'eval-case-done', data: { caseId: item.id, passed: result.passed, score: result.score, reason: result.reason } })
        }
        const report = summarizeResults(results)
        getDb().transaction(() => {
          updateTestRun(run.id, { status: 'completed', results, score: report.score, report })
          updateTestSuite(suite.id, { status: 'completed' })
        })()
        send({ type: 'eval-report', data: report })
        send({ type: 'test-complete', data: { runId: run.id, score: report.score } })
      } catch (error) {
        if (!signal.aborted) {
          updateTestRun(run.id, { status: 'failed', results })
          updateTestSuite(suite.id, { status: 'ready' })
        }
        const message = signal.aborted ? 'Test stopped' : error instanceof Error ? error.message : 'Test failed'
        send({ type: 'test-error', data: { error: message } })
      } finally {
        controllers.delete(run.id)
        if (connected) controller.close()
      }
    },
    // Switching views must not interrupt a test. Only the explicit stop endpoint cancels it.
    cancel() { connected = false },
  })
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } })
}
