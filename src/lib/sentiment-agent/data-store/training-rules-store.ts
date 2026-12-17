import { nanoid } from "nanoid"

import { getDb } from "@/lib/db"
import type { KnowledgeAsset } from "@/lib/sentiment-agent/knowledge-engine/types"

export type RuleSeverity = "high" | "medium" | "low"

export interface TrainingRuleRecord {
  id: string
  knowledgeId: string
  category: string
  title: string
  ruleText: string
  doActions: string[]
  avoidActions: string[]
  riskTags: string[]
  scenarioTags: string[]
  trainingTopic: string
  sourceDoc: string
  sourceSection: string
  sourcePage: number | null
  applicableScope: string[]
  severity: RuleSeverity
  confidence: string
  version: string
  sourceFile: string
}

interface TrainingRuleRow {
  id: string
  knowledge_id: string
  category: string
  title: string
  rule_text: string
  do_actions_json: string
  avoid_actions_json: string
  risk_tags_json: string
  scenario_tags_json: string
  training_topic: string
  source_doc: string
  source_section: string
  source_page: number | null
  applicable_scope_json: string
  severity: string
  confidence: string
  version: string
  source_file: string
}

// 合规 / 异常处理类规则违反代价高，默认 high；其它默认 medium
function severityForCategory(category: string): RuleSeverity {
  const c = category.toLowerCase()
  if (c === "compliance" || c === "escalation") return "high"
  return "medium"
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
  } catch {
    return []
  }
}

function rowToRecord(row: TrainingRuleRow): TrainingRuleRecord {
  return {
    id: row.id,
    knowledgeId: row.knowledge_id,
    category: row.category,
    title: row.title,
    ruleText: row.rule_text,
    doActions: parseJsonArray(row.do_actions_json),
    avoidActions: parseJsonArray(row.avoid_actions_json),
    riskTags: parseJsonArray(row.risk_tags_json),
    scenarioTags: parseJsonArray(row.scenario_tags_json),
    trainingTopic: row.training_topic,
    sourceDoc: row.source_doc,
    sourceSection: row.source_section,
    sourcePage: row.source_page,
    applicableScope: parseJsonArray(row.applicable_scope_json),
    severity: (["high", "medium", "low"].includes(row.severity) ? row.severity : "medium") as RuleSeverity,
    confidence: row.confidence,
    version: row.version,
    sourceFile: row.source_file,
  }
}

/**
 * Insert or update a training rule keyed by knowledge_id. Returns the rule id.
 */
export function upsertTrainingRule(asset: KnowledgeAsset): string {
  const db = getDb()
  const existing = db
    .prepare("SELECT id FROM sentiment_training_rules WHERE knowledge_id = ?")
    .get(asset.knowledgeId) as { id: string } | undefined
  const id = existing?.id ?? nanoid()
  const category = asset.category ?? "general"

  db.prepare(`
    INSERT INTO sentiment_training_rules (
      id, knowledge_id, category, title, rule_text,
      do_actions_json, avoid_actions_json, risk_tags_json, scenario_tags_json,
      training_topic, source_doc, source_section, source_page,
      applicable_scope_json, severity, confidence, version, source_file, updated_at
    ) VALUES (
      @id, @knowledge_id, @category, @title, @rule_text,
      @do_actions_json, @avoid_actions_json, @risk_tags_json, @scenario_tags_json,
      @training_topic, @source_doc, @source_section, @source_page,
      @applicable_scope_json, @severity, @confidence, @version, @source_file, datetime('now')
    )
    ON CONFLICT(knowledge_id) DO UPDATE SET
      category = excluded.category,
      title = excluded.title,
      rule_text = excluded.rule_text,
      do_actions_json = excluded.do_actions_json,
      avoid_actions_json = excluded.avoid_actions_json,
      risk_tags_json = excluded.risk_tags_json,
      scenario_tags_json = excluded.scenario_tags_json,
      training_topic = excluded.training_topic,
      source_doc = excluded.source_doc,
      source_section = excluded.source_section,
      source_page = excluded.source_page,
      applicable_scope_json = excluded.applicable_scope_json,
      severity = excluded.severity,
      confidence = excluded.confidence,
      version = excluded.version,
      source_file = excluded.source_file,
      updated_at = datetime('now')
  `).run({
    id,
    knowledge_id: asset.knowledgeId,
    category,
    title: asset.title,
    rule_text: asset.ruleText ?? "",
    do_actions_json: JSON.stringify(asset.doActions ?? []),
    avoid_actions_json: JSON.stringify(asset.avoidActions ?? []),
    risk_tags_json: JSON.stringify(asset.riskTags ?? []),
    scenario_tags_json: JSON.stringify(asset.scenarioTags ?? []),
    training_topic: asset.trainingTopic ?? "",
    source_doc: asset.sourceDoc ?? "",
    source_section: asset.sourceSection ?? "",
    source_page: asset.sourcePage ?? null,
    applicable_scope_json: JSON.stringify(asset.applicableScope ?? []),
    severity: severityForCategory(category),
    confidence: asset.confidence ?? "",
    version: asset.version ?? "",
    source_file: asset.sourceFile,
  })

  return id
}

export function listTrainingRules(category?: string): TrainingRuleRecord[] {
  const db = getDb()
  const rows = category
    ? (db
        .prepare("SELECT * FROM sentiment_training_rules WHERE category = ? ORDER BY title")
        .all(category) as TrainingRuleRow[])
    : (db.prepare("SELECT * FROM sentiment_training_rules ORDER BY category, title").all() as TrainingRuleRow[])
  return rows.map(rowToRecord)
}

export function countTrainingRules(): number {
  const db = getDb()
  const row = db.prepare("SELECT COUNT(*) AS n FROM sentiment_training_rules").get() as { n: number }
  return row.n
}
