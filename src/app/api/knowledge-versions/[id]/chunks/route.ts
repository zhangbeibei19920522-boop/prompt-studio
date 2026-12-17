import { NextResponse } from 'next/server'

import {
  findKnowledgeChunksByParentId,
  findKnowledgeVersionSummaryById,
} from '@/lib/db/repositories/knowledge-versions'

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
    const parentId = url.searchParams.get('parentId')?.trim()
    if (!parentId) {
      return NextResponse.json(
        { success: false, data: null, error: 'Query parameter "parentId" is required' },
        { status: 400 },
      )
    }

    const data = findKnowledgeChunksByParentId(id, parentId)
    return NextResponse.json({ success: true, data, error: null })
  } catch (error) {
    console.error('[GET /api/knowledge-versions/[id]/chunks]', error)
    return NextResponse.json(
      { success: false, data: null, error: 'Failed to fetch knowledge version chunks' },
      { status: 500 },
    )
  }
}
