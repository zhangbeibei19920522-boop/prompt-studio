type FetchLike = typeof globalThis.fetch

const DEFAULT_LOKI_GRAFANA_URL = 'https://loki.default.cicadaspeech.net'
const DEFAULT_LOKI_DATASOURCE_UID = 'loki'
const DEFAULT_FETCH_TIMEOUT_MS = 3000
const DEFAULT_QUERY_LIMIT = 5000

export interface LokiLogRecord {
  timestampNs: string
  labels: Record<string, string>
  record: Record<string, unknown>
}

export interface QueryLokiRangeInput {
  query: string
  start: Date
  end: Date
  limit?: number
  direction?: 'forward' | 'backward'
  timeoutMs?: number
  baseUrl?: string | null
  directBaseUrl?: string | null
  datasourceUid?: string | null
  token?: string | null
  cookie?: string | null
  fetchImpl?: FetchLike
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readPositiveInteger(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
  }
  const parsed = Number.parseInt(readString(value), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function toNanoseconds(date: Date): string {
  return String(date.getTime() * 1_000_000)
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function parseEmbeddedJsonObject(value: string): Record<string, unknown> | null {
  const start = value.indexOf('{')
  if (start < 0) {
    return null
  }

  for (let end = value.lastIndexOf('}'); end > start; end = value.lastIndexOf('}', end - 1)) {
    const parsed = parseJsonObject(value.slice(start, end + 1))
    if (parsed) {
      return parsed
    }
  }

  return null
}

function parseLogRecord(line: string): Record<string, unknown> {
  const outer = parseJsonObject(line) ?? parseEmbeddedJsonObject(line) ?? { message: line }

  for (const key of ['log', 'message', 'msg']) {
    const nestedValue = Reflect.get(outer, key)
    if (typeof nestedValue !== 'string') {
      continue
    }
    const nested = parseJsonObject(nestedValue.trim()) ?? parseEmbeddedJsonObject(nestedValue)
    if (nested) {
      return { ...outer, ...nested }
    }
  }

  return outer
}

function readLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(value)
      .map(([key, labelValue]) => [key, readString(labelValue)])
      .filter(([, labelValue]) => Boolean(labelValue)),
  )
}

function readLokiRecords(payload: unknown): LokiLogRecord[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return []
  }
  const data = Reflect.get(payload, 'data')
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return []
  }
  const result = Reflect.get(data, 'result')
  if (!Array.isArray(result)) {
    return []
  }

  const records: LokiLogRecord[] = []
  for (const streamResult of result) {
    if (!streamResult || typeof streamResult !== 'object' || Array.isArray(streamResult)) {
      continue
    }
    const labels = readLabels(Reflect.get(streamResult, 'stream'))
    const values = Reflect.get(streamResult, 'values')
    if (!Array.isArray(values)) {
      continue
    }

    for (const value of values) {
      if (!Array.isArray(value) || value.length < 2) {
        continue
      }
      const timestampNs = readString(value[0])
      const line = readString(value[1])
      if (!timestampNs || !line) {
        continue
      }
      records.push({
        timestampNs,
        labels,
        record: parseLogRecord(line),
      })
    }
  }

  return records
}

function resolveQueryRangeUrl(input: {
  baseUrl: string
  directBaseUrl: string
  datasourceUid: string
}): URL {
  return input.directBaseUrl
    ? new URL('/loki/api/v1/query_range', input.directBaseUrl)
    : new URL(
      `/api/datasources/proxy/uid/${encodeURIComponent(input.datasourceUid)}/loki/api/v1/query_range`,
      input.baseUrl,
    )
}

export async function queryLokiRange(input: QueryLokiRangeInput): Promise<LokiLogRecord[]> {
  const token = readString(input.token)
    || readString(process.env.GRAFANA_TOKEN)
    || readString(process.env.LOKI_TOKEN)
  const directBaseUrl = readString(input.directBaseUrl)
    || (token ? '' : readString(process.env.LOKI_BASE_URL))
    || (token ? '' : readString(process.env.LOKI_DIRECT_URL))
  const baseUrl = readString(input.baseUrl)
    || readString(process.env.LOKI_GRAFANA_INTERNAL_URL)
    || readString(process.env.LOKI_GRAFANA_URL)
    || DEFAULT_LOKI_GRAFANA_URL
  const datasourceUid = readString(input.datasourceUid)
    || readString(process.env.LOKI_DATASOURCE_UID)
    || DEFAULT_LOKI_DATASOURCE_UID
  const cookie = readString(input.cookie) || readString(process.env.GRAFANA_COOKIE)
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  const timeoutMs = readPositiveInteger(input.timeoutMs, readPositiveInteger(process.env.LOKI_FETCH_TIMEOUT_MS, DEFAULT_FETCH_TIMEOUT_MS))

  if (!fetchImpl) {
    throw new Error('Loki range query failed: fetch is unavailable')
  }

  const url = resolveQueryRangeUrl({ baseUrl, directBaseUrl, datasourceUid })
  url.searchParams.set('query', input.query)
  url.searchParams.set('start', toNanoseconds(input.start))
  url.searchParams.set('end', toNanoseconds(input.end))
  url.searchParams.set('limit', String(input.limit ?? DEFAULT_QUERY_LIMIT))
  url.searchParams.set('direction', input.direction ?? 'forward')

  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (cookie) headers.Cookie = cookie

  const signal = typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  const response = await fetchImpl(url.toString(), { headers, signal })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(`Loki range query failed: HTTP ${response.status}`)
  }

  const status = payload && typeof payload === 'object' ? readString(Reflect.get(payload, 'status')) : ''
  if (status && status !== 'success') {
    const message = payload && typeof payload === 'object'
      ? readString(Reflect.get(payload, 'error')) || status
      : status
    throw new Error(`Loki range query failed: ${message}`)
  }

  return readLokiRecords(payload)
}
