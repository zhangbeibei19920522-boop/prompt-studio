import { NextResponse } from "next/server"

import { GET as sentimentAgentMessagesGet } from "@/app/api/sentiment-agent/sessions/[id]/messages/route"
import { authorizeSentimentDemoRequest } from "@/lib/sentiment-agent/demo-auth"

export const runtime = "nodejs"

function unauthorizedResponse(auth: Exclude<ReturnType<typeof authorizeSentimentDemoRequest>, { ok: true }>) {
  return NextResponse.json(
    { success: false, data: null, error: auth.error },
    { status: auth.status }
  )
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authorizeSentimentDemoRequest(request)
  if (!auth.ok) return unauthorizedResponse(auth)
  return sentimentAgentMessagesGet(request, context)
}
