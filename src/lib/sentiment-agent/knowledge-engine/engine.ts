import { resolve } from "node:path"
import type {
  KnowledgeEvidenceEngineProvider,
  ToolLayerInput,
  ToolLayerProviderContext,
  ToolLayerProviderResult,
} from "@/lib/sentiment-agent/tool-layer"
import { searchWikiGrepProvider } from "./wiki-grep-provider"
import { tokenizeKnowledgeQuery } from "./wiki-grep-provider"
import type {
  EvidenceSnippet,
  KnowledgeEvidenceLink,
  KnowledgeHit,
  KnowledgeMatch,
  SupervisorGuidanceItem,
} from "./types"

const DEFAULT_WIKI_ROOT_DIR = "docs/Sentiment analysis Agent/knowledge-wiki"
const GENERIC_SCENARIO_TAGS = new Set(["negative_sentiment"])

interface CreateKnowledgeEvidenceEngineProviderOptions {
  wikiRootDir?: string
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

function toLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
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

function parseKnowledgeHit(value: unknown): KnowledgeHit | null {
  const record = asRecord(value)
  const knowledgeId = pickString(record, ["knowledgeId", "knowledge_id", "id"])
  const title = pickString(record, ["title"])
  if (!knowledgeId || !title) return null

  return {
    knowledgeId,
    title,
    category: pickString(record, ["category"]),
    sourceDoc: pickString(record, ["sourceDoc", "source_doc"]),
    sourceSection: pickString(record, ["sourceSection", "source_section"]),
    sourceFile: pickString(record, ["sourceFile", "source_file"]) ?? knowledgeId,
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
}

function collectInputKnowledgeHits(input: ToolLayerInput): KnowledgeHit[] {
  const value = input.knowledge_hits ?? input.knowledgeHits ?? input.knowledge
  return asArray(value).map(parseKnowledgeHit).filter((hit): hit is KnowledgeHit => Boolean(hit))
}

function collectInputEvidence(input: ToolLayerInput): EvidenceSnippet[] {
  const value = input.evidence_set ?? input.evidenceSet ?? input.evidence
  return asArray(value).map(parseEvidence)
}

function buildSearchQuery(input: ToolLayerInput): string {
  const query = typeof input.query === "string" ? input.query : ""
  const evidenceTerms = [
    ...toStringArray(input.evidence_terms),
    ...toStringArray(input.evidenceTerms),
  ].join(" ")
  return [query, evidenceTerms].filter(Boolean).join(" ").trim()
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

function guidanceFromMatch(match: KnowledgeMatch, evidenceSet: EvidenceSnippet[]): SupervisorGuidanceItem {
  const topic = match.trainingTopic ?? match.title
  const agent = evidenceAgentName(evidenceSet, match.evidenceRefs)
  const serviceGap = match.serviceGaps.length > 0 ? match.serviceGaps.join(", ") : "服务表达或流程执行"

  return {
    trainingTopic: topic,
    coachingPoint: `围绕“${topic}”复盘 ${agent} 的相关会话，重点看 ${serviceGap}。`,
    recommendedAction: `安排主管抽查 ${agent} 的证据会话，先用 ${match.evidenceRefs.join(", ")} 做一对一辅导，再把“${topic}”沉淀成班组训练主题。`,
    evidenceRefs: match.evidenceRefs,
    sourceRefs: [match.knowledgeId],
    supervisorUse: "coaching_training_and_follow_up",
  }
}

export function createKnowledgeEvidenceEngineProvider(
  options: CreateKnowledgeEvidenceEngineProviderOptions = {}
): KnowledgeEvidenceEngineProvider {
  const wikiRootDir = options.wikiRootDir ?? resolve(process.cwd(), DEFAULT_WIKI_ROOT_DIR)

  return {
    async searchKnowledge(input, context): Promise<ToolLayerProviderResult> {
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

      return {
        status: "ready",
        summary: `Found ${result.hits.length} knowledge candidate${result.hits.length === 1 ? "" : "s"} from the Markdown wiki.`,
        data: result.hits,
        limitations: [],
        nextSuggestions: ["analyze_knowledge_match"],
        resultRef: `knowledge:wiki_grep:${result.hits.map((hit) => hit.knowledgeId).join(",")}`,
      }
    },

    async analyzeKnowledgeMatch(input): Promise<ToolLayerProviderResult> {
      const knowledgeHits = collectInputKnowledgeHits(input)
      const evidenceSet = collectInputEvidence(input)

      if (knowledgeHits.length === 0 || evidenceSet.length === 0) {
        return {
          status: "partial",
          summary: "Knowledge or evidence is insufficient for evidence-level matching.",
          data: {
            matches: [],
            links: [],
            reason: knowledgeHits.length === 0 ? "missing_knowledge_hits" : "missing_evidence_set",
          },
          missingData: knowledgeHits.length === 0 ? ["knowledge_assets"] : ["evidence_snippets"],
          limitations: ["Knowledge matching needs both candidate knowledge and masked evidence snippets."],
          nextSuggestions: knowledgeHits.length === 0 ? ["search_knowledge"] : ["query_conversations"],
          fallbackAvailable: true,
          resultRef: "match:knowledge-evidence:partial",
        }
      }

      const { matches, links } = buildKnowledgeMatches(knowledgeHits, evidenceSet)

      return {
        status: matches.length > 0 ? "ready" : "partial",
        summary: matches.length > 0
          ? `Matched ${matches.length} knowledge asset${matches.length === 1 ? "" : "s"} to evidence.`
          : "No strong knowledge-evidence match was found.",
        data: {
          matches,
          links,
        },
        limitations: matches.length > 0 ? [] : ["No evidence snippet strongly matched the available knowledge candidates."],
        nextSuggestions: ["generate_supervisor_guidance"],
        fallbackAvailable: matches.length === 0,
        resultRef: "match:knowledge-evidence",
      }
    },

    async generateSupervisorGuidance(input): Promise<ToolLayerProviderResult> {
      const matches = asArray(input.knowledge_matches ?? input.knowledgeMatches)
        .map((value) => asRecord(value) as unknown as KnowledgeMatch)
        .filter((match) => typeof match.knowledgeId === "string" && Array.isArray(match.evidenceRefs))
      const evidenceSet = collectInputEvidence(input)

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

      const guidance = matches.map((match) => guidanceFromMatch(match, evidenceSet))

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
