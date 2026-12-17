import { listEnabledLiveKitAgents } from '@/lib/livekit/agent-registry'
import { findProjectById } from '@/lib/db/repositories/projects'
import type { TestSuiteConfig } from '@/types/database'

export class OnlineBotBindingError extends Error {}

// Use the project's saved customer. Browser payloads cannot override the webhook URL.
export function resolveOnlineBotSuiteConfig(projectId: string, agentId?: string): TestSuiteConfig {
  const project = findProjectById(projectId)
  if (!project) throw new OnlineBotBindingError('Project not found')
  if (agentId) {
    const agent = listEnabledLiveKitAgents().find(item => item.id === agentId)
    if (!agent) throw new OnlineBotBindingError('LiveKit Agent is not enabled')
    return {
      provider: '', model: '', apiKey: '', baseUrl: '', targetType: 'online-bot',
      onlineBotRuntime: 'livekit-cloud', onlineBotAgentId: agent.id, onlineBotAgentName: agent.name,
    }
  }
  const customerKey = project.customerKey.trim()
  if (!customerKey || !/^[a-zA-Z0-9_-]+$/.test(customerKey)) {
    throw new OnlineBotBindingError('请先在测试集配置中绑定有效的客户标识。')
  }
  return {
    provider: '', model: '', apiKey: '', baseUrl: '', targetType: 'online-bot',
    onlineBotRuntime: 'cdm4o-webhook', onlineBotCustomerClient: customerKey,
    onlineBotEnvironment: 'stg', onlineBotLivechatModel: '',
  }
}
