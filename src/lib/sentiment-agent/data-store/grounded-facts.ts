import type { GroundedFact } from "@/lib/sentiment-agent/runtime"

/**
 * 自动从工具返回的 data 结构里抽取 grounded facts，取代逐字段手工登记。
 * 工具实际产出的任何数字都会被收录；LLM 凭空编的数字不在 data 里，仍会被
 * grounding 拦下。这样新增指标无需再改 grounding 白名单。
 */

// camelCase 字段名 → 对外 snake_case label（仅影响展示/反馈可读性，不影响 grounding 比对）。
const FIELD_LABEL_MAP: Record<string, string> = {
  conversationCount: "conversation_count",
  activeAgentCount: "active_agent_count",
  knownAgentCount: "known_agent_count",
  negativeRate: "negative_rate",
  serviceQualityAvg: "service_quality_avg",
  frtSlaComplianceRate: "frt_sla_compliance_rate",
  frtAvgResponseTimeSeconds: "frt_avg_response_time_seconds",
  avgFirstResponseTimeSeconds: "frt_avg_response_time_seconds",
  frtSlaBreaches: "frt_sla_breaches",
  frtBreachRate: "frt_breach_rate",
  riskConversationCount: "risk_conversation_count",
  overallComplianceRate: "overall_compliance_rate",
  ruleComplianceRate: "rule_compliance_rate",
  violationRate: "violation_rate",
  conversationId: "conversation_id",
  conversation_id: "conversation_id",
  turnId: "turn_id",
  agentName: "agent",
  agent_name: "agent",
  teamName: "team",
  team_name: "team",
}

// 比率类后缀 → percent（0.23 当 23% 比）。命中即 percent，其余有限数字当 number。
// 约定：所有 0~1 比率字段都以 Rate/Ratio 结尾（negativeRate / frtBreachRate /
// overallComplianceRate…）。新增比率指标请遵循此命名，否则会被当 number——
// 后果是 LLM 写的百分比对不上、触发一次重写（安全方向），不会放过该拦的数字。
const PERCENT_KEY_PATTERN = /(rate|ratio)$/i

// id / 时间戳 / 序号类数字不参与答案数值校验。
// 用精确边界，避免裸后缀误伤合法指标（priceIndex、forms、grid…）。
const POSITIONAL_INDEX_KEYS = new Set(["index", "turnIndex", "turn_index", "rowIndex", "row_index", "itemIndex", "item_index"])
function isExcludedNumberKey(key: string): boolean {
  if (POSITIONAL_INDEX_KEYS.has(key)) return true
  return (
    /(_id|Id|_ms|Ms|_timestamp|Timestamp)$/.test(key) ||
    /^(id|timestamp|score_raw)$/i.test(key) ||
    key.toLowerCase().endsWith("timestamp")
  )
}

// 元信息子树，不抽（避免把窗口时间戳、数据新鲜度当成可引用数值）。
const SKIP_SUBTREE_KEYS = new Set(["window", "dataFreshness", "raw", "comparison_window", "comparisonWindow"])

// 数组元素里可作 label 前缀的实体字段。只用 agent/team —— 排名行按坐席/团队聚合，
// 其指标需要 `${agent}.xxx` 前缀区分。会话 id 不作前缀（会话级指标不按 id 分桶）。
const ENTITY_PREFIX_KEYS = ["agent", "agentName", "agent_name", "team", "teamName", "team_name"]

// 可抽成 entity fact 的字段（不 gate grounding，仅供兜底/focus）。
const ENTITY_VALUE_KEYS = new Set([
  "agent", "agentName", "agent_name",
  "team", "teamName", "team_name",
  "conversationId", "conversation_id",
  "turnId", "turn_id",
])

const MAX_DEPTH = 4

function labelFor(key: string): string {
  return FIELD_LABEL_MAP[key] ?? key
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function firstString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const v = record[key]
    if (typeof v === "string" && v.trim().length > 0) return v
  }
  return ""
}

interface CollectState {
  facts: GroundedFact[]
  seen: Set<string>
}

function pushFact(state: CollectState, fact: GroundedFact): void {
  const dedupeKey = `${fact.kind}|${fact.label}|${fact.value}`
  if (state.seen.has(dedupeKey)) return
  state.seen.add(dedupeKey)
  state.facts.push(fact)
}

function walk(value: unknown, prefix: string, depth: number, state: CollectState): void {
  if (depth > MAX_DEPTH) return

  if (Array.isArray(value)) {
    for (const item of value) {
      // 数组元素若带实体字段，用它当 label 前缀
      const elementPrefix = isRecord(item) ? firstString(item, ENTITY_PREFIX_KEYS) : ""
      walk(item, elementPrefix || prefix, depth + 1, state)
    }
    return
  }

  if (!isRecord(value)) return

  for (const [key, raw] of Object.entries(value)) {
    if (SKIP_SUBTREE_KEYS.has(key)) continue

    if (typeof raw === "number" && Number.isFinite(raw)) {
      if (isExcludedNumberKey(key)) continue
      const label = prefix ? `${prefix}.${labelFor(key)}` : labelFor(key)
      const kind: GroundedFact["kind"] = PERCENT_KEY_PATTERN.test(key) ? "percent" : "number"
      pushFact(state, { kind, value: raw, label })
      continue
    }

    if (typeof raw === "string") {
      if (ENTITY_VALUE_KEYS.has(key) && raw.trim().length > 0) {
        pushFact(state, { kind: "entity", value: raw, label: labelFor(key) })
      }
      continue
    }

    if (Array.isArray(raw) || isRecord(raw)) {
      walk(raw, prefix, depth + 1, state)
    }
  }
}

export function collectGroundedFactsFromData(data: unknown): GroundedFact[] {
  const state: CollectState = { facts: [], seen: new Set() }
  walk(data, "", 0, state)
  return state.facts
}
