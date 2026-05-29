import { addDays, formatWithOffset, localDate, localParts, offsetMinutesFor, startOfLocalDay, startOfLocalMonth, startOfLocalWeek } from "./date-utils"
import { hasWindowOptionalMetric } from "@/lib/sentiment-agent/metric-catalog"
import type { PlannerRuntimeContext, ResolvedWindow, SemanticToolInput } from "./schemas"

export type TimeWindowResolution =
  | {
      status: "ready"
      window: ResolvedWindow
      assumptions: string[]
      warnings: string[]
    }
  | {
      status: "needs_clarification"
      reason: string
      userMessage: string
      clarificationQuestion: string
    }

function normalizeText(value?: string): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ")
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function granularityValue(value: unknown): ResolvedWindow["granularity"] {
  return value === "hour" || value === "day" || value === "week" || value === "none" ? value : "none"
}

function windowFromDates(
  label: string,
  start: Date,
  end: Date,
  context: PlannerRuntimeContext,
  granularity: ResolvedWindow["granularity"] = "none"
): ResolvedWindow {
  const offsetMinutes = offsetMinutesFor(context.now, context.timezone)
  return {
    label,
    start: formatWithOffset(start, offsetMinutes),
    end: formatWithOffset(end, offsetMinutes),
    timezone: context.timezone,
    granularity,
  }
}

function allAvailableWindow(context: PlannerRuntimeContext): ResolvedWindow {
  return {
    label: "all_available",
    start: "",
    end: "",
    timezone: context.timezone,
    granularity: "none",
  }
}

function defaultPastDaysWindow(context: PlannerRuntimeContext, now: Date, offsetMinutes: number, days = 15): ResolvedWindow {
  const todayStart = startOfLocalDay(now, offsetMinutes)
  return windowFromDates(`last_${days}_days`, addDays(todayStart, -days), now, context, "day")
}

function structuredWindow(rawInput: SemanticToolInput, context: PlannerRuntimeContext): ResolvedWindow | null {
  const rawWindow = rawInput.window
  if (typeof rawWindow !== "object" || rawWindow === null || Array.isArray(rawWindow)) return null

  const label = stringValue(rawWindow.label) ?? (normalizeText(rawInput.time_expression) || "custom")
  const start = stringValue(rawWindow.start) ?? ""
  const end = stringValue(rawWindow.end) ?? ""
  const timezone = stringValue(rawWindow.timezone) ?? context.timezone
  const granularity = granularityValue(rawWindow.granularity)

  return {
    label,
    start,
    end,
    timezone,
    granularity,
  }
}

export function resolveTimeWindow(
  rawInput: SemanticToolInput,
  context: PlannerRuntimeContext
): TimeWindowResolution {
  const now = new Date(context.now)
  const offsetMinutes = offsetMinutesFor(context.now, context.timezone)
  const text = normalizeText(rawInput.time_expression)
  const assumptions: string[] = []
  const warnings: string[] = []
  const directWindow = structuredWindow(rawInput, context)

  if (directWindow) {
    return { status: "ready", window: directWindow, assumptions, warnings }
  }

  if (!text) {
    if (hasWindowOptionalMetric(rawInput.metrics)) {
      assumptions.push("未指定时间窗口，按当前已清洗数据资产范围查询")
      return { status: "ready", window: allAvailableWindow(context), assumptions, warnings }
    }

    const lastWindow = context.threadContext?.lastWindow
    if (lastWindow) {
      assumptions.push(`追问未指定时间窗口，继承上一轮 window: ${lastWindow.label}`)
      return { status: "ready", window: lastWindow, assumptions, warnings }
    }

    assumptions.push("未指定时间窗口，默认使用过去 15 天")
    return {
      status: "ready",
      window: defaultPastDaysWindow(context, now, offsetMinutes),
      assumptions,
      warnings,
    }
  }

  if (["all_available", "all available", "latest_available", "latest available", "全部数据", "所有数据", "全量数据", "数据资产", "当前数据资产"].includes(text)) {
    return { status: "ready", window: allAvailableWindow(context), assumptions, warnings }
  }

  if (["today", "今天", "今日"].includes(text)) {
    return {
      status: "ready",
      window: windowFromDates("today", startOfLocalDay(now, offsetMinutes), now, context),
      assumptions,
      warnings,
    }
  }

  if (["当前", "现在"].includes(text)) {
    assumptions.push("当前/现在按默认过去 15 天查询")
    return {
      status: "ready",
      window: defaultPastDaysWindow(context, now, offsetMinutes),
      assumptions,
      warnings,
    }
  }

  if (["yesterday", "昨天"].includes(text)) {
    const todayStart = startOfLocalDay(now, offsetMinutes)
    return {
      status: "ready",
      window: windowFromDates("yesterday", addDays(todayStart, -1), todayStart, context),
      assumptions,
      warnings,
    }
  }

  const recentDays = text.match(/(?:最近|last)\s*(\d+)\s*(?:天|days?)/)
  if (recentDays) {
    const days = Number(recentDays[1])
    return {
      status: "ready",
      window: windowFromDates(
        `last_${days}_days`,
        addDays(now, -days),
        now,
        context,
        days >= 7 ? "day" : "hour"
      ),
      assumptions,
      warnings,
    }
  }

  if (["this week", "本周", "这周"].includes(text)) {
    return {
      status: "ready",
      window: windowFromDates("this_week", startOfLocalWeek(now, offsetMinutes), now, context, "day"),
      assumptions,
      warnings,
    }
  }

  if (["last week", "上周"].includes(text)) {
    const thisWeekStart = startOfLocalWeek(now, offsetMinutes)
    return {
      status: "ready",
      window: windowFromDates("last_week", addDays(thisWeekStart, -7), thisWeekStart, context, "day"),
      assumptions,
      warnings,
    }
  }

  if (["this month", "本月", "这个月"].includes(text)) {
    return {
      status: "ready",
      window: windowFromDates("this_month", startOfLocalMonth(now, offsetMinutes), now, context, "day"),
      assumptions,
      warnings,
    }
  }

  if (["last month", "上月"].includes(text)) {
    const thisMonthStart = startOfLocalMonth(now, offsetMinutes)
    const parts = localParts(thisMonthStart, offsetMinutes)
    const lastMonthStart = localDate({
      year: parts.year,
      month: parts.month - 1,
      day: 1,
    }, offsetMinutes)
    return {
      status: "ready",
      window: windowFromDates("last_month", lastMonthStart, thisMonthStart, context, "day"),
      assumptions,
      warnings,
    }
  }

  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) {
    const start = localDate({
      year: Number(dateOnly[1]),
      month: Number(dateOnly[2]) - 1,
      day: Number(dateOnly[3]),
    }, offsetMinutes)
    return {
      status: "ready",
      window: windowFromDates(text, start, addDays(start, 1), context),
      assumptions,
      warnings,
    }
  }

  return {
    status: "needs_clarification",
    reason: "unparseable_time_expression",
    clarificationQuestion: "你想查看哪个明确时间范围？",
    userMessage: `当前无法解析时间表达：${rawInput.time_expression}`,
  }
}
