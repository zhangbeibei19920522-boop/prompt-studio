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

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))]
}

function normalizeMappingRecord(record: unknown, mappingId: string): KnowledgeScopeMappingRecord {
  const data = record && typeof record === 'object' ? record as Record<string, unknown> : {}
  const rawScope = data.scope && typeof data.scope === 'object' ? data.scope as Record<string, unknown> : {}
  const scope = Object.fromEntries(
    Object.entries(rawScope).flatMap(([key, values]) => {
      const normalizedValues = normalizeStringArray(Array.isArray(values) ? values : [values])
      return normalizedValues.length > 0 ? [[key, normalizedValues]] : []
    }),
  )

  return {
    id: data.id ? String(data.id) : undefined,
    mappingId,
    lookupKey: String(data.lookupKey ?? '').trim(),
    scope,
    raw: data.raw && typeof data.raw === 'object' ? data.raw as Record<string, unknown> : {},
    createdAt: data.createdAt ? String(data.createdAt) : undefined,
    updatedAt: data.updatedAt ? String(data.updatedAt) : undefined,
  }
}

function normalizeCustomerMapping(mapping: unknown): CustomerMapping {
  const data = mapping && typeof mapping === 'object' ? mapping as Record<string, unknown> : {}
  const id = String(data.id ?? '').trim()
  const records = Array.isArray(data.records)
    ? data.records
        .map((record) => normalizeMappingRecord(record, id))
        .filter((record) => record.lookupKey && Object.keys(record.scope).length > 0)
    : []

  return {
    id,
    customerKey: String(data.customerKey ?? '').trim(),
    name: String(data.name ?? '').trim(),
    sourceFileName: String(data.sourceFileName ?? ''),
    sourceFileHash: String(data.sourceFileHash ?? ''),
    keyField: String(data.keyField ?? ''),
    scopeFields: normalizeStringArray(data.scopeFields),
    rowCount: typeof data.rowCount === 'number' ? data.rowCount : records.length,
    diagnostics: Array.isArray(data.diagnostics) ? data.diagnostics as Array<Record<string, unknown>> : [],
    records,
    createdAt: String(data.createdAt ?? ''),
    updatedAt: String(data.updatedAt ?? ''),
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
    customerMappings: parseJson<unknown[]>(row.customer_mappings_json, [])
      .map(normalizeCustomerMapping)
      .filter((mapping) => mapping.id && mapping.customerKey && mapping.name),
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
    values.push(JSON.stringify(data.customerMappings))
  }

  if (fields.length > 0) {
    values.push('default')
    db.prepare(`UPDATE global_settings SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  }

  return getSettings()
}
