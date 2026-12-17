import { NextRequest, NextResponse } from 'next/server'
import { getDb } from '@/lib/db'

import { fetchOnlineConversationInfo } from '@/lib/conversation-source/client'
import type { OnlineConversation } from '@/lib/conversation-source/types'
import { buildConversationInfoApiUrl } from '@/lib/conversation-source/url'
import { createTestCasesBatch } from '@/lib/db/repositories/test-cases'
import { createTestSuite } from '@/lib/db/repositories/test-suites'
import { OnlineBotBindingError, resolveOnlineBotSuiteConfig } from '@/lib/test-suite-generation/online-bot-binding'

function normalizeConversationIds(value: unknown): string[] {
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,\uFF0C;\uFF1B]+/)
      : []
  const ids = rawValues
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
  return Array.from(new Set(ids))
}

function truncateText(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: projectId } = await params
    const body = await request.json()
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const config = resolveOnlineBotSuiteConfig(projectId, body.onlineBotAgentId)
    const customerClient = config.onlineBotCustomerClient ?? ''
    const conversationIds = normalizeConversationIds(body.conversationIds)

    if (!name) {
      return NextResponse.json(
        { success: false, data: null, error: 'Field "name" is required' },
        { status: 400 },
      )
    }
    if (conversationIds.length === 0 || conversationIds.length > 100 || conversationIds.some(id => id.length > 256)) {
      return NextResponse.json(
        { success: false, data: null, error: 'Provide 1–100 valid CIDs' },
        { status: 400 },
      )
    }

    const conversationInfoEnvironment = 'prod'
    const infoApiUrl = buildConversationInfoApiUrl(conversationInfoEnvironment)
    const importedAt = new Date().toISOString()
    const conversations: OnlineConversation[] = []
    for (const conversationId of conversationIds) {
      conversations.push(
        await fetchOnlineConversationInfo({
          apiUrl: infoApiUrl,
          conversationId,
        }),
      )
    }

    const cases = conversations.map((conversation, index) => {
      const requestedConversationId = conversationIds[index] ?? conversation.conversationId
      const sourceConversationId = conversation.conversationId || requestedConversationId
      const userTurns = conversation.turns
        .filter((turn) => turn.sender === 'user')
        .map((turn) => turn.message.trim())
        .filter(Boolean)

      if (userTurns.length === 0) {
        throw new Error(`Conversation has no user utterance: ${requestedConversationId}`)
      }

      const firstUserTurn = truncateText(userTurns[0] ?? '', 48)
      return {
        title: firstUserTurn
          ? `CID ${sourceConversationId}: ${firstUserTurn}`
          : `CID ${sourceConversationId}`,
        context: '',
        // Keep every utterance as an explicit turn.  LiveKit's stateful runner
        // consumes this existing conversation format one User turn at a time.
        // No assistant placeholder is added because imported transcripts do not
        // carry an expected response for each historical user message.
        input: userTurns.map((turn) => `User: ${turn}`).join('\n'),
        expectedOutput: '',
        expectedIntent: null,
        metadata: {
          source: 'conversation-info',
          sourceConversationId,
          sourceCustomer: conversation.customer || customerClient,
          sourceEnvironment: conversationInfoEnvironment,
          sourceStartedAt: conversation.startedAt,
          sourceEndedAt: conversation.endedAt,
          importedAt,
          onlineBotLivechatModel: '',
        },
        sortOrder: index,
      }
    })

    const data = getDb().transaction(() => {
      const suite = createTestSuite({
        projectId, section: 'full-flow', name, config, status: 'ready',
        description: 'Imported from ' + cases.length + ' conversation CIDs',
      })
      return { suite, cases: createTestCasesBatch(suite.id, cases) }
    })()

    return NextResponse.json(
      {
        success: true,
        data,
      },
      { status: 201 },
    )
  } catch (err) {
    if (err instanceof OnlineBotBindingError) {
      return NextResponse.json({ success: false, data: null, error: err.message }, { status: 400 })
    }
    return NextResponse.json(
      { success: false, data: null, error: '会话导入失败，请检查 CID 和会话服务配置。' },
      { status: 502 },
    )
  }
}
