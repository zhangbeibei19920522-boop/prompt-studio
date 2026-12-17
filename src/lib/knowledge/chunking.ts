export interface KnowledgeAnswerChunkPart {
  text: string
  contextText: string
}

interface ChunkCandidate {
  text: string
  contextHint?: string
}

const SHORT_ANSWER_LIMIT = 500
const TARGET_CHUNK_SIZE = 360
const TARGET_SEARCH_WINDOW = 80
const MAX_CHUNK_SIZE = 800
const MIN_MERGE_SIZE = 80
const CONTEXT_EXCERPT_LIMIT = 120

function normalizeAnswerText(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

function isBulletLine(line: string): boolean {
  return /^\s*(?:[*•]|-)\s+\S/.test(line)
}

function compactExcerpt(value: string, limit = CONTEXT_EXCERPT_LIMIT): string {
  const compact = normalizeAnswerText(value).replace(/\s+/g, ' ').trim()
  if (compact.length <= limit) return compact
  return `${compact.slice(0, limit).trim()}...`
}

function compactTailExcerpt(value: string, limit = CONTEXT_EXCERPT_LIMIT): string {
  const compact = normalizeAnswerText(value).replace(/\s+/g, ' ').trim()
  if (compact.length <= limit) return compact
  return `...${compact.slice(-limit).trim()}`
}

function splitByLength(text: string, contextHint?: string): ChunkCandidate[] {
  const parts: ChunkCandidate[] = []
  let remaining = text.trim()

  while (remaining.length > SHORT_ANSWER_LIMIT) {
    const search = remaining.slice(0, Math.min(MAX_CHUNK_SIZE, remaining.length))
    const preferredMax = Math.min(search.length, TARGET_CHUNK_SIZE + TARGET_SEARCH_WINDOW)
    const preferredMin = Math.min(TARGET_CHUNK_SIZE, Math.max(1, TARGET_CHUNK_SIZE - TARGET_SEARCH_WINDOW))
    let cutIndex = -1

    for (const delimiter of ['\n', '；', ';', '，', ',', ' ']) {
      const candidateIndex = search.lastIndexOf(delimiter, preferredMax)
      if (candidateIndex >= preferredMin) {
        cutIndex = candidateIndex + delimiter.length
        break
      }
    }

    if (cutIndex < 0) {
      for (const delimiter of ['\n', '；', ';', '，', ',', ' ']) {
        const candidateIndex = search.lastIndexOf(delimiter)
        if (candidateIndex > MIN_MERGE_SIZE) {
          cutIndex = candidateIndex + delimiter.length
          break
        }
      }
    }

    if (cutIndex < 0) {
      cutIndex = Math.min(MAX_CHUNK_SIZE, remaining.length)
    }

    const nextPart = remaining.slice(0, cutIndex).trim()
    if (nextPart) {
      parts.push({ text: nextPart, contextHint })
    }
    remaining = remaining.slice(cutIndex).trim()
  }

  if (remaining) {
    parts.push({ text: remaining, contextHint })
  }

  return parts.length > 0 ? parts : [{ text, contextHint }]
}

function splitByBulletLines(text: string): ChunkCandidate[] | null {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const firstBulletIndex = lines.findIndex(isBulletLine)
  if (firstBulletIndex < 0) return null

  const leadIn = lines.slice(0, firstBulletIndex).join('\n').trim()
  const bulletGroups: string[] = []
  let current: string[] = []

  for (const line of lines.slice(firstBulletIndex)) {
    if (isBulletLine(line) && current.length > 0) {
      bulletGroups.push(current.join('\n').trim())
      current = [line]
      continue
    }
    current.push(line)
  }

  if (current.length > 0) {
    bulletGroups.push(current.join('\n').trim())
  }
  if (bulletGroups.length === 0) return null

  return bulletGroups.flatMap((group, index) => {
    const candidateText = index === 0 && leadIn ? `${leadIn}\n${group}` : group
    return splitByLength(candidateText, leadIn || undefined)
  })
}

function splitByExplicitSteps(text: string): ChunkCandidate[] | null {
  const pieces = text.split(/(?=\n?\s*Step\s+\d+\s*[:.-]\s*)/i).map((piece) => piece.trim()).filter(Boolean)
  if (pieces.length <= 1) return null
  return pieces.flatMap((piece) => splitByLength(piece))
}

function splitLongSegment(text: string): ChunkCandidate[] {
  if (text.length <= SHORT_ANSWER_LIMIT) {
    return [{ text }]
  }

  const bulletParts = splitByBulletLines(text)
  if (bulletParts && bulletParts.length > 1) {
    return bulletParts
  }

  const stepParts = splitByExplicitSteps(text)
  if (stepParts && stepParts.length > 1) {
    return stepParts
  }

  return splitByLength(text)
}

function mergeSmallFragments(candidates: ChunkCandidate[]): ChunkCandidate[] {
  const merged: ChunkCandidate[] = []

  for (const candidate of candidates) {
    const text = candidate.text.trim()
    if (!text) continue
    const previous = merged[merged.length - 1]
    if (
      previous &&
      text.length < MIN_MERGE_SIZE &&
      previous.text.length + text.length + 1 <= SHORT_ANSWER_LIMIT &&
      previous.contextHint === candidate.contextHint
    ) {
      previous.text = `${previous.text}\n${text}`.trim()
      continue
    }
    merged.push({ ...candidate, text })
  }

  return merged
}

function uniqueContextParts(parts: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of parts) {
    const text = part.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function addContext(candidates: ChunkCandidate[]): KnowledgeAnswerChunkPart[] {
  if (candidates.length <= 1) {
    return candidates.map((candidate) => ({ text: candidate.text, contextText: '' }))
  }

  return candidates.map((candidate, index) => {
    const contextParts = uniqueContextParts([
      candidate.contextHint ? compactExcerpt(candidate.contextHint) : '',
      index > 0 ? compactTailExcerpt(candidates[index - 1].text) : '',
      index < candidates.length - 1 ? compactExcerpt(candidates[index + 1].text) : '',
    ])

    return {
      text: candidate.text,
      contextText: contextParts.join(' | '),
    }
  })
}

export function splitKnowledgeAnswerIntoChunks(answer: string): KnowledgeAnswerChunkPart[] {
  const normalized = normalizeAnswerText(answer)
  if (!normalized) return []
  if (normalized.length <= SHORT_ANSWER_LIMIT) {
    return [{ text: normalized, contextText: '' }]
  }

  const paragraphs = normalized.split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean)
  const candidates = mergeSmallFragments(paragraphs.flatMap(splitLongSegment))
  return addContext(candidates.length > 0 ? candidates : [{ text: normalized }])
}
