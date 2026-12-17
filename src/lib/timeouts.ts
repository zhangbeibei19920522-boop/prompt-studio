function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function readPositiveInteger(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(readString(value), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function formatTimeoutDuration(timeoutMs: number): string {
  if (timeoutMs % 60_000 === 0) {
    const minutes = timeoutMs / 60_000
    return `${minutes} minute${minutes === 1 ? '' : 's'}`
  }
  if (timeoutMs % 1_000 === 0) {
    const seconds = timeoutMs / 1_000
    return `${seconds} second${seconds === 1 ? '' : 's'}`
  }
  return `${timeoutMs}ms`
}

export const BUSINESS_RULES_COVERAGE_TIMEOUT_MS = 120_000
export const BUSINESS_RULES_COVERAGE_MAX_ATTEMPTS = 6

export class FetchJsonDeadlineError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${formatTimeoutDuration(timeoutMs)}. Background analysis may continue; retry to check the result.`)
    this.name = 'FetchJsonDeadlineError'
  }
}

export async function fetchJsonWithDeadline<T = unknown>(
  url: string,
  input: { timeoutMs: number; label: string; signal?: AbortSignal },
): Promise<{ response: Response; result: T }> {
  const controller = new AbortController()
  const { signal, timeoutMs, label } = input
  let timeout: ReturnType<typeof setTimeout> | undefined
  let rejectCancelled: ((reason: unknown) => void) | undefined
  const cancelled = new Promise<never>((_resolve, reject) => { rejectCancelled = reject })
  const onCallerAbort = () => {
    controller.abort(signal?.reason)
    rejectCancelled?.(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  if (signal?.aborted) onCallerAbort()
  else signal?.addEventListener('abort', onCallerAbort, { once: true })

  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(new FetchJsonDeadlineError(label, timeoutMs))
      controller.abort()
    }, timeoutMs)
  })
  try {
    const request = (async () => {
      const response = await fetch(url, { signal: controller.signal })
      const result = await response.json() as T
      return { response, result }
    })()
    return await Promise.race([request, deadline, cancelled])
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onCallerAbort)
  }
}

export async function fetchJsonWithDeadlineRetry<T = unknown>(
  url: string,
  input: { timeoutMs: number; label: string; signal?: AbortSignal; maxAttempts?: number; onDeadline?: () => void },
): Promise<{ response: Response; result: T }> {
  const requestedAttempts = input.maxAttempts
  if (requestedAttempts !== undefined && (
    typeof requestedAttempts !== 'number' ||
    !Number.isSafeInteger(requestedAttempts) ||
    requestedAttempts < 1 ||
    requestedAttempts > BUSINESS_RULES_COVERAGE_MAX_ATTEMPTS
  )) {
    throw new RangeError(`maxAttempts must be an integer from 1 to ${BUSINESS_RULES_COVERAGE_MAX_ATTEMPTS}`)
  }
  const maxAttempts = requestedAttempts ?? BUSINESS_RULES_COVERAGE_MAX_ATTEMPTS
  let attempts = 0
  for (;;) {
    attempts += 1
    try {
      return await fetchJsonWithDeadline<T>(url, input)
    } catch (error) {
      if (input.signal?.aborted) {
        throw input.signal.reason ?? new DOMException('Aborted', 'AbortError')
      }
      if (!(error instanceof FetchJsonDeadlineError) || attempts >= maxAttempts) throw error
      input.onDeadline?.()
      if (input.signal?.aborted) {
        throw input.signal.reason ?? new DOMException('Aborted', 'AbortError')
      }
    }
  }
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise
  }

  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${formatTimeoutDuration(timeoutMs)}`))
    }, timeoutMs)

    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
