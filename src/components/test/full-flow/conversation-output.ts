import type { OnlineBotTurnRagRecall, TestCaseResult } from "@/types/database"

export interface SourceReference {
  name: string
  question?: string
}

export interface ConversationTurn {
  role: "user" | "assistant"
  content: string
  initialMessage?: boolean
  intent?: string | null
  stageName?: string
  sourceName?: string
  sourceQuestion?: string
  sourceReferences?: SourceReference[]
  ruleNames?: string[]
  sceneName?: string
  masterQuestion?: string
  sessionId?: string
  messageId?: string
  ragRecall?: OnlineBotTurnRagRecall | null
}

export function prependOnlineBotInitialMessages(
  turns: ConversationTurn[],
  metadata: unknown
): ConversationTurn[] {
  if (!metadata || typeof metadata !== "object") return turns

  const initialMessages = (metadata as Record<string, unknown>).onlineBotInitialMessages
  if (!Array.isArray(initialMessages)) return turns

  const openingTurns = initialMessages
    .filter((message): message is string => typeof message === "string" && Boolean(message.trim()))
    .map((message) => ({
      role: "assistant" as const,
      content: message,
      initialMessage: true,
    }))

  if (openingTurns.length === 0) return turns

  let matchingOpeningCount = 0
  while (matchingOpeningCount < openingTurns.length && matchingOpeningCount < turns.length) {
    const openingTurn = openingTurns[matchingOpeningCount]
    const turn = turns[matchingOpeningCount]
    if (turn.role !== "assistant" || turn.content.trim() !== openingTurn.content.trim()) break
    matchingOpeningCount += 1
  }

  return [
    ...turns.slice(0, matchingOpeningCount).map((turn) => ({ ...turn, initialMessage: true })),
    ...openingTurns.slice(matchingOpeningCount),
    ...turns.slice(matchingOpeningCount),
  ]
}

function isRoutingErrorContent(content: string): boolean {
  return content.trim().startsWith("[ROUTING_ERROR]")
}

function isDisplayableIntent(intent: string | null | undefined): intent is string {
  const trimmed = intent?.trim()
  if (!trimmed || trimmed.length > 40) return false
  if (trimmed.includes("\n")) return false
  if (/[\uFF0C\u3002\uFF01\uFF1F\uFF1A\uFF1B\u3001"'\u201C\u201D\u2018\u2019\uFF08\uFF09()]/.test(trimmed)) return false
  return /^[\p{L}\p{N}_./-]+$/u.test(trimmed)
}

const FALLBACK_STAGE_NAME = "Current Prompt"

function isPlaceholderStageName(stageName: string | null | undefined): boolean {
  const normalized = stageName?.trim().toLowerCase()
  if (!normalized) return false

  if (normalized.includes("\u672a\u547d\u540d")) return true
  if (normalized.includes("prompt \u8282\u70b9\u540d\u79f0")) return true

  return [
    "prompt",
    "unknown",
    "entry",
    "target",
    "single",
    "n/a",
    "null",
    "undefined",
  ].includes(normalized)
}

function normalizeStageName(stageName: string | null | undefined): string | undefined {
  const trimmed = stageName?.trim()
  if (!trimmed) return undefined
  return isPlaceholderStageName(trimmed) ? FALLBACK_STAGE_NAME : trimmed
}

function isBusinessRuleSourceName(sourceName: string | null | undefined): boolean {
  const normalized = sourceName?.trim().toLowerCase()
  if (!normalized) return false
  return (
    normalized.includes("\u4e1a\u52a1\u903b\u8f91") ||
    normalized.includes("Business Rules") ||
    normalized.includes("business-rule") ||
    normalized.includes("business rule") ||
    normalized.includes("business_rules")
  )
}

function normalizeRuleName(ruleName: string | null | undefined): string | undefined {
  const trimmed = ruleName?.trim()
  if (!trimmed) return undefined

  const firstLine = trimmed.split("\n").find((line) => line.trim())?.trim() ?? trimmed
  const withoutMarkdownPrefix = firstLine
    .replace(/^#{1,6}\s*/, "")
    .replace(/^[-*]\s*/, "")
    .replace(/^\d+[.)\u3001]\s*/, "")
    .trim()

  return withoutMarkdownPrefix || undefined
}

function parseSourceReference(rawSource: string): SourceReference {
  const [rawName, ...questionParts] = rawSource.split(/\s*\|\s*Q[:\uFF1A]\s*/)
  const name = rawName.trim()
  const question = questionParts.join(" | Q: ").trim()
  return {
    name,
    ...(question ? { question } : {}),
  }
}

function parseLabeledTurns(text: string): Array<{ role: "user" | "assistant"; content: string }> {
  const turns: Array<{ role: "user" | "assistant"; content: string }> = []
  const lines = text.split("\n")
  let currentRole: "user" | "assistant" | null = null
  let currentContent = ""

  for (const line of lines) {
    const userMatch = line.match(/^User[:\uFF1A]\s*(.*)/)
    const assistantMatch = line.match(/^Assistant[:\uFF1A]\s*(.*)/)

    if (userMatch) {
      if (currentRole) {
        turns.push({ role: currentRole, content: currentContent.trim() })
      }
      currentRole = "user"
      currentContent = userMatch[1]
    } else if (assistantMatch) {
      if (currentRole) {
        turns.push({ role: currentRole, content: currentContent.trim() })
      }
      currentRole = "assistant"
      currentContent = assistantMatch[1]
    } else if (currentRole) {
      currentContent += "\n" + line
    }
  }

  if (currentRole) {
    turns.push({ role: currentRole, content: currentContent.trim() })
  }

  return turns.filter((turn) => turn.content)
}

function extractExpectedAssistantIntent(content: string): {
  intent: string | null
  stageName?: string
  sourceName?: string
  sourceQuestion?: string
  sourceReferences?: SourceReference[]
  ruleNames?: string[]
  content: string
} {
  const trimmed = content.trim()
  if (!trimmed) {
    return { intent: null, content: trimmed }
  }

  let stageName: string | undefined
  const sourceReferences: SourceReference[] = []
  const ruleNames: string[] = []
  let remaining = trimmed

  while (true) {
    const markerMatch = remaining.match(/^\[(SOURCE|RULE|STAGE):\s*([^\]]+)\]\s*/i)
    if (!markerMatch) break

    const markerType = markerMatch[1].toUpperCase()
    const markerValue = markerMatch[2].trim()

    if (markerType === "SOURCE") {
      const sourceReference = parseSourceReference(markerValue)
      if (isBusinessRuleSourceName(sourceReference.name)) {
        const ruleName = normalizeRuleName(sourceReference.question ?? sourceReference.name)
        if (ruleName) {
          ruleNames.push(ruleName)
        }
      } else {
        sourceReferences.push(sourceReference)
      }
    } else if (markerType === "RULE") {
      const ruleName = normalizeRuleName(markerValue)
      if (ruleName) {
        ruleNames.push(ruleName)
      }
    } else if (markerType === "STAGE") {
      stageName = normalizeStageName(markerValue)
    }

    remaining = remaining.slice(markerMatch[0].length).trimStart()
  }

  const firstSourceReference = sourceReferences[0]
  const sourceName = firstSourceReference?.name
  const sourceQuestion = firstSourceReference?.question
  const extraReferences =
    sourceReferences.length > 1 || (sourceReferences.length > 0 && ruleNames.length > 0)
      ? sourceReferences
      : undefined
  const extraRuleNames = ruleNames.length > 0 ? [...new Set(ruleNames)] : undefined

  const [firstLine, ...restLines] = remaining.split("\n")
  const normalizedIntent = firstLine?.trim() ?? ""
  if (!isDisplayableIntent(normalizedIntent)) {
    return {
      intent: null,
      stageName,
      sourceName,
      sourceQuestion,
      sourceReferences: extraReferences,
      ruleNames: extraRuleNames,
      content: remaining.trim(),
    }
  }

  const remainingContent = restLines.join("\n").trim()
  if (!remainingContent) {
    return {
      intent: null,
      stageName,
      sourceName,
      sourceQuestion,
      sourceReferences: extraReferences,
      ruleNames: extraRuleNames,
      content: remaining.trim(),
    }
  }

  return {
    intent: normalizedIntent,
    stageName,
    sourceName,
    sourceQuestion,
    sourceReferences: extraReferences,
    ruleNames: extraRuleNames,
    content: remainingContent,
  }
}

function parseExpectedAssistantTurn(content: string): ConversationTurn {
  const parsed = extractExpectedAssistantIntent(content)
  if (!parsed.intent) {
    return {
      role: "assistant",
      ...(parsed.stageName ? { stageName: parsed.stageName } : {}),
      ...(parsed.sourceName ? { sourceName: parsed.sourceName } : {}),
      ...(parsed.sourceQuestion ? { sourceQuestion: parsed.sourceQuestion } : {}),
      ...(parsed.sourceReferences ? { sourceReferences: parsed.sourceReferences } : {}),
      ...(parsed.ruleNames ? { ruleNames: parsed.ruleNames } : {}),
      content: parsed.content,
    }
  }

  return {
    role: "assistant",
    intent: parsed.intent,
    ...(parsed.stageName ? { stageName: parsed.stageName } : {}),
    ...(parsed.sourceName ? { sourceName: parsed.sourceName } : {}),
    ...(parsed.sourceQuestion ? { sourceQuestion: parsed.sourceQuestion } : {}),
    ...(parsed.sourceReferences ? { sourceReferences: parsed.sourceReferences } : {}),
    ...(parsed.ruleNames ? { ruleNames: parsed.ruleNames } : {}),
    content: parsed.content,
  }
}

function getExpectedUserTurns(input: string): ConversationTurn[] {
  const labeledUserTurns = parseLabeledTurns(input)
    .filter((turn) => turn.role === "user")
    .map((turn) => ({
      role: "user" as const,
      content: turn.content,
    }))

  if (labeledUserTurns.length > 0) {
    return labeledUserTurns
  }

  const trimmedInput = input.trim()
  return trimmedInput ? [{ role: "user", content: trimmedInput }] : []
}

function combineUserTurnsWithAssistantTurns(
  input: string,
  assistantTurns: ConversationTurn[]
): ConversationTurn[] {
  const userTurns = getExpectedUserTurns(input)
  const turns: ConversationTurn[] = []
  const maxTurns = Math.max(userTurns.length, assistantTurns.length)

  for (let index = 0; index < maxTurns; index++) {
    if (userTurns[index]) {
      turns.push(userTurns[index])
    }
    if (assistantTurns[index]) {
      turns.push(assistantTurns[index])
    }
  }

  return turns.filter((turn) => turn.content)
}

function parseStageMarkedAssistantTurns(expectedOutput: string): ConversationTurn[] {
  const markerPattern = /(^|\n)\s*\[STAGE:\s*([^\]]+)\]\s*/g
  const matches = [...expectedOutput.matchAll(markerPattern)]
  if (matches.length === 0) {
    return []
  }

  return matches
    .map((match, index) => {
      const markerStart = match.index ?? 0
      const contentStart = markerStart + match[0].length
      const nextMarkerStart = matches[index + 1]?.index ?? expectedOutput.length
      const stageName = match[2].trim()
      const content = expectedOutput.slice(contentStart, nextMarkerStart).trim()
      return parseExpectedAssistantTurn(`[STAGE: ${stageName}]\n${content}`)
    })
    .filter((turn) => turn.content)
}

function parseReferenceMarkedAssistantTurns(expectedOutput: string): ConversationTurn[] {
  const markerPattern = /(^|\n)\s*\[(SOURCE|RULE|STAGE):\s*([^\]]+)\]\s*/gi
  const matches = [...expectedOutput.matchAll(markerPattern)]
  if (matches.length === 0) {
    return []
  }

  return matches
    .map((match, index) => {
      const markerStart = match.index ?? 0
      const contentStart = markerStart + match[0].length
      const nextMarkerStart = matches[index + 1]?.index ?? expectedOutput.length
      const markerType = match[2].trim()
      const markerLabel = match[3].trim()
      const content = expectedOutput.slice(contentStart, nextMarkerStart).trim()
      return parseExpectedAssistantTurn(`[${markerType}: ${markerLabel}]\n${content}`)
    })
    .filter((turn) => turn.content)
}

export function parseExpectedConversationOutput(
  input: string,
  expectedOutput: string
): ConversationTurn[] {
  const expectedTurns = parseLabeledTurns(expectedOutput)
  if (expectedTurns.length > 0) {
    const parsedExpectedTurns = expectedTurns.map((turn) => {
      if (turn.role !== "assistant") {
        return turn
      }

      return parseExpectedAssistantTurn(turn.content)
    })

    if (parsedExpectedTurns.every((turn) => turn.role === "assistant")) {
      return combineUserTurnsWithAssistantTurns(input, parsedExpectedTurns)
    }

    return parsedExpectedTurns
  }

  const referenceMarkedAssistantTurns = parseReferenceMarkedAssistantTurns(expectedOutput)
  if (referenceMarkedAssistantTurns.length > 0) {
    return combineUserTurnsWithAssistantTurns(input, referenceMarkedAssistantTurns)
  }

  const stageMarkedAssistantTurns = parseStageMarkedAssistantTurns(expectedOutput)
  if (stageMarkedAssistantTurns.length > 0) {
    return combineUserTurnsWithAssistantTurns(input, stageMarkedAssistantTurns)
  }

  const userTurns = getExpectedUserTurns(input)
  const userContent =
    userTurns.length === 1
      ? userTurns[0].content
      : input.trim()

  const turns: ConversationTurn[] = [
    { role: "user", content: userContent },
    { role: "assistant", content: expectedOutput.trim() },
  ]

  return turns.filter((turn) => turn.content)
}

export function parseConversationOutput(
  actualOutput: string,
  input: string,
  result?: Pick<TestCaseResult, "actualIntent" | "routingSteps" | "onlineBotTurns">
): ConversationTurn[] {
  if (result?.onlineBotTurns?.length) {
    const liveKitAttempt = result.onlineBotTurns.filter((turn) => turn.initialMessage)
      .reduce<number | undefined>((latest, turn) => Math.max(latest ?? 0, turn.attempt ?? 1), undefined)
    return result.onlineBotTurns
      .filter((turn) => liveKitAttempt === undefined || (turn.attempt ?? 1) === liveKitAttempt)
      .filter((turn) => turn.content.trim())
      .map((turn) => ({
        role: turn.role,
        content: turn.content,
        ...(turn.initialMessage ? { initialMessage: true } : {}),
        ...(turn.role === "assistant" && turn.stageName ? { stageName: turn.stageName } : {}),
        ...(turn.role === "assistant" && turn.sceneName ? { sceneName: turn.sceneName } : {}),
        ...(turn.role === "assistant" && turn.masterQuestion ? { masterQuestion: turn.masterQuestion } : {}),
        ...(turn.sessionId ? { sessionId: turn.sessionId } : {}),
        ...(turn.messageId ? { messageId: turn.messageId } : {}),
        ...(turn.role === "assistant" && turn.ragRecall ? { ragRecall: turn.ragRecall } : {}),
      }))
  }

  if (isRoutingErrorContent(actualOutput)) {
    const inputTurns = parseLabeledTurns(input).filter((turn) => turn.role === "user")
    if (inputTurns.length > 0) {
      return inputTurns
    }
    return input.trim() ? [{ role: "user", content: input.trim() }] : []
  }

  const turns: ConversationTurn[] = []
  const lines = actualOutput.split("\n")
  let currentRole: "user" | "assistant" | null = null
  let currentContent = ""

  for (const line of lines) {
    const userMatch = line.match(/^User[:\uFF1A]\s*(.*)/)
    const assistantMatch = line.match(/^Assistant[:\uFF1A]\s*(.*)/)

    if (userMatch) {
      if (currentRole) {
        turns.push({ role: currentRole, content: currentContent.trim() })
      }
      currentRole = "user"
      currentContent = userMatch[1]
    } else if (assistantMatch) {
      if (currentRole) {
        turns.push({ role: currentRole, content: currentContent.trim() })
      }
      currentRole = "assistant"
      currentContent = assistantMatch[1]
    } else if (currentRole) {
      currentContent += "\n" + line
    }
  }

  if (currentRole) {
    turns.push({ role: currentRole, content: currentContent.trim() })
  }

  const nonEmptyTurns = turns.filter(
    (turn) => turn.content && !(turn.role === "assistant" && isRoutingErrorContent(turn.content))
  )
  const fallbackIntent =
    result?.routingSteps?.length
      ? null
      : (result?.actualIntent?.includes("\n") ? null : result?.actualIntent)

  if (nonEmptyTurns.length >= 2) {
    let assistantIndex = 0

    return nonEmptyTurns.map((turn) => {
      if (turn.role !== "assistant") {
        return turn
      }

      const intent =
        result?.routingSteps?.[assistantIndex]?.actualIntent ??
        (assistantIndex === 0 ? fallbackIntent : null)
      assistantIndex += 1

      return {
        role: "assistant",
        content: turn.content,
        intent: isDisplayableIntent(intent) ? intent.trim() : null,
      }
    })
  }

  const fallbackTurns: ConversationTurn[] = [
    { role: "user", content: input },
    {
      role: "assistant",
      content: actualOutput,
      intent: isDisplayableIntent(fallbackIntent) ? fallbackIntent.trim() : null,
    },
  ]

  return fallbackTurns.filter(
    (turn) => turn.content && !(turn.role === "assistant" && isRoutingErrorContent(turn.content))
  )
}
