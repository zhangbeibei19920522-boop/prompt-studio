import { NextResponse } from 'next/server'

import {
  findKnowledgeParentsPageByVersionId,
  findKnowledgeVersionSummaryById,
} from '@/lib/db/repositories/knowledge-versions'

function numberParam(value: string | null): number | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    const version = findKnowledgeVersionSummaryById(id)

    if (!version) {
      return NextResponse.json(
        { success: false, data: null, error: 'Knowledge version not found' },
        { status: 404 },
      )
    }

    const url = new URL(request.url)
    const data = findKnowledgeParentsPageByVersionId(id, {
      page: numberParam(url.searchParams.get('page')),
      pageSize: numberParam(url.searchParams.get('pageSize')),
      query: url.searchParams.get('q') ?? '',
    })

    return NextResponse.json({ success: true, data, error: null })
  } catch (error) {
    console.error('[GET /api/knowledge-versions/[id]/parents]', error)
    return NextResponse.json(
      { success: false, data: null, error: 'Failed to fetch knowledge version parents' },
      { status: 500 },
    )
  }
}
