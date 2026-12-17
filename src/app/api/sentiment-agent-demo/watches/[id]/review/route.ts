import { NextResponse } from "next/server"

import { POST as sentimentAgentWatchReviewPost } from "@/app/api/sentiment-agent/watches/[id]/review/route"
import { authorizeSentimentDemoRequest } from "@/lib/sentiment-agent/demo-auth"

export const runtime = "nodejs"

function unauthorizedResponse(auth: Exclude<ReturnType<typeof authorizeSentimentDemoRequest>, { ok: true }>) {
  return NextResponse.json(
    { success: false, data: null, error: auth.error },
    { status: auth.status }
  )
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = authorizeSentimentDemoRequest(request)
  if (!auth.ok) return unauthorizedResponse(auth)
  return sentimentAgentWatchReviewPost(request, context)
}
