type ScopeMap = Record<string, string[]>

export interface EnrichKnowledgeMetadataInput {
  question: string
  answer: string
  existingMetadata?: Record<string, unknown>
  scope?: ScopeMap
}

const ENRICHED_METADATA_KEYS = ['intent', 'domain', 'subject', 'device', 'product_model', 'productModel']

function cleanText(value: unknown): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
}

function hasValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (value && typeof value === 'object') return Object.keys(value).length > 0
  return cleanText(value).length > 0
}

function getStringMetadata(metadata: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = metadata[key]
    if (hasValue(value) && typeof value !== 'object') return cleanText(value)
  }
  return ''
}

function setIfEmpty(
  metadata: Record<string, unknown>,
  key: string,
  value: string,
  addedFields: string[],
): void {
  if (hasValue(metadata[key]) || !value) return
  metadata[key] = value
  addedFields.push(key)
}

function normalizeIntentValue(value: unknown): string {
  const normalized = cleanText(value).toLowerCase().replace(/[-\s]+/g, '_')
  const normalizedWithoutSourcePrefix = normalized.replace(/^source_/, '')
  const aliases: Record<string, string> = {
    how_to: 'how_to',
    howto: 'how_to',
    procedure: 'how_to',
    instruction: 'how_to',
    instructions: 'how_to',
    troubleshooting: 'troubleshooting',
    troubleshoot: 'troubleshooting',
    issue: 'troubleshooting',
    problem: 'troubleshooting',
    feature: 'feature',
    compatibility: 'feature',
    compatible: 'feature',
    support: 'feature',
    support_check: 'feature',
    policy: 'policy',
    spec: 'spec',
    specification: 'spec',
    specs: 'spec',
    spec_value: 'spec',
    definition: 'definition',
    explain: 'definition',
    explanation: 'definition',
    unknown: 'unknown',
  }
  return aliases[normalized] ?? aliases[normalizedWithoutSourcePrefix] ?? ''
}

function inferIntent(question: string, answer: string): string {
  const q = question.toLowerCase()
  const combined = `${question}\n${answer}`.toLowerCase()

  if (/(not\s+working|cannot|can't|wont|won't|does\s+not|doesn't|fail|failed|error|issue|problem|no\s+sound|black\s+screen|无法|不能|失败|异常|故障|问题)/i.test(combined)) {
    return 'troubleshooting'
  }
  if (/\b(spec|specification|resolution|refresh\s+rate|hz|voltage|dimension|size|weight|ports?|version|vesa|screw)\b/i.test(combined)) {
    return 'spec'
  }
  if (/\b(what\s+(?:is|are|does)|define|definition|meaning|explain)\b/i.test(q) || /(是什么|说明|介绍|含义|区别)/.test(question)) {
    return 'definition'
  }
  if (
    /\b(?:does|do|can|is|are|will)\b.+\b(?:support|supports|supported|compatible|work|works|available|good for)\b/i.test(q) ||
    /\b(?:support|supports|supported|compatible|available)\b/i.test(q)
  ) {
    return 'feature'
  }
  if (
    /\b(how\s+to|how\s+do\s+i|how\s+can\s+i|set\s+up|setup|configure|connect|enable|disable|install|pair|reset|update|change|turn\s+on|turn\s+off|use)\b/i.test(q) ||
    /(如何|怎么|设置|开启|关闭|连接|使用|路径|操作|方法|安装|下载|打开)/.test(question)
  ) {
    return 'how_to'
  }
  if (/\b(warranty|return|refund|replace|policy|requirement|eligibility|terms)\b/i.test(combined) || /(保修|退款|退货|换货|规则|条件|限制|要求)/.test(combined)) {
    return 'policy'
  }

  return 'unknown'
}

function inferDomain(question: string, answer: string): string {
  const combined = `${question}\n${answer}`.toLowerCase()
  const domainHints: Array<[string, RegExp]> = [
    ['gaming', /\b(game|gaming|game\s+mode|low[-\s]?latency|vrr|allm|fps)\b/i],
    ['connectivity', /\b(hdmi|arc|earc|bluetooth|wi[-\s]?fi|wifi|usb|ethernet|input|port|cable)\b/i],
    ['audio', /\b(audio|sound|speaker|volume|headphone|earphone|audio\s+out|subwoofer|soundbar)\b/i],
    ['video', /\b(dolby\s+vision|hdr|resolution|picture|display|screen|4k|8k|refresh\s+rate)\b/i],
    ['remote_control', /\b(remote|button|panel\s+button|channel|keypad)\b/i],
    ['power', /\b(power|turn\s+on|turn\s+off|standby|shutdown|restart)\b/i],
    ['setup', /\b(setup|settings?|configure|factory\s+reset|reset)\b/i],
    ['warranty', /\b(warranty|return|refund|replace|repair|service)\b/i],
  ]

  for (const [domain, pattern] of domainHints) {
    if (pattern.test(combined)) return domain
  }
  return ''
}

function inferDevice(question: string, answer: string): string {
  const combined = `${question}\n${answer}`.toLowerCase()
  const deviceHints: Array<[string, RegExp]> = [
    ['tv', /\b(tv|television|roku\s+tv|google\s+tv|remote|dolby\s+vision|hdmi|arc)\b/i],
    ['phone', /\b(phone|smartphone|mobile|android|ios|sim|call|sms)\b/i],
    ['router', /\b(router|ssid|wi[-\s]?fi|wifi|ethernet)\b/i],
    ['appliance', /\b(refrigerator|fridge|freezer|washer|dryer|oven|dishwasher)\b/i],
    ['wearable', /\b(watch|wearable|band)\b/i],
    ['audio_device', /\b(headphone|earphone|soundbar|speaker)\b/i],
  ]

  for (const [device, pattern] of deviceHints) {
    if (pattern.test(combined)) return device
  }
  return ''
}

function cleanProductModelLabel(value: string): string {
  return value
    .replace(/^\s*(?:product\s*)?model\s*[-:：]\s*/i, '')
    .replace(/^\s*(?:sku|型号|产品型号)\s*[-:：]\s*/i, '')
    .trim()
}

function inferProductModel(question: string, answer: string, scope: ScopeMap): string {
  const scopedModel = scope.productModel?.find((value) => cleanText(value))
  if (scopedModel) return cleanProductModelLabel(cleanText(scopedModel))

  const combined = `${question} ${answer}`
  const patterns = [
    /\b\d{2,3}[A-Z]\d{2,5}[A-Z0-9-]{1,8}\b/i,
    /\b[A-Z]{1,5}\d{2,5}[A-Z0-9-]{2,12}\b/i,
  ]

  for (const pattern of patterns) {
    const match = pattern.exec(combined)
    if (match?.[0]) return match[0].toUpperCase()
  }
  return ''
}

function cleanSubjectCandidate(value: string, productModel: string): string {
  let subject = cleanText(value).replace(/^[\s"'“”‘’]+|[\s"'“”‘’?.!。？！]+$/g, '')
  if (!subject) return ''

  subject = subject
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/^(?:this|the)\s+(?:tv|television|device|product|model)\s+/i, '')
    .replace(/^(?:support|supports|supported|for|about|on|with|to)\s+/i, '')
    .replace(/\s+(?:support|supports|supported|available|work|works)$/i, '')
    .trim()

  if (productModel && subject.toLowerCase() === productModel.toLowerCase()) return ''
  return subject.length > 120 ? subject.slice(0, 120).trim() : subject
}

function inferSubject(question: string, productModel: string): string {
  const trimmed = cleanText(question)
  if (!trimmed) return ''

  const directPatterns = [
    /\bwhat\s+(?:is|are)\s+(.+?)\??$/i,
    /\bwhat\s+does\s+(.+?)\s+(?:mean|do)\??$/i,
    /\bhow\s+to\s+set\s+(.+?)(?:\s+on\s+|\s+in\s+|\s+to\s+|\s+with\s+|\s+for\s+|$)/i,
    /\bhow\s+(?:do|can)\s+i\s+connect\s+(.+?)(?:\s+to\s+|\s+with\s+|$|\?)/i,
    /\bis\s+(?:this|the)\s+(?:tv|television|device|product|model)\s+good\s+for\s+(.+?)\??$/i,
    /\bdoes\s+(?:this|the)\s+(?:tv|television|device|product|model)\s+support\s+(.+?)\??$/i,
    /\bcan\s+it\s+(?:play|run|support|use)\s+(.+?)\??$/i,
  ]

  for (const pattern of directPatterns) {
    const match = pattern.exec(trimmed)
    const candidate = cleanSubjectCandidate(match?.[1] ?? '', productModel)
    if (candidate) return candidate
  }

  const fallback = trimmed
    .replace(/^(?:how\s+to|how\s+(?:do|can)\s+i|what\s+(?:is|are|does)|does|do|can|is|are)\s+/i, '')
    .replace(/^(?:set|setup|configure|connect|enable|disable|install|pair|reset|update|change|use)\s+/i, '')
    .replace(/\s+(?:on|in|to|with|for)\s+(?:the\s+)?(?:tv|television|device|product|model).+$/i, '')

  return cleanSubjectCandidate(fallback, productModel)
}

export function enrichKnowledgeMetadata(input: EnrichKnowledgeMetadataInput): Record<string, unknown> {
  const existingMetadata = input.existingMetadata ?? {}
  const metadata: Record<string, unknown> = { ...existingMetadata }
  const addedFields: string[] = []
  const scope = input.scope ?? {}

  const existingProductModel = getStringMetadata(metadata, ['product_model', 'productModel'])
  const inferredProductModel = existingProductModel || inferProductModel(input.question, input.answer, scope)

  const sourceIntent = normalizeIntentValue(metadata.intent)
  if (sourceIntent) {
    metadata.intent = sourceIntent
  } else if (hasValue(metadata.intent)) {
    metadata.intent = 'unknown'
  } else {
    setIfEmpty(metadata, 'intent', inferIntent(input.question, input.answer), addedFields)
  }
  setIfEmpty(metadata, 'domain', inferDomain(input.question, input.answer), addedFields)
  setIfEmpty(metadata, 'device', inferDevice(input.question, input.answer), addedFields)
  setIfEmpty(metadata, 'product_model', inferredProductModel, addedFields)
  setIfEmpty(metadata, 'subject', inferSubject(input.question, inferredProductModel), addedFields)

  if (!hasValue(metadata.metadataSource)) {
    const hasSourceMetadata = ENRICHED_METADATA_KEYS.some((key) => hasValue(existingMetadata[key]))
    metadata.metadataSource = hasSourceMetadata ? 'source' : addedFields.length > 0 ? 'generic_rules' : 'empty'
  }

  if (addedFields.length > 0 && !hasValue(metadata.metadataEnrichmentFields)) {
    metadata.metadataEnrichmentFields = addedFields
  }

  return metadata
}
