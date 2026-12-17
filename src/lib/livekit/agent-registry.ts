export interface LiveKitAgentOption {
  id: string
  name: string
}

export class LiveKitAgentRegistryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LiveKitAgentRegistryError'
  }
}

interface LiveKitAgentRegistryEntry extends LiveKitAgentOption {
  enabled: boolean
  deploymentTarget: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRegistryEntry(value: unknown): LiveKitAgentRegistryEntry {
  if (!isRecord(value)) {
    throw new LiveKitAgentRegistryError('LiveKit Agent entries must be objects')
  }

  const enabled = value.enabled === true
  const deploymentTarget = typeof value.deploymentTarget === 'string' ? value.deploymentTarget : ''
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  const name = typeof value.name === 'string' ? value.name.trim() : ''

  if (enabled && deploymentTarget === 'livekit_cloud') {
    if (!id) throw new LiveKitAgentRegistryError('LiveKit Agent id is required')
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) {
      throw new LiveKitAgentRegistryError(`Invalid LiveKit Agent id: ${id}`)
    }
    if (!name) throw new LiveKitAgentRegistryError('LiveKit Agent name is required')
  }

  return { id, name, enabled, deploymentTarget }
}

export function listEnabledLiveKitAgents(): LiveKitAgentOption[] {
  const rawRegistry = process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS?.trim()
  if (!rawRegistry) return []

  let parsed: unknown
  try {
    parsed = JSON.parse(rawRegistry)
  } catch {
    throw new LiveKitAgentRegistryError('PROMPT_QA_STUDIO_LIVEKIT_AGENTS must be valid JSON')
  }

  if (!Array.isArray(parsed)) {
    throw new LiveKitAgentRegistryError('PROMPT_QA_STUDIO_LIVEKIT_AGENTS must be a JSON array')
  }

  const options: LiveKitAgentOption[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  for (const value of parsed) {
    const entry = parseRegistryEntry(value)
    if (!entry.enabled || entry.deploymentTarget !== 'livekit_cloud') continue
    if (seenIds.has(entry.id)) {
      throw new LiveKitAgentRegistryError(`Duplicate enabled LiveKit Agent id: ${entry.id}`)
    }
    const normalizedName = entry.name.toLocaleLowerCase()
    if (seenNames.has(normalizedName)) {
      throw new LiveKitAgentRegistryError(`Duplicate enabled LiveKit Agent name: ${entry.name}`)
    }
    seenIds.add(entry.id)
    seenNames.add(normalizedName)
    options.push({ id: entry.id, name: entry.name })
  }

  return options
}

export function isEnabledLiveKitAgent(agentId: string): boolean {
  return listEnabledLiveKitAgents().some((agent) => agent.id === agentId)
}

export function getLiveKitAgentsApiConfig(): { baseUrl: string; token: string } {
  return {
    baseUrl: process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS_API_BASE_URL?.trim() ?? '',
    token: process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS_API_TOKEN?.trim() ?? '',
  }
}
