import { NextResponse } from 'next/server'
import { stopFullFlow } from '@/lib/test-runs/full-flow'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!stopFullFlow(id)) {
    return NextResponse.json({ success: false, data: null, error: 'No active test run' }, { status: 409 })
  }
  return NextResponse.json({ success: true, data: null, error: null })
}
