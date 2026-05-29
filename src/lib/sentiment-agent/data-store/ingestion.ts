import type {
  InMemorySentimentDataStore,
  MonorepoSentimentConnector,
  RawSentimentConversation,
  RawSentimentDetail,
} from "./types"

export interface PastDaysWindowInput {
  now: string
  days: number
  timezone: string
}

export interface SentimentIngestionWindow {
  start: string
  end: string
  timezone: string
}

export interface IngestMonorepoSentimentWindowInput {
  connector: MonorepoSentimentConnector
  store: InMemorySentimentDataStore
  account: string
  window: SentimentIngestionWindow
  pageSize?: number
  maxPages?: number
  conversationDetailLimit?: number
  frtThresholdSeconds?: number
  filters?: Record<string, unknown>
}

export interface IngestMonorepoSentimentWindowSummary {
  account: string
  windowStart: string
  windowEnd: string
  conversationCount: number
  detailCount: number
  frtReportFetched: boolean
}

function dateOnly(value: string): { year: number; month: number; day: number } {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) throw new Error(`Invalid ISO date: ${value}`)
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  }
}

function offsetSuffix(value: string): string {
  const match = value.match(/(Z|[+-]\d{2}:\d{2})$/)
  return match?.[1] && match[1] !== "Z" ? match[1] : "+00:00"
}

export function buildPastDaysWindow(input: PastDaysWindowInput): SentimentIngestionWindow {
  const { year, month, day } = dateOnly(input.now)
  const startMs = Date.UTC(year, month - 1, day) - input.days * 24 * 60 * 60 * 1000
  const startDate = new Date(startMs).toISOString().slice(0, 10)
  return {
    start: `${startDate}T00:00:00${offsetSuffix(input.now)}`,
    end: input.now,
    timezone: input.timezone,
  }
}

function rowsFromSearchResult(result: Awaited<ReturnType<MonorepoSentimentConnector["searchConversations"]>>): {
  list: RawSentimentConversation[]
  count: number
} {
  const data = result.data
  return {
    list: Array.isArray(data?.list) ? data.list as RawSentimentConversation[] : [],
    count: typeof data?.count === "number" ? data.count : 0,
  }
}

function conversationId(row: RawSentimentConversation): string {
  return typeof row.conversation_id === "string" ? row.conversation_id : String(row.conversation_id ?? "")
}

function persistRawReport(
  store: InMemorySentimentDataStore,
  source: string,
  account: string,
  window: SentimentIngestionWindow,
  raw: unknown,
  requestParams?: Record<string, unknown>
): void {
  store.ingestRawReport?.({
    source,
    account,
    windowStart: window.start,
    windowEnd: window.end,
    timezone: window.timezone,
    raw,
    requestParams,
  })
}

export async function ingestMonorepoSentimentWindow(
  input: IngestMonorepoSentimentWindowInput
): Promise<IngestMonorepoSentimentWindowSummary> {
  const pageSize = input.pageSize ?? 100
  const maxPages = input.maxPages ?? 1000
  const allRows: RawSentimentConversation[] = []
  let total = 0

  for (let page = 1; page <= maxPages; page += 1) {
    const result = await input.connector.searchConversations({
      account: input.account,
      windowStart: input.window.start,
      windowEnd: input.window.end,
      timezone: input.window.timezone,
      page,
      pageSize,
      filters: input.filters,
    })
    const { list, count } = rowsFromSearchResult(result)
    total = count
    if (list.length === 0) break

    const rows = list.map((row) => ({ ...row, account: input.account }))
    allRows.push(...rows)
    input.store.ingestConversations(rows, {
      source: "sentimentSearch",
      account: input.account,
      windowStart: input.window.start,
      windowEnd: input.window.end,
      timezone: input.window.timezone,
      requestParams: { page, pageSize, filters: input.filters },
    })

    if (allRows.length >= total || list.length < pageSize) break
  }

  const detailLimit = input.conversationDetailLimit ?? 0
  const detailRows: RawSentimentDetail[] = []
  for (const row of allRows.slice(0, detailLimit)) {
    const id = conversationId(row)
    if (!id) continue
    const detail = await input.connector.getConversationDetail({
      account: input.account,
      conversationId: id,
      debugMode: "OFF",
    })
    if (detail.data && typeof detail.data === "object") {
      detailRows.push({ ...(detail.data as RawSentimentDetail), account: input.account })
    }
  }
  if (detailRows.length > 0) {
    input.store.ingestDetails(detailRows, {
      source: "sentimentDetail",
      account: input.account,
      windowStart: input.window.start,
      windowEnd: input.window.end,
      timezone: input.window.timezone,
      requestParams: { detailLimit },
    })
  }

  let frtReportFetched = false
  const frtReport = await input.connector.getFrtReport({
    account: input.account,
    windowStart: input.window.start,
    windowEnd: input.window.end,
    timezone: input.window.timezone,
    frtThresholdSeconds: input.frtThresholdSeconds,
    filters: input.filters,
  })
  if (frtReport.data && typeof frtReport.data === "object") {
    input.store.ingestFrtReport({
      account: input.account,
      windowStart: input.window.start,
      windowEnd: input.window.end,
      raw: frtReport.data as {
        sla_compliance_rate?: unknown
        agv_response_time?: unknown
        sla_breaches?: unknown
      },
    })
    frtReportFetched = true
  }

  const agentFrtReport = await input.connector.getAgentFrtReport({
    account: input.account,
    windowStart: input.window.start,
    windowEnd: input.window.end,
    timezone: input.window.timezone,
    frtThresholdSeconds: input.frtThresholdSeconds,
    filters: input.filters,
  })
  if (agentFrtReport.data !== undefined) {
    persistRawReport(input.store, "sentiment_agent_frt_report", input.account, input.window, agentFrtReport.data, {
      frtThresholdSeconds: input.frtThresholdSeconds,
      filters: input.filters,
    })
  }

  const agentPerformance = await input.connector.getAgentPerformance({
    account: input.account,
    windowStart: input.window.start,
    windowEnd: input.window.end,
    timezone: input.window.timezone,
  })
  if (agentPerformance.data !== undefined) {
    persistRawReport(input.store, "agent_performance", input.account, input.window, agentPerformance.data)
  }

  const teamPerformance = await input.connector.getTeamPerformance({
    account: input.account,
    windowStart: input.window.start,
    windowEnd: input.window.end,
    timezone: input.window.timezone,
  })
  if (teamPerformance.data !== undefined) {
    persistRawReport(input.store, "team_performance", input.account, input.window, teamPerformance.data)
  }

  return {
    account: input.account,
    windowStart: input.window.start,
    windowEnd: input.window.end,
    conversationCount: allRows.length,
    detailCount: detailRows.length,
    frtReportFetched,
  }
}
