import type { AnswerContext, GroundedFact } from "./types"

/* ---------- helpers: extraction ---------- */

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function stringField(value: Record<string, unknown>, key: string): string {
  return typeof value[key] === "string" ? (value[key] as string) : ""
}

function firstStringField(value: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const v = stringField(value, key)
    if (v) return v
  }
  return ""
}

function stringArrayField(value: Record<string, unknown>, key: string): string[] {
  const f = value[key]
  return Array.isArray(f)
    ? f.filter((item): item is string => typeof item === "string" && item.length > 0)
    : []
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

function formatPercent(value: number): string {
  const normalized = Math.abs(value) <= 1 ? value * 100 : value
  return `${Math.round(normalized)}%`
}

export function redactSensitiveText(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted_email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[redacted_number]")
}

function joinSections(sections: (string | null | undefined)[]): string {
  return sections.filter((s): s is string => typeof s === "string" && s.length > 0).join("\n\n")
}

/* ---------- helpers: query / window ---------- */

function windowPhrase(context: AnswerContext): string {
  const q = asRecord(context.resolvedQuery)
  const w = asRecord(q.window)
  const label = stringField(w, "label")
  if (label === "today") return "今天"
  if (label === "yesterday") return "昨天"
  if (label === "this_week") return "本周"
  if (label === "last_week") return "上周"
  if (label === "this_month") return "本月"
  if (label === "last_month") return "上月"
  if (label === "all_available") return "当前清洗数据资产"
  const m = label.match(/^last_(\d+)_days$/)
  if (m) return `过去 ${m[1]} 天`
  return "当前窗口"
}

function fallbackPrefix(context: AnswerContext): string {
  if (context.fallbackReason === "max iterations reached")
    return "当前分析已达到最大循环次数，下面是基于已查询数据的部分结论。"
  if (context.fallbackReason === "max tool calls reached")
    return "当前分析已达到最大工具调用次数，下面是基于已查询数据的部分结论。"
  if (context.fallbackReason === "grounding retries exhausted")
    return "几次组织回答都没能把所有数字对齐到工具数据，下面只列出可确认的事实。"
  return context.fallbackReason ? `兜底状态：${context.fallbackReason}。` : ""
}

function friendlyResultRef(ref: string): string {
  if (ref.startsWith("match:")) return "知识与会话匹配结果"
  if (ref.startsWith("knowledge:")) return "知识规则检索结果"
  if (ref.startsWith("guidance:")) return "主管建议生成结果"
  return ref
}

function sourceLine(context: AnswerContext): string {
  const refs = uniqueStrings(context.resultRefs.map(friendlyResultRef))
  return refs.length > 0 ? `参考：${refs.join("、")}` : ""
}

/* ---------- helpers: evidence ---------- */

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

function evidenceCitation(evidence: Record<string, unknown>): string {
  const conversationId = firstStringField(evidence, ["conversationId", "conversation_id"])
  const turnId = firstStringField(evidence, ["turnId", "turn_id"])
  const agent = firstStringField(evidence, ["agent", "agentName", "agent_name"])
  const text = evidenceText(evidence) || firstStringField(evidence, ["rootCause", "root_cause"])
  const ref = [agent, conversationId, turnId ? `turn-${turnId.replace(/^turn-?/, "")}` : ""]
    .filter(Boolean)
    .join(" / ")
  if (!ref && !text) return ""
  if (!text) return ref
  return `${ref}「${redactSensitiveText(text)}」`
}

function speakerLabel(value: string): string {
  if (value === "agent") return "坐席"
  if (value === "customer") return "客户"
  if (value === "system") return "系统"
  return "片段"
}

function turnIndexFromRecord(record: Record<string, unknown>): number | null {
  const raw = record.turnIndex ?? record.turn_index
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null
}

function turnRefFromRecord(turn: Record<string, unknown>, fallbackConversationId = ""): string {
  const conversationId = firstStringField(turn, ["conversationId", "conversation_id"]) || fallbackConversationId
  const turnIndex = turnIndexFromRecord(turn)
  return conversationId && turnIndex !== null ? `turn:${conversationId}:${turnIndex}` : ""
}

function snippetFromTurn(turn: Record<string, unknown>, fallbackConversationId = ""): string {
  const text = firstStringField(turn, ["textMasked", "text_masked", "text", "utterance"])
  if (!text) return ""
  const speaker = speakerLabel(firstStringField(turn, ["speaker", "role"]))
  const ref = turnRefFromRecord(turn, fallbackConversationId)
  const suffix = ref ? `（${ref}）` : ""
  return `${speaker}：“${redactSensitiveText(compactReason(text, 90))}”${suffix}`
}

function evidenceRefCandidates(evidence: Record<string, unknown>): string[] {
  const refs = [
    firstStringField(evidence, ["id", "evidenceId", "evidence_id"]),
    firstStringField(evidence, ["turnId", "turn_id"]),
  ]
  const conversationId = firstStringField(evidence, ["conversationId", "conversation_id"])
  const turnIndex = turnIndexFromRecord(evidence)
  if (conversationId && turnIndex !== null) {
    refs.push(`turn:${conversationId}:${turnIndex}`)
    refs.push(`ev:${conversationId}:${turnIndex}`)
  }
  return uniqueStrings(refs)
}

function evidenceSnippet(evidence: Record<string, unknown>): string {
  const text = evidenceText(evidence)
  if (!text) return ""
  const speaker = speakerLabel(firstStringField(evidence, ["speaker", "role"]))
  const refs = evidenceRefCandidates(evidence)
  const suffix = refs[0] ? `（${refs[0]}）` : ""
  return `${speaker}：“${redactSensitiveText(compactReason(text, 90))}”${suffix}`
}

function compactReason(value: string, maxLength = 120): string {
  const normalized = value.replace(/\s+/g, " ").trim()
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength)}...`
}

function candidateWindowAgents(context: AnswerContext): Map<string, string> {
  const agents = new Map<string, string>()
  for (const item of context.evidenceSet ?? []) {
    const record = asRecord(item)
    const conversationId = firstStringField(record, ["conversationId", "conversation_id"])
    const agent = firstStringField(record, ["agent", "agentName", "agent_name"])
    if (conversationId && agent) agents.set(conversationId, agent)
  }
  for (const item of context.candidateConversationWindows ?? []) {
    const record = asRecord(item)
    const conversationId = firstStringField(record, ["conversationId", "conversation_id"])
    const agent = firstStringField(record, ["agent", "agentName", "agent_name"])
    if (conversationId && agent) agents.set(conversationId, agent)
  }
  return agents
}

function evidenceSnippetLookup(context: AnswerContext): Map<string, string> {
  const snippets = new Map<string, string>()
  for (const item of context.evidenceSet ?? []) {
    const record = asRecord(item)
    const snippet = evidenceSnippet(record)
    if (!snippet) continue
    for (const ref of evidenceRefCandidates(record)) snippets.set(ref, snippet)
  }

  for (const item of context.candidateConversationWindows ?? []) {
    const window = asRecord(item)
    const conversationId = firstStringField(window, ["conversationId", "conversation_id"])
    for (const turn of asArray(window.turns).map(asRecord)) {
      const ref = turnRefFromRecord(turn, conversationId)
      const snippet = snippetFromTurn(turn, conversationId)
      if (ref && snippet) snippets.set(ref, snippet)
    }
  }
  return snippets
}

function candidateWindowsByCheck(context: AnswerContext): Map<string, Record<string, unknown>[]> {
  const windows = new Map<string, Record<string, unknown>[]>()
  for (const item of context.candidateConversationWindows ?? []) {
    const record = asRecord(item)
    const conversationId = firstStringField(record, ["conversationId", "conversation_id"])
    const ruleId = firstStringField(record, ["matchedRuleId", "matched_rule_id", "ruleId", "rule_id"]).replace(/^rule:/, "")
    if (!conversationId) continue
    const keys = [`${conversationId}:*`]
    if (ruleId) keys.push(`${conversationId}:${ruleId}`)
    for (const key of keys) windows.set(key, [...(windows.get(key) ?? []), record])
  }
  return windows
}

function fallbackSnippetsForCheck(
  check: Record<string, unknown>,
  windows: Map<string, Record<string, unknown>[]>
): string[] {
  const conversationId = firstStringField(check, ["conversationId", "conversation_id"])
  const ruleId = firstStringField(check, ["ruleId", "rule_id"]).replace(/^rule:/, "")
  const matches = [
    ...(windows.get(`${conversationId}:${ruleId}`) ?? []),
    ...(windows.get(`${conversationId}:*`) ?? []),
  ]
  const turns = matches.flatMap((window) => {
    const fallbackConversationId = firstStringField(window, ["conversationId", "conversation_id"])
    return asArray(window.turns).map(asRecord).map((turn) => ({ turn, fallbackConversationId }))
  })
  const agentSnippets = turns
    .filter(({ turn }) => firstStringField(turn, ["speaker", "role"]) === "agent")
    .map(({ turn, fallbackConversationId }) => snippetFromTurn(turn, fallbackConversationId))
    .filter(Boolean)
  const otherSnippets = turns
    .filter(({ turn }) => firstStringField(turn, ["speaker", "role"]) !== "agent")
    .map(({ turn, fallbackConversationId }) => snippetFromTurn(turn, fallbackConversationId))
    .filter(Boolean)
  return uniqueStrings([...agentSnippets, ...otherSnippets]).slice(0, 2)
}

function reviewSnippetsForCheck(
  context: AnswerContext,
  check: Record<string, unknown>,
  mergedEvidenceRefs: string[],
  snippetLookup: Map<string, string>,
  windows: Map<string, Record<string, unknown>[]>
): string {
  const refSnippets = mergedEvidenceRefs
    .map((ref) => snippetLookup.get(ref) ?? "")
    .filter(Boolean)
  const fallbackSnippets = refSnippets.length > 0 ? [] : fallbackSnippetsForCheck(check, windows)
  const snippets = uniqueStrings([...refSnippets, ...fallbackSnippets]).slice(0, 2)
  return snippets.length > 0 ? `；可先看：${snippets.join("；")}` : ""
}

function friendlyRuleLabel(ruleId: string): string {
  const normalized = ruleId.replace(/^rule:/, "").replace(/_/g, " ").toLowerCase()
  if (normalized.includes("account") && normalized.includes("disclosure")) return "账号信息披露与身份确认"
  if (normalized.includes("identity") || normalized.includes("verification")) return "身份确认"
  if (normalized.includes("privacy")) return "隐私保护"
  if (normalized.includes("warranty")) return "保修建单信息"
  if (normalized.includes("escalation")) return "升级处理"
  if (normalized.includes("sentiment") || normalized.includes("empathy")) return "客户情绪安抚"
  return "相关服务规范"
}

function friendlyRuleReviewHint(ruleId: string): string {
  const label = friendlyRuleLabel(ruleId)
  if (label.includes("账号信息披露")) return "重点看是否在身份确认不足时披露了账号、订单、保修或服务历史等信息"
  if (label.includes("身份确认")) return "重点看是否先完成必要身份确认，再继续处理敏感信息"
  if (label.includes("隐私保护")) return "重点看是否正确处理隐私请求，并避免不必要的信息披露"
  if (label.includes("保修")) return "重点看建单信息、产品信息和客户联系方式是否完整"
  if (label.includes("升级")) return "重点看升级、回拨和主管介入承诺是否清楚"
  if (label.includes("情绪")) return "重点看是否及时安抚客户情绪，并给出清晰下一步"
  return "重点看完整对话和工单记录是否符合对应服务要求"
}

function ruleCheckReviewBlock(context: AnswerContext): string {
  const ruleChecks = (context.ruleChecks ?? []).map(asRecord).filter((record) => Object.keys(record).length > 0)
  if (ruleChecks.length === 0) return ""

  const confirmed = ruleChecks.filter((check) => stringField(check, "status") === "violation")
  if (confirmed.length > 0) return ""

  const candidateMap = new Map<string, { check: Record<string, unknown>; evidenceRefs: string[] }>()
  for (const check of ruleChecks.filter((item) => stringField(item, "status") === "insufficient_evidence")) {
    const conversationId = firstStringField(check, ["conversationId", "conversation_id"])
    const ruleId = firstStringField(check, ["ruleId", "rule_id"]).replace(/^rule:/, "")
    const key = `${conversationId || "unknown"}:${ruleId || "unknown"}`
    const current = candidateMap.get(key)
    candidateMap.set(key, {
      check: current?.check ?? check,
      evidenceRefs: uniqueStrings([...(current?.evidenceRefs ?? []), ...stringArrayField(check, "evidenceRefs")]),
    })
  }
  const candidates = Array.from(candidateMap.values()).slice(0, 5)
  if (candidates.length === 0) return ""

  const agents = candidateWindowAgents(context)
  const snippets = evidenceSnippetLookup(context)
  const windows = candidateWindowsByCheck(context)
  const lines = candidates.map(({ check, evidenceRefs }) => {
    const conversationId = firstStringField(check, ["conversationId", "conversation_id"])
    const ruleId = firstStringField(check, ["ruleId", "rule_id"]).replace(/^rule:/, "")
    const agent = agents.get(conversationId)
    const label = friendlyRuleLabel(ruleId)
    const hint = compactReason(friendlyRuleReviewHint(ruleId))
    const subject = [agent, conversationId, label].filter(Boolean).join(" / ")
    const snippetText = reviewSnippetsForCheck(context, check, evidenceRefs, snippets, windows)
    return `- ${subject || "候选窗口"}：目前只能作为复核线索，建议人工抽查；${hint}${snippetText}`
  })

  return [
    "当前没有已确认违规，暂时不能直接判断“哪个最严重”。建议先把以下候选风险窗口交给主管抽查：",
    lines.join("\n"),
    "抽查重点：核对完整对话、工单字段、身份核实记录，以及是否披露账户、订单、保修、服务历史等受保护信息。",
  ].join("\n")
}

/* ---------- data-request templates (kept: these explain missing data, not intent) ---------- */

function syncFailedTemplate(context: AnswerContext): string {
  const r = context.dataRequest
  const needed = r?.neededData?.length
    ? r.neededData.join("、")
    : context.missingData.join("、") || "数据接口、样例文件或字段说明"
  const email = r?.email || r?.sendTo || "Albert@cicada-speech.com"
  return joinSections([
    fallbackPrefix(context),
    "当前数据源暂时无法同步。",
    `需要补：${needed}。`,
    `请发送到 ${email}。`,
  ])
}

function unavailableTemplate(context: AnswerContext): string {
  const r = context.dataRequest
  const needed = r?.neededData?.length
    ? r.neededData.join("、")
    : context.missingData.join("、") || "会话列表、会话详情、FRT 报表"
  const email = r?.email || r?.sendTo || "Albert@cicada-speech.com"
  return joinSections([
    fallbackPrefix(context),
    `${windowPhrase(context)}暂时不能给出可靠结论。`,
    `需要补：${needed}。`,
    `请发送到 ${email}。`,
  ])
}

/* ---------- fallback fact list ---------- */

function factLineFromGroundedFact(fact: GroundedFact): string {
  if (fact.kind === "percent") {
    const n = typeof fact.value === "number" ? fact.value : Number(fact.value)
    return Number.isFinite(n) ? `${fact.label}：${formatPercent(n)}` : ""
  }
  if (fact.kind === "number") {
    const n = typeof fact.value === "number" ? fact.value : Number(fact.value)
    return Number.isFinite(n) ? `${fact.label}：${n}` : ""
  }
  return `${fact.label}：${String(fact.value)}`
}

// 纯兜底事实清单：不猜意图、不分模板。优先用工具预算好的 naturalSummary，
// 否则列 groundedFacts + 证据样例 + 来源。仅在 LLM 回答彻底不可用时触发。
function factListTemplate(context: AnswerContext): string {
  const naturalSummaries = (context.naturalSummaries ?? []).map((s) => s.trim()).filter(Boolean)
  const summaryBlock = naturalSummaries.length > 0 ? naturalSummaries.join("\n") : ""
  const reviewBlock = ruleCheckReviewBlock(context)

  const groundedFacts = context.groundedFacts ?? []
  const factLines =
    summaryBlock.length === 0
      ? uniqueStrings(groundedFacts.map(factLineFromGroundedFact)).slice(0, 12).map((l) => `- ${l}`)
      : []
  const factBlock = factLines.length > 0 ? factLines.join("\n") : ""

  const evidenceRows = (context.evidenceSet ?? []).map(asRecord).filter((r) => Object.keys(r).length > 0)
  const evidenceLines =
    summaryBlock.length === 0 && factBlock.length === 0 && evidenceRows.length > 0
      ? evidenceRows
          .slice(0, 5)
          .map((row) => evidenceCitation(row))
          .filter(Boolean)
          .map((c) => `- ${c}`)
      : []
  const evidenceBlock = evidenceLines.length > 0 ? evidenceLines.join("\n") : ""

  const hasAnything = summaryBlock || factBlock || evidenceBlock || reviewBlock
  const head = hasAnything ? "基于已查询到的数据，可确认的事实如下：" : ""
  const emptyNote = hasAnything
    ? ""
    : `${windowPhrase(context)}没有取到可用于作答的结构化数据。请确认数据是否已清洗入库，或换一个角度提问。`

  return joinSections([
    fallbackPrefix(context),
    head,
    summaryBlock,
    factBlock,
    evidenceBlock,
    reviewBlock,
    emptyNote,
    sourceLine(context),
  ])
}

/* ---------- entrypoint ----------

   composeAnswer is a FALLBACK only. The normal path returns the LLM's own
   grounded answer (see graph.ts final_answer). This runs when:
   - the data source failed / is unavailable, or
   - grounding retries were exhausted, or
   - the runtime hit a hard fallback (provider error / loop cap).
   It does not infer question intent or pick per-intent templates. */
export function composeAnswer(context: AnswerContext): string {
  if (context.dataStatus === "sync_failed" || context.metricStatus === "sync_failed") {
    return syncFailedTemplate(context)
  }
  if (context.dataStatus === "unavailable" || context.metricStatus === "unavailable") {
    return unavailableTemplate(context)
  }
  return factListTemplate(context)
}
