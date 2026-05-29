import type {
  ConversationDetailRequest,
  FrtReportRequest,
  MonorepoSentimentConnector,
  MonorepoSentimentConnectorConfig,
  MonorepoWindowRequest,
  SearchConversationsRequest,
} from "./types"

type JsonResponse<T> = T & { code?: number; data?: unknown }

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "")
}

function toEpochSeconds(value: string): number {
  return Math.floor(new Date(value).getTime() / 1000)
}

function windowPayload(input: MonorepoWindowRequest): Record<string, unknown> {
  return {
    customer: input.account,
    start_date: toEpochSeconds(input.windowStart),
    end_date: toEpochSeconds(input.windowEnd),
    timezone: input.timezone,
  }
}

async function parseJson<T>(response: Response): Promise<T> {
  const parsed = await response.json() as JsonResponse<T>
  return parsed as T
}

export function createMonorepoSentimentConnector(config: MonorepoSentimentConnectorConfig): MonorepoSentimentConnector {
  const baseUrl = normalizeBaseUrl(config.baseUrl)
  const fetcher = config.fetcher ?? fetch

  async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetcher(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${config.token}`,
        Cookie: `sessionid=${config.sessionId}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    })
    return parseJson<T>(response)
  }

  return {
    searchConversations(input: SearchConversationsRequest) {
      return post("/api/sentimentSearch/", {
        ...windowPayload(input),
        ...(input.filters ?? {}),
        page: input.page ?? 1,
        pagesize: input.pageSize ?? 50,
      })
    },
    getConversationDetail(input: ConversationDetailRequest) {
      return post("/api/sentimentDetail/", {
        customer: input.account,
        conversation_id: input.conversationId,
        debug_mode: input.debugMode ?? "OFF",
      })
    },
    getAgentPerformance(input: MonorepoWindowRequest) {
      return post("/api/agent_performance/", windowPayload(input))
    },
    getTeamPerformance(input: MonorepoWindowRequest) {
      return post("/api/team_performance/", windowPayload(input))
    },
    getFrtReport(input: FrtReportRequest) {
      return post("/api/sentiment_frt_report/", {
        ...windowPayload(input),
        ...(input.filters ?? {}),
        frt_threshold: input.frtThresholdSeconds,
      })
    },
    getAgentFrtReport(input: FrtReportRequest) {
      return post("/api/sentiment_agent_frt_report/", {
        ...windowPayload(input),
        ...(input.filters ?? {}),
        frt_threshold: input.frtThresholdSeconds,
      })
    },
  }
}
