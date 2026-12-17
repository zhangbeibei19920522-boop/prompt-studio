import { enrichKnowledgeMetadata } from '@/lib/knowledge/metadata-enrichment'

describe('knowledge metadata enrichment', () => {
  it('infers generic intent subject domain and device without OPPO-specific rules', () => {
    const metadata = enrichKnowledgeMetadata({
      question: 'How to set the Audio Out jack on the television to Fixed or Variable.',
      answer: 'Open audio settings and choose Fixed or Variable.',
    })

    expect(metadata).toEqual(
      expect.objectContaining({
        intent: 'how_to',
        subject: 'Audio Out jack',
        domain: 'audio',
        device: 'tv',
        metadataSource: 'generic_rules',
      }),
    )
  })

  it('keeps source metadata before applying generic inference', () => {
    const metadata = enrichKnowledgeMetadata({
      question: 'What is HDMI 1.4?',
      answer: 'HDMI 1.4 supports increased resolutions.',
      existingMetadata: {
        intent: 'source_intent',
        subject: 'Source HDMI Subject',
        domain: 'source_domain',
      },
    })

    expect(metadata).toEqual(
      expect.objectContaining({
        intent: 'source_intent',
        subject: 'Source HDMI Subject',
        domain: 'source_domain',
        metadataSource: 'source',
      }),
    )
  })

  it('uses scoped product model as product metadata and avoids making the model the subject', () => {
    const metadata = enrichKnowledgeMetadata({
      question: 'Is this TV good for playing games?',
      answer: 'The 65M550KU supports low-latency gaming features.',
      scope: {
        productModel: ['model - 65M550KU'],
      },
    })

    expect(metadata).toEqual(
      expect.objectContaining({
        intent: 'compatibility',
        subject: 'playing games',
        domain: 'gaming',
        device: 'tv',
        product_model: '65M550KU',
        metadataSource: 'generic_rules',
      }),
    )
  })
})
