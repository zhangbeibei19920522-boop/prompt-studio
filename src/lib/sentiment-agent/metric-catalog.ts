export type SentimentMetricCategory = "core" | "agent" | "team" | "diagnostic" | "evidence"

export interface SentimentMetricCatalogEntry {
  id: string
  businessName: string
  description: string
  windowRequired: boolean
  source: string
  category: SentimentMetricCategory
  limitations?: string
}

export const SENTIMENT_METRIC_CATALOG: SentimentMetricCatalogEntry[] = [
  {
    id: "known_agent_count",
    businessName: "数据资产内识别坐席数",
    description: "统计当前已清洗会话数据中出现过的不同坐席数量。",
    windowRequired: false,
    category: "core",
    source: "sentiment_conversations.agent",
    limitations: "来自会话数据中的坐席字段，不等同于 HR、排班或在职坐席花名册。",
  },
  {
    id: "active_agent_count",
    businessName: "窗口内有会话坐席数",
    description: "统计指定时间窗口内产生过会话的不同坐席数量。",
    windowRequired: true,
    category: "core",
    source: "sentiment_conversations.agent + window",
  },
  {
    id: "conversation_count",
    businessName: "会话数",
    description: "统计指定范围内的会话数量。",
    windowRequired: true,
    category: "core",
    source: "sentiment_conversations.conversation_id",
  },
  {
    id: "negative_rate",
    businessName: "负向率",
    description: "统计负向情绪会话占比。",
    windowRequired: true,
    category: "core",
    source: "sentiment_conversations.legacy_sentiment_label",
  },
  {
    id: "service_quality_avg",
    businessName: "服务质量均分",
    description: "统计旧版服务质量评分均值，第一版可复用。",
    windowRequired: true,
    category: "core",
    source: "sentiment_conversations.legacy_quality_score",
  },
  {
    id: "frt_avg_response_time_seconds",
    businessName: "平均首响时长",
    description: "统计 FRT 平均响应时间。",
    windowRequired: true,
    category: "core",
    source: "sentiment_frt_reports 或 sentiment_conversations.first_response_time_seconds",
  },
  {
    id: "frt_sla_compliance_rate",
    businessName: "FRT SLA 达标率",
    description: "统计 FRT SLA 达标情况。",
    windowRequired: true,
    category: "core",
    source: "sentiment_frt_reports",
  },
  {
    id: "agent_negative_rate",
    businessName: "坐席负向率",
    description: "按坐席聚合的负向情绪会话占比。",
    windowRequired: true,
    category: "agent",
    source: "sentiment_conversations.agent + sentiment",
  },
  {
    id: "agent_service_quality_avg",
    businessName: "坐席服务质量均分",
    description: "按坐席聚合的服务质量评分均值。",
    windowRequired: true,
    category: "agent",
    source: "sentiment_conversations.agent + legacy_quality_score",
  },
  {
    id: "agent_frt_breach_rate",
    businessName: "坐席 FRT 超时率",
    description: "按坐席聚合的 FRT 超阈值会话占比。",
    windowRequired: true,
    category: "agent",
    source: "sentiment_conversations.agent + first_response_time_seconds",
  },
  {
    id: "agent_unresolved_rate",
    businessName: "坐席未解决率",
    description: "按坐席聚合的未解决会话占比，用于风险排序。",
    windowRequired: true,
    category: "agent",
    source: "sentiment_conversations.agent + resolution_status",
  },
  {
    id: "team_negative_rate",
    businessName: "团队负向率",
    description: "按团队聚合的负向情绪会话占比。",
    windowRequired: true,
    category: "team",
    source: "sentiment_conversations.team + sentiment",
  },
  {
    id: "team_service_quality_avg",
    businessName: "团队服务质量均分",
    description: "按团队聚合的服务质量评分均值。",
    windowRequired: true,
    category: "team",
    source: "sentiment_conversations.team + legacy_quality_score",
  },
  {
    id: "team_unresolved_rate",
    businessName: "团队未解决率",
    description: "按团队聚合的未解决会话占比。",
    windowRequired: true,
    category: "team",
    source: "sentiment_conversations.team + resolution_status",
  },
  {
    id: "top_root_causes",
    businessName: "TopN 根因",
    description: "在指定坐席或团队范围内汇总主要不满根因。",
    windowRequired: true,
    category: "diagnostic",
    source: "sentiment_turns.label_sub_words 聚合",
  },
  {
    id: "daily_top_root_causes",
    businessName: "每日 TopN 根因",
    description: "在天粒度上汇总主要不满根因，用于趋势诊断。",
    windowRequired: true,
    category: "diagnostic",
    source: "sentiment_turns 按日聚合",
  },
  {
    id: "negative_trigger_turns",
    businessName: "负向触发轮次",
    description: "返回触发负向情绪的代表性轮次。",
    windowRequired: true,
    category: "diagnostic",
    source: "sentiment_turns.legacy_sentiment_label",
  },
  {
    id: "daily_top_negative_triggers",
    businessName: "每日 TopN 负向触发",
    description: "在天粒度上汇总最常见的负向触发原因。",
    windowRequired: true,
    category: "diagnostic",
    source: "sentiment_turns 按日聚合",
  },
  {
    id: "service_failure_stage",
    businessName: "服务失败阶段",
    description: "把负面会话分发到接入、咨询、解决、闭环等阶段，便于定位问题阶段。",
    windowRequired: true,
    category: "diagnostic",
    source: "sentiment_turns + sentiment_conversations 阶段标签",
  },
  {
    id: "issue_category_new",
    businessName: "新增问题分类",
    description: "返回新增的问题分类，用于发现近期高频议题。",
    windowRequired: true,
    category: "diagnostic",
    source: "sentiment_conversations.category",
  },
  {
    id: "evidence_snippets",
    businessName: "证据片段",
    description: "返回脱敏过的代表性发言片段，用于 RAG / 引用。",
    windowRequired: true,
    category: "evidence",
    source: "sentiment_turns.text_masked",
  },
]

export const SENTIMENT_METRIC_IDS: ReadonlySet<string> = new Set(
  SENTIMENT_METRIC_CATALOG.map((metric) => metric.id)
)

export function isKnownMetricId(value: string): boolean {
  return SENTIMENT_METRIC_IDS.has(value)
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
      const limitation = metric.limitations ? ` Limitation: ${metric.limitations}` : ""
      return `- ${metric.id} [${metric.category}] (${metric.businessName}, ${window}): ${metric.description}${limitation}`
    })
    .join("\n")
}
