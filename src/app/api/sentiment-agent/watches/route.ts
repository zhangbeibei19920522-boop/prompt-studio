import { NextResponse } from "next/server"

import {
  createWatch,
  listWatches,
  type WatchPeriod,
  type WatchStatus,
  type WatchTargetType,
} from "@/lib/sentiment-agent/data-store/watches-store"

export const runtime = "nodejs"

const DEFAULT_ACCOUNT = "hisensesentimentanalysis"
const VALID_PERIODS: WatchPeriod[] = ["daily", "weekly", "biweekly"]
const VALID_STATUSES: WatchStatus[] = ["active", "paused", "completed"]

interface CreateWatchRequestBody {
  account?: unknown
  targetType?: unknown
  targetName?: unknown
  metric?: unknown
  metricLabel?: unknown
  baselineValue?: unknown
  baselineWindowStart?: unknown
  baselineWindowEnd?: unknown
  period?: unknown
  reason?: unknown
  createdFromRunId?: unknown
  threadId?: unknown
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function periodFrom(value: unknown): WatchPeriod {
  return VALID_PERIODS.includes(value as WatchPeriod) ? (value as WatchPeriod) : "weekly"
}

/** 监控周期 → 下次复查时间。基线窗口末刻 + 周期跨度。 */
function nextCheckFrom(period: WatchPeriod, baselineWindowEnd: string): string {
  const base = baselineWindowEnd ? new Date(baselineWindowEnd) : new Date()
  if (Number.isNaN(base.getTime())) return ""
  const days = period === "daily" ? 1 : period === "biweekly" ? 14 : 7
  base.setDate(base.getDate() + days)
  return base.toISOString()
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const account = str(url.searchParams.get("account")) || DEFAULT_ACCOUNT
    const statusParam = url.searchParams.get("status")
    const status = VALID_STATUSES.includes(statusParam as WatchStatus)
      ? (statusParam as WatchStatus)
      : undefined
    const data = listWatches(account, status)
    return NextResponse.json({ success: true, data, error: null })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error"
    return NextResponse.json({ success: false, data: null, error: message }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CreateWatchRequestBody
    const targetName = str(body.targetName)
    const metric = str(body.metric)
    if (!targetName || !metric) {
      return NextResponse.json(
        { success: false, data: null, error: "targetName and metric are required" },
        { status: 400 }
      )
    }

    const account = str(body.account) || DEFAULT_ACCOUNT
    const targetType: WatchTargetType = body.targetType === "team" ? "team" : "agent"
    const period = periodFrom(body.period)
    const baselineValue =
      typeof body.baselineValue === "number" && Number.isFinite(body.baselineValue)
        ? body.baselineValue
        : null
    const baselineWindowEnd = str(body.baselineWindowEnd)

    const watch = createWatch({
      account,
      targetType,
      targetName,
      metric,
      metricLabel: str(body.metricLabel),
      baselineValue,
      baselineWindowStart: str(body.baselineWindowStart),
      baselineWindowEnd,
      period,
      nextCheckAt: nextCheckFrom(period, baselineWindowEnd),
      reason: str(body.reason),
      createdFromRunId: str(body.createdFromRunId),
      threadId: str(body.threadId),
    })

    return NextResponse.json({ success: true, data: watch, error: null }, { status: 201 })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error"
    return NextResponse.json({ success: false, data: null, error: message }, { status: 500 })
  }
}
