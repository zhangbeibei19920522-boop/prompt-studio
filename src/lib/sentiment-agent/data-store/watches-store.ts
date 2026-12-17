import { nanoid } from "nanoid"

import { getDb } from "@/lib/db"

export type WatchTargetType = "agent" | "team"
export type WatchPeriod = "daily" | "weekly" | "biweekly"
export type WatchStatus = "active" | "paused" | "completed"

/** 一次复查留下的轨迹点：某时刻该指标的实测值。 */
export interface WatchCheckpoint {
  value: number | null
  windowStart: string
  windowEnd: string
  checkedAt: string
  /** 相对基线的定性变化，如实记录。 */
  trend: "improved" | "worsened" | "flat" | "unknown"
  note?: string
}

export interface WatchRecord {
  id: string
  account: string
  targetType: WatchTargetType
  targetName: string
  metric: string
  metricLabel: string
  baselineValue: number | null
  baselineWindowStart: string
  baselineWindowEnd: string
  period: WatchPeriod
  nextCheckAt: string
  status: WatchStatus
  reason: string
  checkpoints: WatchCheckpoint[]
  createdFromRunId: string
  threadId: string
  createdAt: string
  updatedAt: string
}

export interface CreateWatchInput {
  account: string
  targetType?: WatchTargetType
  targetName: string
  metric: string
  metricLabel?: string
  baselineValue?: number | null
  baselineWindowStart?: string
  baselineWindowEnd?: string
  period?: WatchPeriod
  nextCheckAt?: string
  reason?: string
  createdFromRunId?: string
  threadId?: string
}

interface WatchRow {
  id: string
  account: string
  target_type: WatchTargetType
  target_name: string
  metric: string
  metric_label: string
  baseline_value: number | null
  baseline_window_start: string
  baseline_window_end: string
  period: WatchPeriod
  next_check_at: string
  status: WatchStatus
  reason: string
  checkpoints_json: string
  created_from_run_id: string
  thread_id: string
  created_at: string
  updated_at: string
}

function parseCheckpoints(json: string): WatchCheckpoint[] {
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? (parsed as WatchCheckpoint[]) : []
  } catch {
    return []
  }
}

function rowToRecord(row: WatchRow): WatchRecord {
  return {
    id: row.id,
    account: row.account,
    targetType: row.target_type,
    targetName: row.target_name,
    metric: row.metric,
    metricLabel: row.metric_label,
    baselineValue: row.baseline_value,
    baselineWindowStart: row.baseline_window_start,
    baselineWindowEnd: row.baseline_window_end,
    period: row.period,
    nextCheckAt: row.next_check_at,
    status: row.status,
    reason: row.reason,
    checkpoints: parseCheckpoints(row.checkpoints_json),
    createdFromRunId: row.created_from_run_id,
    threadId: row.thread_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createWatch(input: CreateWatchInput): WatchRecord {
  const db = getDb()
  const id = nanoid()
  db.prepare(`
    INSERT INTO sentiment_watches (
      id, account, target_type, target_name, metric, metric_label,
      baseline_value, baseline_window_start, baseline_window_end,
      period, next_check_at, status, reason, checkpoints_json,
      created_from_run_id, thread_id
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, '[]', ?, ?)
  `).run(
    id,
    input.account,
    input.targetType ?? "agent",
    input.targetName,
    input.metric,
    input.metricLabel ?? "",
    input.baselineValue ?? null,
    input.baselineWindowStart ?? "",
    input.baselineWindowEnd ?? "",
    input.period ?? "weekly",
    input.nextCheckAt ?? "",
    input.reason ?? "",
    input.createdFromRunId ?? "",
    input.threadId ?? ""
  )
  return getWatch(id) as WatchRecord
}

export function getWatch(id: string): WatchRecord | null {
  const row = getDb().prepare("SELECT * FROM sentiment_watches WHERE id = ?").get(id) as WatchRow | undefined
  return row ? rowToRecord(row) : null
}

export function listWatches(account: string, status?: WatchStatus): WatchRecord[] {
  const db = getDb()
  const rows = status
    ? db.prepare("SELECT * FROM sentiment_watches WHERE account = ? AND status = ? ORDER BY created_at DESC").all(account, status)
    : db.prepare("SELECT * FROM sentiment_watches WHERE account = ? ORDER BY created_at DESC").all(account)
  return (rows as WatchRow[]).map(rowToRecord)
}

/** 到期需复查的关注项：active 且 next_check_at 已过（心跳用）。 */
export function listDueWatches(account: string, now: string): WatchRecord[] {
  const rows = getDb().prepare(`
    SELECT * FROM sentiment_watches
    WHERE account = ? AND status = 'active' AND next_check_at != '' AND next_check_at <= ?
    ORDER BY next_check_at ASC
  `).all(account, now)
  return (rows as WatchRow[]).map(rowToRecord)
}

export function updateWatch(
  id: string,
  patch: Partial<Pick<WatchRecord, "period" | "nextCheckAt" | "status" | "reason">>
): WatchRecord | null {
  const existing = getWatch(id)
  if (!existing) return null
  getDb().prepare(`
    UPDATE sentiment_watches
    SET period = ?, next_check_at = ?, status = ?, reason = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    patch.period ?? existing.period,
    patch.nextCheckAt ?? existing.nextCheckAt,
    patch.status ?? existing.status,
    patch.reason ?? existing.reason,
    id
  )
  return getWatch(id)
}

/** 追加一次复查轨迹点，并顺移下次复查时间。 */
export function appendCheckpoint(id: string, checkpoint: WatchCheckpoint, nextCheckAt?: string): WatchRecord | null {
  const existing = getWatch(id)
  if (!existing) return null
  const checkpoints = [...existing.checkpoints, checkpoint]
  getDb().prepare(`
    UPDATE sentiment_watches
    SET checkpoints_json = ?, next_check_at = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    JSON.stringify(checkpoints),
    nextCheckAt ?? existing.nextCheckAt,
    id
  )
  return getWatch(id)
}

export function deleteWatch(id: string): boolean {
  const result = getDb().prepare("DELETE FROM sentiment_watches WHERE id = ?").run(id)
  return result.changes > 0
}
