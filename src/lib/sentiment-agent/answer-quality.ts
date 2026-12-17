import type { AnswerContext, ModelAction } from "./runtime/types"

export interface AnswerQualityCheckResult {
  passed: boolean
  reason?: string
  feedback?: string
  metadata: Record<string, unknown>
}

const DIAGNOSIS_QUERY_TYPES = new Set(["diagnosis"])

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key] as string : ""
}

function resolvedQueryTypes(context: AnswerContext): string[] {
  return (context.resolvedQueries ?? [context.resolvedQuery])
    .map(asRecord)
    .map((query) => stringField(query, "query_type"))
    .filter(Boolean)
}

function hasDiagnosisIntent(context: AnswerContext): boolean {
  return resolvedQueryTypes(context).some((queryType) => DIAGNOSIS_QUERY_TYPES.has(queryType))
}

function hasTrainingMaterialIntent(question: string): boolean {
  return /培训材料|培训|辅导|服务规范|合规|违规|违反|表现不好|提升哪些方面/.test(question)
}

function hasCauseOrRecommendationIntent(question: string): boolean {
  return /为什么|原因|根因|哪里不好|表现不好|建议|怎么改|怎么提升|提升哪些方面/.test(question)
}

function hasEvidence(context: AnswerContext): boolean {
  return context.evidenceSet.length > 0
    || context.evidenceRefs.length > 0
    || (context.ruleChecks?.length ?? 0) > 0
    || (context.candidateConversationWindows?.length ?? 0) > 0
}

function hasKnowledge(context: AnswerContext): boolean {
  return context.knowledgeHits.length > 0
    || context.knowledgeMatches.length > 0
    || context.knowledgeEvidenceLinks.length > 0
    || (context.ruleChecks?.length ?? 0) > 0
    || context.supervisorGuidance.length > 0
}

function hasSemanticRuleCheck(context: AnswerContext): boolean {
  return (context.ruleChecks?.length ?? 0) > 0
}

function hasOnlyMetricSupport(context: AnswerContext): boolean {
  return context.metricResults.length > 0 && !hasEvidence(context) && !hasKnowledge(context)
}

function availableResultRefs(context: AnswerContext): string {
  return context.resultRefs.length > 0 ? context.resultRefs.join("、") : "暂无可用 result_ref"
}

function buildFeedback(reason: string, context: AnswerContext): string {
  if (reason === "missing_evidence_for_diagnosis") {
    return [
      "你的回答还不够。这个问题是诊断/培训类问题，不能只基于指标下结论。",
      "请继续调用工具补证据：优先 query_conversations 获取会话片段；如果涉及培训材料、服务规范或合规，再调用 search_knowledge，并在需要时调用 analyze_knowledge_match / generate_supervisor_guidance。",
      "拿到证据后再回答：说明发现了什么、证据是什么、建议主管怎么辅导。不要把没有证据支撑的原因或培训建议写成事实。",
      `当前已有来源：${availableResultRefs(context)}`,
    ].join("\n")
  }

  if (reason === "missing_knowledge_for_training") {
    return [
      "你的回答还不够。用户明确问到培训材料、服务规范或辅导建议，但当前没有知识/规则依据。",
      "请继续调用 search_knowledge 查相关培训材料；如果已有会话证据，请再调用 analyze_knowledge_match 关联知识和证据，必要时调用 generate_supervisor_guidance。",
      "然后再回答：能力短板、对应培训规则、证据片段和主管动作。",
      `当前已有来源：${availableResultRefs(context)}`,
    ].join("\n")
  }

  if (reason === "missing_semantic_rule_check") {
    return [
      "你的回答还不够。当前只有知识检索结果和会话证据，还没有把二者做语义规则判定。",
      "请继续调用 analyze_knowledge_match，将培训规则和会话证据关联起来，拿到 ruleChecks / knowledge_matches 后再回答。",
      "不要把 grep 命中、关键词重叠或候选窗口直接写成已确认问题；只有语义判定返回后，才能说明是已确认违规、合规、候选风险还是证据不足。",
      `当前已有来源：${availableResultRefs(context)}`,
    ].join("\n")
  }

  return [
    "你的回答还不够。用户问的是原因、根因或建议，但当前只有指标结果，没有会话证据或知识依据。",
    "请继续调用 query_conversations 获取代表性证据；如果需要 SOP/培训建议，再调用 search_knowledge 和相关诊断工具。",
    "证据不足时可以说“指标显示风险方向”，但不能直接确认原因。",
    `当前已有来源：${availableResultRefs(context)}`,
  ].join("\n")
}

export function checkAnswerQuality(action: ModelAction | undefined, context: AnswerContext): AnswerQualityCheckResult {
  if (action?.type !== "final_answer") {
    return { passed: false, reason: "no_final_answer", metadata: {} }
  }

  const question = context.userQuestion
  const diagnosisIntent = hasDiagnosisIntent(context) || hasTrainingMaterialIntent(question)
  const trainingIntent = hasTrainingMaterialIntent(question)
  const causeIntent = hasCauseOrRecommendationIntent(question)

  if (diagnosisIntent && !hasEvidence(context)) {
    const reason = "missing_evidence_for_diagnosis"
    return {
      passed: false,
      reason,
      feedback: buildFeedback(reason, context),
      metadata: {
        reason,
        resolvedQueryTypes: resolvedQueryTypes(context),
        evidenceCount: context.evidenceSet.length,
        ruleCheckCount: context.ruleChecks?.length ?? 0,
      },
    }
  }

  if (trainingIntent && !hasKnowledge(context)) {
    const reason = "missing_knowledge_for_training"
    return {
      passed: false,
      reason,
      feedback: buildFeedback(reason, context),
      metadata: {
        reason,
        knowledgeHitCount: context.knowledgeHits.length,
        knowledgeMatchCount: context.knowledgeMatches.length,
        guidanceCount: context.supervisorGuidance.length,
      },
    }
  }

  if (diagnosisIntent && hasEvidence(context) && hasKnowledge(context) && !hasSemanticRuleCheck(context)) {
    const reason = "missing_semantic_rule_check"
    return {
      passed: false,
      reason,
      feedback: buildFeedback(reason, context),
      metadata: {
        reason,
        evidenceCount: context.evidenceSet.length,
        knowledgeHitCount: context.knowledgeHits.length,
        knowledgeMatchCount: context.knowledgeMatches.length,
        ruleCheckCount: context.ruleChecks?.length ?? 0,
      },
    }
  }

  if (causeIntent && hasOnlyMetricSupport(context)) {
    const reason = "metric_only_for_cause_or_recommendation"
    return {
      passed: false,
      reason,
      feedback: buildFeedback(reason, context),
      metadata: {
        reason,
        metricResultCount: context.metricResults.length,
      },
    }
  }

  return { passed: true, metadata: {} }
}
