import { rowMetricValue, type AgentRankingRow } from "@/lib/sentiment-agent/data-store/store"
import { metricPolarity } from "@/lib/sentiment-agent/metric-catalog"
import type { DataMetricsStoreProvider } from "@/lib/sentiment-agent/tool-layer"
import type { WatchPeriod, WatchRecord } from "@/lib/sentiment-agent/data-store/watches-store"

/** 复查趋势相对基线的定性判断，如实记录方向。 */
export type ReviewTrend = "improved" | "worsened" | "flat" | "unknown"

export interface ReviewResult {
  value: number | null
  baselineValue: number | null
  trend: ReviewTrend
  /** 相对基线的变化幅度（带符号，正=上升、负=下降）；缺值时为 null。 */
  changePercent: number | null
  windowStart: string
  windowEnd: string
  checkedAt: string
}

/** 监控复查段：问答段之后到 dataNow（6/10）。基线窗口末刻之后的一段。 */
const MONITORING_WINDOW_START = "2026-05-27T00:00:00+08:00"
/** demo 数据上限：复查窗口终点不可超过此刻（再往后没有数据）。 */
const MONITORING_WINDOW_END = "2026-06-10T23:59:59+08:00"
const TIMEZONE = "Asia/Shanghai"
/** +08:00 时区偏移的毫秒数，用于在该时区上做"次日 00:00""+N 天"的纯日期运算。 */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
/** 变化幅度小于此比例视为"基本持平"，避免把噪声报成改善/恶化。 */
const FLAT_THRESHOLD = 0.05

/** 周期对应的天数跨度。 */
function periodDays(period: WatchPeriod): number {
  return period === "daily" ? 1 : period === "biweekly" ? 14 : 7
}

/** 把 +08:00 时刻字符串解析为 UTC 毫秒。 */
function parseInstant(iso: string): number {
  return new Date(iso).getTime()
}

/** 把 UTC 毫秒格式化为 `YYYY-MM-DDT HH:mm:ss+08:00`（在 +08:00 时区上读取年月日时分秒）。 */
function formatInstant(ms: number): string {
  const shifted = new Date(ms + TZ_OFFSET_MS)
  const y = shifted.getUTCFullYear()
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, "0")
  const d = String(shifted.getUTCDate()).padStart(2, "0")
  const h = String(shifted.getUTCHours()).padStart(2, "0")
  const mi = String(shifted.getUTCMinutes()).padStart(2, "0")
  const s = String(shifted.getUTCSeconds()).padStart(2, "0")
  return `${y}-${mo}-${d}T${h}:${mi}:${s}+08:00`
}

/** 给定一个 +08:00 时刻，返回其"次日 00:00:00 +08:00"的 UTC 毫秒。 */
function nextDayStart(iso: string): number {
  const local = parseInstant(iso) + TZ_OFFSET_MS
  const dayIndex = Math.floor(local / DAY_MS)
  // 次日零点（+08:00）对应的 UTC 毫秒
  return (dayIndex + 1) * DAY_MS - TZ_OFFSET_MS
}

/**
 * 按 watch 周期计算本次复查窗口（honest by construction：窗口随"持续盯"语义滚动）。
 * - 起点 = 上一个 checkpoint 的 windowEnd 的次日 00:00；无 checkpoint 时用 baselineWindowEnd 的次日。
 * - 终点 = min(起点 + 周期跨度 − 1 秒, 数据上限 6/10 23:59:59)。
 * - 起点已越过数据上限 → 返回 null（数据已耗尽，调用方据此报 unknown）。
 */
function computeReviewWindow(
  watch: WatchRecord
): { start: string; end: string } | null {
  const lastCheckpoint = watch.checkpoints[watch.checkpoints.length - 1]
  const anchor = lastCheckpoint?.windowEnd || watch.baselineWindowEnd
  const startMs = anchor ? nextDayStart(anchor) : parseInstant(MONITORING_WINDOW_START)
  const capMs = parseInstant(MONITORING_WINDOW_END)
  if (startMs > capMs) return null

  // 终点：起点当天 00:00 起 + periodDays 天，再回退 1 秒落到当天 23:59:59；封顶数据上限。
  const spanEndMs = startMs + periodDays(watch.period) * DAY_MS - 1000
  const endMs = Math.min(spanEndMs, capMs)
  return { start: formatInstant(startMs), end: formatInstant(endMs) }
}


/**
 * 按指标极性判断趋势——honest by construction：方向由 metricPolarity 定死，不由 LLM 发挥。
 * - lower_is_better（首响/负面率/超时率）：值下降 = 改善
 * - higher_is_better（合规/服务质量）：值上升 = 改善
 * - 变化幅度 < FLAT_THRESHOLD：基本持平
 * - 任一值缺失或基线为 0 无法算比例：unknown
 */
export function determineTrend(
  baseline: number | null,
  current: number | null,
  metricId: string
): { trend: ReviewTrend; changePercent: number | null } {
  if (baseline === null || current === null) return { trend: "unknown", changePercent: null }
  if (baseline === 0) {
    // 基线为 0 算不出百分比变化；仅当当前也为 0 才判持平，否则方向已知但幅度未知。
    if (current === 0) return { trend: "flat", changePercent: 0 }
    return { trend: "unknown", changePercent: null }
  }

  const changePercent = (current - baseline) / Math.abs(baseline)
  if (Math.abs(changePercent) < FLAT_THRESHOLD) {
    return { trend: "flat", changePercent }
  }

  const polarity = metricPolarity(metricId)
  const wentUp = current > baseline
  if (polarity === "higher_is_better") {
    return { trend: wentUp ? "improved" : "worsened", changePercent }
  }
  if (polarity === "lower_is_better") {
    return { trend: wentUp ? "worsened" : "improved", changePercent }
  }
  // neutral 指标无好坏方向，只报变化、不judge好坏。
  return { trend: "unknown", changePercent }
}

interface MetricsRankingData {
  agentRanking?: AgentRankingRow[]
}

/**
 * 立即复查：在监控段确定性重算该 watch 指标的当前值，跟基线对比判趋势。
 * 不重跑 LLM——复查是"取数 + 比大小"的确定性任务。
 */
export async function reviewWatch(
  watch: WatchRecord,
  options: { provider: DataMetricsStoreProvider; now: string }
): Promise<ReviewResult> {
  const reviewWindow = computeReviewWindow(watch)

  // 窗口塌缩（起点已越过数据上限 6/10）：数据已耗尽，如实报"暂无新数据"。
  if (!reviewWindow) {
    return {
      value: null,
      baselineValue: watch.baselineValue,
      trend: "unknown",
      changePercent: null,
      windowStart: MONITORING_WINDOW_END,
      windowEnd: MONITORING_WINDOW_END,
      checkedAt: options.now,
    }
  }

  const window = {
    label: "monitoring_review",
    start: reviewWindow.start,
    end: reviewWindow.end,
    timezone: TIMEZONE,
    granularity: "none" as const,
  }

  const result = await options.provider.queryMetrics(
    {
      window,
      scope: { account: watch.account, agent: watch.targetName },
      query_type: "ranking",
      metrics: [watch.metric],
      limit: 5,
    },
    {
      runId: `review-${watch.id}`,
      threadId: watch.threadId || `review-thread-${watch.id}`,
      account: watch.account,
      toolCall: { id: `review-call-${watch.id}`, name: "query_metrics", input: {} },
    }
  )

  const data = (result.data ?? null) as MetricsRankingData | null
  const row = data?.agentRanking?.find((entry) => entry.agent === watch.targetName)
    ?? data?.agentRanking?.[0]
  const value = row ? rowMetricValue(row, watch.metric) : null

  const { trend, changePercent } = determineTrend(watch.baselineValue, value, watch.metric)

  return {
    value,
    baselineValue: watch.baselineValue,
    trend,
    changePercent,
    windowStart: window.start,
    windowEnd: window.end,
    checkedAt: options.now,
  }
}
