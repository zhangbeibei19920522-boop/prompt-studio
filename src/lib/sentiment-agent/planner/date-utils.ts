const MS_PER_MINUTE = 60 * 1000
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY)
}

export function offsetMinutesFor(now: string, timezone: string): number {
  const match = now.match(/([+-])(\d{2}):(\d{2})$/)
  if (match) {
    const sign = match[1] === "-" ? -1 : 1
    return sign * (Number(match[2]) * 60 + Number(match[3]))
  }

  if (now.endsWith("Z")) return 0
  if (timezone === "Asia/Shanghai") return 8 * 60
  return 0
}

export function localParts(date: Date, offsetMinutes: number) {
  const shifted = new Date(date.getTime() + offsetMinutes * MS_PER_MINUTE)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  }
}

export function localDate(
  parts: {
    year: number
    month: number
    day: number
    hour?: number
    minute?: number
    second?: number
  },
  offsetMinutes: number
): Date {
  return new Date(Date.UTC(
    parts.year,
    parts.month,
    parts.day,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0
  ) - offsetMinutes * MS_PER_MINUTE)
}

export function startOfLocalDay(date: Date, offsetMinutes: number): Date {
  const parts = localParts(date, offsetMinutes)
  return localDate({ year: parts.year, month: parts.month, day: parts.day }, offsetMinutes)
}

export function startOfLocalWeek(date: Date, offsetMinutes: number): Date {
  const start = startOfLocalDay(date, offsetMinutes)
  const parts = localParts(start, offsetMinutes)
  const dayOfWeek = new Date(start.getTime() + offsetMinutes * MS_PER_MINUTE).getUTCDay()
  const mondayBasedOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1
  return localDate({
    year: parts.year,
    month: parts.month,
    day: parts.day - mondayBasedOffset,
  }, offsetMinutes)
}

export function startOfLocalMonth(date: Date, offsetMinutes: number): Date {
  const parts = localParts(date, offsetMinutes)
  return localDate({ year: parts.year, month: parts.month, day: 1 }, offsetMinutes)
}

export function formatWithOffset(date: Date, offsetMinutes: number): string {
  const parts = localParts(date, offsetMinutes)
  const sign = offsetMinutes < 0 ? "-" : "+"
  const absolute = Math.abs(offsetMinutes)
  const offsetHour = Math.floor(absolute / 60)
  const offsetMinute = absolute % 60
  const pad = (value: number) => String(value).padStart(2, "0")

  return [
    `${parts.year}-${pad(parts.month + 1)}-${pad(parts.day)}`,
    "T",
    `${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`,
    `${sign}${pad(offsetHour)}:${pad(offsetMinute)}`,
  ].join("")
}

