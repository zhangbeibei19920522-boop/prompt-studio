export interface KnowledgeAsset {
  knowledgeId: string
  sourceDoc?: string
  sourceSection?: string
  sourcePage?: number
  category?: string
  title: string
  aliases: string[]
  searchTerms: string[]
  summary?: string
  ruleText?: string
  doActions: string[]
  avoidActions: string[]
  trainingTopic?: string
  riskTags: string[]
  scenarioTags: string[]
  applicableScope: string[]
  version?: string
  confidence?: string
  sourceFile: string
  body: string
}

export interface KnowledgeHit extends KnowledgeAsset {
  provider: "wiki_grep" | "rule_card_jsonl"
  matchedTerms: string[]
  snippet: string
  relevanceScore: number
  ruleCard?: RuleCard
  ruleRetrieval?: RuleCardRetrievalResult
}

export interface EvidenceSnippet {
  evidenceId: string
  conversationId?: string
  turnId?: string
  speaker?: string
  agent?: string
  text: string
  contextSummary?: string
  riskTags: string[]
  causeTags: string[]
  scenarioTags: string[]
}

export type RuleSeverity = "low" | "medium" | "high"

export interface RuleCard {
  ruleId: string
  title: string
  businessArea: string
  whenApplies: string[]
  compliantBehavior: string[]
  violationBehavior: string[]
  evidenceSearchHints: string[]
  severity: RuleSeverity
  sourceKnowledgeId: string
  sourceFile?: string
  sourceSection?: string
  sourcePage?: number
}

export interface RuleCardRetrievalResult {
  ruleId: string
  title: string
  businessArea: string
  score: number
  matchLane: "exact" | "bm25" | "semantic" | "hybrid" | "llm_rerank"
  matchedTerms: string[]
  reason: string
}

export interface ConversationTurn {
  conversationId: string
  turnIndex: number
  speaker: "customer" | "agent" | "system" | "unknown"
  textMasked: string
  timestamp?: string
}

export interface CandidateConversationWindow {
  windowId: string
  conversationId: string
  matchedRuleId: string
  anchorTurnIndex: number
  startTurnIndex: number
  endTurnIndex: number
  matchedTerms: string[]
  score: number
  turns: ConversationTurn[]
}

export interface RuleCheckResult {
  ruleId: string
  conversationId: string
  status: "violation" | "compliant" | "not_applicable" | "insufficient_evidence"
  evidenceRefs: string[]
  matchedBehaviors: string[]
  missingBehaviors: string[]
  reason: string
  confidence: number
}

export interface KnowledgeEvidenceLink {
  linkId: string
  knowledgeId: string
  evidenceId: string
  matchType: "rule" | "training_topic" | "risk_tag" | "scenario"
  matchReason: string
  confidence: number
  supervisorUse: string
}

export interface KnowledgeMatch {
  knowledgeId: string
  title: string
  category?: string
  sourceDoc?: string
  sourceFile?: string
  matchedRules: string[]
  serviceGaps: string[]
  trainingTopic?: string
  evidenceRefs: string[]
  confidence: number
}

export interface SupervisorGuidanceItem {
  trainingTopic: string
  coachingPoint: string
  recommendedAction: string
  evidenceRefs: string[]
  sourceRefs: string[]
  supervisorUse: string
}

export interface WikiGrepProviderInput {
  rootDir: string
  query: string
  categories?: string[]
  riskTags?: string[]
  scenarioTags?: string[]
  evidenceTerms?: string[]
  caseInsensitive?: boolean
  limit?: number
  offset?: number
  abortSignal?: AbortSignal
}

export interface WikiGrepProviderResult {
  status: "ready" | "missing_root"
  hits: KnowledgeHit[]
  provider: "wiki_grep"
  rootDir: string
}
