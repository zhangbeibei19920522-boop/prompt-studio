import { addDays, formatWithOffset, offsetMinutesFor } from "./date-utils"
import type { PlannerRuntimeContext, ResolvedWindow, SemanticToolInput } from "./schemas"

function normalizeText(value?: string): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ")
}

function shiftWindow(
  label: string,
  window: ResolvedWindow,
  context: PlannerRuntimeContext,
  days: number
): ResolvedWindow {
  const offsetMinutes = offsetMinutesFor(context.now, context.timezone)
  return {
    label,
    start: formatWithOffset(addDays(new Date(window.start), days), offsetMinutes),
    end: formatWithOffset(addDays(new Date(window.end), days), offsetMinutes),
    timezone: window.timezone,
    granularity: window.granularity,
  }
}

export function resolveComparisonWindow(
  rawInput: SemanticToolInput,
  context: PlannerRuntimeContext,
  window: ResolvedWindow
): ResolvedWindow | undefined {
  const text = normalizeText(rawInput.comparison_expression)
  if (!text) return undefined

  if (text.includes("昨天") || text.includes("yesterday")) {
    return shiftWindow("previous_day_same_time", window, context, -1)
  }

  if (text.includes("上周同期") || text.includes("same time last week")) {
    return shiftWindow("previous_week_same_time", window, context, -7)
  }

  if (text.includes("上一周期") || text.includes("previous period")) {
    const durationMs = new Date(window.end).getTime() - new Date(window.start).getTime()
    const offsetMinutes = offsetMinutesFor(context.now, context.timezone)
    return {
      label: "previous_period",
      start: formatWithOffset(new Date(new Date(window.start).getTime() - durationMs), offsetMinutes),
      end: formatWithOffset(new Date(new Date(window.start).getTime()), offsetMinutes),
      timezone: window.timezone,
      granularity: window.granularity,
    }
  }

  if (text.includes("上周") || text.includes("last week")) {
    return shiftWindow("previous_week", window, context, -7)
  }

  if (text.includes("上月") || text.includes("last month")) {
    return shiftWindow("previous_month", window, context, -30)
  }

  return undefined
}
