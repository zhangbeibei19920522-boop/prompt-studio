import { createHash } from 'node:crypto'

import { nanoid } from 'nanoid'

import type {
  Document,
  KnowledgeArtifactManifest,
  KnowledgeCoverageAudit,
  KnowledgeManualDraftInput,
  KnowledgeProfileConfig,
  KnowledgeRepairQuestionInput,
  KnowledgeReviewStatus,
  KnowledgeScopeMappingRecord,
  KnowledgeStageSummary,
} from '@/types/database'

import { enrichKnowledgeMetadata } from './metadata-enrichment'
import { splitKnowledgeAnswerIntoChunks } from './chunking'
import {
  buildQuestionAliasTypoVariants,
  buildQuestionStrongPhrases,
  buildQuestionStrongPhraseSignatures,
  classifyKnowledgeAnswerType,
} from './answer-type'
import {
  buildAnswerPreview,
  buildDeliveryEmbeddingText,
  buildDeliveryTokenizedText,
} from './retrieval-fields'
import { getKnowledgeRuntimeProfile } from './profile'

export interface KnowledgeArtifactParentRecord {
  id: string
  doc_id: string
  question: string
  question_raw: string
  question_clean: string
  question_normalized: string
  question_signature: string
  question_strong_phrases: string[]
  question_strong_phrase_signatures: string[]
  answer: string
  answer_raw: string
  answer_clean: string
  question_aliases: string[]
  question_alias_signatures: string[]
  scope_terms: string[]
  scope_text: string
  intent: string
  subject: string
  device: string
  domain: string
  answer_type: string
  answer_type_source: string
  answer_type_confidence: number
  answer_type_reason: string
  answer_type_review_required: boolean
  source_parent_questions: string[]
  is_exact_faq: boolean
  metadata: Record<string, unknown>
  source_files: string[]
  source_record_ids: string[]
  review_status: KnowledgeReviewStatus
  record_kind: string
  is_high_risk: boolean
  inherited_risk_reason: string
}

export interface KnowledgeArtifactChunkRecord {
  id: string
  chunk_id: string
  doc_id: string
  parent_id: string
  chunk_order: number
  section_title: string
  chunk_text: string
  context_text: string
  embedding_text: string
  tokenized_text: string
  answer_preview: string
  chunk_type: string
  question_raw: string
  question_clean: string
  question_normalized: string
  question_signature: string
  question_strong_phrases: string[]
  question_strong_phrase_signatures: string[]
  question_aliases: string[]
  question_alias_signatures: string[]
  scope_terms: string[]
  scope_text: string
  intent: string
  subject: string
  device: string
  domain: string
  answer_type: string
  answer_type_source: string
  answer_type_confidence: number
  answer_type_reason: string
  answer_type_review_required: boolean
  source_files: string[]
  source_record_ids: string[]
  source_parent_questions: string[]
  record_kind: string
  is_exact_faq: boolean
  metadata: Record<string, unknown>
}

export interface BuildKnowledgeArtifactsInput {
  projectName: string
  profileKey: string
  profileConfig?: Partial<KnowledgeProfileConfig>
  sourceDocuments: Document[]
  mappingId?: string | null
  mappingVersionId?: string | null
  mappingRecords?: KnowledgeScopeMappingRecord[]
  manualDrafts?: KnowledgeManualDraftInput[]
  repairQuestions?: KnowledgeRepairQuestionInput[]
  onStageChange?: (stage: string) => void
}

export interface BuildKnowledgeArtifactsResult {
  parents: KnowledgeArtifactParentRecord[]
  chunks: KnowledgeArtifactChunkRecord[]
  manifest: KnowledgeArtifactManifest
  sourceSummary: Record<string, unknown>
  stageSummary: KnowledgeStageSummary
  coverageAudit: KnowledgeCoverageAudit
}

type SourceContentProfile = 'spreadsheet' | 'explicit_qa' | 'composite_doc' | 'plain_text'
type CandidateStatus = 'include' | 'exclude'
type RouteStatus = 'include' | 'exclude' | 'high_risk'
type StructureType = 'explicit_faq' | 'composite_doc'
type FaqSheetLayout = 'faq_table' | 'faq_matrix' | 'scoped_answer_matrix' | 'sheet_scoped_faq' | 'spec_table' | 'ignore' | 'unsupported'
type ScopeMap = Record<string, string[]>

interface SourceManifestRecord {
  id: string
  documentId: string
  sourceName: string
  sourceType: string
  contentProfile: SourceContentProfile
  isCandidateForIndex: boolean
  candidateStatus: CandidateStatus
  riskLevel: 'normal' | 'high'
  riskReason: string
  sourcePriority: number
}

interface StageRecord {
  id: string
  sourceDocumentId: string
  sourceDocumentName: string
  sourceType: 'document' | 'manual' | 'repair'
  extractionKind:
    | 'table_row'
    | 'platform_variant'
    | 'scoped_answer_matrix'
    | 'spec_table'
    | 'explicit_qa'
    | 'composite_doc'
    | 'manual'
    | 'repair'
  question: string
  canonicalQuestion: string
  questionAliases: string[]
  answer: string
  metadata: Record<string, unknown>
  sourceFiles: string[]
  sourceRecordIds: string[]
  routeStatus: RouteStatus
  reviewStatus: KnowledgeReviewStatus
  recordKind: string
  structureType: StructureType
  isHighRisk: boolean
  riskReason: string
  blockedReason: string
  pendingReason: string
}

interface WorkbookSection {
  sheetName: string
  rows: string[]
}

interface KnowledgeDocumentDiagnostic extends Record<string, unknown> {
  documentId: string
  sourceName: string
  sheetName: string
  status: 'unsupported' | 'warning'
  reason: string
  message: string
}

interface KnowledgeScopeDiagnostic extends Record<string, unknown> {
  documentId: string
  sourceName: string
  recordId: string
  status: 'unmatched' | 'conflict'
  message: string
  metadata: Record<string, unknown>
}

interface SpreadsheetExtractionResult {
  records: StageRecord[]
  diagnostics: KnowledgeDocumentDiagnostic[]
}

interface RawRecordBuildResult {
  records: StageRecord[]
  diagnostics: KnowledgeDocumentDiagnostic[]
  scopeDiagnostics: KnowledgeScopeDiagnostic[]
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, '')
}

function removeQuestionSuffixes(value: string, suffixes: string[]): string {
  let output = value
  for (const suffix of suffixes) {
    const pattern = new RegExp(`(?:^|[\\s_-])${escapeRegex(suffix)}$`, 'i')
    output = output.replace(pattern, '').trim()
  }
  return output
}

function removeCanonicalSuffixes(value: string, suffixes: string[]): string {
  let output = value
  for (const suffix of suffixes) {
    const pattern = new RegExp(`(?:^|[\\s_-])${escapeRegex(suffix)}$`, 'i')
    output = output.replace(pattern, '').trim()
  }
  return output
}

function titleizeDocumentName(name: string, suffixes: string[]): string {
  const raw = stripExtension(name)
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const withoutDate = raw
    .replace(/\b(19|20)\d{2}(?:[-_/]\d{1,2}(?:[-_/]\d{1,2})?)?\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return removeQuestionSuffixes(withoutDate || raw, suffixes) || raw
}

function buildCanonicalQuestion(value: string, suffixes: string[]): string {
  const cleaned = removeCanonicalSuffixes(
    value
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    suffixes,
  )

  return cleaned || value.trim()
}

function expandButtonSymbolTokens(value: string): string {
  return value
    .replace(/\b(channel|volume|ch|vol)\s*[+＋]\s*(?=(?:panel\s+)?(?:button|key)\b)/gi, '$1 plus ')
    .replace(/\b(channel|volume|ch|vol)\s*[-−–—]\s*(?=(?:panel\s+)?(?:button|key)\b)/gi, '$1 minus ')
}

function normalizeQuestionKey(value: string): string {
  return expandButtonSymbolTokens(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function normalizeRetrievalText(value: string): string {
  return expandButtonSymbolTokens(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '').trim()
}

function normalizeAnswerKey(value: string): string {
  return normalizeWhitespace(value).toLowerCase()
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function stableArtifactId(prefix: string, parts: Record<string, unknown>): string {
  return `${prefix}_${sha256(JSON.stringify(parts)).slice(0, 19)}`
}

function buildStableParentId(input: {
  profileKey: string
  questionClean: string
  scopeSignature: string
  sourceRecordIds: string[]
  recordKind: string
}): string {
  return stableArtifactId('p', {
    profileKey: input.profileKey,
    question: normalizeQuestionKey(input.questionClean),
    scopeSignature: normalizeQuestionKey(input.scopeSignature),
    sourceRecordIds: input.sourceRecordIds,
    recordKind: input.recordKind,
  })
}

function buildStableChunkId(parentId: string, chunkType: string, chunkOrder: number, chunkText: string): string {
  return stableArtifactId('c', {
    parentId,
    chunkType,
    chunkOrder,
    chunkText: normalizeAnswerKey(chunkText),
  })
}

function stringMetadata(metadata: Record<string, unknown>, key: string): string {
  const value = metadata[key]
  return typeof value === 'string' ? normalizeWhitespace(value) : ''
}

function metadataText(metadata: Record<string, unknown>, key: string): string {
  const value = metadata[key]
  if (value === undefined || value === null) return ''
  return normalizeWhitespace(String(value))
}

function buildSourceSummary(input: BuildKnowledgeArtifactsInput): Record<string, unknown> {
  return {
    projectName: input.projectName,
    profileKey: input.profileKey,
    documentCount: input.sourceDocuments.length,
    manualDraftCount: input.manualDrafts?.length ?? 0,
    repairQuestionCount: input.repairQuestions?.length ?? 0,
    mappingId: input.mappingId ?? null,
    mappingVersionId: input.mappingVersionId ?? null,
    mappingRecordCount: input.mappingRecords?.length ?? 0,
    sourceCount:
      input.sourceDocuments.length +
      (input.manualDrafts?.length ?? 0) +
      (input.repairQuestions?.length ?? 0),
  }
}

function buildRiskPattern(keywords: string[]): RegExp | null {
  if (keywords.length === 0) return null
  return new RegExp(`\\b(${keywords.map(escapeRegex).join('|')})\\b`, 'i')
}

function findMatchedRiskKeywords(value: string, keywords: string[]): string[] {
  return keywords.filter((keyword) => new RegExp(`\\b${escapeRegex(keyword)}\\b`, 'i').test(value))
}

function splitWorkbookSections(content: string): WorkbookSection[] {
  const lines = normalizeWhitespace(content)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  const sections: WorkbookSection[] = []
  let currentSheetName = 'Sheet1'
  let currentRows: string[] = []

  function flushCurrent() {
    if (currentRows.length === 0) return
    sections.push({
      sheetName: currentSheetName,
      rows: mergeWorkbookContinuationLines(currentRows),
    })
    currentRows = []
  }

  for (const line of lines) {
    const match = /^Sheet:\s*(.+)$/i.exec(line)
    if (match) {
      flushCurrent()
      currentSheetName = match[1].trim() || 'Sheet1'
      continue
    }
    currentRows.push(line)
  }

  flushCurrent()
  return sections
}

function mergeWorkbookContinuationLines(lines: string[]): string[] {
  const rows: string[] = []
  for (const line of lines) {
    if (line.includes('|') || rows.length === 0) {
      rows.push(line)
      continue
    }

    rows[rows.length - 1] = `${rows[rows.length - 1]}\n${line}`
  }
  return rows
}

function splitCells(row: string): string[] {
  const cells: string[] = []
  let current = ''
  let escaping = false

  for (const character of row) {
    if (escaping) {
      current += character === 'n' ? '\n' : character
      escaping = false
      continue
    }

    if (character === '\\') {
      escaping = true
      continue
    }

    if (character === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }

    current += character
  }

  if (escaping) {
    current += '\\'
  }

  cells.push(current.trim())
  return cells
}

function normalizeHeaderKey(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/g, '').replace(/[^\w\u4e00-\u9fa5]/g, '')
}

function isQuestionHeader(value: string): boolean {
  return /^(question|q|mq|mainquestion|userquestion|问题|主问题|用户问题)$/i.test(normalizeHeaderKey(value))
}

function isAnswerHeader(value: string): boolean {
  return /^(answer|a|response|voiceanswer|expvoiceanswer|answertext|答案|回复|话术)$/i.test(normalizeHeaderKey(value))
}

function isAlternativeSayingHeader(value: string): boolean {
  return /^(alternativesaying|alternativequestion|alternative|alias|aliases|variant|variants|similarquestion|相似问法|相似问题|别名|问题变体)$/i.test(
    normalizeHeaderKey(value),
  )
}

function isDefaultAnswerHeader(value: string): boolean {
  return /^(default|defalut|fallback|fallbackanswer|defaultanswer|通用|默认|默认答案|兜底答案)$/i.test(normalizeHeaderKey(value))
}

function isModelHeader(value: string): boolean {
  return /^(model|productmodel|deviceModel|devicemodel|sku|型号|产品型号)$/i.test(normalizeHeaderKey(value))
}

function isSpecTermHeader(value: string): boolean {
  return /^(specterm|specification|attribute|field|term|参数|规格项|属性)$/i.test(normalizeHeaderKey(value))
}

function isSpecValueHeader(value: string): boolean {
  return /^(specvalue|value|answer|参数值|规格值|值)$/i.test(normalizeHeaderKey(value))
}

type SourceMetadataField = 'intent' | 'domain' | 'subject' | 'device' | 'product_model' | 'tags' | 'answer_type'

function resolveSourceMetadataFieldFromHeader(value: string): SourceMetadataField | null {
  const normalized = normalizeHeaderKey(value)
  if (/^(intent|intenttype|userintent|questionintent|意图|用户意图|问题意图)$/.test(normalized)) return 'intent'
  if (/^(domain|businessdomain|categorydomain|业务域|领域|业务领域)$/.test(normalized)) return 'domain'
  if (/^(subject|topic|theme|faqsubject|主题|话题)$/.test(normalized)) return 'subject'
  if (/^(device|devicetype|设备|设备类型)$/.test(normalized)) return 'device'
  if (/^(productmodel|productmodelname|productsku|产品型号|型号字段)$/.test(normalized)) return 'product_model'
  if (/^(tag|tags|label|labels|keyword|keywords|metadatatags|标签|关键词)$/.test(normalized)) return 'tags'
  if (/^(answertype|response type|responsetype|faqtype|answercategory|答案类型|回答类型)$/.test(normalized)) return 'answer_type'
  return null
}

function isSourceMetadataHeader(value: string): boolean {
  return resolveSourceMetadataFieldFromHeader(value) !== null
}

function resolveScopeKeyFromHeader(value: string): string | null {
  const normalized = normalizeHeaderKey(value)
  if (/^(model|productmodel|devicemodel|sku|型号|产品型号)$/.test(normalized)) return 'productModel'
  if (/^(platform|os|system|平台|系统)$/.test(normalized)) return 'platform'
  if (/^(product|productcategory|category|品类|产品品类|产品)$/.test(normalized)) return 'productCategory'
  if (/^(devicecategory|设备品类)$/.test(normalized)) return 'deviceCategory'
  if (/^(region|market|地区|区域)$/.test(normalized)) return 'region'
  if (/^(channel|渠道)$/.test(normalized)) return 'channel'
  if (/^(appversion|version|应用版本|版本)$/.test(normalized)) return 'appVersion'
  return null
}

function findHeaderIndex(header: string[], predicate: (value: string) => boolean): number {
  return header.findIndex((cell) => predicate(cell))
}

function findHeaderIndexes(header: string[], predicate: (value: string) => boolean): number[] {
  return header
    .map((cell, index) => ({ cell, index }))
    .filter(({ cell }) => predicate(cell))
    .map(({ index }) => index)
}

function getScopedAnswerMatrixColumnIndexes(header: string[], questionIndex: number): number[] {
  return header
    .map((cell, index) => ({ cell, index }))
    .filter(({ cell, index }) => {
      if (index === questionIndex) return false
      if (!normalizeWhitespace(cell)) return false
      if (isAlternativeSayingHeader(cell) || isDefaultAnswerHeader(cell) || isAnswerHeader(cell)) return false
      if (isSourceMetadataHeader(cell)) return false
      if (resolveScopeKeyFromHeader(cell)) return false
      return true
    })
    .map(({ index }) => index)
}

function detectSheetLayout(sheetName: string, header: string[], rowCount: number): FaqSheetLayout {
  if (rowCount < 2) return 'unsupported'

  const questionIndex = findHeaderIndex(header, isQuestionHeader)
  const answerIndexes = findHeaderIndexes(header, isAnswerHeader)
  const aliasIndexes = findHeaderIndexes(header, isAlternativeSayingHeader)
  const defaultIndex = findHeaderIndex(header, isDefaultAnswerHeader)
  const modelIndex = findHeaderIndex(header, isModelHeader)
  const specTermIndex = findHeaderIndex(header, isSpecTermHeader)
  const specValueIndex = findHeaderIndex(header, isSpecValueHeader)
  const scopedAnswerIndexes = questionIndex >= 0 ? getScopedAnswerMatrixColumnIndexes(header, questionIndex) : []
  const sheetScope = inferScopeFromSheetName(sheetName)
  const hasSheetScope = Object.values(sheetScope.scope).some((values) => values.length > 0)

  if (modelIndex >= 0 && specTermIndex >= 0 && specValueIndex >= 0) return 'spec_table'
  if (
    questionIndex >= 0 &&
    (aliasIndexes.length > 0 || defaultIndex >= 0) &&
    (scopedAnswerIndexes.length > 0 || (defaultIndex >= 0 && answerIndexes.length === 0))
  ) {
    return 'scoped_answer_matrix'
  }
  if (questionIndex >= 0 && answerIndexes.length > 0 && hasSheetScope) {
    return 'sheet_scoped_faq'
  }
  if (questionIndex >= 0 && answerIndexes.length > 0) return 'faq_table'
  if (questionIndex >= 0 && header.length >= 3) return 'faq_matrix'

  return 'unsupported'
}

function addScopeValue(scope: ScopeMap, key: string, value: string | null | undefined): void {
  const normalized = key === 'productModel' ? normalizeProductModelValue(String(value ?? '')) : normalizeWhitespace(String(value ?? ''))
  if (!normalized) return
  const current = scope[key] ?? []
  if (!current.includes(normalized)) {
    scope[key] = [...current, normalized]
  }
}

function normalizeProductModelValue(value: string): string {
  return normalizeWhitespace(value)
    .replace(/^\s*(?:product\s*)?model\s*[-:：]\s*/i, '')
    .replace(/^\s*(?:sku|型号|产品型号)\s*[-:：]\s*/i, '')
    .trim()
}

function normalizePlatformValue(value: string): string {
  const normalized = normalizeHeaderKey(value)
  if (normalized === 'roku' || normalized === 'rokutv') return 'Roku TV'
  if (normalized === 'google' || normalized === 'googletv') return 'Google TV'
  if (normalized === 'android' || normalized === 'androidtv') return 'Android TV'
  if (normalized === 'fire' || normalized === 'firetv') return 'Fire TV'
  if (normalized === 'vidaa' || normalized === 'vidaatv') return 'Vidaa TV'
  if (normalized === 'xclass' || normalized === 'xclasstv') return 'XClass TV'
  return normalizeWhitespace(value)
}

function normalizeProductCategoryValue(value: string): string {
  const normalized = normalizeHeaderKey(value)
  if (normalized === 'refrigerator') return 'Refrigerator'
  if (normalized === 'freezer') return 'Freezer'
  if (normalized === 'winecooler' || normalized === 'wine') return 'Wine Cooler'
  if (normalized === 'cdmtv' || normalized === 'tv' || normalized === 'television') return 'TV'
  return normalizeWhitespace(value)
}

function inferScopeFromVariantLabel(label: string): {
  scope: ScopeMap
  direct: Array<{ key: string; value: string; source: string }>
} {
  const scope: ScopeMap = {}
  const direct: Array<{ key: string; value: string; source: string }> = []
  const normalized = normalizeHeaderKey(label)

  if (/^(roku|google|android|fire|vidaa|xclass)(tv)?$/.test(normalized)) {
    const value = normalizePlatformValue(label)
    addScopeValue(scope, 'platform', value)
    direct.push({ key: 'platform', value, source: 'columnHeader' })
    return { scope, direct }
  }

  if (/^(refrigerator|freezer|winecooler|wine)$/.test(normalized)) {
    const value = normalizeProductCategoryValue(label)
    addScopeValue(scope, 'productCategory', value)
    direct.push({ key: 'productCategory', value, source: 'columnHeader' })
  }

  return { scope, direct }
}

function inferScopeFromScopedAnswerColumn(label: string): {
  scope: ScopeMap
  direct: Array<{ key: string; value: string; source: string }>
} {
  const variantScope = inferScopeFromVariantLabel(label)
  if (Object.keys(variantScope.scope).length > 0) {
    return variantScope
  }

  const value = normalizeProductModelValue(label)
  if (!value) {
    return { scope: {}, direct: [] }
  }

  const scope: ScopeMap = {}
  addScopeValue(scope, 'productModel', value)
  return {
    scope,
    direct: [{ key: 'productModel', value, source: 'columnHeader' }],
  }
}

function inferScopeFromSheetName(sheetName: string): {
  scope: ScopeMap
  direct: Array<{ key: string; value: string; source: string }>
  raw: Record<string, unknown>
} {
  const scope: ScopeMap = {}
  const direct: Array<{ key: string; value: string; source: string }> = []
  const raw: Record<string, unknown> = { sheetName }

  const modelMatch = /^\s*model\s*[-:：]\s*(.+)$/i.exec(sheetName)
  if (modelMatch?.[1]) {
    const value = normalizeProductModelValue(modelMatch[1])
    addScopeValue(scope, 'productModel', value)
    direct.push({ key: 'productModel', value, source: 'sheetName' })
  }

  const platformMatch = /^\s*platform\s*[-:：]\s*(.+)$/i.exec(sheetName)
  if (platformMatch?.[1]) {
    const value = normalizePlatformValue(platformMatch[1])
    addScopeValue(scope, 'platform', value)
    direct.push({ key: 'platform', value, source: 'sheetName' })
  }

  if (/refrigerator/i.test(sheetName)) {
    addScopeValue(scope, 'productCategory', 'Refrigerator')
    direct.push({ key: 'productCategory', value: 'Refrigerator', source: 'sheetName' })
  }

  return { scope, direct, raw }
}

function extractRowScope(header: string[], cells: string[]): {
  scope: ScopeMap
  direct: Array<{ key: string; value: string; source: string }>
  raw: Record<string, unknown>
} {
  const scope: ScopeMap = {}
  const direct: Array<{ key: string; value: string; source: string }> = []
  const raw: Record<string, unknown> = {}

  for (const [index, headerCell] of header.entries()) {
    const scopeKey = resolveScopeKeyFromHeader(headerCell)
    if (!scopeKey) continue
    const value = normalizeWhitespace(cells[index] ?? '')
    if (!value) continue
    const normalizedValue =
      scopeKey === 'productModel'
        ? normalizeProductModelValue(value)
        : scopeKey === 'platform'
        ? normalizePlatformValue(value)
        : scopeKey === 'productCategory' || scopeKey === 'deviceCategory'
          ? normalizeProductCategoryValue(value)
          : value
    addScopeValue(scope, scopeKey, normalizedValue)
    direct.push({ key: scopeKey, value: normalizedValue, source: 'rowColumn' })
    raw[headerCell] = value
  }

  return { scope, direct, raw }
}

function splitSourceMetadataList(value: string): string[] {
  return value
    .split(/[;,，、]/)
    .map((item) => normalizeWhitespace(item))
    .filter(Boolean)
}

function extractSourceMetadata(header: string[], cells: string[]): Record<string, unknown> {
  const metadata: Record<string, unknown> = {}

  for (const [index, headerCell] of header.entries()) {
    const field = resolveSourceMetadataFieldFromHeader(headerCell)
    if (!field) continue
    const value = normalizeWhitespace(cells[index] ?? '')
    if (!value || metadata[field]) continue
    metadata[field] = field === 'tags' ? splitSourceMetadataList(value) : value
  }

  return metadata
}

function mergeScopes(...scopes: ScopeMap[]): ScopeMap {
  const merged: ScopeMap = {}
  for (const scope of scopes) {
    for (const [key, values] of Object.entries(scope)) {
      for (const value of values) {
        addScopeValue(merged, key, value)
      }
    }
  }
  return merged
}

function buildScopeSignature(scope: ScopeMap): string {
  return Object.keys(scope)
    .sort()
    .flatMap((key) => {
      const values = [...(scope[key] ?? [])].sort()
      return values.length > 0 ? [`${key}=${values.join(',')}`] : []
    })
    .join('|')
}

const SCOPE_TERM_KEY_BY_SCOPE_KEY: Record<string, string> = {
  appVersion: 'app_version',
  deviceCategory: 'device_category',
  productCategory: 'product_category',
  productModel: 'product_model',
}

const SCOPE_TEXT_LABEL_BY_SCOPE_KEY: Record<string, string> = {
  appVersion: 'app version',
  channel: 'channel',
  deviceCategory: 'device category',
  platform: 'platform',
  productCategory: 'product category',
  productModel: 'product model',
  region: 'region',
}

function snakeScopeKey(key: string): string {
  return SCOPE_TERM_KEY_BY_SCOPE_KEY[key] ?? key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

function normalizeScopeTermValue(value: string): string {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

function buildScopeTerms(scope: ScopeMap): string[] {
  return Object.keys(scope)
    .sort()
    .flatMap((key) =>
      [...(scope[key] ?? [])]
        .map((value) => normalizeScopeTermValue(value))
        .filter(Boolean)
        .sort()
        .map((value) => `${snakeScopeKey(key)}:${value}`),
    )
}

function buildScopeText(scope: ScopeMap): string {
  const parts = Object.keys(scope)
    .sort()
    .flatMap((key) => {
      const values = [...(scope[key] ?? [])].map(normalizeWhitespace).filter(Boolean)
      if (values.length === 0) return []
      const label = SCOPE_TEXT_LABEL_BY_SCOPE_KEY[key] ?? snakeScopeKey(key).replace(/_/g, ' ')
      return [`Applicable ${label}: ${values.join(', ')}`]
    })
  return parts.join('; ')
}

function splitQuestionAliases(value: string): string[] {
  return normalizeWhitespace(value)
    .split(/\n|[;；]/)
    .map((item) => normalizeWhitespace(item))
    .filter(Boolean)
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map(normalizeWhitespace).filter(Boolean))]
}

function columnLabel(header: string[], index: number): string {
  return normalizeWhitespace(header[index] ?? '') || `Column ${index + 1}`
}

function normalizeMappingLookupKey(value: string): string {
  return normalizeRetrievalText(value)
}

function buildMappingLookup(records: KnowledgeScopeMappingRecord[] | undefined): Map<string, KnowledgeScopeMappingRecord> {
  const lookup = new Map<string, KnowledgeScopeMappingRecord>()
  for (const record of records ?? []) {
    const key = normalizeMappingLookupKey(record.lookupKey)
    if (!key) continue
    lookup.set(key, record)
  }
  return lookup
}

function normalizeScopeValueForKey(key: string, value: string): string {
  if (key === 'productModel') return normalizeProductModelValue(value)
  if (key === 'platform') return normalizePlatformValue(value)
  if (key === 'productCategory' || key === 'deviceCategory') return normalizeProductCategoryValue(value)
  return normalizeWhitespace(value)
}

function applyMappingScope(params: {
  scope: ScopeMap
  direct: Array<{ key: string; value: string; source: string }>
  mappingLookup: Map<string, KnowledgeScopeMappingRecord>
  mappingVersionId: string | null | undefined
}): {
  scope: ScopeMap
  scopeSource: Record<string, unknown>
  diagnostics: Array<{ status: 'unmatched' | 'conflict'; message: string; metadata: Record<string, unknown> }>
} {
  const lookupKey = params.scope.productModel?.[0] ?? ''
  const mappedRecord = lookupKey ? params.mappingLookup.get(normalizeMappingLookupKey(lookupKey)) : undefined
  const scope = mergeScopes(params.scope)
  const mapped: Array<{ key: string; value: string; sourceField: string }> = []
  const conflicts: Array<{ key: string; directValue: string; mappedValue: string; reason: string }> = []
  const diagnostics: Array<{ status: 'unmatched' | 'conflict'; message: string; metadata: Record<string, unknown> }> = []

  if (mappedRecord) {
    for (const [key, values] of Object.entries(mappedRecord.scope)) {
      for (const rawValue of values) {
        const mappedValue = normalizeScopeValueForKey(key, rawValue)
        const current = scope[key] ?? []
        if (current.length > 0 && !current.includes(mappedValue)) {
          const conflict = {
            key,
            directValue: current.join(','),
            mappedValue,
            reason: 'Direct scope and mapping scope disagree',
          }
          conflicts.push(conflict)
          diagnostics.push({
            status: 'conflict',
            message: `${lookupKey} 的 ${key} 与映射表结果不一致，需要人工确认`,
            metadata: conflict,
          })
          continue
        }

        addScopeValue(scope, key, mappedValue)
        mapped.push({ key, value: mappedValue, sourceField: key })
      }
    }
  } else if (params.mappingVersionId && lookupKey) {
    diagnostics.push({
      status: 'unmatched',
      message: `${lookupKey} 未在映射表中找到，已保留已识别 scope`,
      metadata: { lookupKey },
    })
  }

  return {
    scope,
    scopeSource: {
      direct: params.direct,
      mappingVersionId: params.mappingVersionId ?? null,
      lookupKey: lookupKey || undefined,
      matched: Boolean(mappedRecord),
      mapped,
      unmatchedReason: params.mappingVersionId && lookupKey && !mappedRecord ? 'mapping_lookup_missed' : undefined,
      conflicts,
    },
    diagnostics,
  }
}

function withScopeMetadata(params: {
  metadata: Record<string, unknown>
  scope: ScopeMap
  direct: Array<{ key: string; value: string; source: string }>
  scopeRaw?: Record<string, unknown>
  mappingLookup: Map<string, KnowledgeScopeMappingRecord>
  mappingVersionId?: string | null
}): {
  metadata: Record<string, unknown>
  scopeDiagnostics: Array<{ status: 'unmatched' | 'conflict'; message: string; metadata: Record<string, unknown> }>
} {
  const mapped = applyMappingScope({
    scope: params.scope,
    direct: params.direct,
    mappingLookup: params.mappingLookup,
    mappingVersionId: params.mappingVersionId,
  })

  return {
    metadata: {
      ...params.metadata,
      scope: mapped.scope,
      scopeSignature: buildScopeSignature(mapped.scope),
      scopeRaw: params.scopeRaw ?? {},
      scopeSource: mapped.scopeSource,
    },
    scopeDiagnostics: mapped.diagnostics,
  }
}

function buildRecordId(documentId: string, parts: Array<string | number | null | undefined>): string {
  return [documentId, ...parts.filter(Boolean)].join(':')
}

function detectContentProfile(document: Document): SourceContentProfile {
  const content = normalizeWhitespace(document.content)
  if (!content) return 'plain_text'
  if (document.type === 'xlsx' || document.type === 'xls' || document.type === 'csv' || /^Sheet:/m.test(content)) {
    return 'spreadsheet'
  }
  if (/^\s*Q\s*[:：]/im.test(content) && /^\s*A\s*[:：]/im.test(content)) {
    return 'explicit_qa'
  }
  return 'composite_doc'
}

function buildSourceManifest(input: BuildKnowledgeArtifactsInput, riskPattern: RegExp | null): SourceManifestRecord[] {
  return input.sourceDocuments.map((document) => {
    const content = normalizeWhitespace(document.content)
    const contentProfile = detectContentProfile(document)
    const isCandidateForIndex = content.length > 0
    const isHighRisk = riskPattern ? riskPattern.test(`${document.name}\n${content.slice(0, 4000)}`) : false

    return {
      id: `source:${document.id}`,
      documentId: document.id,
      sourceName: document.name,
      sourceType: document.type,
      contentProfile,
      isCandidateForIndex,
      candidateStatus: isCandidateForIndex ? 'include' : 'exclude',
      riskLevel: isHighRisk ? 'high' : 'normal',
      riskReason: isHighRisk ? 'Matched generic high-risk policy keywords' : '',
      sourcePriority: contentProfile === 'spreadsheet' ? 90 : contentProfile === 'explicit_qa' ? 80 : 60,
    }
  })
}

function makeUnsupportedSheetDiagnostic(document: Document, sheetName: string, reason: string): KnowledgeDocumentDiagnostic {
  return {
    documentId: document.id,
    sourceName: document.name,
    sheetName,
    status: 'unsupported',
    reason,
    message: `${document.name} 中的 ${sheetName} 工作表暂时无法解析`,
  }
}

function buildSpreadsheetRecord(params: {
  document: Document
  section: WorkbookSection
  rowOffset: number
  answerIndex?: number | string
  sourceRecordIdSuffix?: number | string
  extractionKind: StageRecord['extractionKind']
  question: string
  canonicalQuestion?: string
  questionAliases?: string[]
  answer: string
  suffixes: string[]
  recordKind: string
  sheetLayout: FaqSheetLayout
  metadata: Record<string, unknown>
  scope: ScopeMap
  directScope: Array<{ key: string; value: string; source: string }>
  scopeRaw: Record<string, unknown>
  mappingLookup: Map<string, KnowledgeScopeMappingRecord>
  mappingVersionId?: string | null
}): { record: StageRecord; scopeDiagnostics: KnowledgeScopeDiagnostic[] } {
  const scoped = withScopeMetadata({
    metadata: {
      sourceType: 'document',
      documentId: params.document.id,
      documentType: params.document.type,
      sheetName: params.section.sheetName,
      sheetLayout: params.sheetLayout,
      rowIndex: params.rowOffset,
      ...(typeof params.answerIndex === 'number' ? { answerColumnIndex: params.answerIndex + 1 } : {}),
      ...params.metadata,
    },
    scope: params.scope,
    direct: params.directScope,
    scopeRaw: params.scopeRaw,
    mappingLookup: params.mappingLookup,
    mappingVersionId: params.mappingVersionId,
  })
  const recordId = buildRecordId(params.document.id, ['sheet', params.section.sheetName, params.rowOffset, params.answerIndex])
  return {
    record: {
      id: recordId,
      sourceDocumentId: params.document.id,
      sourceDocumentName: params.document.name,
      sourceType: 'document',
      extractionKind: params.extractionKind,
      question: params.question,
      canonicalQuestion: params.canonicalQuestion ?? buildCanonicalQuestion(params.question, params.suffixes),
      questionAliases: params.questionAliases ?? [],
      answer: params.answer,
      metadata: scoped.metadata,
      sourceFiles: [params.document.name],
      sourceRecordIds: [buildRecordId(params.document.id, ['sheet', params.section.sheetName, params.rowOffset, params.sourceRecordIdSuffix])],
      routeStatus: 'include',
      reviewStatus: 'approved',
      recordKind: params.recordKind,
      structureType: 'explicit_faq',
      isHighRisk: false,
      riskReason: '',
      blockedReason: '',
      pendingReason: '',
    },
    scopeDiagnostics: scoped.scopeDiagnostics.map((diagnostic) => ({
      documentId: params.document.id,
      sourceName: params.document.name,
      recordId,
      status: diagnostic.status,
      message: diagnostic.message,
      metadata: diagnostic.metadata,
    })),
  }
}

function extractSpreadsheetRows(
  document: Document,
  suffixes: string[],
  mappingLookup: Map<string, KnowledgeScopeMappingRecord>,
  mappingVersionId?: string | null,
): SpreadsheetExtractionResult & { scopeDiagnostics: KnowledgeScopeDiagnostic[] } {
  const sections = splitWorkbookSections(document.content)
  const records: StageRecord[] = []
  const diagnostics: KnowledgeDocumentDiagnostic[] = []
  const scopeDiagnostics: KnowledgeScopeDiagnostic[] = []

  for (const section of sections) {
    if (section.rows.length === 0) continue

    const header = splitCells(section.rows[0])
    const layout = detectSheetLayout(section.sheetName, header, section.rows.length)

    if (layout === 'unsupported') {
      diagnostics.push(makeUnsupportedSheetDiagnostic(document, section.sheetName, 'Unsupported spreadsheet sheet layout'))
      continue
    }

    if (layout === 'spec_table') {
      const modelIndex = findHeaderIndex(header, isModelHeader)
      const specTermIndex = findHeaderIndex(header, isSpecTermHeader)
      const specValueIndex = findHeaderIndex(header, isSpecValueHeader)
      const sheetScope = inferScopeFromSheetName(section.sheetName)

      for (const [offset, row] of section.rows.slice(1).entries()) {
        const cells = splitCells(row)
        const model = normalizeProductModelValue(cells[modelIndex] ?? '')
        const specTerm = normalizeWhitespace(cells[specTermIndex] ?? '')
        const answer = normalizeWhitespace(cells[specValueIndex] ?? '')
        if (!model || !specTerm || !answer) continue

        const sourceMetadata = extractSourceMetadata(header, cells)
        const rowScope = extractRowScope(header, cells)
        if (!rowScope.scope.productModel?.includes(model)) {
          addScopeValue(rowScope.scope, 'productModel', model)
          rowScope.direct.push({ key: 'productModel', value: model, source: 'rowColumn' })
        }
        const scope = mergeScopes(sheetScope.scope, rowScope.scope)
        const directScope = [...sheetScope.direct, ...rowScope.direct]
        const built = buildSpreadsheetRecord({
          document,
          section,
          rowOffset: offset + 2,
          extractionKind: 'spec_table',
          question: `${model} - ${specTerm}`,
          canonicalQuestion: `${model} - ${specTerm}`,
          answer,
          suffixes,
          recordKind: 'spec_table_record',
          sheetLayout: layout,
          metadata: {
            ...sourceMetadata,
            specTerm,
            answerColumn: columnLabel(header, specValueIndex),
            answerColumnIndex: specValueIndex + 1,
          },
          scope,
          directScope,
          scopeRaw: {
            ...sheetScope.raw,
            rowScope: rowScope.raw,
          },
          mappingLookup,
          mappingVersionId,
        })
        records.push(built.record)
        scopeDiagnostics.push(...built.scopeDiagnostics)
      }

      continue
    }

    if (layout === 'scoped_answer_matrix') {
      const questionIndex = findHeaderIndex(header, isQuestionHeader)
      const aliasIndexes = findHeaderIndexes(header, isAlternativeSayingHeader)
      const defaultIndex = findHeaderIndex(header, isDefaultAnswerHeader)
      const answerIndexes = getScopedAnswerMatrixColumnIndexes(header, questionIndex)
      const sheetScope = inferScopeFromSheetName(section.sheetName)

      for (const [offset, row] of section.rows.slice(1).entries()) {
        const cells = splitCells(row)
        const question = normalizeWhitespace(cells[questionIndex] ?? '')
        if (!question) continue

        const rowOffset = offset + 2
        const questionAliases = uniqueStrings(
          aliasIndexes.flatMap((aliasIndex) => splitQuestionAliases(cells[aliasIndex] ?? '')),
        )
        const defaultAnswer = defaultIndex >= 0 ? normalizeWhitespace(cells[defaultIndex] ?? '') : ''
        const sourceMetadata = extractSourceMetadata(header, cells)
        const rowScope = extractRowScope(header, cells)
        const scopedAnswers = answerIndexes
          .map((answerIndex) => {
            const answer = normalizeWhitespace(cells[answerIndex] ?? '')
            const variantLabel = normalizeWhitespace(header[answerIndex] ?? '')
            return { answerIndex, answer, variantLabel }
          })
          .filter((item) => item.answer)

        if (scopedAnswers.length > 0) {
          for (const scopedAnswer of scopedAnswers) {
            const variantScope = inferScopeFromScopedAnswerColumn(scopedAnswer.variantLabel)
            const scope = mergeScopes(sheetScope.scope, rowScope.scope, variantScope.scope)
            const directScope = [...sheetScope.direct, ...rowScope.direct, ...variantScope.direct]
            const answerColumn = scopedAnswer.variantLabel || `Column ${scopedAnswer.answerIndex + 1}`

            const built = buildSpreadsheetRecord({
              document,
              section,
              rowOffset,
              answerIndex: answerColumn,
              sourceRecordIdSuffix: answerColumn,
              extractionKind: 'scoped_answer_matrix',
              question,
              questionAliases,
              answer: scopedAnswer.answer,
              suffixes,
              recordKind: 'explicit_spreadsheet_faq',
              sheetLayout: layout,
              metadata: {
                ...sourceMetadata,
                variantLabel: answerColumn,
                answerColumn,
                answerColumnIndex: scopedAnswer.answerIndex + 1,
                answerSource: 'scope_column',
                defaultAnswerPreview: defaultAnswer || undefined,
                defaultAnswerColumn: defaultAnswer ? columnLabel(header, defaultIndex) : undefined,
                defaultAnswerColumnIndex: defaultAnswer ? defaultIndex + 1 : undefined,
              },
              scope,
              directScope,
              scopeRaw: {
                ...sheetScope.raw,
                rowScope: rowScope.raw,
                variantLabel: answerColumn,
                answerColumn,
                answerColumnIndex: scopedAnswer.answerIndex + 1,
              },
              mappingLookup,
              mappingVersionId,
            })
            records.push(built.record)
            scopeDiagnostics.push(...built.scopeDiagnostics)
          }

          continue
        }

        if (defaultAnswer) {
          const built = buildSpreadsheetRecord({
            document,
            section,
            rowOffset,
            answerIndex: 'default',
            sourceRecordIdSuffix: 'default',
            extractionKind: 'scoped_answer_matrix',
            question,
            questionAliases,
            answer: defaultAnswer,
            suffixes,
            recordKind: 'explicit_spreadsheet_faq',
            sheetLayout: layout,
            metadata: {
              ...sourceMetadata,
              variantLabel: 'default',
              answerColumn: 'default',
              answerColumnIndex: defaultIndex + 1,
              answerSource: 'default_only',
            },
            scope: {},
            directScope: [],
            scopeRaw: {
              sheetName: section.sheetName,
              variantLabel: 'default',
              answerColumn: 'default',
              answerColumnIndex: defaultIndex + 1,
            },
            mappingLookup,
            mappingVersionId: undefined,
          })
          records.push(built.record)
          scopeDiagnostics.push(...built.scopeDiagnostics)
        }
      }

      continue
    }

    if (layout === 'faq_table' || layout === 'sheet_scoped_faq') {
      const questionIndex = findHeaderIndex(header, isQuestionHeader)
      const answerIndexes = findHeaderIndexes(header, isAnswerHeader)
      const aliasIndexes = findHeaderIndexes(header, isAlternativeSayingHeader)
      const sheetScope = inferScopeFromSheetName(section.sheetName)

      for (const [offset, row] of section.rows.slice(1).entries()) {
        const cells = splitCells(row)
        const question = normalizeWhitespace(cells[questionIndex] ?? '')
        if (!question) continue
        const questionAliases = uniqueStrings(
          aliasIndexes.flatMap((aliasIndex) => splitQuestionAliases(cells[aliasIndex] ?? '')),
        )

        const sourceMetadata = extractSourceMetadata(header, cells)
        const rowScope = extractRowScope(header, cells)
        const scope = mergeScopes(sheetScope.scope, rowScope.scope)
        const directScope = [...sheetScope.direct, ...rowScope.direct]

        for (const answerIndex of answerIndexes) {
          const answer = normalizeWhitespace(cells[answerIndex] ?? '')
          if (!answer) continue

          const built = buildSpreadsheetRecord({
            document,
            section,
            rowOffset: offset + 2,
            answer,
            answerIndex,
            extractionKind: 'table_row',
            question,
            questionAliases,
            suffixes,
            recordKind: 'explicit_spreadsheet_faq',
            sheetLayout: layout,
            metadata: {
              ...sourceMetadata,
              answerColumn: columnLabel(header, answerIndex),
              answerColumnIndex: answerIndex + 1,
            },
            scope,
            directScope,
            scopeRaw: {
              ...sheetScope.raw,
              rowScope: rowScope.raw,
            },
            mappingLookup,
            mappingVersionId,
          })
          records.push(built.record)
          scopeDiagnostics.push(...built.scopeDiagnostics)
        }
      }

      continue
    }

    if (layout === 'faq_matrix') {
      const questionIndex = findHeaderIndex(header, isQuestionHeader)
      const answerIndexes = header
        .map((cell, index) => ({ cell, index }))
        .filter(({ cell, index }) => {
          if (index === questionIndex) return false
          if (!normalizeWhitespace(cell)) return false
          if (isAlternativeSayingHeader(cell) || isDefaultAnswerHeader(cell) || isAnswerHeader(cell)) return false
          if (isSourceMetadataHeader(cell)) return false
          if (resolveScopeKeyFromHeader(cell)) return false
          return true
        })
        .map(({ index }) => index)
      const sheetScope = inferScopeFromSheetName(section.sheetName)

      for (const [offset, row] of section.rows.slice(1).entries()) {
        const cells = splitCells(row)
        const question = normalizeWhitespace(cells[questionIndex] ?? '')
        if (!question) continue

        const sourceMetadata = extractSourceMetadata(header, cells)
        const rowScope = extractRowScope(header, cells)

        for (const answerIndex of answerIndexes) {
          const answer = normalizeWhitespace(cells[answerIndex] ?? '')
          if (!answer) continue

          const variantLabel = normalizeWhitespace(header[answerIndex] ?? '')
          const variantScope = inferScopeFromVariantLabel(variantLabel)
          const scope = mergeScopes(sheetScope.scope, rowScope.scope, variantScope.scope)
          const directScope = [...sheetScope.direct, ...rowScope.direct, ...variantScope.direct]

          const built = buildSpreadsheetRecord({
            document,
            section,
            rowOffset: offset + 2,
            answerIndex,
            extractionKind: 'platform_variant',
            question,
            answer,
            suffixes,
            recordKind: 'explicit_spreadsheet_faq',
            sheetLayout: layout,
            metadata: {
              ...sourceMetadata,
              variantLabel: variantLabel || undefined,
              answerColumn: variantLabel || `Column ${answerIndex + 1}`,
              answerColumnIndex: answerIndex + 1,
            },
            scope,
            directScope,
            scopeRaw: {
              ...sheetScope.raw,
              rowScope: rowScope.raw,
              variantLabel: variantLabel || undefined,
              answerColumn: variantLabel || `Column ${answerIndex + 1}`,
              answerColumnIndex: answerIndex + 1,
            },
            mappingLookup,
            mappingVersionId,
          })
          records.push(built.record)
          scopeDiagnostics.push(...built.scopeDiagnostics)
        }
      }

      continue
    }

    for (const [offset, row] of section.rows.entries()) {
      const cells = splitCells(row)
      if (cells.length < 2) continue
      const question = normalizeWhitespace(cells[0] ?? '')
      const answer = normalizeWhitespace(cells.slice(1).join(' | '))
      if (!question || !answer) continue

      const sheetScope = inferScopeFromSheetName(section.sheetName)
      const built = buildSpreadsheetRecord({
        document,
        section,
        rowOffset: offset + 1,
        extractionKind: 'table_row',
        question,
        answer,
        suffixes,
        recordKind: 'explicit_spreadsheet_faq',
        sheetLayout: 'faq_table',
        metadata: {
          answerColumn: 'Column 2+',
          answerColumnIndex: 2,
        },
        scope: sheetScope.scope,
        directScope: sheetScope.direct,
        scopeRaw: sheetScope.raw,
        mappingLookup,
        mappingVersionId,
      })
      records.push(built.record)
      scopeDiagnostics.push(...built.scopeDiagnostics)
    }
  }

  return { records, diagnostics, scopeDiagnostics }
}

function extractTextQuestionAnswerPairs(document: Document, suffixes: string[]): StageRecord[] {
  const content = normalizeWhitespace(document.content)
  const pairs: StageRecord[] = []
  const qaPattern = /(?:^|\n)\s*Q\s*[:：]\s*(.+?)\n\s*A\s*[:：]\s*([\s\S]*?)(?=(?:\n\s*Q\s*[:：])|$)/gi

  for (const match of content.matchAll(qaPattern)) {
    const question = normalizeWhitespace(match[1] ?? '')
    const answer = normalizeWhitespace(match[2] ?? '')
    if (!question || !answer) continue

    const sequence = pairs.length + 1
    pairs.push({
      id: buildRecordId(document.id, ['qa', sequence]),
      sourceDocumentId: document.id,
      sourceDocumentName: document.name,
      sourceType: 'document',
      extractionKind: 'explicit_qa',
      question,
      canonicalQuestion: buildCanonicalQuestion(question, suffixes),
      questionAliases: [],
      answer,
      metadata: {
        sourceType: 'document',
        documentId: document.id,
        documentType: document.type,
      },
      sourceFiles: [document.name],
      sourceRecordIds: [buildRecordId(document.id, ['qa', sequence])],
      routeStatus: 'include',
      reviewStatus: 'approved',
      recordKind: 'explicit_doc_faq',
      structureType: 'explicit_faq',
      isHighRisk: false,
      riskReason: '',
      blockedReason: '',
      pendingReason: '',
    })
  }

  if (pairs.length > 0) {
    return pairs
  }

  const question = titleizeDocumentName(document.name, suffixes)
  return [
    {
      id: document.id,
      sourceDocumentId: document.id,
      sourceDocumentName: document.name,
      sourceType: 'document',
      extractionKind: 'composite_doc',
      question,
      canonicalQuestion: buildCanonicalQuestion(question, suffixes),
      questionAliases: [],
      answer: content,
      metadata: {
        sourceType: 'document',
        documentId: document.id,
        documentType: document.type,
      },
      sourceFiles: [document.name],
      sourceRecordIds: [document.id],
      routeStatus: 'include',
      reviewStatus: 'approved',
      recordKind: 'residual_composite_doc',
      structureType: 'composite_doc',
      isHighRisk: false,
      riskReason: '',
      blockedReason: '',
      pendingReason: '',
    },
  ]
}

function buildRawRecords(
  input: BuildKnowledgeArtifactsInput,
  sourceManifest: SourceManifestRecord[],
  suffixes: string[],
): RawRecordBuildResult {
  const rawRecords: StageRecord[] = []
  const diagnostics: KnowledgeDocumentDiagnostic[] = []
  const scopeDiagnostics: KnowledgeScopeDiagnostic[] = []
  const mappingLookup = buildMappingLookup(input.mappingRecords)

  for (const manifestRecord of sourceManifest) {
    if (!manifestRecord.isCandidateForIndex) continue
    const document = input.sourceDocuments.find((item) => item.id === manifestRecord.documentId)
    if (!document) continue

    if (manifestRecord.contentProfile === 'spreadsheet') {
      const extracted = extractSpreadsheetRows(document, suffixes, mappingLookup, input.mappingVersionId)
      rawRecords.push(...extracted.records)
      diagnostics.push(...extracted.diagnostics)
      scopeDiagnostics.push(...extracted.scopeDiagnostics)
      continue
    }

    rawRecords.push(...extractTextQuestionAnswerPairs(document, suffixes))
  }

  for (const draft of input.manualDrafts ?? []) {
    const question = normalizeWhitespace(draft.title)
    const answer = normalizeWhitespace(draft.content)
    if (!question || !answer) continue

    rawRecords.push({
      id: `manual:${nanoid()}`,
      sourceDocumentId: 'manual',
      sourceDocumentName: draft.source || 'manual',
      sourceType: 'manual',
      extractionKind: 'manual',
      question,
      canonicalQuestion: buildCanonicalQuestion(question, suffixes),
      questionAliases: [],
      answer,
      metadata: {
        sourceType: 'manual',
        sourceLabel: draft.source || 'manual',
      },
      sourceFiles: [draft.source || 'manual'],
      sourceRecordIds: [],
      routeStatus: 'include',
      reviewStatus: 'approved',
      recordKind: 'manual_faq',
      structureType: 'explicit_faq',
      isHighRisk: false,
      riskReason: '',
      blockedReason: '',
      pendingReason: '',
    })
  }

  for (const repair of input.repairQuestions ?? []) {
    const question = normalizeWhitespace(repair.query)
    if (!question) continue

    rawRecords.push({
      id: `repair:${nanoid()}`,
      sourceDocumentId: 'repair',
      sourceDocumentName: 'repair',
      sourceType: 'repair',
      extractionKind: 'repair',
      question,
      canonicalQuestion: buildCanonicalQuestion(question, suffixes),
      questionAliases: [],
      answer: '',
      metadata: {
        sourceType: 'repair',
        problem: normalizeWhitespace(repair.problem),
        direction: normalizeWhitespace(repair.direction),
      },
      sourceFiles: ['repair'],
      sourceRecordIds: [],
      routeStatus: 'include',
      reviewStatus: 'pending',
      recordKind: 'repair_request',
      structureType: 'explicit_faq',
      isHighRisk: false,
      riskReason: '',
      blockedReason: '',
      pendingReason: 'Repair question requires an authored answer before release',
    })
  }

  return { records: rawRecords, diagnostics, scopeDiagnostics }
}

function cleanRecords(records: StageRecord[], suffixes: string[]): StageRecord[] {
  return records
    .map((record) => ({
      ...record,
      question: normalizeWhitespace(record.question),
      canonicalQuestion:
        record.extractionKind === 'spec_table'
          ? normalizeWhitespace(record.canonicalQuestion || record.question)
          : buildCanonicalQuestion(record.canonicalQuestion || record.question, suffixes),
      questionAliases: uniqueStrings(record.questionAliases ?? []),
      answer: normalizeWhitespace(record.answer),
    }))
    .filter((record) => {
      if (record.sourceType === 'repair') return record.question.length > 0
      if (record.structureType === 'composite_doc') return record.question.length > 0 && record.answer.length > 0
      return record.question.length > 0 && record.answer.length > 0
    })
}

function routeRecords(records: StageRecord[], riskPattern: RegExp | null, riskKeywords: string[]): StageRecord[] {
  return records.map((record) => {
    if (record.sourceType === 'repair') {
      return {
        ...record,
        reviewStatus: 'pending',
        routeStatus: 'include',
      }
    }

    if (!record.answer) {
      return {
        ...record,
        reviewStatus: 'blocked',
        routeStatus: 'exclude',
        blockedReason: 'Missing answer content after extraction',
      }
    }

    const riskText = `${record.question}\n${record.answer}`
    const isHighRisk = riskPattern ? riskPattern.test(riskText) : false
    if (isHighRisk) {
      const matchedKeywords = findMatchedRiskKeywords(riskText, riskKeywords)
      return {
        ...record,
        isHighRisk: true,
        routeStatus: 'high_risk',
        reviewStatus: 'pending',
        riskReason:
          matchedKeywords.length > 0
            ? `Matched high-risk keywords: ${matchedKeywords.join(', ')}`
            : 'Matched generic high-risk policy keywords',
      }
    }

    return {
      ...record,
      routeStatus: 'include',
      reviewStatus: 'approved',
    }
  })
}

function structureRecords(records: StageRecord[]): StageRecord[] {
  return records.map((record) => ({
    ...record,
    structureType:
      record.extractionKind === 'composite_doc' && record.sourceType === 'document' ? 'composite_doc' : 'explicit_faq',
  }))
}

function detectHeading(line: string): boolean {
  if (!line) return false
  if (/^Level\s+\d+/i.test(line)) return true
  if (/^(Level\s+\d+\s+Repair|Level\s+\d+|When the customer calls|Level 3)$/i.test(line)) return true
  return /^[A-Z][A-Za-z0-9/&(),'" -]{4,80}$/.test(line) && !/[.?!:]$/.test(line)
}

function promoteCompositeRecords(records: StageRecord[], suffixes: string[]): StageRecord[] {
  const promoted: StageRecord[] = []

  for (const record of records) {
    if (record.structureType !== 'composite_doc' || record.sourceType !== 'document') {
      promoted.push(record)
      continue
    }

    const lines = normalizeWhitespace(record.answer)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    const title = titleizeDocumentName(record.sourceDocumentName, suffixes)
    const sections: Array<{ heading: string; body: string[] }> = []
    let currentSection: { heading: string; body: string[] } | null = null

    for (const line of lines) {
      if (detectHeading(line)) {
        if (currentSection && currentSection.body.length > 0) {
          sections.push(currentSection)
        }
        currentSection = { heading: line, body: [] }
        continue
      }

      if (!currentSection) {
        currentSection = { heading: title, body: [] }
      }
      currentSection.body.push(line)
    }

    if (currentSection && currentSection.body.length > 0) {
      sections.push(currentSection)
    }

    const promotedSections = sections.filter((section) => section.heading !== title && normalizeWhitespace(section.body.join('\n')).length >= 40)

    if (promotedSections.length === 0) {
      promoted.push(record)
      continue
    }

    for (const [index, section] of promotedSections.entries()) {
      const answer = normalizeWhitespace(section.body.join('\n'))
      if (!answer) continue

      promoted.push({
        ...record,
        id: buildRecordId(record.id, ['promoted', index + 1]),
        extractionKind: 'explicit_qa',
        question: `${title} - ${section.heading}`,
        canonicalQuestion: buildCanonicalQuestion(`${title} - ${section.heading}`, suffixes),
        answer,
        metadata: {
          ...record.metadata,
          sectionTitle: section.heading,
        },
        recordKind: 'promoted_composite_faq',
        structureType: 'explicit_faq',
      })
    }

    const residualSections = sections.filter((section) => !promotedSections.includes(section))
    const residualAnswer = normalizeWhitespace(residualSections.map((section) => `${section.heading}\n${section.body.join('\n')}`).join('\n\n'))

    if (residualAnswer) {
      promoted.push({
        ...record,
        answer: residualAnswer,
        metadata: {
          ...record.metadata,
          promotedSectionCount: promotedSections.length,
        },
        recordKind: 'residual_composite_doc',
      })
    }
  }

  return promoted
}

function buildMergeKey(record: StageRecord): string {
  const variant = normalizeWhitespace(String(record.metadata.variantLabel ?? ''))
  const sheet = normalizeWhitespace(String(record.metadata.sheetName ?? ''))
  const scopeSignature = normalizeWhitespace(String(record.metadata.scopeSignature ?? ''))
  return [
    normalizeQuestionKey(record.canonicalQuestion || record.question),
    normalizeQuestionKey(scopeSignature),
    normalizeQuestionKey(variant),
    normalizeQuestionKey(sheet),
  ]
    .filter(Boolean)
    .join('::')
}

function mergeRecords(records: StageRecord[]): { mergedRecords: StageRecord[]; conflictRecords: StageRecord[] } {
  const groups = new Map<string, StageRecord[]>()

  for (const record of records) {
    const key = buildMergeKey(record)
    const group = groups.get(key) ?? []
    group.push(record)
    groups.set(key, group)
  }

  const mergedRecords: StageRecord[] = []
  const conflictRecords: StageRecord[] = []

  for (const group of groups.values()) {
    const [winner, ...rest] = group
    const merged: StageRecord = {
      ...winner,
      metadata: { ...winner.metadata },
      sourceFiles: [...winner.sourceFiles],
      sourceRecordIds: [...winner.sourceRecordIds],
    }
    const winnerAnswerKey = normalizeAnswerKey(winner.answer)
    const conflictVariants = new Map<string, StageRecord>()

    for (const candidate of rest) {
      if (normalizeAnswerKey(candidate.answer) === winnerAnswerKey) {
        merged.sourceFiles = [...new Set([...merged.sourceFiles, ...candidate.sourceFiles])]
        merged.sourceRecordIds = [...new Set([...merged.sourceRecordIds, ...candidate.sourceRecordIds])]
        continue
      }

      const candidateAnswerKey = normalizeAnswerKey(candidate.answer)
      const existingConflict = conflictVariants.get(candidateAnswerKey)
      if (existingConflict) {
        existingConflict.sourceFiles = [...new Set([...existingConflict.sourceFiles, ...candidate.sourceFiles])]
        existingConflict.sourceRecordIds = [...new Set([...existingConflict.sourceRecordIds, ...candidate.sourceRecordIds])]
        continue
      }

      conflictVariants.set(candidateAnswerKey, {
        ...candidate,
        reviewStatus: 'blocked',
        blockedReason: 'Conflicting answers were detected for the same normalized question',
      })
    }

    conflictRecords.push(...conflictVariants.values())
    mergedRecords.push(merged)
  }

  return { mergedRecords, conflictRecords }
}

function buildDefaultSourceRecordId(record: StageRecord): string {
  const sheetName = metadataText(record.metadata, 'sheetName')
  const rowIndex = metadataText(record.metadata, 'rowIndex')
  const defaultAnswerColumn = metadataText(record.metadata, 'defaultAnswerColumn') || 'default'
  if (sheetName && rowIndex) {
    return `${record.sourceDocumentId}:sheet:${sheetName}:${rowIndex}:${defaultAnswerColumn}`
  }
  return `${record.id}:default`
}

function buildDefaultScopeConflictRecords(records: StageRecord[]): StageRecord[] {
  const conflicts: StageRecord[] = []

  for (const record of records) {
    if (record.routeStatus !== 'include') continue
    if (metadataText(record.metadata, 'answerSource') !== 'scope_column') continue

    const defaultAnswer = metadataText(record.metadata, 'defaultAnswerPreview')
    if (!defaultAnswer) continue
    if (normalizeAnswerKey(defaultAnswer) === normalizeAnswerKey(record.answer)) continue

    const defaultSourceRecordId = buildDefaultSourceRecordId(record)
    const conflictHash = sha256(`${defaultSourceRecordId}:${record.id}:${record.answer}`).slice(0, 12)
    const scopedAnswerColumn = metadataText(record.metadata, 'answerColumn')
    const scopedAnswerColumnIndex = metadataText(record.metadata, 'answerColumnIndex')
    const defaultAnswerColumn = metadataText(record.metadata, 'defaultAnswerColumn') || 'default'
    const defaultAnswerColumnIndex = metadataText(record.metadata, 'defaultAnswerColumnIndex')

    conflicts.push({
      ...record,
      id: `${defaultSourceRecordId}:default_scope_conflict:${conflictHash}`,
      answer: defaultAnswer,
      metadata: {
        ...record.metadata,
        variantLabel: defaultAnswerColumn,
        answerColumn: defaultAnswerColumn,
        answerColumnIndex: defaultAnswerColumnIndex || undefined,
        answerSource: 'default_scope_conflict',
        defaultAnswerPreview: defaultAnswer,
        conflictingAnswerSource: 'scope_column',
        conflictingAnswer: record.answer,
        conflictingAnswerPreview: record.answer.slice(0, 240),
        conflictingAnswerColumn: scopedAnswerColumn || undefined,
        conflictingAnswerColumnIndex: scopedAnswerColumnIndex || undefined,
        conflictingSourceRecordIds: record.sourceRecordIds,
      },
      sourceRecordIds: [...new Set([defaultSourceRecordId, ...record.sourceRecordIds])],
      reviewStatus: 'blocked',
      recordKind: 'default_scope_conflict',
      isHighRisk: false,
      riskReason: '',
      blockedReason: 'Default answer differs from a scoped answer for the same matrix row',
      pendingReason: '',
    })
  }

  return conflicts
}

function gateRecords(records: StageRecord[]): { approvedRecords: StageRecord[]; pendingRecords: StageRecord[] } {
  const approvedRecords: StageRecord[] = []
  const pendingRecords: StageRecord[] = []

  for (const record of records) {
    if (record.sourceType === 'repair') {
      pendingRecords.push(record)
      continue
    }

    if (record.routeStatus === 'high_risk' || record.isHighRisk) {
      continue
    }

    approvedRecords.push({
      ...record,
      reviewStatus: 'approved',
    })
  }

  return { approvedRecords, pendingRecords }
}

function buildParentsAndChunks(records: StageRecord[], profileKey: string): {
  parents: KnowledgeArtifactParentRecord[]
  chunks: KnowledgeArtifactChunkRecord[]
} {
  const parents: KnowledgeArtifactParentRecord[] = records.map((record) => {
    const questionRaw = record.question
    const questionClean = record.canonicalQuestion || record.question
    const questionNormalized = normalizeRetrievalText(questionClean)
    const questionSignature = normalizeQuestionKey(questionClean)
    const sourceQuestionAliases = uniqueStrings(record.questionAliases ?? [])
    const questionAliases = uniqueStrings([
      ...sourceQuestionAliases,
      ...buildQuestionAliasTypoVariants(questionClean, sourceQuestionAliases),
    ])
    const questionAliasSignatures = uniqueStrings(questionAliases.map(normalizeQuestionKey))
    const questionStrongPhrases = buildQuestionStrongPhrases(questionClean, questionAliases)
    const questionStrongPhraseSignatures = buildQuestionStrongPhraseSignatures(questionStrongPhrases)
    const sourceParentQuestions = uniqueStrings([questionClean, ...questionAliases])
    const isExactFaq = record.structureType === 'explicit_faq'
    const scope = (record.metadata.scope && typeof record.metadata.scope === 'object' ? record.metadata.scope : {}) as ScopeMap
    const scopeSignature = typeof record.metadata.scopeSignature === 'string' ? record.metadata.scopeSignature : buildScopeSignature(scope)
    const parentId = buildStableParentId({
      profileKey,
      questionClean,
      scopeSignature,
      sourceRecordIds: record.sourceRecordIds,
      recordKind: record.recordKind,
    })
    const scopeTerms = buildScopeTerms(scope)
    const scopeText = buildScopeText(scope)
    const enrichedMetadata = enrichKnowledgeMetadata({
      question: questionClean,
      answer: record.answer,
      existingMetadata: record.metadata,
      scope,
    })
    const intent = stringMetadata(enrichedMetadata, 'intent')
    const subject = stringMetadata(enrichedMetadata, 'subject')
    const device = stringMetadata(enrichedMetadata, 'device')
    const domain = stringMetadata(enrichedMetadata, 'domain')
    const answerType = classifyKnowledgeAnswerType({
      question: questionClean,
      questionAliases,
      sourceParentQuestions,
      answer: record.answer,
      existingMetadata: enrichedMetadata,
    })
    const metadataEnrichmentFields = Array.isArray(enrichedMetadata.metadataEnrichmentFields)
      ? uniqueStrings([...enrichedMetadata.metadataEnrichmentFields.filter((item): item is string => typeof item === 'string'), 'answer_type'])
      : ['answer_type']
    return {
      id: parentId,
      doc_id: parentId,
      question: questionRaw,
      question_raw: questionRaw,
      question_clean: questionClean,
      question_normalized: questionNormalized,
      question_signature: questionSignature,
      question_strong_phrases: questionStrongPhrases,
      question_strong_phrase_signatures: questionStrongPhraseSignatures,
      answer: record.answer,
      answer_raw: record.answer,
      answer_clean: record.answer,
      question_aliases: questionAliases,
      question_alias_signatures: questionAliasSignatures,
      scope_terms: scopeTerms,
      scope_text: scopeText,
      intent,
      subject,
      device,
      domain,
      ...answerType,
      source_parent_questions: sourceParentQuestions,
      is_exact_faq: isExactFaq,
      metadata: {
        ...enrichedMetadata,
        intent,
        subject,
        device,
        domain,
        profileKey,
        question_normalized: questionNormalized,
        questionNormalized,
        question_signature: questionSignature,
        questionSignature,
        question_strong_phrases: questionStrongPhrases,
        questionStrongPhrases: questionStrongPhrases,
        question_strong_phrase_signatures: questionStrongPhraseSignatures,
        questionStrongPhraseSignatures: questionStrongPhraseSignatures,
        question_aliases: questionAliases,
        questionAliases,
        question_alias_signatures: questionAliasSignatures,
        questionAliasSignatures: questionAliasSignatures,
        source_parent_questions: sourceParentQuestions,
        sourceParentQuestions,
        is_exact_faq: isExactFaq,
        isExactFaq,
        ...answerType,
        metadataEnrichmentFields,
        scope,
        scopeSignature,
        scope_terms: scopeTerms,
        scope_text: scopeText,
        scopeSource: record.metadata.scopeSource ?? {
          direct: [],
          mappingVersionId: null,
          matched: false,
          mapped: [],
          conflicts: [],
        },
      },
      source_files: record.sourceFiles,
      source_record_ids: record.sourceRecordIds,
      review_status: record.reviewStatus,
      record_kind: record.recordKind,
      is_high_risk: false,
      inherited_risk_reason: '',
    }
  })

  const chunks: KnowledgeArtifactChunkRecord[] = parents.flatMap((parent) => {
    const answerChunks = splitKnowledgeAnswerIntoChunks(parent.answer)
    const answerPreview = buildAnswerPreview(parent.answer_clean)
    const embeddingText = buildDeliveryEmbeddingText({
      question: parent.question_clean,
      questionAliases: parent.question_aliases,
      scopeText: parent.scope_text,
      scopeTerms: parent.scope_terms,
      answerClean: parent.answer_clean,
    })
    const tokenizedText = buildDeliveryTokenizedText({
      question: parent.question_clean,
      questionAliases: parent.question_aliases,
      scopeText: parent.scope_text,
      answerPreview,
    })
    const questionChunkId = buildStableChunkId(parent.id, 'question', 0, parent.question_clean)
    const scopeSignature = typeof parent.metadata.scopeSignature === 'string' ? parent.metadata.scopeSignature : ''
    const questionChunk: KnowledgeArtifactChunkRecord = {
      id: questionChunkId,
      chunk_id: questionChunkId,
      doc_id: parent.doc_id,
      parent_id: parent.id,
      chunk_order: 0,
      section_title: 'Question',
      chunk_text: parent.question_clean,
      context_text: '',
      embedding_text: embeddingText,
      tokenized_text: tokenizedText,
      answer_preview: answerPreview,
      chunk_type: 'question',
      question_raw: parent.question_raw,
      question_clean: parent.question_clean,
      question_normalized: parent.question_normalized,
      question_signature: parent.question_signature,
      question_strong_phrases: parent.question_strong_phrases,
      question_strong_phrase_signatures: parent.question_strong_phrase_signatures,
      question_aliases: parent.question_aliases,
      question_alias_signatures: parent.question_alias_signatures,
      scope_terms: parent.scope_terms,
      scope_text: parent.scope_text,
      intent: parent.intent,
      subject: parent.subject,
      device: parent.device,
      domain: parent.domain,
      answer_type: parent.answer_type,
      answer_type_source: parent.answer_type_source,
      answer_type_confidence: parent.answer_type_confidence,
      answer_type_reason: parent.answer_type_reason,
      answer_type_review_required: parent.answer_type_review_required,
      source_files: parent.source_files,
      source_record_ids: parent.source_record_ids,
      source_parent_questions: parent.source_parent_questions,
      record_kind: parent.record_kind,
      is_exact_faq: parent.is_exact_faq,
      metadata: {
        ...parent.metadata,
        question: parent.question_clean,
        question_aliases: parent.question_aliases,
        questionAliases: parent.question_aliases,
        question_strong_phrases: parent.question_strong_phrases,
        questionStrongPhrases: parent.question_strong_phrases,
        question_strong_phrase_signatures: parent.question_strong_phrase_signatures,
        questionStrongPhraseSignatures: parent.question_strong_phrase_signatures,
        scope: parent.metadata.scope,
        scopeSignature,
        scopeSource: parent.metadata.scopeSource,
        scope_terms: parent.scope_terms,
        scope_text: parent.scope_text,
        answer_preview: answerPreview,
        answerPreview,
        answer_type: parent.answer_type,
        answer_type_source: parent.answer_type_source,
        answer_type_confidence: parent.answer_type_confidence,
        answer_type_reason: parent.answer_type_reason,
        answer_type_review_required: parent.answer_type_review_required,
        is_exact_faq: parent.is_exact_faq,
        chunkKind: 'question',
        chunk_kind: 'question',
        chunkRole: 'question',
        chunk_role: 'question',
        chunkIndex: 0,
        chunk_index: 0,
        chunkTotal: answerChunks.length + 1,
        chunk_total: answerChunks.length + 1,
        section_title: 'Question',
        context_text: '',
        contextText: '',
      },
    }
    const answerChunkRecords = answerChunks.map((chunkPart, index): KnowledgeArtifactChunkRecord => {
      const chunkOrder = index + 1
      const chunkId = buildStableChunkId(parent.id, 'answer', chunkOrder, chunkPart.text)
      const sectionTitle = index === 0 ? 'Overview' : `Additional ${index + 1}`
      return {
        id: chunkId,
        chunk_id: chunkId,
        doc_id: parent.doc_id,
        parent_id: parent.id,
        chunk_order: chunkOrder,
        section_title: sectionTitle,
        chunk_text: chunkPart.text,
        context_text: chunkPart.contextText,
        embedding_text: embeddingText,
        tokenized_text: tokenizedText,
        answer_preview: answerPreview,
        chunk_type: 'answer',
        question_raw: parent.question_raw,
        question_clean: parent.question_clean,
        question_normalized: parent.question_normalized,
        question_signature: parent.question_signature,
        question_strong_phrases: parent.question_strong_phrases,
        question_strong_phrase_signatures: parent.question_strong_phrase_signatures,
        question_aliases: parent.question_aliases,
        question_alias_signatures: parent.question_alias_signatures,
        scope_terms: parent.scope_terms,
        scope_text: parent.scope_text,
        intent: parent.intent,
        subject: parent.subject,
        device: parent.device,
        domain: parent.domain,
        answer_type: parent.answer_type,
        answer_type_source: parent.answer_type_source,
        answer_type_confidence: parent.answer_type_confidence,
        answer_type_reason: parent.answer_type_reason,
        answer_type_review_required: parent.answer_type_review_required,
        source_files: parent.source_files,
        source_record_ids: parent.source_record_ids,
        source_parent_questions: parent.source_parent_questions,
        record_kind: parent.record_kind,
        is_exact_faq: parent.is_exact_faq,
        metadata: {
          ...parent.metadata,
          question: parent.question_clean,
          question_aliases: parent.question_aliases,
          questionAliases: parent.question_aliases,
          question_strong_phrases: parent.question_strong_phrases,
          questionStrongPhrases: parent.question_strong_phrases,
          question_strong_phrase_signatures: parent.question_strong_phrase_signatures,
          questionStrongPhraseSignatures: parent.question_strong_phrase_signatures,
          scope: parent.metadata.scope,
          scopeSignature,
          scopeSource: parent.metadata.scopeSource,
          scope_terms: parent.scope_terms,
          scope_text: parent.scope_text,
          answer_type: parent.answer_type,
          answer_type_source: parent.answer_type_source,
          answer_type_confidence: parent.answer_type_confidence,
          answer_type_reason: parent.answer_type_reason,
          answer_type_review_required: parent.answer_type_review_required,
          is_exact_faq: parent.is_exact_faq,
          chunkKind: 'answer',
          chunk_kind: 'answer',
          chunkRole: 'answer',
          chunk_role: 'answer',
          chunkIndex: index + 1,
          chunk_index: index + 1,
          chunkTotal: answerChunks.length,
          chunk_total: answerChunks.length,
          section_title: sectionTitle,
          context_text: chunkPart.contextText,
          contextText: chunkPart.contextText,
          answer_preview: answerPreview,
          answerPreview,
        },
      }
    })

    return [questionChunk, ...answerChunkRecords]
  })

  return { parents, chunks }
}

const STAGE_ARTIFACT_SAMPLE_LIMIT = 50

const MANIFEST_METADATA_KEYS = [
  'sourceType',
  'documentId',
  'documentType',
  'sheetName',
  'sheetLayout',
  'rowIndex',
  'variantLabel',
  'answerColumn',
  'answerColumnIndex',
  'answerSource',
  'defaultAnswerPreview',
  'defaultAnswerColumn',
  'defaultAnswerColumnIndex',
  'conflictingAnswerSource',
  'conflictingAnswer',
  'conflictingAnswerPreview',
  'conflictingAnswerColumn',
  'conflictingAnswerColumnIndex',
  'conflictingSourceRecordIds',
  'scope',
  'scopeSignature',
  'scopeSource',
  'scope_terms',
  'scope_text',
  'intent',
  'subject',
  'device',
  'domain',
  'question_normalized',
  'questionNormalized',
  'question_signature',
  'questionSignature',
  'question_strong_phrases',
  'questionStrongPhrases',
  'question_strong_phrase_signatures',
  'questionStrongPhraseSignatures',
  'question_aliases',
  'questionAliases',
  'question_alias_signatures',
  'questionAliasSignatures',
  'source_parent_questions',
  'sourceParentQuestions',
  'is_exact_faq',
  'isExactFaq',
  'answer_type',
  'answer_type_source',
  'answer_type_confidence',
  'answer_type_reason',
  'answer_type_review_required',
  'metadataSource',
] as const

function manifestMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const key of MANIFEST_METADATA_KEYS) {
    if (metadata[key] !== undefined) {
      output[key] = metadata[key]
    }
  }
  return output
}

function stageArtifactRows(
  records: StageRecord[],
  options: { includeAnswer?: boolean; limit?: number } = {},
): Array<Record<string, unknown>> {
  const limit = options.limit ?? STAGE_ARTIFACT_SAMPLE_LIMIT
  return records.slice(0, limit).map((record) => ({
    id: record.id,
    sourceDocumentId: record.sourceDocumentId,
    sourceDocumentName: record.sourceDocumentName,
    sourceType: record.sourceType,
    extractionKind: record.extractionKind,
    question: record.question,
    canonicalQuestion: record.canonicalQuestion,
    answerPreview: record.answer.slice(0, 240),
    routeStatus: record.routeStatus,
    reviewStatus: record.reviewStatus,
    recordKind: record.recordKind,
    structureType: record.structureType,
    ...(options.includeAnswer ? { answer: record.answer } : {}),
    metadata: manifestMetadata(record.metadata),
    sourceFiles: record.sourceFiles,
    sourceRecordIds: record.sourceRecordIds,
    riskReason: record.riskReason,
    blockedReason: record.blockedReason,
    pendingReason: record.pendingReason,
  }))
}

function reviewArtifactRows(records: StageRecord[]): Array<Record<string, unknown>> {
  return stageArtifactRows(records, { includeAnswer: true, limit: records.length })
}

function reviewQueueRows(records: StageRecord[], reasonForRecord: (record: StageRecord) => string): Array<Record<string, unknown>> {
  return reviewArtifactRows(records).map((row, index) => {
    const record = records[index]
    return {
      ...row,
      reason: record ? reasonForRecord(record) : '',
    }
  })
}

export function buildKnowledgeArtifacts(input: BuildKnowledgeArtifactsInput): BuildKnowledgeArtifactsResult {
  const profile = getKnowledgeRuntimeProfile(input.profileKey, input.profileConfig)
  const riskPattern = buildRiskPattern(profile.riskKeywords)
  const sourceSummary = buildSourceSummary(input)

  const sourceManifest = buildSourceManifest(input, riskPattern)
  input.onStageChange?.('stage1_source_manifest')
  const rawBuild = buildRawRecords(input, sourceManifest, profile.questionSuffixes)
  const rawRecords = rawBuild.records
  const documentDiagnostics = rawBuild.diagnostics
  const scopeDiagnostics = rawBuild.scopeDiagnostics
  input.onStageChange?.('stage2_raw_records')
  const cleanedRecords = cleanRecords(rawRecords, profile.canonicalSuffixes)
  input.onStageChange?.('stage3_cleaned_records')
  const routedRecords = routeRecords(cleanedRecords, riskPattern, profile.riskKeywords)
  input.onStageChange?.('stage4_routing')
  const structuredRecords = structureRecords(routedRecords)
  input.onStageChange?.('stage5_structure')
  const promotedRecords = promoteCompositeRecords(structuredRecords, profile.questionSuffixes)
  input.onStageChange?.('stage6_promotion')

  const mergeCandidates = promotedRecords.filter((record) => record.routeStatus !== 'exclude')
  const { mergedRecords, conflictRecords: mergeConflictRecords } = mergeRecords(mergeCandidates.filter((record) => record.sourceType !== 'repair'))
  const defaultScopeConflictRecords = buildDefaultScopeConflictRecords(mergedRecords)
  const conflictRecords = [...mergeConflictRecords, ...defaultScopeConflictRecords]
  input.onStageChange?.('stage7_merge')
  const gatedInput = [...mergedRecords, ...promotedRecords.filter((record) => record.sourceType === 'repair')]
  const { approvedRecords, pendingRecords } = gateRecords(gatedInput)
  input.onStageChange?.('stage8_conflict_detection')
  input.onStageChange?.('stage9_release_gating')
  const { parents, chunks } = buildParentsAndChunks(approvedRecords, profile.key)
  input.onStageChange?.('stage10_parents')

  const highRiskRecords = promotedRecords.filter((record) => record.routeStatus === 'high_risk')
  const excludedCount =
    sourceManifest.filter((record) => !record.isCandidateForIndex).length +
    routedRecords.filter((record) => record.routeStatus === 'exclude').length
  const includeCount = promotedRecords.filter((record) => record.routeStatus !== 'exclude').length
  const coverage = rawRecords.length > 0 ? Math.round((approvedRecords.length / rawRecords.length) * 100) : 100
  const coverageReasons: string[] = []

  if (highRiskRecords.length > 0) {
    coverageReasons.push('High-risk records require manual review before release')
  }
  if (conflictRecords.length > 0) {
    coverageReasons.push('Conflicting records were blocked from publication')
  }
  if (pendingRecords.some((record) => record.sourceType === 'repair')) {
    coverageReasons.push('Repair requests remain pending because they have no approved answer yet')
  }
  if (documentDiagnostics.length > 0) {
    coverageReasons.push('Some spreadsheet sheets could not be parsed')
  }
  if (scopeDiagnostics.some((diagnostic) => diagnostic.status === 'conflict')) {
    coverageReasons.push('Some scope mappings require manual confirmation')
  }

  const coverageAudit: KnowledgeCoverageAudit = {
    coverage,
    auditStatus: coverage === 100 && coverageReasons.length === 0 ? 'normal' : 'warning',
    reasons: coverageReasons,
    orphanRecords: pendingRecords.map((record) => record.question),
    ambiguityRecords: conflictRecords.map((record) => record.question),
  }
  input.onStageChange?.('stage11_coverage_audit')

  const stageSummary: KnowledgeStageSummary = {
    sourceCount: sourceSummary.sourceCount as number,
    excludedCount,
    rawRecordCount: rawRecords.length,
    cleanedCount: cleanedRecords.length,
    includeCount,
    highRiskCount: highRiskRecords.length,
    conflictCount: conflictRecords.length,
    pendingCount: pendingRecords.length,
    blockedCount: conflictRecords.length,
    approvedCount: approvedRecords.length,
    parentCount: parents.length,
    chunkCount: chunks.length,
    coverage: coverageAudit.coverage,
    orphanCount: coverageAudit.orphanRecords.length,
    ambiguityCount: coverageAudit.ambiguityRecords.length,
    stageCounts: [
      { stage: 'stage1_source_manifest', value: String(sourceManifest.length) },
      { stage: 'stage2_raw_records', value: String(rawRecords.length) },
      { stage: 'stage3_cleaned_records', value: String(cleanedRecords.length) },
      { stage: 'stage4_routing', value: String(routedRecords.filter((record) => record.routeStatus !== 'exclude').length) },
      { stage: 'stage5_structure', value: String(structuredRecords.length) },
      { stage: 'stage6_promotion', value: String(promotedRecords.length) },
      { stage: 'stage7_merge', value: String(mergedRecords.length) },
      { stage: 'stage8_conflict_detection', value: String(conflictRecords.length) },
      { stage: 'stage9_release_gating', value: String(approvedRecords.length) },
      { stage: 'stage10_parents', value: String(parents.length) },
      { stage: 'stage11_coverage_audit', value: String(coverageAudit.coverage) },
    ],
  }

  const stageArtifactCounts = {
    sourceManifest: sourceManifest.length,
    rawRecords: rawRecords.length,
    cleanedRecords: cleanedRecords.length,
    routedRecords: routedRecords.length,
    structuredRecords: structuredRecords.length,
    promotedRecords: promotedRecords.length,
    mergedRecords: mergedRecords.length,
    conflictRecords: conflictRecords.length,
    gatedRecords: approvedRecords.length,
    parents: parents.length,
    chunks: chunks.length,
  }

  const stageArtifacts: Record<string, Array<Record<string, unknown>>> = {
    sourceManifest: sourceManifest.map((record) => ({
      id: record.id,
      documentId: record.documentId,
      sourceName: record.sourceName,
      sourceType: record.sourceType,
      contentProfile: record.contentProfile,
      isCandidateForIndex: record.isCandidateForIndex,
      candidateStatus: record.candidateStatus,
      riskLevel: record.riskLevel,
      riskReason: record.riskReason,
      sourcePriority: record.sourcePriority,
    })).slice(0, STAGE_ARTIFACT_SAMPLE_LIMIT),
    rawRecords: stageArtifactRows(rawRecords),
    cleanedRecords: stageArtifactRows(cleanedRecords),
    routedRecords: stageArtifactRows(routedRecords),
    structuredRecords: stageArtifactRows(structuredRecords),
    promotedRecords: stageArtifactRows(promotedRecords),
    mergedRecords: stageArtifactRows(mergedRecords),
    conflictRecords: reviewArtifactRows(conflictRecords),
    gatedRecords: stageArtifactRows(approvedRecords),
    parents: parents.map((parent) => ({
      id: parent.id,
      question: parent.question,
      questionClean: parent.question_clean,
      recordKind: parent.record_kind,
      sourceFiles: parent.source_files,
      sourceRecordIds: parent.source_record_ids,
      metadata: manifestMetadata(parent.metadata),
    })).slice(0, STAGE_ARTIFACT_SAMPLE_LIMIT),
    chunks: chunks.map((chunk) => ({
      id: chunk.id,
      parentId: chunk.parent_id,
      chunkOrder: chunk.chunk_order,
      sectionTitle: chunk.section_title,
      chunkType: chunk.chunk_type,
      contextPreview: chunk.context_text.slice(0, 240),
      metadata: manifestMetadata(chunk.metadata),
    })).slice(0, STAGE_ARTIFACT_SAMPLE_LIMIT),
  }

  const manifestBase = {
    generatedAt: new Date().toISOString(),
    profileKey: profile.key,
    projectName: input.projectName,
    sourceSummary,
    stageSummary,
    coverageAudit,
    pendingRecords: reviewQueueRows(pendingRecords, (record) => record.pendingReason || record.riskReason),
    blockedRecords: reviewQueueRows(conflictRecords, (record) => record.blockedReason),
    highRiskRecords: reviewQueueRows(highRiskRecords, (record) => record.riskReason),
    documentDiagnostics,
    scopeDiagnostics,
    stageArtifactCounts,
    stageArtifacts,
    retrievalContract: {
      version: 1,
      supportsRagRoute: true,
      supportsEvidenceAssembly: true,
      enrichedMetadataKeys: [
        'questionNormalized',
        'questionSignature',
        'questionAliasSignatures',
        'sourceParentQuestions',
        'isExactFaq',
        'scope',
        'scopeSignature',
        'scopeSource',
        'chunkKind',
      ],
    },
    cleaningContract: {
      version: 1,
      supportsScope: true,
      supportsMappingVersion: true,
      supportsSheetLayoutDiagnostics: true,
    },
  }

  const manifest: KnowledgeArtifactManifest = {
    ...manifestBase,
    snapshotHash: sha256(
      JSON.stringify({
        sourceSummary,
        stageSummary,
        coverageAudit,
        documentDiagnostics,
        scopeDiagnostics,
        stageArtifactCounts,
        stageArtifacts,
        retrievalContract: manifestBase.retrievalContract,
        cleaningContract: manifestBase.cleaningContract,
      }),
    ),
  }

  return {
    parents,
    chunks,
    manifest,
    sourceSummary,
    stageSummary,
    coverageAudit,
  }
}
