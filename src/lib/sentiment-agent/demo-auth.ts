export type SentimentDemoAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string }

const DEMO_TOKEN_ENV = "SENTIMENT_AGENT_DEMO_TOKEN"

function configuredToken(env: NodeJS.ProcessEnv): string {
  return typeof env[DEMO_TOKEN_ENV] === "string" ? env[DEMO_TOKEN_ENV].trim() : ""
}

function bearerToken(value: string | null): string {
  const match = value?.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() ?? ""
}

function tokenFromRequest(request: Request): string {
  const url = new URL(request.url)
  return (
    request.headers.get("X-Sentiment-Demo-Token")?.trim()
    || bearerToken(request.headers.get("Authorization"))
    || url.searchParams.get("token")?.trim()
    || ""
  )
}

export function authorizeSentimentDemoToken(
  token: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): SentimentDemoAuthResult {
  const expected = configuredToken(env)
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: `${DEMO_TOKEN_ENV} is not configured`,
    }
  }

  if (!token || token !== expected) {
    return {
      ok: false,
      status: 401,
      error: "Invalid Sentiment Agent demo token",
    }
  }

  return { ok: true }
}

export function authorizeSentimentDemoRequest(
  request: Request,
  env: NodeJS.ProcessEnv = process.env
): SentimentDemoAuthResult {
  return authorizeSentimentDemoToken(tokenFromRequest(request), env)
}
