import type { AnswerContext } from "./types"

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function stringField(value: Record<string, unknown>, key: string): string {
  return typeof value[key] === "string" ? value[key] as string : ""
}

function firstStringField(value: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const field = stringField(value, key)
    if (field) return field
  }
  return ""
}

function stringArrayField(value: Record<string, unknown>, key: string): string[] {
  const field = value[key]
  return Array.isArray(field) ? field.filter((item): item is string => typeof item === "string" && item.length > 0) : []
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

function numberField(value: Record<string, unknown>, key: string): number | null {
  const field = value[key]
  if (typeof field === "number" && Number.isFinite(field)) return field
  if (typeof field === "string" && field.trim().length > 0) {
    const parsed = Number(field)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function formatPercent(value: number | null): string {
  if (value === null) return "暂无"
  const normalized = Math.abs(value) <= 1 ? value * 100 : value
  return `${Math.round(normalized)}%`
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted_email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[redacted_number]")
}

function windowPhrase(context: AnswerContext): string {
  const query = asRecord(context.resolvedQuery)
  const window = asRecord(query.window)
  const label = stringField(window, "label")
  if (label === "today") return "今天"
  if (label === "yesterday") return "昨天"
  if (label === "this_week") return "本周"
  if (label === "last_week") return "上周"
  if (label === "this_month") return "本月"
  if (label === "last_month") return "上月"
  if (label === "all_available") return "当前清洗数据资产"
  const recentDays = label.match(/^last_(\d+)_days$/)
  if (recentDays) return `过去 ${recentDays[1]} 天`
  return "当前窗口"
}

function metricSummary(metric: Record<string, unknown>): string {
  const agent = firstStringField(metric, ["agent", "agentName", "agent_name", "team", "teamName", "team_name"]) || "当前范围"
  const negativeRate = formatPercent(numberField(metric, "negativeRate") ?? numberField(metric, "negative_rate"))
  const qualityScore = numberField(metric, "qualityScore") ?? numberField(metric, "quality_score")
  const frtTimeoutRate = formatPercent(numberField(metric, "frtTimeoutRate") ?? numberField(metric, "frt_timeout_rate"))
  const parts = [`负面率 ${negativeRate}`]
  if (qualityScore !== null) parts.push(`服务质量 ${Math.round(qualityScore)} 分`)
  if (frtTimeoutRate !== "暂无") parts.push(`FRT 超时率 ${frtTimeoutRate}`)
  return `${agent}：${parts.join("，")}`
}

function flattenMetricResults(metricResults: unknown[]): Record<string, unknown>[] {
  return metricResults.flatMap((item) => {
    const metric = asRecord(item)
    const ranking = metric.agentRanking || metric.agent_ranking || metric.teamRanking || metric.team_ranking
    if (Array.isArray(ranking)) return ranking.map(asRecord).filter((record) => Object.keys(record).length > 0)
    return Object.keys(metric).length > 0 ? [metric] : []
  })
}

function isActiveAgentCountQuestion(question: string): boolean {
  const text = question.toLowerCase()
  return (
    text.includes("active agent")
    || (
      text.includes("坐席")
      && (text.includes("几个") || text.includes("多少"))
      && (text.includes("对话") || text.includes("会话"))
    )
  )
}

function firstOverviewMetric(metricResults: unknown[]): Record<string, unknown> {
  for (const item of metricResults) {
    const metric = asRecord(item)
    const overview = asRecord(metric.overview)
    if (Object.keys(overview).length > 0) return overview
    if (
      numberField(metric, "activeAgentCount") !== null
      || numberField(metric, "active_agent_count") !== null
      || numberField(metric, "conversationCount") !== null
      || numberField(metric, "conversation_count") !== null
    ) {
      return metric
    }
  }
  return {}
}

function resolvedMetrics(context: AnswerContext): string[] {
  const query = asRecord(context.resolvedQuery)
  const metrics = query.metrics
  return Array.isArray(metrics) ? metrics.filter((metric): metric is string => typeof metric === "string") : []
}

function hasRequestedMetric(context: AnswerContext, metricId: string): boolean {
  return resolvedMetrics(context).includes(metricId)
}

function activeAgentCountAnswer(context: AnswerContext): string {
  if (!isActiveAgentCountQuestion(context.userQuestion)) return ""

  const overview = firstOverviewMetric(context.metricResults)
  const activeAgentCount = numberField(overview, "activeAgentCount") ?? numberField(overview, "active_agent_count")
  if (activeAgentCount === null) return ""

  const conversationCount = numberField(overview, "conversationCount") ?? numberField(overview, "conversation_count")
  const period = windowPhrase(context)
  const conversationPart = conversationCount === null ? "" : `，共 ${Math.round(conversationCount)} 通会话`

  return [
    `结论：${period}有 ${Math.round(activeAgentCount)} 个坐席有对话${conversationPart}。`,
    context.dataFreshness?.updatedAt ? `数据更新时间：${context.dataFreshness.updatedAt}` : "",
    context.resultRefs.length > 0 ? `引用：${context.resultRefs.join("、")}` : "",
  ].filter(Boolean).join("\n")
}

function knownAgentCountAnswer(context: AnswerContext): string {
  if (!hasRequestedMetric(context, "known_agent_count")) return ""

  const overview = firstOverviewMetric(context.metricResults)
  const knownAgentCount = numberField(overview, "knownAgentCount") ?? numberField(overview, "known_agent_count")
  if (knownAgentCount === null) return ""

  const conversationCount = numberField(overview, "conversationCount") ?? numberField(overview, "conversation_count")
  const conversationLine = conversationCount === null ? "" : `当前已清洗会话数：${Math.round(conversationCount)} 通。`

  return [
    `结论：当前清洗数据资产中共识别到 ${Math.round(knownAgentCount)} 个坐席。`,
    conversationLine,
    "说明：这个数字来自会话数据中的坐席字段，不等同于正式在职坐席花名册。",
    context.resultRefs.length > 0 ? `引用：${context.resultRefs.join("、")}` : "",
  ].filter(Boolean).join("\n")
}

function requestedAttributeAnswer(context: AnswerContext, metrics: Record<string, unknown>[]): string {
  const question = context.userQuestion.toLowerCase()
  const asksTeam = question.includes("team") || question.includes("团队") || question.includes("组")
  if (!asksTeam || metrics.length === 0) return ""

  const query = asRecord(context.resolvedQuery)
  const scope = asRecord(query.scope)
  const requestedAgent = firstStringField(scope, ["agent", "agentName", "agent_name"])
  const row = metrics.find((item) => {
    if (!requestedAgent) return false
    const agent = firstStringField(item, ["agent", "agentName", "agent_name"])
    return agent === requestedAgent
  }) ?? metrics[0]

  const agent = firstStringField(row, ["agent", "agentName", "agent_name"]) || requestedAgent || "该对象"
  const team = firstStringField(row, ["team", "teamName", "team_name"])
  const teamRaw = firstStringField(row, ["teamRaw", "team_raw"])
  const teamStatus = firstStringField(row, ["teamStatus", "team_status"])
  const teamExplanation = firstStringField(row, ["teamExplanation", "team_explanation"])

  if (teamStatus === "unresolved") {
    return [
      `结论：当前已清洗会话数据中未识别到 ${agent} 的正式 team。`,
      `上游返回的 team 原始值是 ${teamRaw || "空值"}，这表示未分配/未识别，不是正式团队名称。`,
      teamExplanation ? `说明：${teamExplanation}` : "",
      "需要补充坐席维表、排班表或组织架构映射后，才能确认正式 team。",
      context.resultRefs.length > 0 ? `数据依据：${context.resultRefs.join("、")}` : "",
    ].filter(Boolean).join("\n")
  }

  if (!team) return ""

  return [
    `结论：${agent} 属于 ${team} team。`,
    context.resultRefs.length > 0 ? `数据依据：${context.resultRefs.join("、")}` : "",
  ].filter(Boolean).join("\n")
}

function evidenceSummary(evidence: Record<string, unknown>): string {
  const conversationId = firstStringField(evidence, ["conversationId", "conversation_id"])
  const turnId = firstStringField(evidence, ["turnId", "turn_id"])
  const text = firstStringField(evidence, ["text", "summary", "rootCause", "root_cause"])
  const ref = [conversationId ? `会话 ${conversationId}` : "", turnId ? `轮次 ${turnId}` : ""]
    .filter(Boolean)
    .join(" / ")
  return [ref, text ? redactSensitiveText(text) : ""].filter(Boolean).join("：")
}

function evidenceText(evidence: Record<string, unknown>): string {
  return firstStringField(evidence, [
    "text",
    "textMasked",
    "text_masked",
    "utterance",
    "evidenceSnippet",
    "evidence_snippet",
    "summary",
  ])
}

function conversationEvidenceAnswer(context: AnswerContext): string {
  const rows = context.evidenceSet.map(asRecord).filter((row) => Object.keys(row).length > 0)
  if (rows.length === 0) return ""

  const period = windowPhrase(context)
  const agents = uniqueStrings(rows.map((row) => firstStringField(row, ["agent", "agentName", "agent_name"])))
  const displayAgents = agents.slice(0, 5).join("、") || "相关坐席"
  const agentSuffix = agents.length > 5 ? ` 等 ${agents.length} 个坐席` : ""
  const withText = rows.filter((row) => evidenceText(row))
  const sampleLines = rows.slice(0, 5).map((row) => {
    const agent = firstStringField(row, ["agent", "agentName", "agent_name"]) || "未知坐席"
    const conversationId = firstStringField(row, ["conversationId", "conversation_id"]) || "未知会话"
    const date = firstStringField(row, ["date", "eventTime", "event_time", "createdAt", "created_at"])
    const tags = uniqueStrings([
      ...stringArrayField(row, "riskTags"),
      ...stringArrayField(row, "risk_tags"),
    ]).join("、")
    const text = evidenceText(row)
    const parts = [
      `${agent} / ${conversationId}`,
      date,
      tags ? `线索：${tags}` : "",
      text ? `片段：${redactSensitiveText(text)}` : "",
    ].filter(Boolean)
    return `- ${parts.join("，")}。`
  })

  const textCoverageLine = withText.length > 0
    ? `已返回 ${withText.length} 条可引用发言片段，下面只引用已脱敏内容。`
    : "当前结果只有会话级风险线索，没有逐轮发言文本，所以还不能确认具体说了什么，也不能把线索直接定性为规则违规。"
  const needed = context.dataRequest?.neededData?.join("、")
    || context.missingData.join("、")
    || "会话详情数据、证据片段、规则命中结果"
  const requestLine = withText.length > 0
    ? ""
    : `需要补齐：${needed}。${context.dataRequest?.sendTo || context.dataRequest?.email ? `请发送到 ${context.dataRequest.sendTo || context.dataRequest.email}。` : ""}`

  return [
    `结论：${period}已找到 ${rows.length} 条相关风险会话，涉及 ${displayAgents}${agentSuffix}。`,
    textCoverageLine,
    "线索明细：",
    ...sampleLines,
    requestLine,
    context.resultRefs.length > 0 ? `引用：${context.resultRefs.join("、")}` : "",
  ].filter(Boolean).join("\n")
}

function guidanceSummary(guidance: Record<string, unknown>): string {
  const agent = stringField(guidance, "agent")
  const action = firstStringField(guidance, ["action", "recommendation", "summary"])
  return [agent, action ? redactSensitiveText(action) : ""].filter(Boolean).join("：")
}

function missingDataAnswer(context: AnswerContext): string {
  const request = context.dataRequest
  const needed = request?.neededData?.length
    ? request.neededData.join("、")
    : context.missingData.join("、") || "会话列表数据、会话详情数据、FRT 报表数据"
  const email = request?.email || request?.sendTo || "Albert@cicada-speech.com"
  const period = windowPhrase(context)
  return [
    `暂时不能给出可靠结论；${period}没有足够的已清洗数据支撑这个分析任务。`,
    `需要补齐：${needed}。`,
    `请发送到 ${email}，我们会尽快迭代需要的数据并上线，后续即可生成异常坐席、原因和建议动作。`,
  ].join("\n")
}

function syncFailedAnswer(context: AnswerContext): string {
  const request = context.dataRequest
  const needed = request?.neededData?.length
    ? request.neededData.join("、")
    : context.missingData.join("、") || "数据接口、样例文件或字段说明"
  const email = request?.email || request?.sendTo || "Albert@cicada-speech.com"
  return [
    "当前数据源暂时无法同步，所以我不能基于该时间窗口给出可靠结论。",
    `请确认 ${needed} 是否可提供，并发送到 ${email}。`,
    "我们会尽快排查并完成数据接入。",
  ].join("\n")
}

function fallbackNotice(context: AnswerContext): string {
  if (context.fallbackReason === "max iterations reached") {
    return "当前分析已达到最大循环次数，下面先基于已查询到的数据给出部分结论。"
  }
  if (context.fallbackReason === "max tool calls reached") {
    return "当前分析已达到最大工具调用次数，下面先基于已查询到的数据给出部分结论。"
  }
  return context.fallbackReason ? `当前分析进入兜底状态：${context.fallbackReason}。` : ""
}

function partialNotice(context: AnswerContext): string {
  if (context.dataStatus !== "partial" && context.metricStatus !== "partial") return ""
  const missing = context.dataRequest?.neededData?.length
    ? context.dataRequest.neededData.join("、")
    : [...context.missingData, ...context.missingRequirements].filter(Boolean).join("、")
  return missing
    ? `当前可以基于已接入的数据做部分分析，但缺少：${missing}，所以部分判断还不能完全确认。`
    : "当前可以基于已接入的数据做部分分析，但仍有部分维度未完成接入。"
}

function knowledgeNotice(context: AnswerContext): string {
  const noKnowledge = context.knowledgeStatus === "unavailable"
    || context.knowledgeMatches.length === 0
  return noKnowledge
    ? "我没有在当前知识资产中找到明确匹配的 SOP 或培训材料，因此下面建议仅作为一般服务管理建议。"
    : ""
}

export function composeAnswer(context: AnswerContext): string {
  const notice = fallbackNotice(context)
  if (context.dataStatus === "sync_failed" || context.metricStatus === "sync_failed") {
    return [notice, syncFailedAnswer(context)].filter(Boolean).join("\n\n")
  }

  const metrics = flattenMetricResults(context.metricResults)
  const evidenceOnlyAnswer = metrics.length === 0 ? conversationEvidenceAnswer(context) : ""
  if (evidenceOnlyAnswer) {
    return [notice, partialNotice(context), evidenceOnlyAnswer].filter(Boolean).join("\n")
  }

  if (
    context.dataStatus === "unavailable"
    || context.metricStatus === "unavailable"
    || metrics.length === 0
  ) {
    return [notice, missingDataAnswer(context)].filter(Boolean).join("\n\n")
  }

  const metric = metrics[0] ?? {}
  const directAnswer = activeAgentCountAnswer(context)
  if (directAnswer) return [notice, partialNotice(context), directAnswer].filter(Boolean).join("\n")
  const knownAgentAnswer = knownAgentCountAnswer(context)
  if (knownAgentAnswer) return [notice, partialNotice(context), knownAgentAnswer].filter(Boolean).join("\n")
  const attributeAnswer = requestedAttributeAnswer(context, metrics)
  if (attributeAnswer) return [notice, partialNotice(context), attributeAnswer].filter(Boolean).join("\n")

  const agent = firstStringField(metric, ["agent", "agentName", "agent_name", "team", "teamName", "team_name"]) || "当前范围"
  const negativeRate = formatPercent(numberField(metric, "negativeRate") ?? numberField(metric, "negative_rate"))
  const evidence = asRecord(context.evidenceSet[0])
  const match = asRecord(context.knowledgeMatches[0])
  const guidance = asRecord(context.supervisorGuidance[0])
  const metricLines = metrics.slice(0, 5).map((item) => `- ${metricSummary(item)}。`)
  const focusNames = metrics
    .slice(0, 3)
    .map((item) => firstStringField(item, ["agent", "agentName", "agent_name", "team", "teamName", "team_name"]))
    .filter(Boolean)
    .join("、") || agent
  const period = windowPhrase(context)

  const hasEvidence = context.evidenceStatus !== "unavailable" && context.evidenceSet.length > 0
  const cause = hasEvidence
    ? (stringField(match, "gap")
        ? `原因：知识匹配显示主要缺口是 ${stringField(match, "gap")}。`
        : "原因：结合会话证据看，问题可能集中在首响、等待或重复沟通体验。")
    : "原因：当前只能做指标级判断，缺少会话详情数据，暂不能确认具体触发原因。"
  const evidenceLine = hasEvidence
    ? `证据：${evidenceSummary(evidence)}`
    : `证据：目前只有指标引用 ${context.resultRefs.join("、") || "暂无"}，仍缺少会话详情数据；请补充 conversation_id、逐轮发言角色、发言时间和发言文本。`
  const action = guidanceSummary(guidance)
    || `${agent}：优先复查负面会话和 FRT 超时记录，再做针对性辅导。`

  return [
    notice,
    partialNotice(context),
    `结论：${focusNames} ${period}需要关注，当前负面率 ${negativeRate}。`,
    ["异常：", ...metricLines].join("\n"),
    cause,
    evidenceLine,
    knowledgeNotice(context),
    `建议动作：${action}`,
    `可继续追问：查看 ${focusNames} 的高风险会话、FRT 超时明细，或对比同团队其他坐席。`,
    context.resultRefs.length > 0 ? `引用：${context.resultRefs.join("、")}` : "",
  ].filter(Boolean).join("\n")
}
