import { NextResponse } from 'next/server'
import { findProjectById } from '@/lib/db/repositories/projects'
import { listEnabledLiveKitAgents } from '@/lib/livekit/agent-registry'

export async function GET(request: Request) {
  const projectId = new URL(request.url).searchParams.get('projectId')
  if (!projectId || !findProjectById(projectId)) {
    return NextResponse.json({ success: false, data: null, error: 'Project not found' }, { status: 404 })
  }
  try {
    const data = listEnabledLiveKitAgents()
    return NextResponse.json({ success: true, data, error: null })
  } catch {
    return NextResponse.json({ success: false, data: null, error: 'Check the LiveKit Agent registry' }, { status: 500 })
  }
}
