export type SentimentMetricCategory = "core" | "agent" | "team" | "diagnostic" | "evidence"

/**
 * polarity 描述指标的"好坏方向"，用于 answer composer 决定排序后的语言措辞。
 * - higher_is_better：值越大越好（如服务质量分）
 * - lower_is_better：值越大越差（如负面率、首响时长、超时率）
 * - neutral：没有内在好坏（如会话数、坐席数）
 */
export type SentimentMetricPolarity = "higher_is_better" | "lower_is_better" | "neutral"

/**
 * 查询级覆写声明：用户在对话里可以提供这些参数仅影响"本次查询"的判定，
 * 不会改变指标的语义/口径定义。LLM 看 catalog 知道哪些参数可被覆盖、默认值/范围是多少。
 */
export interface QueryOverrideSpec {
  description: string
  type: "number"
  defaultValue: number
  min?: number
  max?: number
  unit?: string
}

export interface SentimentMetricCatalogEntry {
  id: string
  businessName: string
  description: string
  windowRequired: boolean
  source: string
  category: SentimentMetricCategory
  polarity: SentimentMetricPolarity
  /** 业务定义/口径细节（包含具体阈值、判定规则等可对外解释的内容） */
  definition?: string
  /** 仅影响本次查询的可调参数。指标语义不变，只换数值。 */
  query_overrides?: Record<string, QueryOverrideSpec>
  limitations?: string
}

export const SENTIMENT_METRIC_CATALOG: SentimentMetricCatalogEntry[] = [
  {
    id: "known_agent_count",
    businessName: "数据资产内识别坐席数",
    description: "统计当前已清洗会话数据中出现过的不同坐席数量。",
    windowRequired: false,
    category: "core",
    polarity: "neutral",
    source: "sentiment_conversations.agent",
    limitations: "来自会话数据中的坐席字段，不等同于 HR、排班或在职坐席花名册。",
  },
  {
    id: "active_agent_count",
    businessName: "窗口内有会话坐席数",
    description: "统计指定时间窗口内产生过会话的不同坐席数量。",
    windowRequired: true,
    category: "core",
    polarity: "neutral",
    source: "sentiment_conversations.agent + window",
  },
  {
    id: "conversation_count",
    businessName: "会话数",
    description: "统计指定范围内的会话数量。",
    windowRequired: true,
    category: "core",
    polarity: "neutral",
    source: "sentiment_conversations.conversation_id",
  },
  {
    id: "negative_rate",
    businessName: "负向率",
    description: "统计负向情绪会话占比。",
    windowRequired: true,
    category: "core",
    polarity: "lower_is_better",
    source: "sentiment_conversations.legacy_sentiment_label",
  },
  {
    id: "service_quality_avg",
    businessName: "服务质量均分",
    description: "统计旧版服务质量评分均值，第一版可复用。",
    windowRequired: true,
    category: "core",
    polarity: "higher_is_better",
    source: "sentiment_conversations.legacy_quality_score",
  },
  {
    id: "frt_avg_response_time_seconds",
    businessName: "平均首响时长",
    description: "统计 FRT 平均响应时间。",
    windowRequired: true,
    category: "core",
    polarity: "lower_is_better",
    source: "sentiment_frt_reports 或 sentiment_conversations.first_response_time_seconds",
    definition: "FRT = 客户进入会话到坐席首次回复的耗时（秒），按所有会话取平均。",
  },
  {
    id: "frt_sla_compliance_rate",
    businessName: "FRT SLA 达标率",
    description: "统计 FRT SLA 达标情况。",
    windowRequired: true,
    category: "core",
    polarity: "higher_is_better",
    source: "sentiment_frt_reports",
    definition: "首响时长 ≤ 30 秒视为达标；当前 demo 阈值 30 秒，正式部署可由客户线 SLA 配置覆盖。",
    query_overrides: {
      frt_breach_threshold_seconds: {
        description: "本次查询按多少秒判达标（默认 30）",
        type: "number",
        defaultValue: 30,
        min: 1,
        max: 3600,
        unit: "seconds",
      },
    },
  },
  {
    id: "agent_negative_rate",
    businessName: "坐席负向率",
    description: "按坐席聚合的负向情绪会话占比。",
    windowRequired: true,
    category: "agent",
    polarity: "lower_is_better",
    source: "sentiment_conversations.agent + sentiment",
  },
  {
    id: "agent_service_quality_avg",
    businessName: "坐席服务质量均分",
    description: "按坐席聚合的服务质量评分均值。",
    windowRequired: true,
    category: "agent",
    polarity: "higher_is_better",
    source: "sentiment_conversations.agent + legacy_quality_score",
  },
  {
    id: "agent_frt_breach_rate",
    businessName: "坐席 FRT 超时率",
    description: "按坐席聚合的 FRT 超阈值会话占比。",
    windowRequired: true,
    category: "agent",
    polarity: "lower_is_better",
    source: "sentiment_conversations.agent + first_response_time_seconds",
    definition: "首响时长 > 30 秒判为超时；FRT 超时率 = 该坐席超时会话数 ÷ 总会话数。当前 demo 阈值 30 秒，正式部署可由客户线 SLA 配置覆盖。",
    query_overrides: {
      frt_breach_threshold_seconds: {
        description: "本次查询按多少秒判超时（默认 30）",
        type: "number",
        defaultValue: 30,
        min: 1,
        max: 3600,
        unit: "seconds",
      },
    },
  },
  {
    id: "agent_unresolved_rate",
    businessName: "坐席未解决率",
    description: "按坐席聚合的未解决会话占比，用于风险排序。",
    windowRequired: true,
    category: "agent",
    polarity: "lower_is_better",
    source: "sentiment_conversations.agent + resolution_status",
  },
  {
    id: "agent_rule_compliance_rate",
    businessName: "坐席单规则合规率",
    description: "按坐席聚合的某条培训规则合规率，用于定位谁在该规则上违反最多。",
    windowRequired: true,
    category: "agent",
    polarity: "higher_is_better",
    source: "sentiment_rule_evaluations",
    definition: "合规率 = 1 − 违规率（violation_rate）。违规率由离线评估 job（evaluate-rules）用 LLM 逐轮判定该坐席发言是否违反规则得出，可下钻到 sample_evidence 的具体会话/turn。需先跑 knowledge:rules-sync 灌入规则、再跑评估 job。",
  },
  {
    id: "agent_overall_compliance_rate",
    businessName: "坐席整体合规率",
    description: "按坐席聚合的跨规则加权合规率，用于合规风险总排名。",
    windowRequired: true,
    category: "agent",
    polarity: "higher_is_better",
    source: "sentiment_rule_evaluations",
    definition: "对该坐席所有已评估规则按 severity 加权（high=3、medium=2、low=1）求加权违规率，整体合规率 = 1 − 加权违规率。每条仍可下钻到 evaluation 的 sample_evidence。",
  },
  {
    id: "team_negative_rate",
    businessName: "团队负向率",
    description: "按团队聚合的负向情绪会话占比。",
    windowRequired: true,
    category: "team",
    polarity: "lower_is_better",
    source: "sentiment_conversations.team + sentiment",
  },
  {
    id: "team_service_quality_avg",
    businessName: "团队服务质量均分",
    description: "按团队聚合的服务质量评分均值。",
    windowRequired: true,
    category: "team",
    polarity: "higher_is_better",
    source: "sentiment_conversations.team + legacy_quality_score",
  },
  {
    id: "team_unresolved_rate",
    businessName: "团队未解决率",
    description: "按团队聚合的未解决会话占比。",
    windowRequired: true,
    category: "team",
    polarity: "lower_is_better",
    source: "sentiment_conversations.team + resolution_status",
  },
  {
    id: "top_root_causes",
    businessName: "TopN 根因",
    description: "在指定坐席或团队范围内汇总主要不满根因。",
    windowRequired: true,
    category: "diagnostic",
    polarity: "neutral",
    source: "sentiment_turns.label_sub_words 聚合",
  },
  {
    id: "daily_top_root_causes",
    businessName: "每日 TopN 根因",
    description: "在天粒度上汇总主要不满根因，用于趋势诊断。",
    windowRequired: true,
    category: "diagnostic",
    polarity: "neutral",
    source: "sentiment_turns 按日聚合",
  },
  {
    id: "negative_trigger_turns",
    businessName: "负向触发轮次",
    description: "返回触发负向情绪的代表性轮次。",
    windowRequired: true,
    category: "diagnostic",
    polarity: "neutral",
    source: "sentiment_turns.legacy_sentiment_label",
  },
  {
    id: "daily_top_negative_triggers",
    businessName: "每日 TopN 负向触发",
    description: "在天粒度上汇总最常见的负向触发原因。",
    windowRequired: true,
    category: "diagnostic",
    polarity: "neutral",
    source: "sentiment_turns 按日聚合",
  },
  {
    id: "service_failure_stage",
    businessName: "服务失败阶段",
    description: "把负面会话分发到接入、咨询、解决、闭环等阶段，便于定位问题阶段。",
    windowRequired: true,
    category: "diagnostic",
    polarity: "neutral",
    source: "sentiment_turns + sentiment_conversations 阶段标签",
  },
  {
    id: "issue_category_new",
    businessName: "新增问题分类",
    description: "返回新增的问题分类，用于发现近期高频议题。",
    windowRequired: true,
    category: "diagnostic",
    polarity: "neutral",
    source: "sentiment_conversations.category",
  },
  {
    id: "evidence_snippets",
    businessName: "证据片段",
    description: "返回脱敏过的代表性发言片段，用于 RAG / 引用。",
    windowRequired: true,
    category: "evidence",
    polarity: "neutral",
    source: "sentiment_turns.text_masked",
  },
]

export const SENTIMENT_METRIC_IDS: ReadonlySet<string> = new Set(
  SENTIMENT_METRIC_CATALOG.map((metric) => metric.id)
)

const METRIC_BY_ID: ReadonlyMap<string, SentimentMetricCatalogEntry> = new Map(
  SENTIMENT_METRIC_CATALOG.map((metric) => [metric.id, metric])
)

export function isKnownMetricId(value: string): boolean {
  return SENTIMENT_METRIC_IDS.has(value)
}

export function metricEntry(id: string): SentimentMetricCatalogEntry | undefined {
  return METRIC_BY_ID.get(id)
}

export function metricPolarity(id: string): SentimentMetricPolarity {
  return METRIC_BY_ID.get(id)?.polarity ?? "neutral"
}

/** 指标值的显示类型——决定如何格式化（百分比/秒/分数/计数）。单一事实源。 */
export type MetricValueKind = "rate" | "seconds" | "score" | "count"

/**
 * 判断指标值的显示类型，供回写消息、答案组织等统一格式化。
 * - `_rate` 结尾 → "rate"（存储为 0–1 ratio，显示 ×100 加 %）
 * - 首响时长 → "seconds"
 * - 服务质量分（service_quality_avg，0–100）→ "score" 原样
 * - 计数类 / 其它 → "count"
 */
export function metricValueKind(id: string): MetricValueKind {
  if (id.endsWith("_rate")) return "rate"
  if (id === "frt_avg_response_time_seconds") return "seconds"
  if (id.endsWith("service_quality_avg")) return "score"
  if (id.endsWith("_count")) return "count"
  return "count"
}

/**
 * 按指标类型把数值格式化成人类可读串。
 * rate→"12.5%"、seconds→"13.9 秒"、score→"82"、count→"136"。
 * ratio 的 ×100 判断复用与 store.percentString 相同的口径（Math.abs<=1 才 ×100），
 * 兼容已是百分比数（如 12.5）误传的情形。
 */
export function formatMetricValue(value: number | null, id: string): string {
  if (value === null || !Number.isFinite(value)) return "暂无"
  const kind = metricValueKind(id)
  if (kind === "rate") {
    const normalized = Math.abs(value) <= 1 ? value * 100 : value
    return `${Math.round(normalized * 10) / 10}%`
  }
  if (kind === "seconds") {
    return `${Math.round(value * 10) / 10} 秒`
  }
  if (kind === "score") {
    return `${Math.round(value * 10) / 10}`
  }
  return `${Math.round(value)}`
}


/**
 * 给定一组 metric ids，返回它们声明的所有 query_overrides 合并后的规格表。
 * 同名参数会取第一个声明（因 demo 当前所有 frt_* 指标都用同一个阈值，所以一致）。
 */
export function listQueryOverridesFor(metricIds: string[]): Record<string, QueryOverrideSpec> {
  const out: Record<string, QueryOverrideSpec> = {}
  for (const id of metricIds) {
    const entry = METRIC_BY_ID.get(id)
    if (!entry?.query_overrides) continue
    for (const [key, spec] of Object.entries(entry.query_overrides)) {
      if (!(key in out)) out[key] = spec
    }
  }
  return out
}

/**
 * Named metric bundles consumed by the planner. Centralising them here keeps
 * the planner, prompt and data store from drifting out of sync. Every id in
 * every bundle must also appear in SENTIMENT_METRIC_CATALOG (asserted by
 * unit tests).
 */
export const SENTIMENT_METRIC_BUNDLES = {
  overview: [
    "conversation_count",
    "negative_rate",
    "service_quality_avg",
    "frt_sla_compliance_rate",
    "frt_avg_response_time_seconds",
  ] as const,
  agentRisk: [
    "agent_negative_rate",
    "agent_service_quality_avg",
    "agent_frt_breach_rate",
    "agent_unresolved_rate",
  ] as const,
  frtRisk: [
    "agent_frt_breach_rate",
    "frt_avg_response_time_seconds",
    "agent_negative_rate",
    "agent_service_quality_avg",
  ] as const,
  teamRisk: [
    "team_negative_rate",
    "team_service_quality_avg",
    "frt_sla_compliance_rate",
    "team_unresolved_rate",
  ] as const,
  agentRootCause: [
    "agent_negative_rate",
    "top_root_causes",
    "negative_trigger_turns",
    "service_failure_stage",
    "agent_frt_breach_rate",
  ] as const,
  globalRootCause: [
    "daily_top_root_causes",
    "daily_top_negative_triggers",
    "service_failure_stage",
    "issue_category_new",
  ] as const,
  trend: [
    "negative_rate",
    "service_quality_avg",
    "frt_sla_compliance_rate",
  ] as const,
  conversationDefaults: [
    "evidence_snippets",
    "negative_trigger_turns",
  ] as const,
  compliance: [
    "agent_overall_compliance_rate",
    "agent_rule_compliance_rate",
  ] as const,
} as const

export type SentimentMetricBundleName = keyof typeof SENTIMENT_METRIC_BUNDLES

export function metricBundle(name: SentimentMetricBundleName): string[] {
  return [...SENTIMENT_METRIC_BUNDLES[name]]
}

const WINDOW_OPTIONAL_METRIC_IDS = new Set(
  SENTIMENT_METRIC_CATALOG
    .filter((metric) => !metric.windowRequired)
    .map((metric) => metric.id)
)

export function hasWindowOptionalMetric(metrics: string[] | undefined): boolean {
  return (metrics ?? []).some((metric) => WINDOW_OPTIONAL_METRIC_IDS.has(metric))
}

export function formatMetricCatalogForPrompt(): string {
  return SENTIMENT_METRIC_CATALOG
    .map((metric) => {
      const window = metric.windowRequired ? "requires window" : "window optional"
      const definition = metric.definition ? ` Definition: ${metric.definition}` : ""
      const limitation = metric.limitations ? ` Limitation: ${metric.limitations}` : ""
      const overrides = metric.query_overrides
        ? ` Tunable per-query: ${Object.entries(metric.query_overrides)
            .map(([key, spec]) => {
              const range = [spec.min !== undefined ? `min ${spec.min}` : "", spec.max !== undefined ? `max ${spec.max}` : ""].filter(Boolean).join(", ")
              const rangeStr = range ? `, ${range}` : ""
              const unit = spec.unit ? ` ${spec.unit}` : ""
              return `${key} (${spec.type}, default ${spec.defaultValue}${unit}${rangeStr}) — ${spec.description}`
            })
            .join("; ")}`
        : ""
      return `- ${metric.id} [${metric.category}, ${metric.polarity}] (${metric.businessName}, ${window}): ${metric.description}${definition}${limitation}${overrides}`
    })
    .join("\n")
}
