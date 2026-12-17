import type { FocusEntity, PlannerRuntimeContext, ResolvedScope, SemanticToolInput } from "./schemas"

export type ScopeResolution =
  | {
      status: "ready"
      scope: ResolvedScope
      assumptions: string[]
      usedDefaultAccount: boolean
    }
  | {
      status: "needs_clarification"
      reason: "missing_account"
      missingFields: ["account"]
      clarificationQuestion: string
      userMessage: string
    }

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function rawScopeValue(rawInput: SemanticToolInput, key: keyof ResolvedScope): string | undefined {
  const scope = rawInput.scope
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) return undefined
  return stringValue(scope[key])
}

function questionText(rawInput: SemanticToolInput, context: PlannerRuntimeContext): string {
  return [
    context.currentQuestion,
    rawInput.scope_expression,
    rawInput.metric_intent,
    rawInput.query_type,
  ].filter(Boolean).join(" ").toLowerCase()
}

function hasReferenceExpression(rawInput: SemanticToolInput, context: PlannerRuntimeContext): boolean {
  const text = questionText(rawInput, context)
  if (!text) return false
  return [
    "他",
    "她",
    "它",
    "这个",
    "那个",
    "这位",
    "该坐席",
    "这个坐席",
    "上面",
    "第一名",
    "第一个",
    "top 1",
    "first",
    "this",
    "that",
  ].some((token) => text.includes(token))
}

function firstResultEntity(context: PlannerRuntimeContext): FocusEntity | undefined {
  return context.threadContext?.lastResultSet?.items
    .find((item) => item.entity?.name || item.entity?.displayName || item.entity?.id)
    ?.entity
}

function referencedEntity(rawInput: SemanticToolInput, context: PlannerRuntimeContext): FocusEntity | undefined {
  if (!hasReferenceExpression(rawInput, context)) return undefined
  return context.threadContext?.focusEntity ?? firstResultEntity(context)
}

function entityName(entity: FocusEntity | undefined): string | undefined {
  return stringValue(entity?.name) ?? stringValue(entity?.displayName) ?? stringValue(entity?.id)
}

const KNOWN_ACCOUNTS = new Set([
  "hisensesentimentanalysis",
  "tcltvus",
  "hisense",
  "hisensetv",
  "tpv",
])

function accountFromScopeExpression(
  scopeExpression: string | undefined,
  context: PlannerRuntimeContext
): string | undefined {
  if (!scopeExpression) return undefined
  const normalized = scopeExpression.toLowerCase()
  if (context.defaultAccount && normalized === context.defaultAccount.toLowerCase()) return scopeExpression
  return KNOWN_ACCOUNTS.has(normalized) ? scopeExpression : undefined
}

function inferScopeTarget(scopeExpression?: string): Pick<ResolvedScope, "team" | "agent"> {
  const value = scopeExpression?.trim()
  if (!value) return { team: null, agent: null }
  if (value.includes("组") || value.toLowerCase().includes("team")) {
    return { team: value, agent: null }
  }
  return { team: null, agent: value }
}

export function resolveScope(rawInput: SemanticToolInput, context: PlannerRuntimeContext): ScopeResolution {
  const filters = rawInput.filters ?? {}
  const assumptions: string[] = []
  const scopeExpression = stringValue(rawInput.scope_expression)
  const scopeAccount = accountFromScopeExpression(scopeExpression, context)
  const rawScope = scopeAccount ? { team: null, agent: null } : inferScopeTarget(scopeExpression)
  const isReset = rawInput.topic_reset === true
  const lastScope = isReset ? undefined : context.threadContext?.lastScope
  const reference = isReset ? undefined : referencedEntity(rawInput, context)
  const referenceName = entityName(reference)

  if (isReset) {
    assumptions.push("LLM 标记 topic_reset=true，已丢弃上一轮的 team/agent 焦点，仅保留客户线 account。")
  }

  let usedDefaultAccount = false
  let account = stringValue(filters.account)
    ?? rawScopeValue(rawInput, "account")
    ?? stringValue((rawInput as Record<string, unknown>).account)
    ?? scopeAccount
    ?? lastScope?.account

  if (!account && context.defaultAccount) {
    account = context.defaultAccount
    usedDefaultAccount = true
    assumptions.push(`未指定客户线，使用默认 account: ${context.defaultAccount}`)
  }

  if (!account) {
    return {
      status: "needs_clarification",
      reason: "missing_account",
      missingFields: ["account"],
      clarificationQuestion: "你想查看哪个客户线的数据？",
      userMessage: "当前问题缺少客户线，暂时无法确定查询范围。请指定 account，或配置默认客户线后再查询。",
    }
  }

  const team = stringValue(filters.team)
    ?? rawScopeValue(rawInput, "team")
    ?? stringValue((rawInput as Record<string, unknown>).team)
    ?? (reference?.type === "team" ? referenceName : undefined)
    ?? rawScope.team
    ?? (scopeAccount ? null : lastScope?.team)
    ?? null
  const agent = stringValue(filters.agent)
    ?? rawScopeValue(rawInput, "agent")
    ?? stringValue((rawInput as Record<string, unknown>).agent)
    ?? (reference?.type === "agent" ? referenceName : undefined)
    ?? rawScope.agent
    ?? (scopeAccount ? null : lastScope?.agent)
    ?? null

  if (reference && referenceName) {
    assumptions.push(`指代对象继承上一轮焦点对象：${referenceName}`)
  }

  return {
    status: "ready",
    scope: {
      account,
      team,
      agent,
    },
    assumptions,
    usedDefaultAccount,
  }
}
