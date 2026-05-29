export interface KnowledgeAsset {
  knowledgeId: string
  sourceDoc?: string
  sourceSection?: string
  category?: string
  title: string
  summary?: string
  ruleText?: string
  doActions: string[]
  avoidActions: string[]
  trainingTopic?: string
  riskTags: string[]
  scenarioTags: string[]
  applicableScope: string[]
  version?: string
  sourceFile: string
  body: string
}

export interface KnowledgeHit extends KnowledgeAsset {
  provider: "wiki_grep"
  matchedTerms: string[]
  snippet: string
  relevanceScore: number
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
