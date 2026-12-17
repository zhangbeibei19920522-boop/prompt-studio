import {
  parseOnlineBotRawReply,
  findCurrentRequestTimestampMs,
  resolveTurnMetadataFromRecords,
  resolveCompletedReplyFromRecords,
  readString,
  timestampNsToMs,
  type OnlineBotTurnResult,
} from './online-bot-replies'
import { nanoid } from 'nanoid'

import { parseConversationTurns } from '@/lib/ai/routing-executor'
import {
  queryLokiRange,
  type LokiLogRecord,
  type QueryLokiRangeInput,
} from '@/lib/loki/query'
import { throwIfAborted } from '@/lib/test-run-abort'
import type { OnlineBotEnvironment, OnlineBotTurn } from '@/types/database'

const EXTERNAL_ONLINE_BOT_BASE_URLS: Record<OnlineBotEnvironment, string> = {
  stg: 'https://cdm4o.stg.cicadaspeech.net',
  prod: 'https://cdm4o.prod.cicadaspeech.net',
}
const IN_CLUSTER_ONLINE_BOT_BASE_URLS: Record<OnlineBotEnvironment, string> = {
  stg: 'http://cdm4o.stg.svc.cluster.local',
  prod: 'http://cdm4o.default.svc.cluster.local',
}
const SHARED_ONLINE_BOT_CUSTOMERS = new Set([
  'philipspltv',
  'caairproduct',
  'caairproductfr',
  'cahisensetv',
  'cahisensetvfr',
  'carefrigerator',
  'carefrigeratorfr',
  'tcltvmex',
  'tclsoundbarus',
  'tclapplianceus',
  'estcltvus',
  'estclsoundbarus',
  'estclapplianceus',
  'cdmappliance',
  'cdmlasertv',
  'hisensecriterion',
  'hisensesoundbar',
  'eshisensetv',
  'eslasertv',
  'essoundbar',
  'esrefrigerator',
  'esappliance',
  'estoshibatv',
  'cdmtoshiba',
  'philipsuktv',
  'philipsdetv',
  'philipsestv',
  'philipsfrtv',
  'cdmrefrigerator',
  'philipscstv',
  'philipshutv',
])
const IN_CLUSTER_GRAFANA_BASE_URL = 'http://grafana.logging.svc.cluster.local'
const ONLINE_BOT_WEBHOOK_PATH = '/cdm/webhook'
const ONLINE_BOT_START_SPEECH_RESULT = 'get_stared'
const ONLINE_BOT_STREAM_WAIT_TIMEOUT_MS = 60_000
const ONLINE_BOT_START_METADATA_WAIT_TIMEOUT_MS = 3_000
const ONLINE_BOT_LOKI_FETCH_TIMEOUT_MS = 10_000
const ONLINE_BOT_STREAM_POLL_INTERVAL_MS = 500
const ONLINE_BOT_STREAM_LOOKBACK_MS = 5_000
const ONLINE_BOT_LOKI_QUERY_LIMIT = 500

const DEFAULT_LIVECHAT_DATA = {
  email: 'prompt-qa@example.com',
  type_of_hisense_product: 'hisensetv',
  language: 'en',
}

export interface OnlineBotExecutionConfig {
  customerClient: string
  environment?: OnlineBotEnvironment
  livechatModel: string
  baseUrl?: string
  callSid?: string
  cid?: string
  lokiToken?: string | null
  waitForStreamCompletion?: boolean
  streamWaitTimeoutMs?: number
  queryLokiRangeImpl?: (input: QueryLokiRangeInput) => Promise<LokiLogRecord[]>
  signal?: AbortSignal
}

interface OnlineBotCaseInput {
  id: string
  title: string
  input: string
  context?: string
}

export interface OnlineBotExecutionResult {
  actualOutput: string
  cid: string
  turns: OnlineBotTurn[]
}

interface OnlineBotSessionContext {
  callSid: string
  cid: string
  userId: string
  username: string
  visitorToken: string
  conversationStartTimestamp: number
  startedAtIso: string
}

function normalizeOnlineBotEnvironment(environment?: string | null): OnlineBotEnvironment {
  return environment === 'prod' ? 'prod' : 'stg'
}

function resolveOnlineBotWorkloadNamespace(environment?: OnlineBotEnvironment): string {
  // Production cdm4o runs in the Kubernetes default namespace.
  return normalizeOnlineBotEnvironment(environment) === 'prod' ? 'default' : 'stg'
}

function resolveDefaultBaseUrl(customerClient: string, environment?: OnlineBotEnvironment): string {
  const normalizedEnvironment = normalizeOnlineBotEnvironment(environment)
  const normalizedCustomerClient = customerClient.trim().toLowerCase()
  const isSharedCustomer = SHARED_ONLINE_BOT_CUSTOMERS.has(normalizedCustomerClient)

  if (process.env.KUBERNETES_SERVICE_HOST) {
    if (isSharedCustomer) {
      return IN_CLUSTER_ONLINE_BOT_BASE_URLS[normalizedEnvironment]
    }
    const namespace = resolveOnlineBotWorkloadNamespace(normalizedEnvironment)
    return `http://${normalizedCustomerClient}-cdm4o.${namespace}.svc.cluster.local`
  }

  if (isSharedCustomer) {
    return EXTERNAL_ONLINE_BOT_BASE_URLS[normalizedEnvironment]
  }
  return `https://${normalizedCustomerClient}-cdm4o.${normalizedEnvironment}.cicadaspeech.net`
}

function resolveOnlineBotBaseUrl(
  baseUrl: string | undefined,
  environment: OnlineBotEnvironment | undefined,
  customerClient: string,
): string {
  return baseUrl?.trim() || resolveDefaultBaseUrl(customerClient, environment)
}

function buildWebhookUrl(baseUrl: string | undefined, environment: OnlineBotEnvironment | undefined, customerClient: string): string {
  const normalizedBaseUrl = resolveOnlineBotBaseUrl(baseUrl, environment, customerClient).replace(/\/+$/, '')
  return `${normalizedBaseUrl}${ONLINE_BOT_WEBHOOK_PATH}`
}


function extractUserInputs(input: string): string[] {
  const turns = parseConversationTurns(input)
  if (turns) {
    return turns
      .filter((turn) => turn.role === 'user')
      .map((turn) => turn.content.trim())
      .filter(Boolean)
  }

  const userLines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.toLowerCase().startsWith('user:'))
    .map((line) => line.replace(/^user:\s*/i, '').trim())
    .filter(Boolean)

  return userLines.length > 0 ? userLines : [input.trim()].filter(Boolean)
}

function createSessionContext(config: OnlineBotExecutionConfig): OnlineBotSessionContext {
  const startedAt = new Date()
  return {
    callSid: config.callSid?.trim() || `qa-call-${nanoid()}`,
    cid: config.cid?.trim() || `qa-cid-${nanoid()}`,
    userId: `qa-user-${nanoid()}`,
    username: `qa-guest-${nanoid()}`,
    visitorToken: `qa-token-${nanoid()}`,
    conversationStartTimestamp: startedAt.getTime() / 1000,
    startedAtIso: startedAt.toISOString(),
  }
}

function createMessageId(): string {
  return `qa-msg-${nanoid()}`
}

function shouldPrimeOnlineBotConversation(customerClient: string): boolean {
  return !customerClient.trim().toLowerCase().endsWith('agent')
}

function resolveVisitorHost(environment?: OnlineBotEnvironment): string {
  return normalizeOnlineBotEnvironment(environment) === 'prod'
    ? 'hisense.livechat.cicadaspeech.net'
    : 'hisense.livechat.stg.cicadaspeech.net'
}

function buildLivechatData(livechatModel: string) {
  const trimmedModel = livechatModel.trim()
  return {
    ...DEFAULT_LIVECHAT_DATA,
    ...(trimmedModel ? { model: trimmedModel } : {}),
  }
}

function stringifyPythonLiteral(value: unknown): string {
  if (value === null || value === undefined) {
    return 'None'
  }
  if (typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'None'
  }
  if (typeof value === 'boolean') {
    return value ? 'True' : 'False'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stringifyPythonLiteral(item)).join(', ')}]`
  }
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => `${JSON.stringify(key)}: ${stringifyPythonLiteral(item)}`)
      .join(', ')}}`
  }
  return 'None'
}

function buildUsefulParameters(
  livechatModel: string,
  session: OnlineBotSessionContext,
  config: Pick<OnlineBotExecutionConfig, 'environment'>,
  messageId: string,
): string {
  const livechatData = buildLivechatData(livechatModel)
  return stringifyPythonLiteral({
    collected_info: {},
    upstream_info: {},
    message_id: messageId,
    language_code: livechatData.language,
    livechatData: {
      ...livechatData,
    },
    visitor_info: {
      visitor: {
        _id: session.userId,
        username: session.username,
        status: 'online',
        ts: session.startedAtIso,
        userAgent: 'PromptQAStudio/online-bot-test',
        ip: '127.0.0.1',
        host: resolveVisitorHost(config.environment),
        _updatedAt: session.startedAtIso,
        name: 'Prompt QA',
        token: session.visitorToken,
        visitorEmails: [{ address: livechatData.email }],
        livechatData: {
          ...livechatData,
        },
        lastChat: {
          _id: session.callSid,
          ts: session.startedAtIso,
        },
      },
      success: true,
    },
    user_id: session.userId,
    conversation_start_timestamp: session.conversationStartTimestamp,
    history_strategy: { code: 0, msg: 'user not found' },
  })
}

function readPositiveNumber(value: unknown, fallback: number): number {
  const parsed = Number(readString(value))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function escapeLogqlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function escapeLogqlRegex(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
}

function resolveOnlineBotServiceName(
  baseUrl: string | undefined,
  environment: OnlineBotEnvironment | undefined,
  customerClient: string,
): string {
  const normalizedBaseUrl = resolveOnlineBotBaseUrl(baseUrl, environment, customerClient).replace(/\/+$/, '')
  try {
    return new URL(normalizedBaseUrl).hostname.split('.')[0]?.trim().toLowerCase() ?? ''
  } catch {
    return ''
  }
}

function buildOnlineBotLokiQuery(callSid: string, config: OnlineBotExecutionConfig): string {
  const environment = normalizeOnlineBotEnvironment(config.environment)
  const workloadNamespace = resolveOnlineBotWorkloadNamespace(environment)
  const workloads = new Set([`${workloadNamespace}/cdm4o`])
  const customerClient = config.customerClient.trim().toLowerCase()
  const serviceName = resolveOnlineBotServiceName(config.baseUrl, environment, customerClient)
  if (customerClient) {
    workloads.add(`${workloadNamespace}/${customerClient}-cdm4o`)
  }
  if (serviceName) {
    workloads.add(`${workloadNamespace}/${serviceName}`)
  }

  const workloadSelector = `{workload=~"${[...workloads].map(escapeLogqlRegex).join('|')}"}`
  return `${workloadSelector} |= "${escapeLogqlString(callSid)}"`
}

function resolveOnlineBotLokiGrafanaBaseUrl(): string {
  return process.env.KUBERNETES_SERVICE_HOST ? IN_CLUSTER_GRAFANA_BASE_URL : ''
}

function hasStreamCompletionConfiguration(config: OnlineBotExecutionConfig): boolean {
  if (config.waitForStreamCompletion === false) {
    return false
  }
  if (config.waitForStreamCompletion === true) {
    return true
  }

  return Boolean(
    readString(config.lokiToken)
      || config.queryLokiRangeImpl
      || readString(process.env.GRAFANA_TOKEN)
      || readString(process.env.LOKI_TOKEN)
      || readString(process.env.GRAFANA_COOKIE)
      || readString(process.env.LOKI_BASE_URL)
      || readString(process.env.LOKI_DIRECT_URL)
      || readString(process.env.LOKI_GRAFANA_INTERNAL_URL)
      || readString(process.env.LOKI_GRAFANA_URL),
  )
}

async function waitForOnlineBotStreamCompletion(
  initialReply: string,
  speechResult: string,
  config: OnlineBotExecutionConfig,
  ids: { callSid: string; cid: string },
  requestStartedAt: Date,
  options: { allowInitialReplyWithMetadata?: boolean; metadataOnly?: boolean; timeoutMs?: number } = {},
): Promise<OnlineBotTurnResult> {
  const queryRange = config.queryLokiRangeImpl ?? queryLokiRange
  const timeoutMs = options.timeoutMs ?? readPositiveNumber(config.streamWaitTimeoutMs, ONLINE_BOT_STREAM_WAIT_TIMEOUT_MS)
  const deadlineMs = Date.now() + timeoutMs
  const minTimestampMs = requestStartedAt.getTime()
  let lastError: Error | null = null
  let lastMetadata: Omit<OnlineBotTurnResult, 'reply'> = {}

  while (Date.now() <= deadlineMs) {
    throwIfAborted(config.signal)
    try {
      const remainingTimeoutMs = Math.max(1_000, Math.min(ONLINE_BOT_LOKI_FETCH_TIMEOUT_MS, deadlineMs - Date.now()))
      const records = await queryRange({
        query: buildOnlineBotLokiQuery(ids.callSid, config),
        start: new Date(requestStartedAt.getTime() - ONLINE_BOT_STREAM_LOOKBACK_MS),
        end: new Date(Date.now() + 2_000),
        limit: ONLINE_BOT_LOKI_QUERY_LIMIT,
        direction: 'forward',
        baseUrl: resolveOnlineBotLokiGrafanaBaseUrl(),
        token: config.lokiToken ?? undefined,
        timeoutMs: remainingTimeoutMs,
      })
      const sortedRecords = [...records].sort((left, right) => timestampNsToMs(left.timestampNs) - timestampNsToMs(right.timestampNs))
      const completedReply = options.metadataOnly
        ? ''
        : resolveCompletedReplyFromRecords(sortedRecords, ids.callSid, speechResult, minTimestampMs)
      const metadata = resolveTurnMetadataFromRecords(sortedRecords, ids.callSid, speechResult, minTimestampMs)
      lastMetadata = { ...lastMetadata, ...metadata }
      if (completedReply) {
        return { reply: completedReply, ...lastMetadata }
      }
      if (
        options.allowInitialReplyWithMetadata &&
        (metadata.messageId || metadata.stageName || metadata.sceneName || metadata.masterQuestion)
      ) {
        return { reply: initialReply, ...lastMetadata }
      }
      if (
        options.metadataOnly &&
        sortedRecords.length > 0 &&
        findCurrentRequestTimestampMs(sortedRecords, ids.callSid, speechResult, minTimestampMs) === null
      ) {
        return { reply: initialReply, ...lastMetadata }
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }

    await new Promise<void>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | null = null
      let abort: (() => void) | null = null
      const cleanup = () => {
        if (timeout) {
          clearTimeout(timeout)
        }
        if (abort) {
          config.signal?.removeEventListener('abort', abort)
        }
      }
      abort = () => {
        cleanup()
        reject(new Error('Aborted'))
      }
      timeout = setTimeout(() => {
        cleanup()
        resolve()
      }, ONLINE_BOT_STREAM_POLL_INTERVAL_MS)
      if (!config.signal) {
        return
      }
      config.signal.addEventListener('abort', abort, { once: true })
    })
  }

  if (lastError) {
    return { reply: initialReply, ...lastMetadata }
  }
  return { reply: initialReply, ...lastMetadata }
}

async function postOnlineBotTurn(
  speechResult: string,
  config: OnlineBotExecutionConfig,
  session: OnlineBotSessionContext,
): Promise<OnlineBotTurnResult> {
  throwIfAborted(config.signal)

  const customerClient = config.customerClient.trim()
  const livechatModel = config.livechatModel.trim()
  if (!customerClient) {
    throw new Error('Online Bot test is missing customer_client')
  }

  const body = new URLSearchParams()
  const messageId = createMessageId()
  body.set('CallSid', session.callSid)
  body.set('Cid', session.cid)
  body.set('customer_client', customerClient)
  body.set('llm_scene', 'enter_llm')
  body.set('SpeechResult', speechResult)
  body.set('is_tele', 'false')
  body.set('message_id', messageId)
  body.set('useful_parameters', buildUsefulParameters(livechatModel, session, config, messageId))

  const requestStartedAt = new Date()
  const response = await fetch(buildWebhookUrl(config.baseUrl, normalizeOnlineBotEnvironment(config.environment), customerClient), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: config.signal,
  })

  const rawBody = await response.text()
  if (!response.ok) {
    throw new Error(`Online Bot request failed (${response.status})`)
  }

  const initialReply = parseOnlineBotRawReply(rawBody)
  throwIfAborted(config.signal)
  if (!hasStreamCompletionConfiguration(config)) {
    return { reply: initialReply }
  }

  if (speechResult === ONLINE_BOT_START_SPEECH_RESULT) {
    return waitForOnlineBotStreamCompletion(initialReply, speechResult, config, session, requestStartedAt, {
      allowInitialReplyWithMetadata: true,
      metadataOnly: true,
      timeoutMs: ONLINE_BOT_START_METADATA_WAIT_TIMEOUT_MS,
    })
  }

  return waitForOnlineBotStreamCompletion(initialReply, speechResult, config, session, requestStartedAt)
}

export async function executeOnlineBotForCaseWithMetadata(
  testCase: OnlineBotCaseInput,
  config: OnlineBotExecutionConfig,
): Promise<OnlineBotExecutionResult> {
  const session = createSessionContext(config)
  const userInputs = extractUserInputs(testCase.input)
  const turns: OnlineBotTurn[] = []

  if (shouldPrimeOnlineBotConversation(config.customerClient)) {
    await postOnlineBotTurn(ONLINE_BOT_START_SPEECH_RESULT, config, session)
  }

  for (const userInput of userInputs) {
    turns.push({ role: 'user', content: userInput, sessionId: session.callSid })
    const reply = await postOnlineBotTurn(userInput, config, session)
    turns.push({
      role: 'assistant',
      content: reply.reply,
      sessionId: session.callSid,
      ...(reply.messageId ? { messageId: reply.messageId } : {}),
      ...(reply.stageName ? { stageName: reply.stageName } : {}),
      ...(reply.sceneName ? { sceneName: reply.sceneName } : {}),
      ...(reply.masterQuestion ? { masterQuestion: reply.masterQuestion } : {}),
    })
  }

  return {
    cid: session.callSid,
    actualOutput: turns
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content}`)
      .join('\n'),
    turns,
  }
}

export async function executeOnlineBotForCase(
  testCase: OnlineBotCaseInput,
  config: OnlineBotExecutionConfig,
): Promise<string> {
  const result = await executeOnlineBotForCaseWithMetadata(testCase, config)
  return result.actualOutput
}
