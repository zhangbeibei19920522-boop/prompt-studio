import { NextResponse } from 'next/server'

import { listProjectCustomerMappings } from '@/lib/knowledge/service'

function mapCustomerMappingErrorToStatus(error: unknown): number {
  if (!(error instanceof Error)) return 500
  if (error.message.includes('not found')) return 404
  return 500
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    const data = listProjectCustomerMappings(id)
    return NextResponse.json({ success: true, data, error: null })
  } catch (error) {
    console.error('[GET /api/projects/[id]/customer-mappings]', error)
    return NextResponse.json(
      {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : 'Failed to fetch customer mappings',
      },
      { status: mapCustomerMappingErrorToStatus(error) },
    )
  }
}
