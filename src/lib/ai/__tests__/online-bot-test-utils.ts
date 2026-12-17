export function toTimestampNs(timestampMs: number): string {
  return String(BigInt(timestampMs) * BigInt(1_000_000))
}

export function parseUsefulParameters(raw: string | null) {
  return JSON.parse(
    (raw ?? '{}')
      .replace(/\bTrue\b/g, 'true')
      .replace(/\bFalse\b/g, 'false')
      .replace(/\bNone\b/g, 'null'),
  )
}
