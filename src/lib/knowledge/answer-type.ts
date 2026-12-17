export type KnowledgeAnswerType =
  | 'procedure'
  | 'yes_no'
  | 'spec_value'
  | 'contact'
  | 'definition'
  | 'mixed'

export interface KnowledgeAnswerTypeClassification {
  answer_type: KnowledgeAnswerType
  answer_type_source: 'rule' | 'manual' | 'unknown'
  answer_type_confidence: number
  answer_type_reason: string
  answer_type_review_required: boolean
}

export interface ClassifyKnowledgeAnswerTypeInput {
  question: string
  questionAliases?: string[]
  sourceParentQuestions?: string[]
  answer?: string
  existingMetadata?: Record<string, unknown>
}

const VALID_ANSWER_TYPES: KnowledgeAnswerType[] = [
  'procedure',
  'yes_no',
  'spec_value',
  'contact',
  'definition',
  'mixed',
]

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\s+/g, ' ').trim()
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const text = cleanText(value)
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function normalizeForRules(value: string): string {
  return cleanText(value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bcan['’]?t\b/g, 'cannot')
    .replace(/\bcan\s+not\b/g, 'cannot')
    .replace(/\bdoesn['’]?t\b/g, 'does not')
    .replace(/\bwon['’]?t\b/g, 'will not')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:please tell me|can you tell me|could you tell me|i want to know|i would like to know|could you explain|help me understand)\s+/, '')
}

function normalizeAnswerTypeValue(value: unknown): KnowledgeAnswerType | null {
  const normalized = cleanText(value).toLowerCase().replace(/[-\s]+/g, '_')
  const aliases: Record<string, KnowledgeAnswerType> = {
    support: 'yes_no',
    support_check: 'yes_no',
    compatibility: 'yes_no',
    compatible: 'yes_no',
    yes_no: 'yes_no',
    yesno: 'yes_no',
    boolean: 'yes_no',
    procedure: 'procedure',
    how_to: 'procedure',
    howto: 'procedure',
    step: 'procedure',
    steps: 'procedure',
    instruction: 'procedure',
    instructions: 'procedure',
    feature: 'mixed',
    features: 'mixed',
    feature_list: 'mixed',
    function_list: 'mixed',
    capability: 'mixed',
    capabilities: 'mixed',
    settings: 'procedure',
    setting_lookup: 'procedure',
    settings_lookup: 'procedure',
    menu_lookup: 'procedure',
    spec: 'spec_value',
    specs: 'spec_value',
    specification: 'spec_value',
    spec_value: 'spec_value',
    definition: 'definition',
    explanation: 'definition',
    troubleshooting: 'procedure',
    troubleshoot: 'procedure',
    issue: 'procedure',
    problem: 'procedure',
    policy: 'mixed',
    status: 'procedure',
    status_lookup: 'procedure',
    contact: 'contact',
    contact_channel: 'contact',
    purchase: 'contact',
    purchase_parts: 'contact',
    parts: 'contact',
    unknown: 'mixed',
    mixed: 'mixed',
  }
  if (VALID_ANSWER_TYPES.includes(normalized as KnowledgeAnswerType)) return normalized as KnowledgeAnswerType
  return aliases[normalized] ?? null
}

function classifyText(value: string): KnowledgeAnswerType | null {
  const text = normalizeForRules(value)
  if (!text) return null

  if (/\b(spec|specification|resolution|refresh rate|hz|voltage|dimension|size|weight|ports?|version|vesa|screw)\b/.test(text)) {
    return 'spec_value'
  }
  if (/\b(not working|does not work|cannot|unable|failed|failure|error|issue|problem|greyed out|grayed out|incorrect|invalid|stuck|frozen|crash|keeps restarting|keeps rebooting|will not turn on|no power|no picture|black screen|blank screen|no sound|no audio|remote not working|wifi not connecting|activation code is incorrect|age restricted|destroyed|damaged|broken|shattered|cracked|physical damage|panel destroy)\b/.test(text)) {
    return 'procedure'
  }
  if (/\b(where can i find|where is|where do i find|find the settings|view settings|see settings|access settings|open settings|settings menu|configuration options|config options|support menu|command list|where can i change|where can i view)\b/.test(text)) {
    return 'procedure'
  }
  if (/\b(what features|which features|what functions|which functions|what can i control|what can it control|what can i do with|capabilities|supported features|feature list|functions supported|features supported|what options are available|what modes are available)\b/.test(text)) {
    return 'mixed'
  }
  if (/\b(does it have|does it support|does this.+support|do you support|is it supported|is supported|compatible with|is compatible|can it support|can i use|can i skip|can i subscribe|is there|is available|available on|included|come with|do i need|require hardware|requires hardware)\b/.test(text)) {
    return 'yes_no'
  }
  if (/\b(status|track status|check status|claim status|case status|repair status|order status|appointment status|where my claim stands|where my repair stands|monitoring my order|progress of my order|case number|reference number|ticket number)\b/.test(text)) {
    return 'procedure'
  }
  if (/\b(replacement remote|new remote|buy remote|purchase remote|parts dealer|replacement part|how much does it cost|price|cost|fee|charge|where can i buy|accessory|parts)\b/.test(text)) {
    return 'contact'
  }
  if (/\b(email|phone number|telephone|call|contact|customer service|service email|support email|support phone|what time can i call|business hours|service center)\b/.test(text)) {
    return 'contact'
  }
  if (/\b(warranty|policy|return|refund|replacement policy|repair policy|coverage|covered by warranty|not covered|terms|condition|eligible|eligibility)\b/.test(text)) {
    return 'mixed'
  }
  if (/\b(how to|how do i|how can i|steps|step by step|process|procedure|way to|perform|setup|set up|enable|disable|turn on|turn off|adjust|change|configure|install|uninstall|connect|disconnect|pair|sign in|login|log in|reset|factory reset|update|scan|channel scan|mirror|cast|clear cache|add|remove|open|use)\b/.test(text)) {
    return 'procedure'
  }
  if (/\b(what is|what are|what s|explain|meaning of|definition of|difference between|what does .+ mean)\b/.test(text)) {
    return 'definition'
  }
  return null
}

function sourceAnswerType(metadata: Record<string, unknown>): KnowledgeAnswerType | null {
  return normalizeAnswerTypeValue(metadata.answer_type ?? metadata.answerType)
}

function sourceAnswerTypeSource(metadata: Record<string, unknown>, type: KnowledgeAnswerType): KnowledgeAnswerTypeClassification['answer_type_source'] {
  const source = cleanText(metadata.answer_type_source ?? metadata.answerTypeSource).toLowerCase()
  if (source === 'rule' || source === 'manual' || source === 'unknown') return source
  return type === 'mixed' ? 'unknown' : 'manual'
}

function sourceNumber(metadata: Record<string, unknown>, keys: string[], fallback: number): number {
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return fallback
}

export function classifyKnowledgeAnswerType(input: ClassifyKnowledgeAnswerTypeInput): KnowledgeAnswerTypeClassification {
  const metadata = input.existingMetadata ?? {}
  const manualType = sourceAnswerType(metadata)
  if (manualType) {
    const source = sourceAnswerTypeSource(metadata, manualType)
    return {
      answer_type: manualType,
      answer_type_source: source,
      answer_type_confidence: sourceNumber(
        metadata,
        ['answer_type_confidence', 'answerTypeConfidence'],
        source === 'manual' ? 1 : 0.95,
      ),
      answer_type_reason: cleanText(metadata.answer_type_reason ?? metadata.answerTypeReason) ||
        (source === 'manual' ? 'source_metadata:answer_type' : 'existing_metadata:answer_type'),
      answer_type_review_required: manualType === 'mixed',
    }
  }

  const primaryType = classifyText(input.question)
  const aliasTypes = uniqueStrings([
    ...(input.sourceParentQuestions ?? []),
    ...(input.questionAliases ?? []),
  ])
    .filter((item) => cleanText(item) !== cleanText(input.question))
    .map(classifyText)
    .filter((item): item is KnowledgeAnswerType => Boolean(item))

  if (primaryType) {
    const hasStrongConflict = aliasTypes.some((item) => item !== primaryType)
    return {
      answer_type: primaryType,
      answer_type_source: 'rule',
      answer_type_confidence: hasStrongConflict ? 0.75 : 0.95,
      answer_type_reason: hasStrongConflict
        ? `primary_question_pattern:${primaryType}_alias_conflict`
        : `primary_question_pattern:${primaryType}`,
      answer_type_review_required: hasStrongConflict,
    }
  }

  const aliasVote = mostCommonType(aliasTypes)
  if (aliasVote) {
    return {
      answer_type: aliasVote,
      answer_type_source: 'rule',
      answer_type_confidence: 0.7,
      answer_type_reason: `alias_vote:${aliasVote}`,
      answer_type_review_required: false,
    }
  }

  const answerType = classifyText(input.answer ?? '')
  if (answerType) {
    return {
      answer_type: answerType,
      answer_type_source: 'rule',
      answer_type_confidence: 0.5,
      answer_type_reason: `answer_fallback:${answerType}`,
      answer_type_review_required: true,
    }
  }

  return {
    answer_type: 'mixed',
    answer_type_source: 'unknown',
    answer_type_confidence: 0,
    answer_type_reason: 'no_rule_match',
    answer_type_review_required: true,
  }
}

function mostCommonType(types: KnowledgeAnswerType[]): KnowledgeAnswerType | null {
  const counts = new Map<KnowledgeAnswerType, number>()
  for (const type of types) {
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  let winner: KnowledgeAnswerType | null = null
  let best = 0
  for (const [type, count] of counts.entries()) {
    if (count > best) {
      winner = type
      best = count
    }
  }
  return winner
}

function stripTrailingQuestion(value: string): string {
  return cleanText(value).replace(/[?.!。？！]+$/g, '').trim()
}

function normalizeExtractedTopic(value: string): string {
  return stripTrailingQuestion(value)
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/\s+(?:on|in|for|with)\s+(?:this|the)?\s*(?:tv|television|device|product|model)\b.*$/i, '')
    .trim()
}

function collectStrongPhrasesFromText(value: string): string[] {
  const text = stripTrailingQuestion(value)
  const patterns: Array<(input: string) => string[]> = [
    (input) => {
      const match = /\bdoes\s+(?:this|the)?\s*(?:tv|television|device|product|model|it)?\s*support\s+(.+)$/i.exec(input)
      const topic = normalizeExtractedTopic(match?.[1] ?? '')
      return topic ? [`support ${topic}`] : []
    },
    (input) => {
      const match = /\bcan\s+(?:it|i|this|the\s+tv)\s+(play|use|support|run|skip|subscribe|connect)\s+(.+)$/i.exec(input)
      const verb = cleanText(match?.[1])
      const topic = normalizeExtractedTopic(match?.[2] ?? '')
      return verb && topic ? [`${verb} ${topic}`] : []
    },
    (input) => {
      const match = /\bis\s+(.+?)\s+(available|supported|included|compatible)$/i.exec(input)
      const topic = normalizeExtractedTopic(match?.[1] ?? '')
      const state = cleanText(match?.[2])
      return topic && state ? [`${topic} ${state}`] : []
    },
    (input) => {
      const match = /\bhow\s+to\s+(.+)$/i.exec(input)
      const action = normalizeExtractedTopic(match?.[1] ?? '')
      return action ? [action] : []
    },
    (input) => {
      const match = /\bwhat\s+(?:is|are)\s+(.+)$/i.exec(input)
      const topic = normalizeExtractedTopic(match?.[1] ?? '')
      return topic ? [`what is ${topic}`] : []
    },
  ]

  return patterns.flatMap((pattern) => pattern(text))
}

export function buildQuestionStrongPhrases(question: string, aliases: string[] = []): string[] {
  return uniqueStrings([question, ...aliases].flatMap(collectStrongPhrasesFromText).flatMap(expandTypoPhraseVariants))
}

export function normalizeStrongPhraseSignature(value: string): string {
  return cleanText(value).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '')
}

export function buildQuestionStrongPhraseSignatures(phrases: string[]): string[] {
  return uniqueStrings(phrases.map(normalizeStrongPhraseSignature))
}

function expandTypoPhraseVariants(value: string): string[] {
  const variants = [value]
  if (/\bpass though\b/i.test(value)) {
    variants.push(value.replace(/\bpass though\b/gi, 'pass through'))
  }
  return variants
}

export function buildQuestionAliasTypoVariants(question: string, aliases: string[] = []): string[] {
  return uniqueStrings([question, ...aliases]
    .flatMap(expandTypoPhraseVariants)
    .filter((value) => cleanText(value) && cleanText(value) !== cleanText(question) && !aliases.includes(value)))
}
