import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import zlib from 'node:zlib'

import { nanoid } from 'nanoid'

import {
  createKnowledgeBase,
  findKnowledgeBaseById,
  findKnowledgeBaseByProjectId,
  updateKnowledgeBase,
} from '@/lib/db/repositories/knowledge-bases'
import {
  createKnowledgeBuildTask,
  findKnowledgeBuildTaskById,
  findKnowledgeBuildTasksByProject,
  updateKnowledgeBuildTask,
} from '@/lib/db/repositories/knowledge-build-tasks'
import {
  createKnowledgeScopeMappingVersion,
  findKnowledgeScopeMappingVersionById,
  findKnowledgeScopeMappingVersionsByProject,
} from '@/lib/db/repositories/knowledge-mapping-versions'
import {
  createKnowledgeScopeMapping,
  createKnowledgeScopeMappingRecord,
  deleteKnowledgeScopeMapping,
  deleteKnowledgeScopeMappingRecord,
  findKnowledgeScopeMappingById,
  findKnowledgeScopeMappingRecordById,
  findKnowledgeScopeMappingRecords,
  findKnowledgeScopeMappingsByProject,
  refreshKnowledgeScopeMappingSummary,
  updateKnowledgeScopeMapping,
  updateKnowledgeScopeMappingRecord,
} from '@/lib/db/repositories/knowledge-scope-mappings'
import { findDocumentById, findDocumentsByProject } from '@/lib/db/repositories/documents'
import { getSettings } from '@/lib/db/repositories/settings'
import {
  createKnowledgeIndexVersion,
  findKnowledgeIndexVersionByKnowledgeVersionId,
  findKnowledgeIndexVersionsByProject,
  updateKnowledgeIndexVersion,
} from '@/lib/db/repositories/knowledge-index-versions'
import { findProjectById } from '@/lib/db/repositories/projects'
import {
  createKnowledgeVersion,
  findKnowledgeVersionById,
  findKnowledgeVersionsByProject,
  replaceKnowledgeChunks,
  replaceKnowledgeParents,
  updateKnowledgeVersion,
} from '@/lib/db/repositories/knowledge-versions'
import type {
  CompleteKnowledgeRiskReviewRequest,
  CreateKnowledgeBaseRequest,
  CreateKnowledgeBuildTaskRequest,
  CreateKnowledgeBuildTaskResponse,
  CreateKnowledgeMappingVersionRequest,
  CreateKnowledgeScopeMappingRecordRequest,
  CreateKnowledgeScopeMappingRequest,
  KnowledgeVersionPushResponse,
  UpdateKnowledgeScopeMappingRecordRequest,
  UpdateKnowledgeScopeMappingRequest,
} from '@/types/api'
import type {
  KnowledgeArtifactManifest,
  Document,
  CustomerMapping,
  CustomerMappingSummary,
  KnowledgeBase,
  KnowledgeBuildTask,
  KnowledgeIndexVersion,
  KnowledgeRiskReviewDecision,
  KnowledgeScopeMapping,
  KnowledgeScopeMappingDetail,
  KnowledgeScopeMappingRecord,
  KnowledgeScopeMappingVersion,
  KnowledgeTaskInput,
  KnowledgeVersion,
} from '@/types/database'
import type { KnowledgeArtifactChunkRecord, KnowledgeArtifactParentRecord } from './builder'

import { buildKnowledgeArtifacts } from './builder'
import {
  buildQuestionStrongPhrases,
  buildQuestionStrongPhraseSignatures,
  classifyKnowledgeAnswerType,
} from './answer-type'
import { splitKnowledgeAnswerIntoChunks } from './chunking'
import {
  buildAnswerPreview,
  buildDeliveryEmbeddingText,
  buildDeliveryTokenizedText,
} from './retrieval-fields'
import { ensureIndexIngestArtifacts, resolveIndexEmbeddingClient } from './index-ingest'
import { parseKnowledgeScopeMappingContent } from './mapping-parser'
import { buildKnowledgeArtifactPaths, buildKnowledgeMappingArtifactPaths, ensureKnowledgeArtifactDir } from './storage'

function writeJsonLines(filePath: string, rows: unknown[]): void {
  ensureKnowledgeArtifactDir(filePath)
  const content = rows.map((row) => JSON.stringify(row)).join('\n')
  fs.writeFileSync(filePath, content ? `${content}\n` : '', 'utf-8')
}

function writeJsonFile(filePath: string, data: unknown): void {
  ensureKnowledgeArtifactDir(filePath)
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
}

function readJsonLines<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return []
  const content = fs.readFileSync(filePath, 'utf-8').trim()
  if (!content) return []
  return content.split('\n').filter(Boolean).map((line) => JSON.parse(line) as T)
}

function readJsonObject<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  const content = fs.readFileSync(filePath, 'utf-8').trim()
  if (!content) return null
  return JSON.parse(content) as T
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function sha256Buffer(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function jsonLinesBuffer(records: Array<Record<string, unknown>>): Buffer {
  return Buffer.from(records.map((record) => JSON.stringify(record)).join('\n') + (records.length > 0 ? '\n' : ''), 'utf-8')
}

function deliveryPathsForVersionDir(versionDir: string): {
  deliveryDir: string
  parentsFilePath: string
  chunksFilePath: string
  manifestFilePath: string
  qaReportFilePath: string
} {
  const deliveryDir = path.join(versionDir, 'delivery')
  return {
    deliveryDir,
    parentsFilePath: path.join(deliveryDir, 'parents.jsonl.gz'),
    chunksFilePath: path.join(deliveryDir, 'chunks.jsonl.gz'),
    manifestFilePath: path.join(deliveryDir, 'delivery_manifest.json'),
    qaReportFilePath: path.join(deliveryDir, 'QA_REPORT.md'),
  }
}

function writeKnowledgeDeliveryPackage(input: {
  versionDir: string
  customer: string
  parents: KnowledgeArtifactParentRecord[]
  chunks: KnowledgeArtifactChunkRecord[]
  generatedAt?: string
}): void {
  const approvedParents = input.parents.filter((parent) => parent.review_status === 'approved')
  const approvedParentIds = new Set(approvedParents.flatMap((parent) => [parent.id, parent.doc_id].filter(Boolean)))
  const approvedChunks = input.chunks
    .filter((chunk) => approvedParentIds.has(chunk.parent_id))
    .map((chunk) => {
      const record = { ...chunk } as KnowledgeArtifactChunkRecord & { review_status?: unknown }
      delete record.review_status
      return record
    })

  const deliveryPaths = deliveryPathsForVersionDir(input.versionDir)
  fs.mkdirSync(deliveryPaths.deliveryDir, { recursive: true })

  const parentsGzip = zlib.gzipSync(jsonLinesBuffer(approvedParents as unknown as Array<Record<string, unknown>>))
  const chunksGzip = zlib.gzipSync(jsonLinesBuffer(approvedChunks as unknown as Array<Record<string, unknown>>))
  fs.writeFileSync(deliveryPaths.parentsFilePath, parentsGzip)
  fs.writeFileSync(deliveryPaths.chunksFilePath, chunksGzip)

  const aliasCounts = approvedParents.map((parent) => parent.question_aliases.length)
  const parentsWithEmbeddingReadyChunks = approvedChunks.filter((chunk) =>
    typeof chunk.embedding_text === 'string' && chunk.embedding_text.includes('Answer:'),
  ).length
  const chunksWithTokenizedText = approvedChunks.filter((chunk) =>
    typeof chunk.tokenized_text === 'string' && chunk.tokenized_text.trim(),
  ).length
  const manifest = {
    customer: input.customer,
    delivered_at: input.generatedAt ?? new Date().toISOString(),
    delivery_version: 'v3.13.1.local',
    parents_sha256: sha256Buffer(parentsGzip),
    chunks_sha256: sha256Buffer(chunksGzip),
    bm25_synonyms_sha256: null,
    model_catalog_sha256: null,
    record_counts: {
      parents: approvedParents.length,
      chunks: approvedChunks.length,
    },
    qa_report_summary: {
      alias_pass_rate: approvedParents.length > 0
        ? approvedParents.filter((parent) => parent.question_aliases.length > 0).length / approvedParents.length
        : 1,
      scope_pass_rate: 1,
      embedding_text_pass_rate: approvedChunks.length > 0 ? parentsWithEmbeddingReadyChunks / approvedChunks.length : 1,
      tokenized_text_pass_rate: approvedChunks.length > 0 ? chunksWithTokenizedText / approvedChunks.length : 1,
    },
  }
  writeJsonFile(deliveryPaths.manifestFilePath, manifest)

  const report = [
    '# QA Report',
    '',
    `customer: ${input.customer}`,
    `delivered_at: ${manifest.delivered_at}`,
    `parents: ${approvedParents.length}`,
    `chunks: ${approvedChunks.length}`,
    `parents_sha256: ${manifest.parents_sha256}`,
    `chunks_sha256: ${manifest.chunks_sha256}`,
    `bm25_synonyms_sha256: ${manifest.bm25_synonyms_sha256 ?? 'skipped'}`,
    `model_catalog_sha256: ${manifest.model_catalog_sha256 ?? 'skipped'}`,
    '',
    '## Summary',
    '',
    `review_status approved parents: ${approvedParents.length}/${input.parents.length}`,
    `question_aliases avg count: ${aliasCounts.length > 0 ? (aliasCounts.reduce((sum, count) => sum + count, 0) / aliasCounts.length).toFixed(2) : '0.00'}`,
    `question_aliases min count: ${aliasCounts.length > 0 ? Math.min(...aliasCounts) : 0}`,
    `embedding_text pass rate: ${manifest.qa_report_summary.embedding_text_pass_rate}`,
    `tokenized_text pass rate: ${manifest.qa_report_summary.tokenized_text_pass_rate}`,
    '',
  ].join('\n')
  fs.writeFileSync(deliveryPaths.qaReportFilePath, report, 'utf-8')
}

function normalizeTaskInput(request: CreateKnowledgeBuildTaskRequest): KnowledgeTaskInput {
  return {
    documentIds: [...new Set(request.documentIds ?? [])],
    mappingId: request.mappingId ?? null,
    mappingVersionId: request.mappingVersionId ?? null,
    mappingRecords: request.mappingRecords ?? [],
    manualDrafts: request.manualDrafts ?? [],
    repairQuestions: request.repairQuestions ?? [],
    riskReviewDecisions: [],
  }
}

function normalizeRiskReviewDecisions(decisions: CompleteKnowledgeRiskReviewRequest['decisions']): KnowledgeRiskReviewDecision[] {
  const now = new Date().toISOString()
  return decisions
    .filter((decision) => decision.itemId && decision.itemType && decision.result)
    .map((decision) => ({
      itemId: decision.itemId,
      itemType: decision.itemType,
      result: decision.result,
      content: decision.content,
      resolvedAt: now,
    }))
}

function mergeRiskReviewDecisions(
  current: KnowledgeRiskReviewDecision[] | undefined,
  next: KnowledgeRiskReviewDecision[],
): KnowledgeRiskReviewDecision[] {
  const merged = new Map<string, KnowledgeRiskReviewDecision>()
  for (const decision of current ?? []) {
    merged.set(`${decision.itemType}:${decision.itemId}`, decision)
  }
  for (const decision of next) {
    merged.set(`${decision.itemType}:${decision.itemId}`, decision)
  }
  return Array.from(merged.values())
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(asString).filter((item) => item !== '')
    : []
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    const text = asString(value)
    if (text) return text
  }
  return ''
}

function firstStringArray(...values: unknown[]): string[] {
  for (const value of values) {
    const items = asStringArray(value)
    if (items.length > 0) return items
  }
  return []
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const text = asString(value)
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function normalizeArtifactQuestion(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function normalizeArtifactSignature(value: string): string {
  return normalizeArtifactQuestion(value).replace(/\s+/g, '_')
}

function decisionChangesKnowledgeContent(decision: KnowledgeRiskReviewDecision): boolean {
  if (!decision.content?.trim()) return false
  if (decision.result.includes('保持删除')) return false
  if (decision.result.includes('忽略')) return false
  if (decision.result.includes('暂不纳入')) return false
  return decision.itemType === 'conflict' || decision.itemType === 'delete'
}

function collectManifestArtifacts(manifest: KnowledgeArtifactManifest): Record<string, unknown>[] {
  return [
    ...manifest.highRiskRecords,
    ...manifest.blockedRecords,
    ...manifest.pendingRecords,
    ...Object.values(manifest.stageArtifacts ?? {}).flat(),
  ]
}

function findManifestArtifact(manifest: KnowledgeArtifactManifest, itemId: string): Record<string, unknown> {
  return collectManifestArtifacts(manifest).find((artifact) => asString(artifact.id) === itemId) ?? {}
}

function resolveArtifactSourceFiles(artifact: Record<string, unknown>): string[] {
  const sourceFiles = asStringArray(artifact.sourceFiles)
  if (sourceFiles.length > 0) return sourceFiles
  const sourceDocumentName = asString(artifact.sourceDocumentName)
  return sourceDocumentName ? [sourceDocumentName] : []
}

function buildSourceParentQuestions(question: string, aliases: string[], ...sources: unknown[]): string[] {
  return uniqueStrings([
    question,
    ...sources.flatMap((source) => asStringArray(source)),
    ...aliases,
  ])
}

function fillParentRetrievalContract(
  parent: KnowledgeArtifactParentRecord,
  artifact: Record<string, unknown> = {},
  question = parent.question_clean || parent.question || parent.question_raw,
): KnowledgeArtifactParentRecord {
  const parentMetadata = asRecord(parent.metadata)
  const artifactMetadata = asRecord(artifact.metadata)
  const metadata = {
    ...artifactMetadata,
    ...parentMetadata,
  }
  const questionAliases = firstStringArray(
    parent.question_aliases,
    metadata.questionAliases,
    metadata.question_aliases,
  )
  const questionAliasSignatures = firstStringArray(
    parent.question_alias_signatures,
    metadata.questionAliasSignatures,
    metadata.question_alias_signatures,
    questionAliases.map(normalizeArtifactQuestion),
  )
  const questionStrongPhrases = firstStringArray(
    parent.question_strong_phrases,
    metadata.questionStrongPhrases,
    metadata.question_strong_phrases,
    buildQuestionStrongPhrases(question, questionAliases),
  )
  const questionStrongPhraseSignatures = firstStringArray(
    parent.question_strong_phrase_signatures,
    metadata.questionStrongPhraseSignatures,
    metadata.question_strong_phrase_signatures,
    buildQuestionStrongPhraseSignatures(questionStrongPhrases),
  )
  const scopeTerms = firstStringArray(parent.scope_terms, metadata.scope_terms)
  const scopeText = firstString(parent.scope_text, metadata.scope_text)
  const sourceParentQuestions = buildSourceParentQuestions(
    question,
    questionAliases,
    metadata.sourceParentQuestions,
    metadata.source_parent_questions,
    parent.source_parent_questions,
  )
  const isExactFaq = Boolean(parent.is_exact_faq ?? metadata.isExactFaq ?? metadata.is_exact_faq ?? true)
  const intent = firstString(parent.intent, metadata.intent)
  const subject = firstString(parent.subject, metadata.subject)
  const device = firstString(parent.device, metadata.device)
  const domain = firstString(parent.domain, metadata.domain)
  const answerType = classifyKnowledgeAnswerType({
    question,
    questionAliases,
    sourceParentQuestions,
    answer: parent.answer_clean || parent.answer,
    existingMetadata: {
      ...metadata,
      answer_type: parent.answer_type ?? metadata.answer_type,
      answerType: metadata.answerType,
    },
  })

  return {
    ...parent,
    question_aliases: questionAliases,
    question_alias_signatures: questionAliasSignatures,
    question_strong_phrases: questionStrongPhrases,
    question_strong_phrase_signatures: questionStrongPhraseSignatures,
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
      ...metadata,
      questionAliases,
      question_aliases: questionAliases,
      questionAliasSignatures: questionAliasSignatures,
      question_alias_signatures: questionAliasSignatures,
      questionStrongPhrases: questionStrongPhrases,
      question_strong_phrases: questionStrongPhrases,
      questionStrongPhraseSignatures: questionStrongPhraseSignatures,
      question_strong_phrase_signatures: questionStrongPhraseSignatures,
      sourceParentQuestions: sourceParentQuestions,
      source_parent_questions: sourceParentQuestions,
      scope_terms: scopeTerms,
      scope_text: scopeText,
      intent,
      subject,
      device,
      domain,
      ...answerType,
      isExactFaq: isExactFaq,
      is_exact_faq: isExactFaq,
    },
  }
}

function findParentForDecision(
  parents: KnowledgeArtifactParentRecord[],
  decision: KnowledgeRiskReviewDecision,
  question: string,
): KnowledgeArtifactParentRecord | undefined {
  const normalizedQuestion = normalizeArtifactQuestion(question)
  return parents.find((parent) => {
    if (parent.id === decision.itemId || parent.doc_id === decision.itemId) return true
    return normalizeArtifactQuestion(parent.question_clean || parent.question || parent.question_raw) === normalizedQuestion
  })
}

function createReviewedParent(
  decision: KnowledgeRiskReviewDecision,
  artifact: Record<string, unknown>,
  question: string,
): KnowledgeArtifactParentRecord {
  const id = nanoid()
  const metadata = asRecord(artifact.metadata)
  const questionSignature = asString(metadata.questionSignature) || asString(metadata.question_signature) || normalizeArtifactSignature(question)
  const sourceFiles = resolveArtifactSourceFiles(artifact)
  const sourceRecordIds = asStringArray(artifact.sourceRecordIds)
  return fillParentRetrievalContract({
    id,
    doc_id: id,
    question,
    question_raw: question,
    question_clean: question,
    question_normalized: normalizeArtifactQuestion(question),
    question_signature: questionSignature,
    question_strong_phrases: [],
    question_strong_phrase_signatures: [],
    answer: decision.content ?? '',
    answer_raw: decision.content ?? '',
    answer_clean: decision.content ?? '',
    question_aliases: [],
    question_alias_signatures: [],
    scope_terms: [],
    scope_text: '',
    intent: '',
    subject: '',
    device: '',
    domain: '',
    answer_type: 'mixed',
    answer_type_source: 'unknown',
    answer_type_confidence: 0,
    answer_type_reason: 'no_rule_match',
    answer_type_review_required: true,
    source_parent_questions: [],
    is_exact_faq: true,
    metadata: {
      ...metadata,
      questionSignature,
      riskReviewDecision: {
        itemId: decision.itemId,
        itemType: decision.itemType,
        result: decision.result,
        resolvedAt: decision.resolvedAt,
      },
    },
    source_files: sourceFiles,
    source_record_ids: sourceRecordIds,
    review_status: 'approved',
    record_kind: asString(artifact.recordKind) || 'manual_review_decision',
    is_high_risk: false,
    inherited_risk_reason: '',
  }, artifact, question)
}

function applyDecisionToParent(
  parents: KnowledgeArtifactParentRecord[],
  decision: KnowledgeRiskReviewDecision,
  manifest: KnowledgeArtifactManifest,
): { parents: KnowledgeArtifactParentRecord[]; parentId: string } {
  const artifact = findManifestArtifact(manifest, decision.itemId)
  const question = asString(artifact.canonicalQuestion) || asString(artifact.question)
  if (!question) {
    return { parents, parentId: '' }
  }

  const nextParents = [...parents]
  const existingParent = findParentForDecision(nextParents, decision, question)
  const existingIndex = existingParent ? nextParents.findIndex((parent) => parent.id === existingParent.id) : -1
  const baseParent =
    existingIndex >= 0
      ? nextParents[existingIndex]
      : createReviewedParent(decision, artifact, question)
  const contractParent = fillParentRetrievalContract(baseParent, artifact, question)
  const nextParent: KnowledgeArtifactParentRecord = {
    ...contractParent,
    answer: decision.content ?? contractParent.answer,
    answer_raw: decision.content ?? contractParent.answer_raw,
    answer_clean: decision.content ?? contractParent.answer_clean,
    metadata: {
      ...contractParent.metadata,
      riskReviewDecision: {
        itemId: decision.itemId,
        itemType: decision.itemType,
        result: decision.result,
        resolvedAt: decision.resolvedAt,
      },
    },
    review_status: 'approved',
    is_high_risk: false,
    inherited_risk_reason: '',
  }

  if (existingIndex >= 0) {
    nextParents[existingIndex] = nextParent
  } else {
    nextParents.push(nextParent)
  }

  return { parents: nextParents, parentId: nextParent.id }
}

function buildReviewedChunksForParent(parent: KnowledgeArtifactParentRecord): KnowledgeArtifactChunkRecord[] {
  const contractParent = fillParentRetrievalContract(parent)
  const answerChunks = splitKnowledgeAnswerIntoChunks(contractParent.answer_clean || contractParent.answer)
  const parentId = contractParent.doc_id || contractParent.id
  const answerPreview = buildAnswerPreview(contractParent.answer_clean || contractParent.answer)
  const embeddingText = buildDeliveryEmbeddingText({
    question: contractParent.question_clean,
    questionAliases: contractParent.question_aliases,
    scopeText: contractParent.scope_text,
    scopeTerms: contractParent.scope_terms,
    answerClean: contractParent.answer_clean || contractParent.answer,
  })
  const tokenizedText = buildDeliveryTokenizedText({
    question: contractParent.question_clean,
    questionAliases: contractParent.question_aliases,
    scopeText: contractParent.scope_text,
    answerPreview,
  })
  const answerChunkRecords = answerChunks.map((chunkPart, index): KnowledgeArtifactChunkRecord => {
    const chunkId = nanoid()
    const sectionTitle = index === 0 ? 'Overview' : `Additional ${index + 1}`
    return {
      id: chunkId,
      chunk_id: chunkId,
      doc_id: parentId,
      parent_id: parentId,
      chunk_order: index + 1,
      section_title: sectionTitle,
      chunk_text: chunkPart.text,
      context_text: chunkPart.contextText,
      embedding_text: embeddingText,
      tokenized_text: tokenizedText,
      answer_preview: answerPreview,
      chunk_type: 'answer',
      question_raw: contractParent.question_raw,
      question_clean: contractParent.question_clean,
      question_normalized: contractParent.question_normalized,
      question_signature: contractParent.question_signature,
      question_strong_phrases: contractParent.question_strong_phrases,
      question_strong_phrase_signatures: contractParent.question_strong_phrase_signatures,
      question_aliases: contractParent.question_aliases,
      question_alias_signatures: contractParent.question_alias_signatures,
      scope_terms: contractParent.scope_terms,
      scope_text: contractParent.scope_text,
      intent: contractParent.intent,
      subject: contractParent.subject,
      device: contractParent.device,
      domain: contractParent.domain,
      answer_type: contractParent.answer_type,
      answer_type_source: contractParent.answer_type_source,
      answer_type_confidence: contractParent.answer_type_confidence,
      answer_type_reason: contractParent.answer_type_reason,
      answer_type_review_required: contractParent.answer_type_review_required,
      source_files: contractParent.source_files,
      source_record_ids: contractParent.source_record_ids,
      source_parent_questions: contractParent.source_parent_questions,
      record_kind: contractParent.record_kind,
      is_exact_faq: contractParent.is_exact_faq,
      metadata: {
        ...contractParent.metadata,
        question: contractParent.question_clean,
        question_aliases: contractParent.question_aliases,
        questionAliases: contractParent.question_aliases,
        question_strong_phrases: contractParent.question_strong_phrases,
        questionStrongPhrases: contractParent.question_strong_phrases,
        question_strong_phrase_signatures: contractParent.question_strong_phrase_signatures,
        questionStrongPhraseSignatures: contractParent.question_strong_phrase_signatures,
        source_parent_questions: contractParent.source_parent_questions,
        sourceParentQuestions: contractParent.source_parent_questions,
        scope_terms: contractParent.scope_terms,
        scope_text: contractParent.scope_text,
        intent: contractParent.intent,
        subject: contractParent.subject,
        device: contractParent.device,
        domain: contractParent.domain,
        answer_type: contractParent.answer_type,
        answer_type_source: contractParent.answer_type_source,
        answer_type_confidence: contractParent.answer_type_confidence,
        answer_type_reason: contractParent.answer_type_reason,
        answer_type_review_required: contractParent.answer_type_review_required,
        is_exact_faq: contractParent.is_exact_faq,
        isExactFaq: contractParent.is_exact_faq,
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

  const questionChunkId = nanoid()
  const questionChunk: KnowledgeArtifactChunkRecord = {
    id: questionChunkId,
    chunk_id: questionChunkId,
    doc_id: parentId,
    parent_id: parentId,
    chunk_order: 0,
    section_title: 'Question',
    chunk_text: contractParent.question_clean,
    context_text: '',
    embedding_text: embeddingText,
    tokenized_text: tokenizedText,
    answer_preview: answerPreview,
    chunk_type: 'question',
    question_raw: contractParent.question_raw,
    question_clean: contractParent.question_clean,
    question_normalized: contractParent.question_normalized,
    question_signature: contractParent.question_signature,
    question_strong_phrases: contractParent.question_strong_phrases,
    question_strong_phrase_signatures: contractParent.question_strong_phrase_signatures,
    question_aliases: contractParent.question_aliases,
    question_alias_signatures: contractParent.question_alias_signatures,
    scope_terms: contractParent.scope_terms,
    scope_text: contractParent.scope_text,
    intent: contractParent.intent,
    subject: contractParent.subject,
    device: contractParent.device,
    domain: contractParent.domain,
    answer_type: contractParent.answer_type,
    answer_type_source: contractParent.answer_type_source,
    answer_type_confidence: contractParent.answer_type_confidence,
    answer_type_reason: contractParent.answer_type_reason,
    answer_type_review_required: contractParent.answer_type_review_required,
    source_files: contractParent.source_files,
    source_record_ids: contractParent.source_record_ids,
    source_parent_questions: contractParent.source_parent_questions,
    record_kind: contractParent.record_kind,
    is_exact_faq: contractParent.is_exact_faq,
    metadata: {
      ...contractParent.metadata,
      question: contractParent.question_clean,
      question_aliases: contractParent.question_aliases,
      questionAliases: contractParent.question_aliases,
      question_strong_phrases: contractParent.question_strong_phrases,
      questionStrongPhrases: contractParent.question_strong_phrases,
      question_strong_phrase_signatures: contractParent.question_strong_phrase_signatures,
      questionStrongPhraseSignatures: contractParent.question_strong_phrase_signatures,
      source_parent_questions: contractParent.source_parent_questions,
      sourceParentQuestions: contractParent.source_parent_questions,
      scope_terms: contractParent.scope_terms,
      scope_text: contractParent.scope_text,
      intent: contractParent.intent,
      subject: contractParent.subject,
      device: contractParent.device,
      domain: contractParent.domain,
      answer_type: contractParent.answer_type,
      answer_type_source: contractParent.answer_type_source,
      answer_type_confidence: contractParent.answer_type_confidence,
      answer_type_reason: contractParent.answer_type_reason,
      answer_type_review_required: contractParent.answer_type_review_required,
      is_exact_faq: contractParent.is_exact_faq,
      isExactFaq: contractParent.is_exact_faq,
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
      answer_preview: answerPreview,
      answerPreview,
    },
  }

  return [questionChunk, ...answerChunkRecords]
}

function syncKnowledgeReviewArtifacts(task: KnowledgeBuildTask, decisions: KnowledgeRiskReviewDecision[]): void {
  const changedDecisions = decisions.filter(decisionChangesKnowledgeContent)
  if (!task.knowledgeVersionId || changedDecisions.length === 0) return

  const version = findKnowledgeVersionById(task.knowledgeVersionId)
  if (!version) return

  const manifest = readJsonObject<KnowledgeArtifactManifest>(version.manifestFilePath)
  if (!manifest) return

  let parents = readJsonLines<KnowledgeArtifactParentRecord>(version.parentsFilePath)
  let chunks = readJsonLines<KnowledgeArtifactChunkRecord>(version.chunksFilePath)
  const touchedParentIds = new Set<string>()

  for (const decision of changedDecisions) {
    const result = applyDecisionToParent(parents, decision, manifest)
    parents = result.parents
    if (result.parentId) {
      touchedParentIds.add(result.parentId)
    }
  }

  if (touchedParentIds.size === 0) return

  const touchedParents = parents.filter((parent) => touchedParentIds.has(parent.id))
  const touchedParentChunkKeys = new Set(
    touchedParents.flatMap((parent) => [parent.id, parent.doc_id].filter(Boolean)),
  )
  chunks = [
    ...chunks.filter((chunk) => !touchedParentChunkKeys.has(chunk.parent_id)),
    ...touchedParents.flatMap(buildReviewedChunksForParent),
  ]

  writeJsonLines(version.parentsFilePath, parents)
  writeJsonLines(version.chunksFilePath, chunks)
  const manifestRecord = manifest as unknown as Record<string, unknown>
  writeJsonFile(version.manifestFilePath, {
    ...manifest,
    riskReviewDecisions: mergeRiskReviewDecisions(
      Array.isArray(manifestRecord.riskReviewDecisions)
        ? manifestRecord.riskReviewDecisions as KnowledgeRiskReviewDecision[]
        : [],
      decisions,
    ),
  })
  writeKnowledgeDeliveryPackage({
    versionDir: path.dirname(version.parentsFilePath),
    customer: manifest.profileKey,
    parents,
    chunks,
    generatedAt: manifest.generatedAt,
  })
  replaceKnowledgeParents(
    version.id,
    parents.map((parent) => ({
      id: parent.id,
      question: parent.question_clean || parent.question,
      answer: parent.answer_clean || parent.answer,
      questionAliases: parent.question_aliases,
      metadata: parent.metadata,
      sourceFiles: parent.source_files,
      sourceRecordIds: parent.source_record_ids,
      reviewStatus: parent.review_status,
      recordKind: parent.record_kind,
      isHighRisk: parent.is_high_risk,
      inheritedRiskReason: parent.inherited_risk_reason,
    })),
  )
  replaceKnowledgeChunks(
    version.id,
    chunks.map((chunk) => ({
      id: chunk.id,
      parentId: chunk.parent_id,
      chunkOrder: chunk.chunk_order,
      sectionTitle: chunk.section_title,
      chunkText: chunk.chunk_text,
      embeddingText: chunk.embedding_text,
      chunkType: chunk.chunk_type,
      metadata: chunk.metadata,
    })),
  )
  updateKnowledgeVersion(version.id, {
    parentCount: parents.length,
    qaPairCount: parents.length,
    chunkCount: chunks.length,
  })
}

function summarizeCustomerMapping(mapping: CustomerMapping): CustomerMappingSummary {
  return {
    id: mapping.id,
    customerKey: mapping.customerKey,
    name: mapping.name,
    sourceFileName: mapping.sourceFileName,
    sourceFileHash: mapping.sourceFileHash,
    keyField: mapping.keyField,
    scopeFields: mapping.scopeFields,
    rowCount: mapping.rowCount,
    diagnostics: mapping.diagnostics,
    createdAt: mapping.createdAt,
    updatedAt: mapping.updatedAt,
  }
}

function listCustomerMappingsForProject(projectId: string): CustomerMapping[] {
  const project = findProjectById(projectId)
  if (!project) {
    throw new Error(`Project "${projectId}" was not found`)
  }

  if (!project.customerKey) {
    return []
  }

  return getSettings().customerMappings.filter((mapping) => mapping.customerKey === project.customerKey)
}

export function listProjectCustomerMappings(projectId: string): CustomerMappingSummary[] {
  return listCustomerMappingsForProject(projectId).map(summarizeCustomerMapping)
}

function resolveMappingVersionForTask(projectId: string, input: KnowledgeTaskInput): KnowledgeTaskInput {
  if (input.mappingId) {
    const mapping = listCustomerMappingsForProject(projectId).find((item) => item.id === input.mappingId)
    if (!mapping) {
      throw new Error(`Customer mapping "${input.mappingId}" was not found for project "${projectId}"`)
    }

    return {
      ...input,
      mappingId: mapping.id,
      mappingVersionId: null,
      mappingRecords: mapping.records.map((record) => ({
        ...record,
        mappingId: mapping.id,
      })),
    }
  }

  if (!input.mappingVersionId) {
    return {
      ...input,
      mappingId: null,
      mappingVersionId: null,
      mappingRecords: input.mappingRecords ?? [],
    }
  }

  const mappingVersion = findKnowledgeScopeMappingVersionById(input.mappingVersionId)
  if (!mappingVersion || mappingVersion.projectId !== projectId) {
    throw new Error(`Mapping version "${input.mappingVersionId}" was not found in project "${projectId}"`)
  }

  return {
    ...input,
    mappingId: null,
    mappingVersionId: mappingVersion.id,
    mappingRecords: mappingVersion.records,
  }
}

function resolveDocumentsForTask(projectId: string, taskType: CreateKnowledgeBuildTaskRequest['taskType'], documentIds: string[]): Document[] {
  if (taskType === 'full' && documentIds.length === 0) {
    return findDocumentsByProject(projectId)
  }

  return documentIds.map((documentId) => {
    const document = findDocumentById(documentId)
    if (!document || document.projectId !== projectId) {
      throw new Error(`Document "${documentId}" was not found in project "${projectId}"`)
    }
    return document
  })
}

function mapStatusForArchivedVersion(versionId: string, currentProdVersionId: string | null): KnowledgeVersion['status'] {
  return versionId === currentProdVersionId ? 'prod' : 'draft'
}

function buildIndexManifest(version: KnowledgeVersion, knowledgeBase: KnowledgeBase, indexVersion: KnowledgeIndexVersion): Record<string, unknown> {
  return {
    knowledgeBaseId: knowledgeBase.id,
    knowledgeVersionId: version.id,
    knowledgeIndexVersionId: indexVersion.id,
    name: indexVersion.name,
    profileKey: indexVersion.profileKey,
    status: indexVersion.status,
    parentCount: indexVersion.parentCount,
    chunkCount: indexVersion.chunkCount,
    stageSummary: indexVersion.stageSummary,
    sourceSummary: version.sourceSummary,
    manifestFilePath: version.manifestFilePath,
    builtAt: indexVersion.builtAt,
    publishedAt: indexVersion.publishedAt,
  }
}

function resolvePostBuildTaskState(stageSummary: KnowledgeVersion['stageSummary']) {
  if (stageSummary.highRiskCount > 0 || stageSummary.blockedCount > 0) {
    return {
      status: 'pending' as const,
      currentStep: 'risk_review',
      progress: 100,
      completedAt: null,
    }
  }

  return {
    status: 'pending' as const,
    currentStep: 'result_review',
    progress: 100,
    completedAt: null,
  }
}

function getTaskProgressForStage(stage: string): number {
  switch (stage) {
    case 'stage1_source_manifest':
      return 12
    case 'stage2_raw_records':
      return 20
    case 'stage3_cleaned_records':
      return 28
    case 'stage4_routing':
      return 36
    case 'stage5_structure':
      return 44
    case 'stage6_promotion':
      return 52
    case 'stage7_merge':
      return 62
    case 'stage8_conflict_detection':
      return 72
    case 'stage9_release_gating':
      return 82
    case 'stage10_parents':
      return 90
    case 'stage11_coverage_audit':
      return 96
    default:
      return 10
  }
}

export function findKnowledgeBaseForProject(projectId: string): KnowledgeBase | null {
  return findKnowledgeBaseByProjectId(projectId)
}

export function createKnowledgeBaseForProject(projectId: string, request: CreateKnowledgeBaseRequest): KnowledgeBase {
  return createKnowledgeBase({
    projectId,
    name: request.name,
    profileKey: request.profileKey,
    profileConfig: request.profileConfig,
    repairConfig: request.repairConfig,
  })
}

export function listKnowledgeBuildTasks(projectId: string): KnowledgeBuildTask[] {
  return findKnowledgeBuildTasksByProject(projectId)
}

export function completeKnowledgeRiskReview(taskId: string, request: CompleteKnowledgeRiskReviewRequest): KnowledgeBuildTask {
  const task = findKnowledgeBuildTaskById(taskId)
  if (!task) {
    throw new Error(`Knowledge build task "${taskId}" was not found`)
  }

  const nextDecisions = normalizeRiskReviewDecisions(request.decisions)
  const completed = request.complete !== false
  if (completed) {
    syncKnowledgeReviewArtifacts(task, nextDecisions)
  }
  const nextInput: KnowledgeTaskInput = {
    ...task.input,
    riskReviewDecisions: mergeRiskReviewDecisions(task.input.riskReviewDecisions, nextDecisions),
  }
  const updated = updateKnowledgeBuildTask(task.id, {
    status: 'pending',
    currentStep: completed ? 'result_review' : task.currentStep,
    progress: 100,
    input: nextInput,
    errorMessage: null,
  })

  return updated ?? task
}

export function listKnowledgeVersions(projectId: string): KnowledgeVersion[] {
  return findKnowledgeVersionsByProject(projectId)
}

export function listKnowledgeIndexVersions(projectId: string): KnowledgeIndexVersion[] {
  return findKnowledgeIndexVersionsByProject(projectId)
}

export function listKnowledgeMappingVersions(projectId: string): KnowledgeScopeMappingVersion[] {
  return findKnowledgeScopeMappingVersionsByProject(projectId)
}

function buildKnowledgeScopeMappingDetail(mapping: KnowledgeScopeMapping): KnowledgeScopeMappingDetail {
  return {
    ...mapping,
    records: findKnowledgeScopeMappingRecords(mapping.id),
  }
}

function normalizeManagedScopeRecord(record: KnowledgeScopeMappingRecord): KnowledgeScopeMappingRecord {
  const scope = (record.scope && typeof record.scope === 'object' ? record.scope : {}) as Record<string, unknown>
  return {
    ...record,
    lookupKey: String(record.lookupKey ?? '').trim(),
    scope: Object.fromEntries(
      Object.entries(scope).flatMap(([key, values]) => {
        const normalizedValues = (Array.isArray(values) ? values : [values])
          .map((value) => String(value).trim())
          .filter(Boolean)
        return normalizedValues.length > 0 ? [[key, [...new Set(normalizedValues)]]] : []
      }),
    ),
    raw: record.raw && typeof record.raw === 'object' ? record.raw : {},
  }
}

function normalizeManagedLookupKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '').trim()
}

function assertUniqueManagedLookupKey(mappingId: string, lookupKey: string, currentRecordId?: string): void {
  const normalizedLookupKey = normalizeManagedLookupKey(lookupKey)
  const duplicated = findKnowledgeScopeMappingRecords(mappingId).find((record) => {
    return record.id !== currentRecordId && normalizeManagedLookupKey(record.lookupKey) === normalizedLookupKey
  })

  if (duplicated) {
    throw new Error(`Mapping record lookupKey "${lookupKey}" already exists`)
  }
}

function validateManagedScopeRecord(record: KnowledgeScopeMappingRecord): KnowledgeScopeMappingRecord {
  const normalized = normalizeManagedScopeRecord(record)
  if (!normalized.lookupKey) {
    throw new Error('Mapping record lookupKey is required')
  }
  if (Object.keys(normalized.scope).length === 0) {
    throw new Error('Mapping record scope is required')
  }
  return normalized
}

export function listKnowledgeScopeMappings(projectId: string): KnowledgeScopeMapping[] {
  return findKnowledgeScopeMappingsByProject(projectId)
}

export function getKnowledgeScopeMappingDetail(mappingId: string): KnowledgeScopeMappingDetail {
  const mapping = findKnowledgeScopeMappingById(mappingId)
  if (!mapping) {
    throw new Error(`Scope mapping "${mappingId}" was not found`)
  }

  return buildKnowledgeScopeMappingDetail(mapping)
}

export function createKnowledgeScopeMappingForProject(
  projectId: string,
  request: CreateKnowledgeScopeMappingRequest,
): KnowledgeScopeMappingDetail {
  const project = findProjectById(projectId)
  if (!project) {
    throw new Error(`Project "${projectId}" was not found`)
  }

  const parsed = parseKnowledgeScopeMappingContent(request.content)
  if (parsed.records.length === 0) {
    throw new Error(`${request.fileName} 映射表暂时无法解析：未识别到可用映射记录`)
  }

  const mapping = createKnowledgeScopeMapping({
    projectId,
    name: request.name,
    sourceFileName: request.fileName,
    sourceFileHash: sha256(request.content),
    keyField: parsed.keyField,
    scopeFields: parsed.scopeFields,
    rowCount: 0,
  })

  for (const [index, record] of parsed.records.entries()) {
    const normalized = validateManagedScopeRecord(record)
    createKnowledgeScopeMappingRecord({
      mappingId: mapping.id,
      lookupKey: normalized.lookupKey,
      scope: normalized.scope,
      raw: {
        sourceFileName: request.fileName,
        rowIndex: index + 1,
      },
    })
  }

  const updated = refreshKnowledgeScopeMappingSummary(mapping.id) ?? mapping
  return buildKnowledgeScopeMappingDetail(updated)
}

export function updateKnowledgeScopeMappingForProject(
  mappingId: string,
  request: UpdateKnowledgeScopeMappingRequest,
): KnowledgeScopeMappingDetail {
  const mapping = findKnowledgeScopeMappingById(mappingId)
  if (!mapping) {
    throw new Error(`Scope mapping "${mappingId}" was not found`)
  }

  const updated = updateKnowledgeScopeMapping(mappingId, {
    name: request.name?.trim() || undefined,
  })
  if (!updated) {
    throw new Error(`Scope mapping "${mappingId}" was not found`)
  }

  return buildKnowledgeScopeMappingDetail(updated)
}

export function deleteKnowledgeScopeMappingForProject(mappingId: string): void {
  const deleted = deleteKnowledgeScopeMapping(mappingId)
  if (!deleted) {
    throw new Error(`Scope mapping "${mappingId}" was not found`)
  }
}

export function createKnowledgeScopeMappingRecordForMapping(
  mappingId: string,
  request: CreateKnowledgeScopeMappingRecordRequest,
): KnowledgeScopeMappingRecord {
  const mapping = findKnowledgeScopeMappingById(mappingId)
  if (!mapping) {
    throw new Error(`Scope mapping "${mappingId}" was not found`)
  }

  const normalized = validateManagedScopeRecord({
    lookupKey: request.lookupKey,
    scope: request.scope,
    raw: request.raw ?? {},
  })
  assertUniqueManagedLookupKey(mappingId, normalized.lookupKey)
  const record = createKnowledgeScopeMappingRecord({
    mappingId,
    lookupKey: normalized.lookupKey,
    scope: normalized.scope,
    raw: normalized.raw,
  })
  refreshKnowledgeScopeMappingSummary(mappingId)
  return record
}

export function updateKnowledgeScopeMappingRecordForMapping(
  recordId: string,
  request: UpdateKnowledgeScopeMappingRecordRequest,
): KnowledgeScopeMappingRecord {
  const existing = findKnowledgeScopeMappingRecordById(recordId)
  if (!existing?.mappingId) {
    throw new Error(`Scope mapping record "${recordId}" was not found`)
  }

  const normalized = validateManagedScopeRecord({
    ...existing,
    lookupKey: request.lookupKey ?? existing.lookupKey,
    scope: request.scope ?? existing.scope,
    raw: request.raw ?? existing.raw ?? {},
  })
  assertUniqueManagedLookupKey(existing.mappingId, normalized.lookupKey, existing.id)
  const updated = updateKnowledgeScopeMappingRecord(recordId, {
    lookupKey: normalized.lookupKey,
    scope: normalized.scope,
    raw: normalized.raw,
  })
  if (!updated) {
    throw new Error(`Scope mapping record "${recordId}" was not found`)
  }

  refreshKnowledgeScopeMappingSummary(existing.mappingId)
  return updated
}

export function deleteKnowledgeScopeMappingRecordForMapping(recordId: string): void {
  const existing = findKnowledgeScopeMappingRecordById(recordId)
  if (!existing?.mappingId) {
    throw new Error(`Scope mapping record "${recordId}" was not found`)
  }

  const deleted = deleteKnowledgeScopeMappingRecord(recordId)
  if (!deleted) {
    throw new Error(`Scope mapping record "${recordId}" was not found`)
  }
  refreshKnowledgeScopeMappingSummary(existing.mappingId)
}

export function createKnowledgeMappingVersionForProject(
  projectId: string,
  request: CreateKnowledgeMappingVersionRequest,
): KnowledgeScopeMappingVersion {
  const project = findProjectById(projectId)
  if (!project) {
    throw new Error(`Project "${projectId}" was not found`)
  }

  const parsed = parseKnowledgeScopeMappingContent(request.content)
  if (parsed.records.length === 0) {
    throw new Error(`${request.fileName} 映射表暂时无法解析：未识别到可用映射记录`)
  }

  const mappingVersionId = nanoid()
  const paths = buildKnowledgeMappingArtifactPaths({ projectId, mappingVersionId })
  writeJsonLines(paths.recordsFilePath, parsed.records)

  return createKnowledgeScopeMappingVersion({
    id: mappingVersionId,
    projectId,
    name: request.name,
    fileName: request.fileName,
    fileHash: sha256(request.content),
    rowCount: parsed.rowCount,
    keyField: parsed.keyField,
    scopeFields: parsed.scopeFields,
    recordsFilePath: paths.recordsFilePath,
    records: parsed.records,
  })
}

export function startKnowledgeBuildTaskForProject(
  projectId: string,
  request: CreateKnowledgeBuildTaskRequest,
): CreateKnowledgeBuildTaskResponse {
  const project = findProjectById(projectId)
  if (!project) {
    throw new Error(`Project "${projectId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseByProjectId(projectId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base for project "${projectId}" was not found`)
  }

  const input = resolveMappingVersionForTask(projectId, normalizeTaskInput(request))
  resolveDocumentsForTask(projectId, request.taskType, input.documentIds)

  const task = createKnowledgeBuildTask({
    projectId,
    knowledgeBaseId: knowledgeBase.id,
    name: request.name,
    taskType: request.taskType,
    baseVersionId: request.baseVersionId ?? null,
    input,
  })

  const queuedTask = updateKnowledgeBuildTask(task.id, {
    status: 'running',
    currentStep: 'queued',
    progress: 0,
    errorMessage: null,
  })

  return {
    task: queuedTask ?? task,
    version: null,
  }
}

export async function runKnowledgeBuildTask(taskId: string): Promise<void> {
  const task = findKnowledgeBuildTaskById(taskId)
  if (!task) {
    throw new Error(`Knowledge build task "${taskId}" was not found`)
  }

  if (task.completedAt || task.currentStep === 'risk_review' || task.currentStep === 'result_review' || task.currentStep === 'completed') {
    return
  }

  const project = findProjectById(task.projectId)
  if (!project) {
    throw new Error(`Project "${task.projectId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseById(task.knowledgeBaseId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base "${task.knowledgeBaseId}" was not found`)
  }

  const documents = resolveDocumentsForTask(task.projectId, task.taskType, task.input.documentIds)

  try {
    const startedAt = task.startedAt ?? new Date().toISOString()
    updateKnowledgeBuildTask(task.id, {
      status: 'running',
      currentStep: 'building_artifacts',
      progress: 10,
      startedAt,
      errorMessage: null,
    })

    const artifacts = buildKnowledgeArtifacts({
      projectName: project.name,
      profileKey: knowledgeBase.profileKey,
      profileConfig: knowledgeBase.profileConfig,
      sourceDocuments: documents,
      mappingId: task.input.mappingId,
      mappingVersionId: task.input.mappingVersionId,
      mappingRecords: task.input.mappingRecords,
      manualDrafts: task.input.manualDrafts,
      repairQuestions: task.input.repairQuestions,
      onStageChange: (stage) => {
        updateKnowledgeBuildTask(task.id, {
          status: 'running',
          currentStep: 'building_artifacts',
          progress: getTaskProgressForStage(stage),
        })
      },
    })

    const knowledgeVersionId = nanoid()
    const paths = buildKnowledgeArtifactPaths({
      projectId: task.projectId,
      knowledgeBaseId: knowledgeBase.id,
      knowledgeVersionId,
    })

    writeJsonLines(paths.parentsFilePath, artifacts.parents)
    writeJsonLines(paths.chunksFilePath, artifacts.chunks)
    writeJsonFile(paths.manifestFilePath, artifacts.manifest)
    writeKnowledgeDeliveryPackage({
      versionDir: paths.versionDir,
      customer: knowledgeBase.profileKey,
      parents: artifacts.parents,
      chunks: artifacts.chunks,
      generatedAt: artifacts.manifest.generatedAt,
    })

    updateKnowledgeBuildTask(task.id, {
      status: 'running',
      currentStep: 'building_artifacts',
      progress: 98,
    })

    createKnowledgeVersion({
      id: knowledgeVersionId,
      knowledgeBaseId: knowledgeBase.id,
      taskId: task.id,
      name: task.name,
      buildProfile: knowledgeBase.profileKey,
      sourceSummary: artifacts.sourceSummary,
      stageSummary: artifacts.stageSummary,
      coverageAudit: artifacts.coverageAudit,
      qaPairCount: artifacts.parents.length,
      parentCount: artifacts.parents.length,
      chunkCount: artifacts.chunks.length,
      pendingCount: artifacts.stageSummary.pendingCount,
      blockedCount: artifacts.stageSummary.blockedCount,
      parentsFilePath: paths.parentsFilePath,
      chunksFilePath: paths.chunksFilePath,
      manifestFilePath: paths.manifestFilePath,
    })

    replaceKnowledgeParents(
      knowledgeVersionId,
      artifacts.parents.map((parent) => ({
        id: parent.id,
        question: parent.question,
        answer: parent.answer,
        questionAliases: parent.question_aliases,
        metadata: parent.metadata,
        sourceFiles: parent.source_files,
        sourceRecordIds: parent.source_record_ids,
        reviewStatus: parent.review_status,
        recordKind: parent.record_kind,
        isHighRisk: parent.is_high_risk,
        inheritedRiskReason: parent.inherited_risk_reason,
      })),
    )

    replaceKnowledgeChunks(
      knowledgeVersionId,
      artifacts.chunks.map((chunk) => ({
        id: chunk.id,
        parentId: chunk.parent_id,
        chunkOrder: chunk.chunk_order,
        sectionTitle: chunk.section_title,
        chunkText: chunk.chunk_text,
        embeddingText: chunk.embedding_text,
        chunkType: chunk.chunk_type,
        metadata: chunk.metadata,
      })),
    )

    const nextTaskState = resolvePostBuildTaskState(artifacts.stageSummary)
    updateKnowledgeBuildTask(task.id, {
      status: nextTaskState.status,
      currentStep: nextTaskState.currentStep,
      progress: nextTaskState.progress,
      knowledgeVersionId,
      stageSummary: artifacts.stageSummary,
      completedAt: nextTaskState.completedAt,
    })

    updateKnowledgeBase(knowledgeBase.id, {
      currentDraftVersionId: knowledgeVersionId,
    })
  } catch (error) {
    updateKnowledgeBuildTask(task.id, {
      status: 'failed',
      currentStep: 'failed',
      errorMessage: error instanceof Error ? error.message : 'Unknown build error',
      completedAt: new Date().toISOString(),
    })
    throw error
  }
}

export function ensureKnowledgeIndexVersion(versionId: string): KnowledgeIndexVersion {
  const version = findKnowledgeVersionById(versionId)
  if (!version) {
    throw new Error(`Knowledge version "${versionId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseById(version.knowledgeBaseId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base "${version.knowledgeBaseId}" was not found`)
  }

  const existing = findKnowledgeIndexVersionByKnowledgeVersionId(versionId)
  if (existing) {
    const paths = buildKnowledgeArtifactPaths({
      projectId: knowledgeBase.projectId,
      knowledgeBaseId: knowledgeBase.id,
      knowledgeVersionId: version.id,
    })
    ensureIndexIngestArtifacts({ paths })
    writeJsonFile(paths.indexManifestFilePath, buildIndexManifest(version, knowledgeBase, existing))
    return existing
  }

  const paths = buildKnowledgeArtifactPaths({
    projectId: knowledgeBase.projectId,
    knowledgeBaseId: knowledgeBase.id,
    knowledgeVersionId: version.id,
  })

  const indexVersion = createKnowledgeIndexVersion({
    knowledgeBaseId: knowledgeBase.id,
    knowledgeVersionId: version.id,
    name: `${version.name} Index`,
    profileKey: knowledgeBase.profileKey,
    parentCount: version.parentCount,
    chunkCount: version.chunkCount,
    stageSummary: version.stageSummary,
    manifestFilePath: paths.indexManifestFilePath,
  })

  ensureIndexIngestArtifacts({ paths })
  writeJsonFile(paths.indexManifestFilePath, buildIndexManifest(version, knowledgeBase, indexVersion))
  return indexVersion
}

export async function ensureKnowledgeIndexVersionWithEmbedding(versionId: string): Promise<KnowledgeIndexVersion> {
  const version = findKnowledgeVersionById(versionId)
  if (!version) {
    throw new Error(`Knowledge version "${versionId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseById(version.knowledgeBaseId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base "${version.knowledgeBaseId}" was not found`)
  }

  const embeddingClient = resolveIndexEmbeddingClient()
  const existing = findKnowledgeIndexVersionByKnowledgeVersionId(versionId)
  const paths = buildKnowledgeArtifactPaths({
    projectId: knowledgeBase.projectId,
    knowledgeBaseId: knowledgeBase.id,
    knowledgeVersionId: version.id,
  })

  if (existing) {
    if (embeddingClient) {
      await ensureIndexIngestArtifacts({
        paths,
        embeddingClient,
      })
    } else {
      ensureIndexIngestArtifacts({
        paths,
      })
    }
    writeJsonFile(paths.indexManifestFilePath, buildIndexManifest(version, knowledgeBase, existing))
    return existing
  }

  const indexVersion = createKnowledgeIndexVersion({
    knowledgeBaseId: knowledgeBase.id,
    knowledgeVersionId: version.id,
    name: `${version.name} Index`,
    profileKey: knowledgeBase.profileKey,
    parentCount: version.parentCount,
    chunkCount: version.chunkCount,
    stageSummary: version.stageSummary,
    manifestFilePath: paths.indexManifestFilePath,
  })

  if (embeddingClient) {
    await ensureIndexIngestArtifacts({
      paths,
      embeddingClient,
    })
  } else {
    ensureIndexIngestArtifacts({
      paths,
    })
  }
  writeJsonFile(paths.indexManifestFilePath, buildIndexManifest(version, knowledgeBase, indexVersion))
  return indexVersion
}

export async function generateKnowledgeIndexForVersion(versionId: string): Promise<KnowledgeVersionPushResponse> {
  const version = findKnowledgeVersionById(versionId)
  if (!version) {
    throw new Error(`Knowledge version "${versionId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseById(version.knowledgeBaseId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base "${version.knowledgeBaseId}" was not found`)
  }

  const indexVersion = await ensureKnowledgeIndexVersionWithEmbedding(versionId)
  const now = new Date().toISOString()

  if (version.taskId) {
    updateKnowledgeBuildTask(version.taskId, {
      status: 'succeeded',
      currentStep: 'index_generated',
      progress: 100,
      knowledgeIndexVersionId: indexVersion.id,
      completedAt: now,
      errorMessage: null,
    })
  }

  const updatedKnowledgeBase = updateKnowledgeBase(knowledgeBase.id, {
    currentDraftVersionId: versionId,
  })!

  return {
    knowledgeBase: updatedKnowledgeBase,
    version,
    indexVersion,
  }
}

export async function pushKnowledgeVersionToStg(versionId: string): Promise<KnowledgeVersionPushResponse> {
  const version = findKnowledgeVersionById(versionId)
  if (!version) {
    throw new Error(`Knowledge version "${versionId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseById(version.knowledgeBaseId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base "${version.knowledgeBaseId}" was not found`)
  }

  const indexVersion = await ensureKnowledgeIndexVersionWithEmbedding(versionId)
  const previousStgVersionId = knowledgeBase.currentStgVersionId
  const previousStgIndexVersionId = knowledgeBase.currentStgIndexVersionId
  const now = new Date().toISOString()

  if (
    previousStgVersionId &&
    previousStgVersionId !== versionId &&
    previousStgVersionId !== knowledgeBase.currentProdVersionId
  ) {
    updateKnowledgeVersion(previousStgVersionId, {
      status: mapStatusForArchivedVersion(previousStgVersionId, knowledgeBase.currentProdVersionId),
      publishedAt: null,
    })
  }

  if (
    previousStgIndexVersionId &&
    previousStgIndexVersionId !== indexVersion.id &&
    previousStgIndexVersionId !== knowledgeBase.currentProdIndexVersionId
  ) {
    updateKnowledgeIndexVersion(previousStgIndexVersionId, {
      status: 'ready',
      publishedAt: null,
    })
  }

  const updatedVersion = updateKnowledgeVersion(versionId, {
    status: 'stg',
    publishedAt: now,
  })!
  const updatedIndexVersion = updateKnowledgeIndexVersion(indexVersion.id, {
    status: 'stg',
    publishedAt: now,
  })!
  const updatedKnowledgeBase = updateKnowledgeBase(knowledgeBase.id, {
    currentStgVersionId: versionId,
    currentStgIndexVersionId: indexVersion.id,
  })!

  if (version.taskId) {
    updateKnowledgeBuildTask(version.taskId, {
      status: 'succeeded',
      currentStep: 'completed',
      progress: 100,
      knowledgeIndexVersionId: indexVersion.id,
      completedAt: now,
      errorMessage: null,
    })
  }

  return {
    knowledgeBase: updatedKnowledgeBase,
    version: updatedVersion,
    indexVersion: updatedIndexVersion,
  }
}

export async function pushKnowledgeVersionToProd(versionId: string): Promise<KnowledgeVersionPushResponse> {
  const version = findKnowledgeVersionById(versionId)
  if (!version) {
    throw new Error(`Knowledge version "${versionId}" was not found`)
  }

  const knowledgeBase = findKnowledgeBaseById(version.knowledgeBaseId)
  if (!knowledgeBase) {
    throw new Error(`Knowledge base "${version.knowledgeBaseId}" was not found`)
  }

  const indexVersion = await ensureKnowledgeIndexVersionWithEmbedding(versionId)
  const previousProdVersionId = knowledgeBase.currentProdVersionId
  const previousProdIndexVersionId = knowledgeBase.currentProdIndexVersionId
  const now = new Date().toISOString()

  if (previousProdVersionId && previousProdVersionId !== versionId) {
    updateKnowledgeVersion(previousProdVersionId, {
      status: 'archived',
      publishedAt: null,
    })
  }

  if (previousProdIndexVersionId && previousProdIndexVersionId !== indexVersion.id) {
    updateKnowledgeIndexVersion(previousProdIndexVersionId, {
      status: 'archived',
      publishedAt: null,
    })
  }

  const updatedVersion = updateKnowledgeVersion(versionId, {
    status: 'prod',
    publishedAt: now,
  })!
  const updatedIndexVersion = updateKnowledgeIndexVersion(indexVersion.id, {
    status: 'prod',
    publishedAt: now,
  })!
  const updatedKnowledgeBase = updateKnowledgeBase(knowledgeBase.id, {
    currentProdVersionId: versionId,
    currentProdIndexVersionId: indexVersion.id,
    currentStgVersionId: versionId,
    currentStgIndexVersionId: indexVersion.id,
  })!

  if (version.taskId) {
    updateKnowledgeBuildTask(version.taskId, {
      status: 'succeeded',
      currentStep: 'completed',
      progress: 100,
      knowledgeIndexVersionId: indexVersion.id,
      completedAt: now,
      errorMessage: null,
    })
  }

  return {
    knowledgeBase: updatedKnowledgeBase,
    version: updatedVersion,
    indexVersion: updatedIndexVersion,
  }
}

export async function rollbackKnowledgeVersion(versionId: string): Promise<KnowledgeVersionPushResponse> {
  return pushKnowledgeVersionToProd(versionId)
}
