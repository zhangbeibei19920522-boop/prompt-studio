describe('LiveKit Agent registry', () => {
  const originalAgents = process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS

  afterEach(() => {
    if (originalAgents === undefined) {
      delete process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS
    } else {
      process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS = originalAgents
    }
    vi.resetModules()
  })

  it('returns only enabled LiveKit Cloud Agent options', async () => {
    process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS = JSON.stringify([
      { id: 'agent-tv-us', name: 'Hisense TV US', enabled: true, deploymentTarget: 'livekit_cloud' },
      { id: 'agent-disabled', name: 'Disabled', enabled: false, deploymentTarget: 'livekit_cloud' },
      { id: 'agent-self-hosted', name: 'Self hosted', enabled: true, deploymentTarget: 'self_hosted' },
    ])

    const { listEnabledLiveKitAgents } = await import('@/lib/livekit/agent-registry')

    expect(listEnabledLiveKitAgents()).toEqual([
      { id: 'agent-tv-us', name: 'Hisense TV US' },
    ])
  })

  it('rejects invalid and duplicate enabled Cloud Agent IDs', async () => {
    const { listEnabledLiveKitAgents } = await import('@/lib/livekit/agent-registry')

    process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS = JSON.stringify([
      { id: '', name: 'Missing ID', enabled: true, deploymentTarget: 'livekit_cloud' },
    ])
    expect(() => listEnabledLiveKitAgents()).toThrow('LiveKit Agent id is required')

    process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS = JSON.stringify([
      { id: 'agent-tv-us', name: 'TV US', enabled: true, deploymentTarget: 'livekit_cloud' },
      { id: 'agent-tv-us', name: 'TV US duplicate', enabled: true, deploymentTarget: 'livekit_cloud' },
    ])
    expect(() => listEnabledLiveKitAgents()).toThrow('Duplicate enabled LiveKit Agent id: agent-tv-us')
  })

  it('rejects duplicate enabled Cloud Agent names', async () => {
    const { listEnabledLiveKitAgents } = await import('@/lib/livekit/agent-registry')
    process.env.PROMPT_QA_STUDIO_LIVEKIT_AGENTS = JSON.stringify([
      { id: 'agent-tv-us', name: 'Hisense TV', enabled: true, deploymentTarget: 'livekit_cloud' },
      { id: 'agent-tv-ca', name: 'Hisense TV', enabled: true, deploymentTarget: 'livekit_cloud' },
    ])

    expect(() => listEnabledLiveKitAgents()).toThrow('Duplicate enabled LiveKit Agent name: Hisense TV')
  })
})
