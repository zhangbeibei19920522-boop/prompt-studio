import { getDb } from '@/lib/db'
import type { CustomerMapping, GlobalSettings, KnowledgeScopeMappingRecord } from '@/types/database'

interface SettingsRow {
  id: string
  provider: string
  api_key: string
  model: string
  base_url: string
  business_description: string
  business_goal: string
  business_background: string
  customer_mappings_json: string
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function normalizeMappingRecord(record: unknown, mappingId: string): KnowledgeScopeMappingRecord {
  const raw = asRecord(record)
  return {
    id: asString(raw.id),
    mappingId,
    lookupKey: asString(raw.lookupKey),
    scope: asRecord(raw.scope) as Record<string, string>,
    createdAt: asString(raw.createdAt) || undefined,
    updatedAt: asString(raw.updatedAt) || undefined,
  }
}

function normalizeCustomerMapping(mapping: unknown): CustomerMapping {
  const raw = asRecord(mapping)
  const id = asString(raw.id)
  const records = Array.isArray(raw.records)
    ? raw.records.map((record) => normalizeMappingRecord(record, id))
    : []

  return {
    id,
    customerKey: asString(raw.customerKey),
    name: asString(raw.name),
    sourceFileName: asString(raw.sourceFileName),
    sourceFileHash: asString(raw.sourceFileHash),
    keyField: asString(raw.keyField),
    scopeFields: asStringArray(raw.scopeFields),
    rowCount: typeof raw.rowCount === 'number' ? raw.rowCount : records.length,
    diagnostics: Array.isArray(raw.diagnostics)
      ? raw.diagnostics.map((diagnostic) => asRecord(diagnostic))
      : [],
    records,
    createdAt: asString(raw.createdAt),
    updatedAt: asString(raw.updatedAt),
  }
}

function parseCustomerMappings(value: string): CustomerMapping[] {
  try {
    const parsed = JSON.parse(value || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeCustomerMapping).filter((mapping) => mapping.id && mapping.customerKey)
  } catch {
    return []
  }
}

function mapRowToSettings(row: SettingsRow): GlobalSettings {
  return {
    id: row.id,
    provider: row.provider,
    apiKey: row.api_key,
    model: row.model,
    baseUrl: row.base_url,
    businessDescription: row.business_description,
    businessGoal: row.business_goal,
    businessBackground: row.business_background,
    customerMappings: parseCustomerMappings(row.customer_mappings_json),
  }
}

export function getSettings(): GlobalSettings {
  const db = getDb()
  const row = db.prepare('SELECT * FROM global_settings WHERE id = ?').get('default') as SettingsRow
  return mapRowToSettings(row)
}

export function updateSettings(data: Partial<Omit<GlobalSettings, 'id'>>): GlobalSettings {
  const db = getDb()

  const fields: string[] = []
  const values: unknown[] = []

  if (data.provider !== undefined) {
    fields.push('provider = ?')
    values.push(data.provider)
  }
  if (data.apiKey !== undefined) {
    fields.push('api_key = ?')
    values.push(data.apiKey)
  }
  if (data.model !== undefined) {
    fields.push('model = ?')
    values.push(data.model)
  }
  if (data.baseUrl !== undefined) {
    fields.push('base_url = ?')
    values.push(data.baseUrl)
  }
  if (data.businessDescription !== undefined) {
    fields.push('business_description = ?')
    values.push(data.businessDescription)
  }
  if (data.businessGoal !== undefined) {
    fields.push('business_goal = ?')
    values.push(data.businessGoal)
  }
  if (data.businessBackground !== undefined) {
    fields.push('business_background = ?')
    values.push(data.businessBackground)
  }
  if (data.customerMappings !== undefined) {
    fields.push('customer_mappings_json = ?')
    values.push(JSON.stringify(data.customerMappings.map(normalizeCustomerMapping)))
  }

  if (fields.length > 0) {
    values.push('default')
    db.prepare(`UPDATE global_settings SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  }

  return getSettings()
}
