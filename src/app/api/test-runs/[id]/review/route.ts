import { NextResponse } from 'next/server'
import { findTestRunById, updateTestRun } from '@/lib/db/repositories/test-runs'
import { findTestSuiteById } from '@/lib/db/repositories/test-suites'
import { summarizeResults } from '@/lib/test-runs/full-flow'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await request.json().catch(() => null)
  const run = findTestRunById(id)
  if (!run || run.status !== 'completed' || findTestSuiteById(run.testSuiteId)?.config.targetType !== 'online-bot'
    || typeof body?.passed !== 'boolean' || !run.results.some(item => item.testCaseId === body.caseId)) {
    return NextResponse.json({ success: false, data: null, error: 'Invalid run or case' }, { status: 400 })
  }
  const results = run.results.map(item => item.testCaseId === body.caseId ? {
    ...item, passed: body.passed, score: body.passed ? 100 : 0, reviewStatus: 'manual' as const,
    reason: (body.passed ? 'Passed' : 'Failed') + ' · Manual review'
      + (typeof body.reason === 'string' && body.reason.trim() ? ' · ' + body.reason.trim() : ''),
  } : item)
  const report = summarizeResults(results)
  const data = updateTestRun(id, { results, report, score: report.score })
  return NextResponse.json({ success: true, data, error: null })
}
