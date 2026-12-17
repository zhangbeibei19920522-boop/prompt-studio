import { readFile, stat } from "node:fs/promises"
import { resolve } from "node:path"
import type {
  KnowledgeEvidenceEngineProvider,
  ToolLayerInput,
  ToolLayerProviderResult,
} from "@/lib/sentiment-agent/tool-layer"
import type { AiProvider, ChatMessage } from "@/types/ai"
import { compileRuleCardFromAsset } from "./rule-card-compiler"
import { searchWikiGrepProvider } from "./wiki-grep-provider"
import { tokenizeKnowledgeQuery, translateQueryToEnglishTerms } from "./wiki-grep-provider"
import type {
  CandidateConversationWindow,
  ConversationTurn,
  EvidenceSnippet,
  KnowledgeEvidenceLink,
  KnowledgeHit,
  KnowledgeMatch,
  RuleCard,
  RuleCardRetrievalResult,
  RuleCheckResult,
  SupervisorGuidanceItem,
} from "./types"

const DEFAULT_WIKI_ROOT_DIR = "docs/Sentiment analysis Agent/knowledge-wiki"
const DEFAULT_RULE_CARDS_JSONL_PATH = "docs/Sentiment analysis Agent/rule-cards/rule-cards.jsonl"
const GENERIC_SCENARIO_TAGS = new Set(["negative_sentiment"])
const DEFAULT_CANDIDATE_WINDOW_LIMIT = 12
const MAX_CANDIDATE_WINDOW_LIMIT = 30
const DEFAULT_RULE_CHECK_CONCURRENCY = 4
const MAX_RULE_CHECK_CONCURRENCY = 8

interface CreateKnowledgeEvidenceEngineProviderOptions {
  wikiRootDir?: string
  ruleCardsJsonlPath?: string
  ruleCheckProvider?: AiProvider
  ruleCheckConcurrency?: number
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value === null || value === undefined) return []
  return [value]
}

function toStringArray(value: unknown): string[] {
  return asArray(value)
    .map((item) => typeof item === "string" ? item : null)
    .filter((item): item is string => Boolean(item))
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
}

function toLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function toBoundedLimit(value: unknown, fallback: number, max: number): number {
  return Math.min(max, toLimit(value, fallback))
}

function boundedConcurrency(value: unknown, fallback: number, max: number): number {
  return Math.min(max, toLimit(value, fallback))
}

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string" && value.trim()) return value
  }
  return undefined
}

function normalizeTag(tag: string): string {
  return tag.toLowerCase().trim()
}

function overlap(left: string[], right: string[]): string[] {
  const rightSet = new Set(right.map(normalizeTag))
  return Array.from(new Set(left.map(normalizeTag).filter((item) => rightSet.has(item))))
}

function scoreText(text: string | undefined, terms: string[], weight: number): { score: number; matched: string[] } {
  if (!text) return { score: 0, matched: [] }
  const lower = text.toLowerCase()
  const matched = terms.filter((term) => lower.includes(term.toLowerCase()))
  return { score: matched.length * weight, matched }
}

function parseEvidence(value: unknown, index: number): EvidenceSnippet {
  const record = asRecord(value)
  const evidenceId = pickString(record, ["evidenceId", "id", "evidence_id"]) ?? `evidence:${index + 1}`
  const text = pickString(record, ["text", "snippet", "utterance"]) ?? ""

  return {
    evidenceId,
    conversationId: pickString(record, ["conversationId", "conversation_id"]),
    turnId: pickString(record, ["turnId", "turn_id"]),
    speaker: pickString(record, ["speaker", "role"]),
    agent: pickString(record, ["agent", "agentName", "agent_name"]),
    text,
    contextSummary: pickString(record, ["contextSummary", "context_summary"]),
    riskTags: [
      ...toStringArray(record.riskTags),
      ...toStringArray(record.risk_tags),
    ],
    causeTags: [
      ...toStringArray(record.causeTags),
      ...toStringArray(record.cause_tags),
    ],
    scenarioTags: [
      ...toStringArray(record.scenarioTags),
      ...toStringArray(record.scenario_tags),
    ],
  }
}

function deriveRuleCardFromHit(hit: KnowledgeHit): RuleCard {
  const compiled = compileRuleCardFromAsset(hit)
  return {
    ...compiled,
    evidenceSearchHints: uniqueStrings([
      ...compiled.evidenceSearchHints,
      ...hit.matchedTerms,
    ]),
  }
}

function buildRuleRetrieval(hit: KnowledgeHit, ruleCard: RuleCard): RuleCardRetrievalResult {
  return {
    ruleId: ruleCard.ruleId,
    title: ruleCard.title,
    businessArea: ruleCard.businessArea,
    score: hit.relevanceScore,
    matchLane: "bm25",
    matchedTerms: hit.matchedTerms,
    reason: hit.matchedTerms.length > 0
      ? `Matched RuleCard evidence hints: ${hit.matchedTerms.slice(0, 8).join(", ")}.`
      : "Matched by knowledge asset relevance.",
  }
}

async function loadRuleCardsJsonl(path: string | undefined): Promise<RuleCard[]> {
  if (!path) return []
  const exists = await stat(path).catch(() => null)
  if (!exists?.isFile()) return []

  const content = await readFile(path, "utf8")
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as RuleCard]
      } catch {
        return []
      }
    })
    .filter((ruleCard) => typeof ruleCard.ruleId === "string" && typeof ruleCard.title === "string")
}

function queryTermsForRuleCardSearch(input: ToolLayerInput): string[] {
  const query = buildSearchQuery(input)
  return uniqueStrings([
    ...tokenizeKnowledgeQuery(query),
    ...translateQueryToEnglishTerms(query),
    ...toStringArray(input.categories),
    ...toStringArray(input.category),
    ...toStringArray(input.risk_tags),
    ...toStringArray(input.riskTags),
    ...toStringArray(input.scenario_tags),
    ...toStringArray(input.scenarioTags),
  ]).map(normalizeTag)
}

function ruleCardAllowedByInput(ruleCard: RuleCard, input: ToolLayerInput): boolean {
  const categories = [
    ...toStringArray(input.categories),
    ...toStringArray(input.category),
  ].map(normalizeTag)
  if (categories.length === 0) return true
  return categories.some((category) => normalizeTag(ruleCard.businessArea).startsWith(category))
}

function hitFromRuleCard(ruleCard: RuleCard, score: number, matchedTerms: string[]): KnowledgeHit {
  const category = ruleCard.businessArea.split(".")[0] || "general"
  const scenario = ruleCard.businessArea.split(".").slice(1).join(".")
  return attachRuleCard({
    knowledgeId: ruleCard.sourceKnowledgeId,
    sourceDoc: undefined,
    sourceSection: ruleCard.sourceSection,
    sourcePage: ruleCard.sourcePage,
    category,
    title: ruleCard.title,
    aliases: [],
    searchTerms: ruleCard.evidenceSearchHints,
    summary: ruleCard.whenApplies[0],
    ruleText: ruleCard.whenApplies[0],
    doActions: ruleCard.compliantBehavior,
    avoidActions: ruleCard.violationBehavior,
    trainingTopic: ruleCard.title,
    riskTags: [],
    scenarioTags: scenario ? [scenario] : [],
    applicableScope: [],
    sourceFile: ruleCard.sourceFile ?? ruleCard.sourceKnowledgeId,
    body: [
      ...ruleCard.whenApplies,
      ...ruleCard.compliantBehavior,
      ...ruleCard.violationBehavior,
      ...ruleCard.evidenceSearchHints,
    ].join("\n"),
    provider: "rule_card_jsonl",
    matchedTerms,
    snippet: [
      ruleCard.whenApplies[0],
      ruleCard.compliantBehavior[0],
      ruleCard.violationBehavior[0],
    ].filter(Boolean).join(" "),
    relevanceScore: Math.round(Math.min(1, score / 30) * 100) / 100,
    ruleCard,
  })
}

function searchRuleCards(ruleCards: RuleCard[], input: ToolLayerInput): KnowledgeHit[] {
  const terms = queryTermsForRuleCardSearch(input)
  if (terms.length === 0) return []

  const limit = toLimit(input.limit, 5)
  return ruleCards
    .filter((ruleCard) => ruleCardAllowedByInput(ruleCard, input))
    .map((ruleCard) => {
      const fields = [
        scoreText(`${ruleCard.title} ${ruleCard.businessArea}`, terms, 5),
        scoreText(ruleCard.evidenceSearchHints.join(" "), terms, 4),
        scoreText([...ruleCard.whenApplies, ...ruleCard.compliantBehavior, ...ruleCard.violationBehavior].join(" "), terms, 2),
      ]
      const score = fields.reduce((sum, field) => sum + field.score, 0)
      const matchedTerms = uniqueStrings(fields.flatMap((field) => field.matched))
      return { ruleCard, score, matchedTerms }
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score
      return left.ruleCard.title.localeCompare(right.ruleCard.title)
    })
    .slice(0, limit)
    .map((item) => hitFromRuleCard(item.ruleCard, item.score, item.matchedTerms))
}

function attachRuleCard(hit: KnowledgeHit): KnowledgeHit {
  const ruleCard = hit.ruleCard ?? deriveRuleCardFromHit(hit)
  return {
    ...hit,
    ruleCard,
    ruleRetrieval: hit.ruleRetrieval ?? buildRuleRetrieval(hit, ruleCard),
  }
}

function parseKnowledgeHit(value: unknown): KnowledgeHit | null {
  const record = asRecord(value)
  const knowledgeId = pickString(record, ["knowledgeId", "knowledge_id", "id"])
  const title = pickString(record, ["title"])
  if (!knowledgeId || !title) return null

  const hit: KnowledgeHit = {
    knowledgeId,
    title,
    category: pickString(record, ["category"]),
    sourceDoc: pickString(record, ["sourceDoc", "source_doc"]),
    sourceSection: pickString(record, ["sourceSection", "source_section"]),
    sourcePage: typeof record.sourcePage === "number"
      ? record.sourcePage
      : typeof record.source_page === "number"
        ? record.source_page
        : undefined,
    sourceFile: pickString(record, ["sourceFile", "source_file"]) ?? knowledgeId,
    aliases: [
      ...toStringArray(record.aliases),
    ],
    searchTerms: [
      ...toStringArray(record.searchTerms),
      ...toStringArray(record.search_terms),
    ],
    summary: pickString(record, ["summary"]),
    ruleText: pickString(record, ["ruleText", "rule_text"]),
    doActions: [
      ...toStringArray(record.doActions),
      ...toStringArray(record.do_actions),
    ],
    avoidActions: [
      ...toStringArray(record.avoidActions),
      ...toStringArray(record.avoid_actions),
    ],
    trainingTopic: pickString(record, ["trainingTopic", "training_topic", "topic"]),
    riskTags: [
      ...toStringArray(record.riskTags),
      ...toStringArray(record.risk_tags),
    ],
    scenarioTags: [
      ...toStringArray(record.scenarioTags),
      ...toStringArray(record.scenario_tags),
    ],
    applicableScope: [
      ...toStringArray(record.applicableScope),
      ...toStringArray(record.applicable_scope),
    ],
    version: pickString(record, ["version"]),
    confidence: pickString(record, ["confidence"]),
    body: pickString(record, ["body", "snippet"]) ?? "",
    provider: "wiki_grep",
    matchedTerms: [
      ...toStringArray(record.matchedTerms),
      ...toStringArray(record.matched_terms),
    ],
    snippet: pickString(record, ["snippet"]) ?? "",
    relevanceScore: typeof record.relevanceScore === "number"
      ? record.relevanceScore
      : typeof record.relevance_score === "number"
        ? record.relevance_score
        : 0,
  }
  return attachRuleCard(hit)
}

function collectInputKnowledgeHits(input: ToolLayerInput): KnowledgeHit[] {
  const value = input.knowledge_hits ?? input.knowledgeHits ?? input.knowledge
  return asArray(value).map(parseKnowledgeHit).filter((hit): hit is KnowledgeHit => Boolean(hit))
}

function collectInputEvidence(input: ToolLayerInput): EvidenceSnippet[] {
  const value = input.evidence_set ?? input.evidenceSet ?? input.evidence
  return asArray(value).map(parseEvidence)
}

function numberField(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return undefined
}

function normalizeSpeaker(value: unknown): ConversationTurn["speaker"] {
  const speaker = typeof value === "string" ? value.trim().toLowerCase() : ""
  if (["customer", "user", "client"].includes(speaker)) return "customer"
  if (["agent", "assistant", "support"].includes(speaker)) return "agent"
  if (speaker === "system") return "system"
  return "unknown"
}

function parseConversationTurn(value: unknown, conversationId: string, fallbackIndex: number): ConversationTurn | null {
  const record = asRecord(value)
  const textMasked = pickString(record, ["textMasked", "text_masked", "text", "snippet", "utterance"])
  if (!textMasked) return null
  const turnIndex = numberField(record, ["turnIndex", "turn_index", "index"]) ?? fallbackIndex
  return {
    conversationId,
    turnIndex,
    speaker: normalizeSpeaker(record.speaker ?? record.role),
    textMasked,
    timestamp: pickString(record, ["timestamp", "time", "timeRaw", "time_raw"]),
  }
}

function collectInputConversationWindows(input: ToolLayerInput, evidenceSet: EvidenceSnippet[]): Array<{
  conversationId: string
  agent?: string
  turns: ConversationTurn[]
}> {
  const explicit = [
    ...asArray(input.conversation_windows),
    ...asArray(input.conversationWindows),
    ...asArray(input.conversations),
    ...asArray(input.conversation_details),
    ...asArray(input.conversationDetails),
  ]

  const parsed = explicit.flatMap((value) => {
    const record = asRecord(value)
    const conversationId = pickString(record, ["conversationId", "conversation_id", "id"])
    if (!conversationId) return []
    const turns = asArray(record.turns)
      .map((turn, index) => parseConversationTurn(turn, conversationId, index))
      .filter((turn): turn is ConversationTurn => Boolean(turn))
      .sort((left, right) => left.turnIndex - right.turnIndex)
    return turns.length > 0
      ? [{ conversationId, agent: pickString(record, ["agent", "agentName", "agent_name"]), turns }]
      : []
  })

  if (parsed.length > 0) return parsed

  return evidenceSet
    .filter((evidence) => evidence.text.trim().length > 0)
    .map((evidence, index) => {
      const conversationId = evidence.conversationId ?? evidence.evidenceId
      return {
        conversationId,
        agent: evidence.agent,
        turns: [{
          conversationId,
          turnIndex: index,
          speaker: normalizeSpeaker(evidence.speaker),
          textMasked: evidence.text,
        }],
      }
    })
}

function buildSearchQuery(input: ToolLayerInput): string {
  const query = typeof input.query === "string" ? input.query : ""
  const evidenceTerms = [
    ...toStringArray(input.evidence_terms),
    ...toStringArray(input.evidenceTerms),
  ].join(" ")
  return [query, evidenceTerms].filter(Boolean).join(" ").trim()
}

function termMatchesText(text: string, term: string): boolean {
  const normalizedText = text.toLowerCase()
  const normalizedTerm = term.toLowerCase().replace(/_/g, " ").trim()
  if (!normalizedTerm || normalizedTerm.length < 2) return false
  if (normalizedText.includes(normalizedTerm)) return true
  if (!/[\s-]/.test(normalizedTerm)) return false
  return normalizedTerm
    .split(/[\s-]+/)
    .filter((part) => part.length > 2)
    .some((part) => normalizedText.includes(part))
}

function matchRuleTerms(turn: ConversationTurn, ruleCard: RuleCard): string[] {
  return uniqueStrings(ruleCard.evidenceSearchHints.filter((term) => termMatchesText(turn.textMasked, term)))
}

function windowScore(matchedTerms: string[], ruleCard: RuleCard, anchorSpeaker: ConversationTurn["speaker"]): number {
  const severityWeight = ruleCard.severity === "high" ? 3 : ruleCard.severity === "medium" ? 2 : 1
  const speakerWeight = anchorSpeaker === "agent" ? 1 : 0
  return matchedTerms.length * 2 + severityWeight + speakerWeight
}

function buildRawCandidateWindows(
  ruleCard: RuleCard,
  conversation: { conversationId: string; turns: ConversationTurn[] },
  beforeTurns = 5,
  afterTurns = 3
): CandidateConversationWindow[] {
  const windows: CandidateConversationWindow[] = []
  for (const turn of conversation.turns) {
    const matchedTerms = matchRuleTerms(turn, ruleCard)
    if (matchedTerms.length === 0) continue
    const startTurnIndex = Math.max(
      conversation.turns[0]?.turnIndex ?? 0,
      turn.turnIndex - beforeTurns
    )
    const endTurnIndex = Math.min(
      conversation.turns.at(-1)?.turnIndex ?? turn.turnIndex,
      turn.turnIndex + afterTurns
    )
    const turns = conversation.turns.filter((item) => item.turnIndex >= startTurnIndex && item.turnIndex <= endTurnIndex)
    windows.push({
      windowId: `window:${ruleCard.sourceKnowledgeId}:${conversation.conversationId}:${turn.turnIndex}`,
      conversationId: conversation.conversationId,
      matchedRuleId: ruleCard.ruleId,
      anchorTurnIndex: turn.turnIndex,
      startTurnIndex,
      endTurnIndex,
      matchedTerms,
      score: windowScore(matchedTerms, ruleCard, turn.speaker),
      turns,
    })
  }
  return windows
}

function mergeCandidateWindows(windows: CandidateConversationWindow[]): CandidateConversationWindow[] {
  const grouped = new Map<string, CandidateConversationWindow[]>()
  for (const window of windows) {
    const key = `${window.matchedRuleId}:${window.conversationId}`
    grouped.set(key, [...(grouped.get(key) ?? []), window])
  }

  const merged: CandidateConversationWindow[] = []
  for (const group of grouped.values()) {
    const sorted = [...group].sort((left, right) => {
      if (left.startTurnIndex !== right.startTurnIndex) return left.startTurnIndex - right.startTurnIndex
      return left.anchorTurnIndex - right.anchorTurnIndex
    })
    let current: CandidateConversationWindow | null = null
    for (const candidate of sorted) {
      if (!current) {
        current = candidate
        continue
      }
      if (candidate.startTurnIndex <= current.endTurnIndex + 1) {
        current = {
          ...current,
          endTurnIndex: Math.max(current.endTurnIndex, candidate.endTurnIndex),
          matchedTerms: uniqueStrings([...current.matchedTerms, ...candidate.matchedTerms]),
          score: current.score + candidate.score,
          turns: Array.from(
            new Map(
              [...current.turns, ...candidate.turns]
                .sort((left, right) => left.turnIndex - right.turnIndex)
                .map((turn) => [turn.turnIndex, turn])
            ).values()
          ),
        }
        continue
      }
      merged.push(current)
      current = candidate
    }
    if (current) merged.push(current)
  }

  return merged.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    return left.windowId.localeCompare(right.windowId)
  })
}

function buildCandidateConversationWindows(
  ruleCards: RuleCard[],
  conversations: Array<{ conversationId: string; turns: ConversationTurn[] }>
): CandidateConversationWindow[] {
  const raw = ruleCards.flatMap((ruleCard) => (
    conversations.flatMap((conversation) => buildRawCandidateWindows(ruleCard, conversation))
  ))
  return mergeCandidateWindows(raw)
}

function candidateWindowLimit(input: ToolLayerInput): number {
  return toBoundedLimit(
    input.candidate_window_limit
      ?? input.candidateWindowLimit
      ?? input.max_candidate_windows
      ?? input.maxCandidateWindows
      ?? input.window_limit
      ?? input.windowLimit,
    DEFAULT_CANDIDATE_WINDOW_LIMIT,
    MAX_CANDIDATE_WINDOW_LIMIT
  )
}

function evidenceRefsForWindow(window: CandidateConversationWindow): string[] {
  return window.turns.map((turn) => `turn:${turn.conversationId}:${turn.turnIndex}`)
}

function turnRef(turn: ConversationTurn): string {
  return `turn:${turn.conversationId}:${turn.turnIndex}`
}

function preliminaryRuleCheck(
  ruleCard: RuleCard,
  window: CandidateConversationWindow
): RuleCheckResult {
  return {
    ruleId: ruleCard.ruleId,
    conversationId: window.conversationId,
    status: "insufficient_evidence",
    evidenceRefs: evidenceRefsForWindow(window),
    matchedBehaviors: window.matchedTerms,
    missingBehaviors: uniqueStrings([
      ...ruleCard.whenApplies,
      ...ruleCard.compliantBehavior,
      ...ruleCard.violationBehavior,
    ]).slice(0, 8),
    reason: "Candidate window matched RuleCard evidence hints, but a conservative LLM rule check is required before marking violation or compliance.",
    confidence: Math.min(0.6, Math.round((0.25 + window.score * 0.03) * 100) / 100),
  }
}

function buildRuleChecks(ruleCards: RuleCard[], windows: CandidateConversationWindow[]): RuleCheckResult[] {
  const ruleById = new Map(ruleCards.map((ruleCard) => [ruleCard.ruleId, ruleCard]))
  return windows.flatMap((window) => {
    const ruleCard = ruleById.get(window.matchedRuleId)
    return ruleCard ? [preliminaryRuleCheck(ruleCard, window)] : []
  })
}

function buildRuleCheckMessages(ruleCard: RuleCard, window: CandidateConversationWindow): ChatMessage[] {
  const transcript = window.turns.map((turn) => {
    const speaker = turn.speaker === "customer" ? "CUSTOMER" : turn.speaker === "agent" ? "AGENT" : turn.speaker.toUpperCase()
    return `[${turnRef(turn)}] ${speaker}: ${turn.textMasked}`
  }).join("\n")

  return [
    {
      role: "system",
      content: [
        "You are a conservative customer-service QA judge.",
        "Check whether a candidate conversation window violates, complies with, does not apply to, or lacks evidence for one RuleCard.",
        "Do not infer facts outside the provided turns. Do not mark violation unless the rule clearly applies and the evidence is explicit.",
        "Return only valid JSON with no markdown.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Rule title: ${ruleCard.title}`,
        `Rule id: ${ruleCard.ruleId}`,
        `Business area: ${ruleCard.businessArea}`,
        "",
        "When applies:",
        ruleCard.whenApplies.map((item) => `- ${item}`).join("\n") || "- Not specified",
        "",
        "Compliant behavior:",
        ruleCard.compliantBehavior.map((item) => `- ${item}`).join("\n") || "- Not specified",
        "",
        "Violation behavior:",
        ruleCard.violationBehavior.map((item) => `- ${item}`).join("\n") || "- Not specified",
        "",
        "Candidate conversation window:",
        transcript,
        "",
        "Judging rules:",
        "- Cite only turn refs that appear in the candidate conversation window.",
        "- If both compliant and suspicious violation behaviors appear, explain their chronological order in the reason.",
        "- If chronological order is unclear, return insufficient_evidence instead of violation.",
        "",
        "Return JSON with this exact shape:",
        "{",
        '  "status": "violation | compliant | not_applicable | insufficient_evidence",',
        '  "evidenceRefs": ["turn:<conversationId>:<turnIndex>"],',
        '  "matchedBehaviors": ["specific behavior found"],',
        '  "missingBehaviors": ["important behavior not seen"],',
        '  "reason": "short evidence-grounded explanation",',
        '  "confidence": 0.0',
        "}",
      ].join("\n"),
    },
  ]
}

function extractJsonPayload(text: string): string {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced?.[1]) return fenced[1].trim()
  const first = trimmed.indexOf("{")
  const last = trimmed.lastIndexOf("}")
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1)
  return trimmed
}

function parseRuleCheckResult(
  responseText: string,
  ruleCard: RuleCard,
  window: CandidateConversationWindow
): RuleCheckResult {
  const fallback = preliminaryRuleCheck(ruleCard, window)
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJsonPayload(responseText))
  } catch {
    return fallback
  }
  const record = asRecord(parsed)
  const status = typeof record.status === "string" ? record.status : ""
  if (!["violation", "compliant", "not_applicable", "insufficient_evidence"].includes(status)) {
    return fallback
  }
  const validEvidenceRefs = new Set(evidenceRefsForWindow(window))
  const evidenceRefs = uniqueStrings(toStringArray(record.evidenceRefs))
    .filter((ref) => validEvidenceRefs.has(ref))
  if (evidenceRefs.length === 0) return fallback

  const confidence = typeof record.confidence === "number" && Number.isFinite(record.confidence)
    ? Math.min(1, Math.max(0, record.confidence))
    : fallback.confidence

  return {
    ruleId: ruleCard.ruleId,
    conversationId: window.conversationId,
    status: status as RuleCheckResult["status"],
    evidenceRefs,
    matchedBehaviors: toStringArray(record.matchedBehaviors),
    missingBehaviors: toStringArray(record.missingBehaviors),
    reason: typeof record.reason === "string" && record.reason.trim() ? record.reason.trim() : fallback.reason,
    confidence,
  }
}

async function judgeRuleChecks(
  provider: AiProvider | undefined,
  ruleCards: RuleCard[],
  windows: CandidateConversationWindow[],
  abortSignal?: AbortSignal,
  concurrency = DEFAULT_RULE_CHECK_CONCURRENCY
): Promise<RuleCheckResult[]> {
  if (!provider) return buildRuleChecks(ruleCards, windows)

  const ruleById = new Map(ruleCards.map((ruleCard) => [ruleCard.ruleId, ruleCard]))
  const results: Array<RuleCheckResult | null> = new Array(windows.length).fill(null)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), windows.length)

  async function worker(): Promise<void> {
    while (nextIndex < windows.length) {
      const index = nextIndex
      nextIndex += 1
      const window = windows[index]
      const ruleCard = ruleById.get(window.matchedRuleId)
      if (!ruleCard) continue
      try {
        const response = await provider.chat(buildRuleCheckMessages(ruleCard, window), {
          temperature: 0,
          maxTokens: 1000,
          signal: abortSignal,
        })
        results[index] = parseRuleCheckResult(response, ruleCard, window)
      } catch {
        results[index] = preliminaryRuleCheck(ruleCard, window)
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results.filter((result): result is RuleCheckResult => Boolean(result))
}

function buildMatchesFromRuleChecks(
  hits: KnowledgeHit[],
  ruleChecks: RuleCheckResult[]
): { matches: KnowledgeMatch[]; links: KnowledgeEvidenceLink[] } {
  const hitByRuleId = new Map(hits.map((hit) => [hit.ruleCard?.ruleId ?? `rule:${hit.knowledgeId}`, hit]))
  const grouped = new Map<string, RuleCheckResult[]>()
  for (const check of ruleChecks.filter((item) => item.status === "violation")) {
    grouped.set(check.ruleId, [...(grouped.get(check.ruleId) ?? []), check])
  }

  const matches: KnowledgeMatch[] = []
  const links: KnowledgeEvidenceLink[] = []
  for (const [ruleId, checks] of grouped.entries()) {
    const hit = hitByRuleId.get(ruleId)
    if (!hit) continue
    const evidenceRefs = uniqueStrings(checks.flatMap((check) => check.evidenceRefs))
    matches.push({
      knowledgeId: hit.knowledgeId,
      title: hit.title,
      category: hit.category,
      sourceDoc: hit.sourceDoc,
      sourceFile: hit.sourceFile,
      matchedRules: [hit.ruleText ?? hit.summary ?? hit.title].filter(Boolean),
      serviceGaps: uniqueStrings(checks.flatMap((check) => check.matchedBehaviors)).slice(0, 8),
      trainingTopic: hit.trainingTopic,
      evidenceRefs,
      confidence: Math.max(...checks.map((check) => check.confidence)),
    })
    for (const check of checks) {
      links.push({
        linkId: `link:${hit.knowledgeId}:${check.conversationId}`,
        knowledgeId: hit.knowledgeId,
        evidenceId: check.conversationId,
        matchType: hit.trainingTopic ? "training_topic" : "rule",
        matchReason: check.reason,
        confidence: check.confidence,
        supervisorUse: "rule_review",
      })
    }
  }

  return { matches, links }
}

function confidenceFromScore(score: number): number {
  return Math.round(Math.min(0.95, 0.45 + score * 0.12) * 100) / 100
}

function evidenceTextTerms(evidence: EvidenceSnippet): string[] {
  return tokenizeKnowledgeQuery([
    evidence.text,
    evidence.contextSummary,
    ...evidence.riskTags,
    ...evidence.causeTags,
    ...evidence.scenarioTags,
  ].filter(Boolean).join(" "))
}

function scoreKnowledgeEvidencePair(hit: KnowledgeHit, evidence: EvidenceSnippet): {
  score: number
  serviceGaps: string[]
  matchReason: string
  matchType: KnowledgeEvidenceLink["matchType"]
} {
  const riskOverlap = overlap(hit.riskTags, evidence.riskTags)
  const scenarioOverlap = overlap(hit.scenarioTags, evidence.scenarioTags)
  const strongScenarioOverlap = scenarioOverlap.filter((tag) => !GENERIC_SCENARIO_TAGS.has(tag))
  const evidenceTerms = evidenceTextTerms(evidence)
  const knowledgeTerms = tokenizeKnowledgeQuery([
    hit.title,
    hit.summary,
    hit.ruleText,
    hit.trainingTopic,
    ...hit.doActions,
    ...hit.avoidActions,
  ].filter(Boolean).join(" "))
  const termOverlap = overlap(knowledgeTerms, evidenceTerms)
  const score = riskOverlap.length * 3 + strongScenarioOverlap.length * 2 + termOverlap.length
  const serviceGaps = Array.from(new Set([...riskOverlap, ...evidence.causeTags.map(normalizeTag)]))

  if (riskOverlap.length > 0) {
    return {
      score,
      serviceGaps,
      matchReason: `Evidence shares risk tags with the knowledge asset: ${riskOverlap.join(", ")}.`,
      matchType: "risk_tag",
    }
  }

  if (strongScenarioOverlap.length > 0) {
    return {
      score,
      serviceGaps,
      matchReason: `Evidence shares scenario tags with the knowledge asset: ${strongScenarioOverlap.join(", ")}.`,
      matchType: "scenario",
    }
  }

  return {
    score,
    serviceGaps,
    matchReason: termOverlap.length > 0
      ? `Evidence text overlaps with the knowledge rule terms: ${termOverlap.slice(0, 5).join(", ")}.`
      : "No strong evidence overlap was found.",
    matchType: hit.trainingTopic ? "training_topic" : "rule",
  }
}

function buildKnowledgeMatches(hits: KnowledgeHit[], evidenceSet: EvidenceSnippet[]): {
  matches: KnowledgeMatch[]
  links: KnowledgeEvidenceLink[]
} {
  const linkCandidates: Array<{ hit: KnowledgeHit; evidence: EvidenceSnippet; score: number; reason: string; type: KnowledgeEvidenceLink["matchType"]; serviceGaps: string[] }> = []

  for (const hit of hits) {
    for (const evidence of evidenceSet) {
      const pair = scoreKnowledgeEvidencePair(hit, evidence)
      if (pair.score < 2) continue
      linkCandidates.push({
        hit,
        evidence,
        score: pair.score,
        reason: pair.matchReason,
        type: pair.matchType === "risk_tag" && hit.trainingTopic ? "training_topic" : pair.matchType,
        serviceGaps: pair.serviceGaps,
      })
    }
  }

  const links: KnowledgeEvidenceLink[] = linkCandidates.map((candidate) => ({
    linkId: `link:${candidate.hit.knowledgeId}:${candidate.evidence.evidenceId}`,
    knowledgeId: candidate.hit.knowledgeId,
    evidenceId: candidate.evidence.evidenceId,
    matchType: candidate.type,
    matchReason: candidate.reason,
    confidence: confidenceFromScore(candidate.score),
    supervisorUse: candidate.hit.trainingTopic ? "coaching_and_training" : "rule_review",
  }))

  const grouped = new Map<string, typeof linkCandidates>()
  for (const candidate of linkCandidates) {
    grouped.set(candidate.hit.knowledgeId, [...(grouped.get(candidate.hit.knowledgeId) ?? []), candidate])
  }

  const matches = Array.from(grouped.entries()).map(([, candidates]) => {
    const hit = candidates[0].hit
    const evidenceRefs = Array.from(new Set(candidates.map((candidate) => candidate.evidence.evidenceId)))
    const serviceGaps = Array.from(new Set(candidates.flatMap((candidate) => candidate.serviceGaps)))
    const maxConfidence = Math.max(...candidates.map((candidate) => confidenceFromScore(candidate.score)))

    return {
      knowledgeId: hit.knowledgeId,
      title: hit.title,
      category: hit.category,
      sourceDoc: hit.sourceDoc,
      sourceFile: hit.sourceFile,
      matchedRules: [hit.ruleText ?? hit.summary ?? hit.title].filter(Boolean),
      serviceGaps,
      trainingTopic: hit.trainingTopic,
      evidenceRefs,
      confidence: maxConfidence,
    }
  })

  return { matches, links }
}

function evidenceAgentName(evidenceSet: EvidenceSnippet[], evidenceRefs: string[]): string {
  const evidenceRefSet = new Set(evidenceRefs)
  const agent = evidenceSet.find((evidence) => evidenceRefSet.has(evidence.evidenceId) && evidence.agent)?.agent
  return agent ?? "相关坐席"
}

function parseRuleCheck(value: unknown): RuleCheckResult | null {
  const record = asRecord(value)
  const ruleId = pickString(record, ["ruleId", "rule_id"])
  const conversationId = pickString(record, ["conversationId", "conversation_id"])
  const status = pickString(record, ["status"])
  if (!ruleId || !conversationId || !["violation", "compliant", "not_applicable", "insufficient_evidence"].includes(status ?? "")) {
    return null
  }
  return {
    ruleId,
    conversationId,
    status: status as RuleCheckResult["status"],
    evidenceRefs: toStringArray(record.evidenceRefs).length > 0 ? toStringArray(record.evidenceRefs) : toStringArray(record.evidence_refs),
    matchedBehaviors: toStringArray(record.matchedBehaviors).length > 0 ? toStringArray(record.matchedBehaviors) : toStringArray(record.matched_behaviors),
    missingBehaviors: toStringArray(record.missingBehaviors).length > 0 ? toStringArray(record.missingBehaviors) : toStringArray(record.missing_behaviors),
    reason: pickString(record, ["reason"]) ?? "",
    confidence: typeof record.confidence === "number" && Number.isFinite(record.confidence) ? record.confidence : 0,
  }
}

function collectInputRuleChecks(input: ToolLayerInput): RuleCheckResult[] {
  return [
    ...asArray(input.rule_checks),
    ...asArray(input.ruleChecks),
  ].map(parseRuleCheck).filter((check): check is RuleCheckResult => Boolean(check))
}

function ruleCheckMatchesKnowledgeMatch(check: RuleCheckResult, match: KnowledgeMatch): boolean {
  if (check.status !== "violation") return false
  if (check.ruleId === `rule:${match.knowledgeId}`) return true
  const matchEvidenceRefs = new Set(match.evidenceRefs)
  return check.evidenceRefs.some((ref) => matchEvidenceRefs.has(ref))
}

function guidanceFromMatch(
  match: KnowledgeMatch,
  evidenceSet: EvidenceSnippet[],
  ruleChecks: RuleCheckResult[] = []
): SupervisorGuidanceItem {
  const topic = match.trainingTopic ?? match.title
  const confirmedChecks = ruleChecks.filter((check) => ruleCheckMatchesKnowledgeMatch(check, match))
  const evidenceRefs = confirmedChecks.length > 0
    ? uniqueStrings(confirmedChecks.flatMap((check) => check.evidenceRefs))
    : match.evidenceRefs
  const agent = evidenceAgentName(evidenceSet, evidenceRefs)
  const ruleCheckReason = uniqueStrings(confirmedChecks.map((check) => check.reason).filter(Boolean)).join("；")
  const serviceGap = confirmedChecks.length > 0
    ? uniqueStrings(confirmedChecks.flatMap((check) => check.matchedBehaviors)).join(", ") || "已确认规则违规"
    : match.serviceGaps.length > 0
      ? match.serviceGaps.join(", ")
      : "服务表达或流程执行"

  return {
    trainingTopic: topic,
    coachingPoint: confirmedChecks.length > 0 && ruleCheckReason
      ? `围绕“${topic}”复盘 ${agent} 的已确认 RuleCheck，重点看 ${serviceGap}。RuleCheck 原因：${ruleCheckReason}`
      : `围绕“${topic}”复盘 ${agent} 的相关会话，重点看 ${serviceGap}。`,
    recommendedAction: confirmedChecks.length > 0 && ruleCheckReason
      ? `安排主管抽查 ${agent} 的证据会话，先用 ${evidenceRefs.join(", ")} 对照 RuleCheck 原因“${ruleCheckReason}”做一对一辅导，再把“${topic}”沉淀成班组训练主题。`
      : `安排主管抽查 ${agent} 的证据会话，先用 ${evidenceRefs.join(", ")} 做一对一辅导，再把“${topic}”沉淀成班组训练主题。`,
    evidenceRefs,
    sourceRefs: [match.knowledgeId],
    supervisorUse: "coaching_training_and_follow_up",
  }
}

export function createKnowledgeEvidenceEngineProvider(
  options: CreateKnowledgeEvidenceEngineProviderOptions = {}
): KnowledgeEvidenceEngineProvider {
  const wikiRootDir = options.wikiRootDir ?? resolve(process.cwd(), DEFAULT_WIKI_ROOT_DIR)
  const ruleCardsJsonlPath = options.ruleCardsJsonlPath
    ? resolve(options.ruleCardsJsonlPath)
    : options.wikiRootDir
      ? undefined
      : resolve(process.cwd(), DEFAULT_RULE_CARDS_JSONL_PATH)
  const ruleCheckConcurrency = boundedConcurrency(
    options.ruleCheckConcurrency,
    DEFAULT_RULE_CHECK_CONCURRENCY,
    MAX_RULE_CHECK_CONCURRENCY
  )

  return {
    async searchKnowledge(input, context): Promise<ToolLayerProviderResult> {
      const ruleCardHits = searchRuleCards(await loadRuleCardsJsonl(ruleCardsJsonlPath), input)
      if (ruleCardHits.length > 0) {
        return {
          status: "ready",
          summary: `Found ${ruleCardHits.length} RuleCard candidate${ruleCardHits.length === 1 ? "" : "s"} from the cleaned RuleCard artifacts.`,
          data: ruleCardHits,
          limitations: [],
          nextSuggestions: ["analyze_knowledge_match"],
          resultRef: `knowledge:rule_cards:${ruleCardHits.map((hit) => hit.knowledgeId).join(",")}`,
        }
      }

      const query = buildSearchQuery(input)
      const result = await searchWikiGrepProvider({
        rootDir: wikiRootDir,
        query,
        categories: [
          ...toStringArray(input.categories),
          ...toStringArray(input.category),
        ],
        riskTags: [
          ...toStringArray(input.risk_tags),
          ...toStringArray(input.riskTags),
        ],
        scenarioTags: [
          ...toStringArray(input.scenario_tags),
          ...toStringArray(input.scenarioTags),
        ],
        evidenceTerms: [
          ...toStringArray(input.evidence_terms),
          ...toStringArray(input.evidenceTerms),
        ],
        limit: toLimit(input.limit, 5),
        offset: typeof input.offset === "number" ? input.offset : 0,
        abortSignal: context.abortSignal,
      })

      if (result.status === "missing_root") {
        return {
          status: "partial",
          summary: "No Markdown knowledge wiki is available for this Sentiment Analysis Agent demo.",
          data: {
            reason: "knowledge_wiki_missing",
            provider: result.provider,
            rootDir: result.rootDir,
          },
          missingData: ["knowledge_wiki", "knowledge_assets"],
          limitations: ["Knowledge assets have not been normalized into Markdown wiki pages yet."],
          nextSuggestions: [],
          fallbackAvailable: true,
        }
      }

      if (result.hits.length === 0) {
        return {
          status: "partial",
          summary: "No matching SOP, rule, or training asset was found in the current Markdown wiki.",
          data: [],
          missingData: ["knowledge_assets"],
          limitations: ["The answer can only provide general coaching suggestions until matching SOP or training material is added."],
          nextSuggestions: ["generate_supervisor_guidance"],
          fallbackAvailable: true,
          resultRef: "knowledge:wiki_grep:no-match",
        }
      }

      const hits = result.hits.map(attachRuleCard)

      return {
        status: "ready",
        summary: `Found ${hits.length} knowledge candidate${hits.length === 1 ? "" : "s"} from the Markdown wiki.`,
        data: hits,
        limitations: [],
        nextSuggestions: ["analyze_knowledge_match"],
        resultRef: `knowledge:wiki_grep:${hits.map((hit) => hit.knowledgeId).join(",")}`,
      }
    },

    async analyzeKnowledgeMatch(input, context): Promise<ToolLayerProviderResult> {
      const knowledgeHits = collectInputKnowledgeHits(input)
      const evidenceSet = collectInputEvidence(input)
      const conversationWindows = collectInputConversationWindows(input, evidenceSet)

      if (knowledgeHits.length === 0 || conversationWindows.length === 0) {
        return {
          status: "partial",
          summary: "Knowledge or evidence is insufficient for evidence-level matching.",
          data: {
            matches: [],
            links: [],
            ruleCards: knowledgeHits.map((hit) => hit.ruleCard ?? deriveRuleCardFromHit(hit)),
            candidateWindows: [],
            ruleChecks: [],
            reason: knowledgeHits.length === 0 ? "missing_knowledge_hits" : "missing_conversation_windows",
          },
          missingData: knowledgeHits.length === 0 ? ["knowledge_assets"] : ["conversation_windows"],
          limitations: ["Knowledge matching needs both candidate RuleCards and masked conversation windows or evidence snippets."],
          nextSuggestions: knowledgeHits.length === 0 ? ["search_knowledge"] : ["query_conversations"],
          fallbackAvailable: true,
          resultRef: "match:knowledge-evidence:partial",
        }
      }

      const ruleCards = knowledgeHits.map((hit) => hit.ruleCard ?? deriveRuleCardFromHit(hit))
      const candidateWindows = buildCandidateConversationWindows(ruleCards, conversationWindows)
        .slice(0, candidateWindowLimit(input))
      const ruleChecks = await judgeRuleChecks(
        options.ruleCheckProvider,
        ruleCards,
        candidateWindows,
        context.abortSignal,
        ruleCheckConcurrency
      )
      const evidenceMatches = buildKnowledgeMatches(knowledgeHits, evidenceSet)
      const windowMatches = buildMatchesFromRuleChecks(knowledgeHits, ruleChecks)
      const matches = options.ruleCheckProvider ? windowMatches.matches : evidenceMatches.matches
      const links = options.ruleCheckProvider ? windowMatches.links : evidenceMatches.links

      return {
        status: matches.length > 0 || ruleChecks.length > 0 ? "ready" : "partial",
        summary: matches.length > 0 || ruleChecks.length > 0
          ? `Matched ${matches.length || ruleChecks.length} RuleCard candidate${(matches.length || ruleChecks.length) === 1 ? "" : "s"} to conversation evidence.`
          : "No strong knowledge-evidence match was found.",
        data: {
          matches,
          links,
          ruleCards,
          candidateWindows,
          ruleChecks,
        },
        limitations: matches.length > 0 || ruleChecks.length > 0
          ? ["Rule checks are conservative candidate matches; do not mark violation unless a later LLM judge confirms it."]
          : ["No evidence snippet or conversation window strongly matched the available RuleCards."],
        nextSuggestions: ["generate_supervisor_guidance"],
        fallbackAvailable: matches.length === 0 && ruleChecks.length === 0,
        resultRef: "match:knowledge-evidence",
      }
    },

    async generateSupervisorGuidance(input): Promise<ToolLayerProviderResult> {
      const matches = asArray(input.knowledge_matches ?? input.knowledgeMatches)
        .map((value) => asRecord(value) as unknown as KnowledgeMatch)
        .filter((match) => typeof match.knowledgeId === "string" && Array.isArray(match.evidenceRefs))
      const evidenceSet = collectInputEvidence(input)
      const ruleChecks = collectInputRuleChecks(input)

      if (matches.length === 0) {
        return {
          status: "partial",
          summary: "No confirmed knowledge match is available for traceable supervisor guidance.",
          data: [],
          missingData: ["knowledge_assets"],
          limitations: ["Guidance is limited because no confirmed SOP or training asset matched the evidence."],
          nextSuggestions: ["search_knowledge", "analyze_knowledge_match"],
          fallbackAvailable: true,
          resultRef: "guidance:knowledge-evidence:partial",
        }
      }

      const guidance = matches.map((match) => guidanceFromMatch(match, evidenceSet, ruleChecks))

      return {
        status: "ready",
        summary: `Generated ${guidance.length} traceable supervisor guidance item${guidance.length === 1 ? "" : "s"}.`,
        data: guidance,
        limitations: [],
        nextSuggestions: ["compose_answer"],
        fallbackAvailable: false,
        resultRef: "guidance:knowledge-evidence",
      }
    },
  }
}
