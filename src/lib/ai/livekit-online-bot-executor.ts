import { parseConversationTurns } from '@/lib/ai/routing-executor'
import { getLiveKitAgentsApiConfig } from '@/lib/livekit/agent-registry'
import { throwIfAborted } from '@/lib/test-run-abort'
import type { OnlineBotExecutionResult } from '@/lib/ai/online-bot-executor'
import type { OnlineBotToolCall, OnlineBotTurn } from '@/types/database'

const MAX_USER_TEXT_LENGTH = 1_000
const MAX_RETAINED_TURNS = 88
const MAX_INITIAL_MESSAGES_PER_SESSION = 20
// Retain two complete attempts, including their Bot openings, within the persisted cap.
const MAX_USER_TURNS_PER_CASE = Math.floor((MAX_RETAINED_TURNS - 2 * MAX_INITIAL_MESSAGES_PER_SESSION) / 4)
const MAX_DIAGNOSTIC_STRING_LENGTH = 1_000
const MAX_ASSISTANT_TEXT_LENGTH = 20_000
const MAX_TOTAL_INITIAL_TEXT_LENGTH = 20_000
const MAX_ACTUAL_OUTPUT_LENGTH = 20_000
const MAX_DIAGNOSTIC_KEYS = 24
const MAX_DIAGNOSTIC_ARRAY_ITEMS = 24
const MAX_DIAGNOSTIC_DEPTH = 4
const MAX_API_RESPONSE_BYTES = 256 * 1024
const MAX_TOOL_DIAGNOSTIC_BYTES_PER_CASE = 12 * 1024
const MAX_TOOL_DIAGNOSTIC_NODES_PER_CASE = 256
const SESSION_IDLE_TIMEOUT_SECONDS = 180
const SESSION_CONNECT_TIMEOUT_SECONDS = 20
const SESSION_READY_TIMEOUT_SECONDS = 20
const INITIAL_MESSAGE_TIMEOUT_SECONDS = 10
const CREATE_CLIENT_TIMEOUT_MS = 75_000
const CLOSE_CLIENT_TIMEOUT_MS = 15_000
const TURN_CLIENT_TIMEOUT_PADDING_MS = 15_000
const SENSITIVE_KEY_PATTERN = /authorization|token|secret|api[_-]?key|password|cookie/i
const SENSITIVE_TEXT_PATTERN = /(?:authorization|token|secret|api[_-]?key|password|cookie)\s*[:=]\s*(?:bearer\s+)?[^\s,;]+|bearer\s+[^\s,;]+/gi

export interface LiveKitOnlineBotExecutionConfig {
  agentId: string
  suiteId: string
  runId: string
  responseTimeoutSeconds?: number
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

interface OnlineBotCaseInput { id: string; title: string; input: string; context?: string }
interface LiveKitSessionResponse { sessionId: string; roomName?: string; dispatchId?: string }
interface LiveKitTurnResponse {
  turnId: string; status: string; assistantText: string; latencyMs?: number
  toolCalls?: OnlineBotToolCall[]; warnings?: string[]
}
interface ApiResponse { payload: unknown; status: number }
interface AttemptResult { sessionId: string; turns: OnlineBotTurn[] }
interface DiagnosticBudget { remainingBytes: number; remainingNodes: number; truncated: boolean }

export class LiveKitOnlineBotExecutionError extends Error {
  readonly diagnostics: OnlineBotTurn[]
  readonly retryCount: number
  readonly httpStatus?: number

  constructor(message: string, options: { diagnostics?: OnlineBotTurn[]; retryCount?: number; httpStatus?: number } = {}) {
    super(message)
    this.name = 'LiveKitOnlineBotExecutionError'
    this.diagnostics = options.diagnostics ?? []
    this.retryCount = options.retryCount ?? 0
    this.httpStatus = options.httpStatus
  }
}

class LiveKitApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'LiveKitApiError'
  }
}

class LiveKitAttemptError extends Error {
  constructor(
    cause: unknown,
    readonly diagnostics: OnlineBotTurn[],
    readonly retryable: boolean,
    readonly httpStatus?: number,
  ) {
    super(safeErrorMessage(cause))
    this.name = 'LiveKitAttemptError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }

function truncateText(value: string, maxLength = MAX_DIAGNOSTIC_STRING_LENGTH): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}…[truncated]`
}

function redactText(value: string): string {
  return value.replace(SENSITIVE_TEXT_PATTERN, (match) => {
    const separatorIndex = Math.max(match.indexOf(':'), match.indexOf('='))
    if (separatorIndex < 0) return 'Bearer [redacted]'
    const separator = match[separatorIndex]
    return `${match.slice(0, separatorIndex + 1)}${separator === ':' ? ' ' : ''}[redacted]`
  })
}

function safeDiagnosticText(value: string, maxLength = MAX_DIAGNOSTIC_STRING_LENGTH): string {
  return truncateText(redactText(value), maxLength)
}

function safeErrorMessage(error: unknown, sensitiveValues: string[] = []): string {
  let message = error instanceof Error ? error.message : String(error)
  for (const sensitiveValue of sensitiveValues) {
    if (sensitiveValue) message = message.split(sensitiveValue).join('[redacted]')
  }
  return safeDiagnosticText(message)
}

function createDiagnosticBudget(): DiagnosticBudget {
  return { remainingBytes: MAX_TOOL_DIAGNOSTIC_BYTES_PER_CASE, remainingNodes: MAX_TOOL_DIAGNOSTIC_NODES_PER_CASE, truncated: false }
}

function reserveDiagnosticNode(budget: DiagnosticBudget): boolean {
  if (budget.remainingNodes <= 0) {
    budget.truncated = true
    return false
  }
  budget.remainingNodes -= 1
  return true
}

function utf8ByteLength(value: string): number { return new TextEncoder().encode(value).byteLength }

function truncateUtf8(value: string, maxBytes: number): string {
  if (utf8ByteLength(value) <= maxBytes) return value
  let start = 0
  let end = value.length
  while (start < end) {
    const middle = Math.ceil((start + end) / 2)
    if (utf8ByteLength(value.slice(0, middle)) <= maxBytes) start = middle
    else end = middle - 1
  }
  return value.slice(0, start)
}

function reserveDiagnosticText(value: string, budget: DiagnosticBudget): string | undefined {
  const safeValue = safeDiagnosticText(value)
  if (utf8ByteLength(safeValue) <= budget.remainingBytes) {
    budget.remainingBytes -= utf8ByteLength(safeValue)
    return safeValue
  }
  const suffix = '…[truncated]'
  if (budget.remainingBytes < utf8ByteLength(suffix)) {
    budget.truncated = true
    return undefined
  }
  const truncated = `${truncateUtf8(safeValue, budget.remainingBytes - utf8ByteLength(suffix))}${suffix}`
  budget.remainingBytes -= utf8ByteLength(truncated)
  budget.truncated = true
  return truncated
}

function reserveDiagnosticKey(key: string, budget: DiagnosticBudget): boolean {
  if (utf8ByteLength(key) > budget.remainingBytes) {
    budget.truncated = true
    return false
  }
  budget.remainingBytes -= utf8ByteLength(key)
  return true
}

function safeUnknown(value: unknown, budget: DiagnosticBudget, depth = 0): unknown {
  if (!reserveDiagnosticNode(budget)) return undefined
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return reserveDiagnosticText(value, budget)
  if (depth >= MAX_DIAGNOSTIC_DEPTH) return reserveDiagnosticText('[truncated]', budget)
  if (Array.isArray(value)) {
    const values: unknown[] = []
    for (const item of value.slice(0, MAX_DIAGNOSTIC_ARRAY_ITEMS)) {
      const safeItem = safeUnknown(item, budget, depth + 1)
      if (safeItem === undefined) break
      values.push(safeItem)
    }
    return values
  }
  if (isRecord(value)) {
    const safeValue: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value).slice(0, MAX_DIAGNOSTIC_KEYS)) {
      if (!reserveDiagnosticKey(key, budget)) break
      const safeChild = safeUnknown(SENSITIVE_KEY_PATTERN.test(key) ? '[redacted]' : child, budget, depth + 1)
      if (safeChild === undefined) break
      safeValue[key] = safeChild
    }
    return safeValue
  }
  return reserveDiagnosticText(String(value), budget)
}

function safeRecord(value: unknown, budget: DiagnosticBudget): Record<string, unknown> | undefined {
  const safeValue = isRecord(value) ? safeUnknown(value, budget) : undefined
  return isRecord(safeValue) ? safeValue : undefined
}

function safeWarnings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const warnings = value.filter((item): item is string => typeof item === 'string')
    .slice(0, MAX_DIAGNOSTIC_ARRAY_ITEMS).map((item) => safeDiagnosticText(item))
  return warnings.length > 0 ? warnings : undefined
}

function extractUserInputs(input: string): string[] {
  const turns = parseConversationTurns(input)
  if (turns) return turns.filter((turn) => turn.role === 'user').map((turn) => turn.content.trim()).filter(Boolean)
  const userLines = input.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line.toLowerCase().startsWith('user:'))
    .map((line) => line.replace(/^user:\s*/i, '').trim()).filter(Boolean)
  return userLines.length > 0 ? userLines : [input.trim()].filter(Boolean)
}

function validateResponseTimeout(value: number | undefined): number {
  const timeout = value ?? 60
  if (!Number.isFinite(timeout) || timeout < 5 || timeout > 180) {
    throw new Error('LiveKit Agent response timeout must be between 5 and 180 seconds')
  }
  return timeout
}

function validateConfiguration(config: LiveKitOnlineBotExecutionConfig): { agentId: string; baseUrl: string; token: string } {
  const agentId = config.agentId.trim()
  const apiConfig = getLiveKitAgentsApiConfig()
  const baseUrl = apiConfig.baseUrl.replace(/\/+$/, '')
  if (!agentId || !baseUrl || !apiConfig.token) throw new Error('LiveKit Agents API is not configured')
  return { agentId, baseUrl, token: apiConfig.token }
}

function endpoint(baseUrl: string, agentId: string, sessionId?: string): string {
  const sessionPath = sessionId ? `/${encodeURIComponent(sessionId)}` : ''
  return `${baseUrl}/agents/${encodeURIComponent(agentId)}/text-test-sessions${sessionPath}`
}

function responseDetail(payload: unknown): string {
  if (!isRecord(payload)) return 'Unknown API error'
  if (typeof payload.detail === 'string') return safeDiagnosticText(payload.detail)
  if (isRecord(payload.detail) && typeof payload.detail.message === 'string') return safeDiagnosticText(payload.detail.message)
  return 'Unknown API error'
}

async function readJsonResponse(response: Response, operation: string): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_API_RESPONSE_BYTES) {
    await response.body?.cancel()
    throw new LiveKitApiError(`LiveKit Agents API ${operation} response exceeds the ${MAX_API_RESPONSE_BYTES} byte limit`, response.status)
  }
  const reader = response.body?.getReader()
  let raw = ''
  let bytesRead = 0
  const decoder = new TextDecoder()
  try {
    if (reader) {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        bytesRead += value.byteLength
        if (bytesRead > MAX_API_RESPONSE_BYTES) {
          await reader.cancel()
          throw new LiveKitApiError(`LiveKit Agents API ${operation} response exceeds the ${MAX_API_RESPONSE_BYTES} byte limit`, response.status)
        }
        raw += decoder.decode(value, { stream: true })
      }
      raw += decoder.decode()
    }
  } finally {
    reader?.releaseLock()
  }
  if (!raw.trim()) throw new LiveKitApiError(`LiveKit Agents API ${operation} returned an empty response`, response.status)
  try { return JSON.parse(raw) as unknown } catch {
    throw new LiveKitApiError(`LiveKit Agents API ${operation} returned malformed JSON`, response.status)
  }
}

async function fetchWithTimeout<T>(
  fetchImpl: typeof fetch, url: string, init: RequestInit, operation: string, timeoutMs: number,
  parentSignal: AbortSignal | undefined, readResponse: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  let timedOut = false
  const onParentAbort = () => controller.abort(parentSignal?.reason)
  if (parentSignal?.aborted) onParentAbort()
  else parentSignal?.addEventListener('abort', onParentAbort, { once: true })
  let timeout: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
      reject(new LiveKitApiError(`LiveKit Agents API ${operation} client timeout`))
    }, timeoutMs)
  })
  const authorization = new Headers(init.headers).get('Authorization') ?? ''
  const bearerToken = authorization.replace(/^Bearer\s+/i, '')
  try {
    const request = (async () => {
      const response = await fetchImpl(url, { ...init, signal: controller.signal })
      return readResponse(response)
    })()
    return await Promise.race([request, timeoutPromise])
  } catch (error) {
    if (timedOut) throw new LiveKitApiError(`LiveKit Agents API ${operation} client timeout`)
    if (error instanceof LiveKitApiError) throw error
    throw new LiveKitApiError(`LiveKit Agents API ${operation} transport error: ${safeErrorMessage(error, [bearerToken])}`)
  } finally {
    if (timeout) clearTimeout(timeout)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}

async function callApi(
  fetchImpl: typeof fetch, url: string, init: RequestInit, operation: string, timeoutMs: number, parentSignal?: AbortSignal,
): Promise<ApiResponse> {
  const { response, payload } = await fetchWithTimeout(fetchImpl, url, init, operation, timeoutMs, parentSignal,
    async (response) => ({ response, payload: await readJsonResponse(response, operation) }))
  if (!response.ok) throw new LiveKitApiError(
    `LiveKit Agents API ${operation} failed (${response.status}): ${responseDetail(payload)}`, response.status,
  )
  return { payload, status: response.status }
}

function parseSessionResponse(payload: unknown): LiveKitSessionResponse {
  if (!isRecord(payload)) throw new Error('LiveKit Agents API create session returned malformed JSON')
  const sessionId = readString(payload.session_id)
  if (!sessionId) throw new Error('LiveKit Agents API create session response is missing session_id')
  return {
    sessionId,
    ...(readString(payload.room_name) ? { roomName: safeDiagnosticText(readString(payload.room_name)) } : {}),
    ...(readString(payload.dispatch_id) ? { dispatchId: safeDiagnosticText(readString(payload.dispatch_id)) } : {}),
  }
}

function parseInitialMessages(payload: unknown): string[] {
  const messages = isRecord(payload) ? payload.initial_messages : undefined
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('LiveKit Agents API create session response is missing initial_messages (Bot opening)')
  }
  if (messages.length > MAX_INITIAL_MESSAGES_PER_SESSION) {
    throw new Error(`LiveKit Agents API create session returned more than ${MAX_INITIAL_MESSAGES_PER_SESSION} initial_messages`)
  }
  let totalTextLength = 0
  return messages.map((message) => {
    if (!isRecord(message) || message.kind !== 'assistant_message' || typeof message.text !== 'string'
      || !message.text.trim() || message.text.length > MAX_ASSISTANT_TEXT_LENGTH) {
      throw new Error('LiveKit Agents API create session returned malformed initial_messages')
    }
    totalTextLength += message.text.length
    if (totalTextLength > MAX_TOTAL_INITIAL_TEXT_LENGTH) {
      throw new Error('LiveKit Agents API create session returned too much initial_messages text')
    }
    return message.text
  })
}

function parseToolCalls(value: unknown, budget: DiagnosticBudget): OnlineBotToolCall[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.slice(0, MAX_DIAGNOSTIC_ARRAY_ITEMS).flatMap((item): OnlineBotToolCall[] => {
    if (!isRecord(item)) return []
    const toolCall: OnlineBotToolCall = {}
    const fields: Array<[keyof Pick<OnlineBotToolCall, 'callId' | 'toolName' | 'toolType' | 'transport' | 'status' | 'error'>, string]> = [
      ['callId', 'call_id'], ['toolName', 'tool_name'], ['toolType', 'tool_type'], ['transport', 'transport'],
      ['status', 'status'], ['error', 'error'],
    ]
    for (const [target, source] of fields) {
      const field = readString(item[source])
      if (field) toolCall[target] = safeDiagnosticText(field)
    }
    if (Array.isArray(item.phases)) toolCall.phases = item.phases.filter((phase): phase is string => typeof phase === 'string')
      .slice(0, MAX_DIAGNOSTIC_ARRAY_ITEMS).map((phase) => safeDiagnosticText(phase))
    if (typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms)) toolCall.durationMs = item.duration_ms
    for (const [target, source] of [['arguments', 'arguments'], ['request', 'request'], ['result', 'result']] as const) {
      const record = safeRecord(item[source], budget)
      if (record) toolCall[target] = record
    }
    return [toolCall]
  })
}

function parseTurnResponse(payload: unknown, sessionId: string, budget: DiagnosticBudget): LiveKitTurnResponse {
  if (!isRecord(payload)) throw new Error('LiveKit Agents API turn returned malformed JSON')
  const responseSessionId = readString(payload.session_id)
  if (responseSessionId && responseSessionId !== sessionId) throw new Error('LiveKit Agents API turn response session_id does not match the active session')
  const turnId = readString(payload.turn_id)
  if (!turnId) throw new Error('LiveKit Agents API turn response is missing turn_id')
  const status = readString(payload.status) || 'unknown'
  const hasAssistantText = typeof payload.assistant_text === 'string'
  if (status === 'completed' && !hasAssistantText) throw new Error('LiveKit Agents API turn response is missing assistant_text')
  const latencyMs = typeof payload.latency_seconds === 'number' && Number.isFinite(payload.latency_seconds)
    ? Math.round(payload.latency_seconds * 1_000) : undefined
  const assistantText = hasAssistantText
    ? (status === 'completed' ? truncateText(payload.assistant_text as string, MAX_ASSISTANT_TEXT_LENGTH)
      : safeDiagnosticText(payload.assistant_text as string, MAX_ASSISTANT_TEXT_LENGTH)) : ''
  const wasTruncated = budget.truncated
  const toolCalls = parseToolCalls(payload.tool_calls, budget)
  const apiWarnings = safeWarnings(payload.warnings)
  const warnings = budget.truncated && !wasTruncated
    ? [...(apiWarnings ?? []), 'LiveKit tool diagnostics were truncated to the safety budget']
    : apiWarnings
  return { turnId, status, assistantText, ...(latencyMs !== undefined ? { latencyMs } : {}),
    ...(toolCalls ? { toolCalls } : {}), ...(warnings ? { warnings } : {}) }
}

function isRetryableTurnStatus(status: string): boolean { return status === 'timed_out' || status === 'disconnected' }
function isRetryableError(error: unknown): boolean { return error instanceof LiveKitApiError && error.status === 410 }

function toStatusDiagnostic(sessionId: string, attempt: number, status: string, httpStatus: number, message: string): OnlineBotTurn {
  return { role: 'assistant', content: '', sessionId, executionStatus: status, httpStatus, attempt, warnings: [safeDiagnosticText(message)] }
}

async function closeSession(fetchImpl: typeof fetch, baseUrl: string, agentId: string, sessionId: string, token: string): Promise<void> {
  try {
    await callApi(fetchImpl, endpoint(baseUrl, agentId, sessionId), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      'close session', CLOSE_CLIENT_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof LiveKitApiError && error.status === 410) return
    throw error
  }
}

async function runAttempt(testCase: OnlineBotCaseInput, options: {
  agentId: string; baseUrl: string; token: string; suiteId: string; runId: string; userInputs: string[]
  responseTimeoutSeconds: number; fetchImpl: typeof fetch; signal?: AbortSignal; attempt: number; diagnosticBudget: DiagnosticBudget
}): Promise<AttemptResult> {
  const { agentId, baseUrl, token, suiteId, runId, userInputs, responseTimeoutSeconds, fetchImpl, signal, attempt, diagnosticBudget } = options
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  const turns: OnlineBotTurn[] = []
  let session: LiveKitSessionResponse | null = null
  let primaryError: unknown = null
  try {
    throwIfAborted(signal)
    const { response: createResponse, payload: createPayload } = await fetchWithTimeout(fetchImpl, endpoint(baseUrl, agentId), {
      method: 'POST', headers,
      body: JSON.stringify({
        metadata: { suite_id: suiteId, run_id: runId, case_id: testCase.id },
        idle_timeout_seconds: SESSION_IDLE_TIMEOUT_SECONDS,
        connect_timeout_seconds: SESSION_CONNECT_TIMEOUT_SECONDS,
        ready_timeout_seconds: SESSION_READY_TIMEOUT_SECONDS,
        initial_message_timeout_seconds: INITIAL_MESSAGE_TIMEOUT_SECONDS,
      }), signal,
    }, 'create session', CREATE_CLIENT_TIMEOUT_MS, signal,
    async (response) => ({ response, payload: await readJsonResponse(response, 'create session') }))
    // Some failed create responses still include a session_id; retain it for cleanup.
    if (isRecord(createPayload) && readString(createPayload.session_id)) session = parseSessionResponse(createPayload)
    if (!createResponse.ok) throw new LiveKitApiError(
      `LiveKit Agents API create session failed (${createResponse.status}): ${responseDetail(createPayload)}`, createResponse.status,
    )
    if (!session) session = parseSessionResponse(createPayload)
    if (!isRecord(createPayload) || readString(createPayload.status) !== 'ready') {
      throw new Error('LiveKit Agents API create session did not become ready')
    }
    for (const content of parseInitialMessages(createPayload)) {
      turns.push({ role: 'assistant', content, initialMessage: true, sessionId: session.sessionId,
        executionStatus: 'completed', httpStatus: createResponse.status, attempt,
        ...(session.roomName ? { roomName: session.roomName } : {}),
        ...(session.dispatchId ? { dispatchId: session.dispatchId } : {}),
      })
    }
  } catch (error) { primaryError = error }

  if (!primaryError && session) {
    try {
      for (const userInput of userInputs) {
        throwIfAborted(signal)
        turns.push({ role: 'user', content: userInput, sessionId: session.sessionId, attempt })
        const response = await callApi(fetchImpl, `${endpoint(baseUrl, agentId, session.sessionId)}/turns`, {
          method: 'POST', headers,
          body: JSON.stringify({ text: userInput, response_timeout_seconds: responseTimeoutSeconds }), signal,
        }, 'turn', (responseTimeoutSeconds * 1_000) + TURN_CLIENT_TIMEOUT_PADDING_MS, signal)
        const turn = parseTurnResponse(response.payload, session.sessionId, diagnosticBudget)
        turns.push({
          role: 'assistant', content: turn.assistantText, sessionId: session.sessionId, turnId: turn.turnId,
          executionStatus: turn.status, httpStatus: response.status, attempt,
          ...(turn.latencyMs !== undefined ? { latencyMs: turn.latencyMs } : {}),
          ...(session.roomName ? { roomName: session.roomName } : {}), ...(session.dispatchId ? { dispatchId: session.dispatchId } : {}),
          ...(turn.toolCalls ? { toolCalls: turn.toolCalls } : {}), ...(turn.warnings ? { warnings: turn.warnings } : {}),
        })
        if (turn.status !== 'completed') {
          primaryError = new LiveKitApiError(`LiveKit Agent turn ${turn.turnId} did not complete: ${turn.status}`, response.status)
          break
        }
      }
    } catch (error) {
      primaryError = error
      if (session && error instanceof LiveKitApiError && error.status === 410) {
        turns.push(toStatusDiagnostic(session.sessionId, attempt, 'session_expired', 410,
          'LiveKit session expired (HTTP 410); retrying case from first user message'))
      }
    }
  }
  if (session) {
    try {
      // This deliberately has no caller signal: cancellation must not strand a remote test room.
      await closeSession(fetchImpl, baseUrl, agentId, session.sessionId, token)
    } catch (closeError) { if (!primaryError) primaryError = closeError }
  }
  if (primaryError) {
    const retryable = isRetryableError(primaryError)
      || turns.some((turn) => turn.role === 'assistant' && isRetryableTurnStatus(turn.executionStatus ?? ''))
    throw new LiveKitAttemptError(primaryError, turns.slice(0, MAX_RETAINED_TURNS), retryable,
      primaryError instanceof LiveKitApiError ? primaryError.status : undefined)
  }
  if (!session) throw new LiveKitAttemptError(new Error('LiveKit session was not created'), turns, false)
  return { sessionId: session.sessionId, turns: turns.slice(0, MAX_RETAINED_TURNS) }
}

export async function executeLiveKitOnlineBotForCaseWithMetadata(
  testCase: OnlineBotCaseInput, config: LiveKitOnlineBotExecutionConfig,
): Promise<OnlineBotExecutionResult & { retryCount?: number }> {
  const { agentId, baseUrl, token } = validateConfiguration(config)
  const responseTimeoutSeconds = validateResponseTimeout(config.responseTimeoutSeconds)
  const userInputs = extractUserInputs(testCase.input)
  for (const userInput of userInputs) {
    if (userInput.length > MAX_USER_TEXT_LENGTH) throw new Error(`LiveKit Agent turn text exceeds the ${MAX_USER_TEXT_LENGTH} character limit`)
  }
  if (userInputs.length === 0) throw new Error('LiveKit Agent test case has no user input')
  if (userInputs.length > MAX_USER_TURNS_PER_CASE) throw new Error(`LiveKit Agent test case exceeds the ${MAX_USER_TURNS_PER_CASE} turn limit`)
  const fetchImpl = config.fetchImpl ?? fetch
  const diagnostics: OnlineBotTurn[] = []
  const diagnosticBudget = createDiagnosticBudget()
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await runAttempt(testCase, { agentId, baseUrl, token, suiteId: config.suiteId, runId: config.runId,
        userInputs, responseTimeoutSeconds, fetchImpl, signal: config.signal, attempt, diagnosticBudget })
      return {
        cid: result.sessionId,
        actualOutput: truncateText(result.turns.filter((turn) => !turn.initialMessage)
          .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content}`).join('\n'), MAX_ACTUAL_OUTPUT_LENGTH),
        turns: [
          ...(MAX_RETAINED_TURNS > result.turns.length ? diagnostics.slice(-(MAX_RETAINED_TURNS - result.turns.length)) : []),
          ...result.turns,
        ],
        ...(attempt > 1 ? { retryCount: attempt - 1 } : {}),
      }
    } catch (error) {
      const attemptError = error instanceof LiveKitAttemptError ? error : new LiveKitAttemptError(error, [], false)
      diagnostics.push(...attemptError.diagnostics)
      if (attemptError.retryable && attempt === 1) continue
      const retrySuffix = attemptError.retryable ? ` after ${attempt} attempts` : ''
      throw new LiveKitOnlineBotExecutionError(`LiveKit Agent case execution failed${retrySuffix}: ${safeErrorMessage(attemptError)}`, {
        diagnostics: diagnostics.slice(0, MAX_RETAINED_TURNS), retryCount: attempt - 1,
        ...(attemptError.httpStatus !== undefined ? { httpStatus: attemptError.httpStatus } : {}),
      })
    }
  }
  throw new LiveKitOnlineBotExecutionError('LiveKit Agent case execution failed')
}

export async function executeLiveKitOnlineBotForCase(testCase: OnlineBotCaseInput, config: LiveKitOnlineBotExecutionConfig): Promise<string> {
  return (await executeLiveKitOnlineBotForCaseWithMetadata(testCase, config)).actualOutput
}
