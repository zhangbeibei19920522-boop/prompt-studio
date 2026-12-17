import { nanoid } from "nanoid"

import { getDb } from "@/lib/db"

export interface RuleEvaluationSampleEvidence {
  conversationId: string
  turnId?: string
  quote: string
  reason: string
}

export interface RuleEvaluationRecord {
  id: string
  ruleId: string
  knowledgeId: string
  account: string
  agent: string
  windowStart: string
  windowEnd: string
  evaluatedTurnCount: number
  violationCount: number
  violationRate: number
  confidence: number
  sampleEvidence: RuleEvaluationSampleEvidence[]
  status: string
  evaluator: string
}

export interface UpsertRuleEvaluationInput {
  ruleId: string
  knowledgeId: string
  account: string
  agent: string
  windowStart: string
  windowEnd: string
  evaluatedTurnCount: number
  violationCount: number
  violationRate: number
  confidence: number
  sampleEvidence: RuleEvaluationSampleEvidence[]
  status?: string
  evaluator?: string
}

interface RuleEvaluationRow {
  id: string
  rule_id: string
  knowledge_id: string
  account: string
  agent: string
  window_start: string
  window_end: string
  evaluated_turn_count: number
  violation_count: number
  violation_rate: number
  confidence: number
  sample_evidence_json: string
  status: string
  evaluator: string
}

function rowToRecord(row: RuleEvaluationRow): RuleEvaluationRecord {
  let sampleEvidence: RuleEvaluationSampleEvidence[] = []
  try {
    const parsed = JSON.parse(row.sample_evidence_json)
    if (Array.isArray(parsed)) sampleEvidence = parsed
  } catch {
    sampleEvidence = []
  }
  return {
    id: row.id,
    ruleId: row.rule_id,
    knowledgeId: row.knowledge_id,
    account: row.account,
    agent: row.agent,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    evaluatedTurnCount: row.evaluated_turn_count,
    violationCount: row.violation_count,
    violationRate: row.violation_rate,
    confidence: row.confidence,
    sampleEvidence,
    status: row.status,
    evaluator: row.evaluator,
  }
}

export function upsertRuleEvaluation(input: UpsertRuleEvaluationInput): string {
  const db = getDb()
  const existing = db
    .prepare(`
      SELECT id FROM sentiment_rule_evaluations
      WHERE rule_id = ? AND account = ? AND agent = ? AND window_start = ? AND window_end = ?
    `)
    .get(input.ruleId, input.account, input.agent, input.windowStart, input.windowEnd) as
    | { id: string }
    | undefined
  const id = existing?.id ?? nanoid()

  db.prepare(`
    INSERT INTO sentiment_rule_evaluations (
      id, rule_id, knowledge_id, account, agent, window_start, window_end,
      evaluated_turn_count, violation_count, violation_rate, confidence,
      sample_evidence_json, status, evaluator, evaluated_at
    ) VALUES (
      @id, @rule_id, @knowledge_id, @account, @agent, @window_start, @window_end,
      @evaluated_turn_count, @violation_count, @violation_rate, @confidence,
      @sample_evidence_json, @status, @evaluator, datetime('now')
    )
    ON CONFLICT(rule_id, account, agent, window_start, window_end) DO UPDATE SET
      knowledge_id = excluded.knowledge_id,
      evaluated_turn_count = excluded.evaluated_turn_count,
      violation_count = excluded.violation_count,
      violation_rate = excluded.violation_rate,
      confidence = excluded.confidence,
      sample_evidence_json = excluded.sample_evidence_json,
      status = excluded.status,
      evaluator = excluded.evaluator,
      evaluated_at = datetime('now')
  `).run({
    id,
    rule_id: input.ruleId,
    knowledge_id: input.knowledgeId,
    account: input.account,
    agent: input.agent,
    window_start: input.windowStart,
    window_end: input.windowEnd,
    evaluated_turn_count: input.evaluatedTurnCount,
    violation_count: input.violationCount,
    violation_rate: input.violationRate,
    confidence: input.confidence,
    sample_evidence_json: JSON.stringify(input.sampleEvidence ?? []),
    status: input.status ?? "ready",
    evaluator: input.evaluator ?? "",
  })

  return id
}

export function getRuleEvaluation(
  ruleId: string,
  account: string,
  agent: string,
  windowStart: string,
  windowEnd: string
): RuleEvaluationRecord | null {
  const db = getDb()
  const row = db
    .prepare(`
      SELECT * FROM sentiment_rule_evaluations
      WHERE rule_id = ? AND account = ? AND agent = ? AND window_start = ? AND window_end = ?
    `)
    .get(ruleId, account, agent, windowStart, windowEnd) as RuleEvaluationRow | undefined
  return row ? rowToRecord(row) : null
}

export function listRuleEvaluationsForWindow(
  account: string,
  windowStart: string,
  windowEnd: string
): RuleEvaluationRecord[] {
  const db = getDb()
  const rows = db
    .prepare(`
      SELECT * FROM sentiment_rule_evaluations
      WHERE account = ? AND window_start = ? AND window_end = ?
    `)
    .all(account, windowStart, windowEnd) as RuleEvaluationRow[]
  return rows.map(rowToRecord)
}

export interface AgentComplianceAggregate {
  agent: string
  overallComplianceRate: number
  weightedViolationRate: number
  evaluatedRuleCount: number
  totalViolationCount: number
}

const SEVERITY_WEIGHT: Record<string, number> = { high: 3, medium: 2, low: 1 }

/**
 * Aggregate per-agent overall compliance for a window, weighting each rule's
 * violation rate by its severity. compliance = 1 − weighted violation rate.
 * Joins evaluations to rules to read severity. Returns one row per agent that
 * has at least one evaluation.
 */
export function aggregateAgentCompliance(
  account: string,
  windowStart: string,
  windowEnd: string
): AgentComplianceAggregate[] {
  const db = getDb()
  const rows = db
    .prepare(`
      SELECT e.agent AS agent, e.violation_rate AS violation_rate,
             e.violation_count AS violation_count, r.severity AS severity
      FROM sentiment_rule_evaluations e
      JOIN sentiment_training_rules r ON r.id = e.rule_id
      WHERE e.account = ? AND e.window_start = ? AND e.window_end = ?
    `)
    .all(account, windowStart, windowEnd) as {
    agent: string
    violation_rate: number
    violation_count: number
    severity: string
  }[]

  const byAgent = new Map<string, { weightSum: number; weightedViol: number; rules: number; viol: number }>()
  for (const row of rows) {
    const weight = SEVERITY_WEIGHT[row.severity] ?? 2
    const acc = byAgent.get(row.agent) ?? { weightSum: 0, weightedViol: 0, rules: 0, viol: 0 }
    acc.weightSum += weight
    acc.weightedViol += weight * (Number.isFinite(row.violation_rate) ? row.violation_rate : 0)
    acc.rules += 1
    acc.viol += row.violation_count
    byAgent.set(row.agent, acc)
  }

  return Array.from(byAgent.entries()).map(([agent, acc]) => {
    const weightedViolationRate = acc.weightSum > 0 ? acc.weightedViol / acc.weightSum : 0
    return {
      agent,
      weightedViolationRate,
      overallComplianceRate: 1 - weightedViolationRate,
      evaluatedRuleCount: acc.rules,
      totalViolationCount: acc.viol,
    }
  })
}
