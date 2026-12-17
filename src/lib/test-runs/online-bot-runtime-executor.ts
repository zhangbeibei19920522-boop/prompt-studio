import { executeLiveKitOnlineBotForCaseWithMetadata } from '@/lib/ai/livekit-online-bot-executor'
import {
  executeOnlineBotForCaseWithMetadata,
  type OnlineBotExecutionResult,
} from '@/lib/ai/online-bot-executor'
import { isEnabledLiveKitAgent } from '@/lib/livekit/agent-registry'
import type { TestCase, TestSuite } from '@/types/database'

export interface ConfiguredOnlineBotExecutionResult extends OnlineBotExecutionResult {
  onlineBotRetryCount?: number
}

export function isLiveKitOnlineBotSuite(suite: TestSuite): boolean {
  return suite.config.onlineBotRuntime === 'livekit-cloud'
}

function getLiveKitAgentId(suite: TestSuite): string {
  const agentId = suite.config.onlineBotAgentId?.trim() ?? ''
  if (!agentId) {
    throw new Error('LiveKit Online Bot test suite is missing its saved Agent')
  }
  if (!isEnabledLiveKitAgent(agentId)) {
    throw new Error('LiveKit Online Bot saved Agent is no longer enabled')
  }
  return agentId
}

export async function executeConfiguredOnlineBotCase(input: {
  testCase: TestCase
  suite: TestSuite
  runId: string
  lokiToken?: string | null
  signal?: AbortSignal
}): Promise<ConfiguredOnlineBotExecutionResult> {
  const { testCase, suite, runId, signal } = input
  if (isLiveKitOnlineBotSuite(suite)) {
    const result = await executeLiveKitOnlineBotForCaseWithMetadata(testCase, {
      agentId: getLiveKitAgentId(suite),
      suiteId: suite.id,
      runId,
      signal,
    })
    return {
      actualOutput: result.actualOutput,
      cid: result.cid,
      turns: result.turns,
      ...(result.retryCount !== undefined ? { onlineBotRetryCount: result.retryCount } : {}),
    }
  }

  return executeOnlineBotForCaseWithMetadata(testCase, {
    customerClient: suite.config.onlineBotCustomerClient ?? '',
    environment: suite.config.onlineBotEnvironment ?? 'stg',
    livechatModel: typeof testCase.metadata?.onlineBotLivechatModel === 'string'
      ? testCase.metadata.onlineBotLivechatModel
      : suite.config.onlineBotLivechatModel ?? '',
    lokiToken: input.lokiToken,
    signal,
  })
}

export function getOnlineBotExecutionFailureDetails(error: unknown): {
  onlineBotTurns?: OnlineBotExecutionResult['turns']
  onlineBotRetryCount?: number
} {
  if (!error || typeof error !== 'object') return {}
  const candidate = error as { name?: unknown; diagnostics?: unknown; retryCount?: unknown }
  if (candidate.name !== 'LiveKitOnlineBotExecutionError') return {}
  return {
    ...(Array.isArray(candidate.diagnostics) ? { onlineBotTurns: candidate.diagnostics as OnlineBotExecutionResult['turns'] } : {}),
    ...(typeof candidate.retryCount === 'number' ? { onlineBotRetryCount: candidate.retryCount } : {}),
  }
}
