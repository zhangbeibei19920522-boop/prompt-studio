function normalizeWhitespace(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

function compactOneLine(value: string): string {
  return normalizeWhitespace(value).replace(/\s+/g, ' ').trim()
}

function truncateAtBoundary(value: string, limit: number): string {
  const normalized = normalizeWhitespace(value)
  if (normalized.length <= limit) return normalized

  const search = normalized.slice(0, limit)
  const boundaryPatterns = /[.!?;。！？；]\s|\n/g
  let boundary = -1
  for (const match of search.matchAll(boundaryPatterns)) {
    const candidate = match.index + match[0].length
    if (candidate >= Math.floor(limit * 0.45)) boundary = candidate
  }

  if (boundary > 0) return search.slice(0, boundary).trim()
  const wordBoundary = search.lastIndexOf(' ')
  if (wordBoundary >= Math.floor(limit * 0.45)) return search.slice(0, wordBoundary).trim()
  return search.trim()
}

function clampText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit).trim()
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map(normalizeWhitespace).filter(Boolean))]
}

export function buildAnswerPreview(answerClean: string): string {
  return clampText(normalizeWhitespace(answerClean), 480)
}

export function buildDeliveryEmbeddingText(input: {
  question: string
  questionAliases?: string[]
  scopeText?: string
  scopeTerms?: string[]
  answerClean: string
}): string {
  const aliases = uniqueStrings(input.questionAliases ?? []).slice(0, 6)
  const scope = normalizeWhitespace(input.scopeText || (input.scopeTerms ?? []).join('; '))
  const answerHead = truncateAtBoundary(input.answerClean, 280)
  const text = [
    `Question: ${normalizeWhitespace(input.question)}`,
    aliases.length > 0 ? `Aliases: ${aliases.join(' | ')}` : '',
    scope ? `Scope: ${scope}` : '',
    answerHead ? `Answer: ${answerHead}` : '',
  ].filter(Boolean).join('\n')
  return clampText(text, 2048)
}

export function buildDeliveryTokenizedText(input: {
  question: string
  questionAliases?: string[]
  scopeText?: string
  answerPreview: string
  phraseAliases?: string[]
}): string {
  return uniqueStrings([
    compactOneLine(input.question),
    ...(input.questionAliases ?? []).map(compactOneLine),
    compactOneLine(input.scopeText ?? ''),
    compactOneLine(input.answerPreview),
    ...(input.phraseAliases ?? []).map(compactOneLine),
  ]).join(' ')
}
