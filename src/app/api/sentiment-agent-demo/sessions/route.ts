import { NextResponse } from "next/server"

import { GET as sentimentAgentSessionsGet } from "@/app/api/sentiment-agent/sessions/route"
import { authorizeSentimentDemoRequest } from "@/lib/sentiment-agent/demo-auth"

export const runtime = "nodejs"

function unauthorizedResponse(auth: Exclude<ReturnType<typeof authorizeSentimentDemoRequest>, { ok: true }>) {
  return NextResponse.json(
    { success: false, data: null, error: auth.error },
    { status: auth.status }
  )
}

export async function GET(request: Request) {
  const auth = authorizeSentimentDemoRequest(request)
  if (!auth.ok) return unauthorizedResponse(auth)
  return sentimentAgentSessionsGet(request)
}
