import { NextResponse } from "next/server"

import { createAiProvider } from "@/lib/ai/provider"
import { getSettings } from "@/lib/db/repositories/settings"
import { createSqliteSentimentDataStore } from "@/lib/sentiment-agent/data-store"
import {
  appendCheckpoint,
  getWatch,
  type WatchPeriod,
} from "@/lib/sentiment-agent/data-store/watches-store"
import { reviewWatch } from "@/lib/sentiment-agent/monitoring/review"
import { composeReviewMessage } from "@/lib/sentiment-agent/monitoring/review-message"

export const runtime = "nodejs"

/** 复查后顺移下次复查时间：从现在起 + 周期跨度。 */
function nextCheckFrom(period: WatchPeriod, now: Date): string {
  const days = period === "daily" ? 1 : period === "biweekly" ? 14 : 7
  const next = new Date(now.getTime())
  next.setDate(next.getDate() + days)
  return next.toISOString()
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const watch = getWatch(id)
    if (!watch) {
      return NextResponse.json(
        { success: false, data: null, error: "watch not found" },
        { status: 404 }
      )
    }

    const now = new Date().toISOString()
    const dataStore = createSqliteSentimentDataStore()
    const review = await reviewWatch(watch, { provider: dataStore.createProvider(), now })

    // LLM provider 润色（失败/编造则模板兜底）；无 key 时 createAiProvider 行为由 settings 决定。
    let aiProvider
    try {
      aiProvider = createAiProvider(getSettings())
    } catch {
      aiProvider = undefined
    }
    const composed = await composeReviewMessage(watch, review, { provider: aiProvider })

    const checkpoint = {
      value: review.value,
      windowStart: review.windowStart,
      windowEnd: review.windowEnd,
      checkedAt: review.checkedAt,
      trend: review.trend,
      note: composed.message,
    }
    const nextCheckAt = nextCheckFrom(watch.period, new Date(now))
    const updated = appendCheckpoint(id, checkpoint, nextCheckAt)

    return NextResponse.json({
      success: true,
      data: {
        trend: review.trend,
        value: review.value,
        baselineValue: review.baselineValue,
        changePercent: review.changePercent,
        message: composed.message,
        messageSource: composed.source,
        checkpoint,
        watch: updated,
      },
      error: null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error"
    return NextResponse.json({ success: false, data: null, error: message }, { status: 500 })
  }
}
