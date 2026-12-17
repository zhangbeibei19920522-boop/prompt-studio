import { NextResponse } from 'next/server'

import { completeKnowledgeRiskReview } from '@/lib/knowledge/service'
import type { CompleteKnowledgeRiskReviewRequest } from '@/types/api'

function mapRiskReviewErrorToStatus(error: unknown): number {
  if (!(error instanceof Error)) return 500
  if (error.message.includes('not found')) return 404
  return 500
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const body = (await request.json()) as CompleteKnowledgeRiskReviewRequest

    if (!Array.isArray(body.decisions)) {
      return NextResponse.json(
        { success: false, data: null, error: 'Field "decisions" is required' },
        { status: 400 }
      )
    }

    const data = completeKnowledgeRiskReview(id, body)
    return NextResponse.json({ success: true, data, error: null })
  } catch (error) {
    console.error('[POST /api/knowledge-build-tasks/[id]/risk-review]', error)
    return NextResponse.json(
      {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : 'Failed to persist risk review',
      },
      { status: mapRiskReviewErrorToStatus(error) }
    )
  }
}
