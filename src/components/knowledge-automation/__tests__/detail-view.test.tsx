import { readFileSync } from "node:fs"
import { join } from "node:path"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  DetailView,
  buildConflictActionCopy,
  mergePersistedRiskReviewState,
  buildRuntimeConflictItems,
  buildRuntimeDeleteItems,
  buildRuntimeRiskProgress,
  resolveReferenceVersion,
} from "@/components/knowledge-automation/detail-view"
import type { KnowledgeBuildTask, KnowledgeIndexVersion, KnowledgeVersion } from "@/types/database"

function buildTask(): KnowledgeBuildTask {
  return {
    id: "task-1",
    projectId: "project-1",
    knowledgeBaseId: "kb-1",
    knowledgeVersionId: "kv-router-2026-04-23",
    knowledgeIndexVersionId: "kiv-router-2026-04-23",
    name: "路由器问题批量清洗",
    taskType: "batch",
    status: "pending",
    currentStep: "risk_review",
    progress: 75,
    baseVersionId: "kv-router-2026-04-18",
    input: { documentIds: ["doc-1"], manualDrafts: [], repairQuestions: [] },
    stageSummary: {
      sourceCount: 6,
      excludedCount: 1,
      rawRecordCount: 20,
      cleanedCount: 18,
      includeCount: 17,
      highRiskCount: 1,
      conflictCount: 1,
      pendingCount: 2,
      blockedCount: 1,
      approvedCount: 14,
      parentCount: 14,
      chunkCount: 28,
      coverage: 70,
      orphanCount: 2,
      ambiguityCount: 1,
      stageCounts: [
        { stage: "stage1_source_manifest", value: "6" },
        { stage: "stage10_parents", value: "14" },
      ],
    },
    errorMessage: null,
    createdAt: "2026-04-23T08:00:00.000Z",
    updatedAt: "2026-04-23T08:10:00.000Z",
    startedAt: "2026-04-23T08:00:00.000Z",
    completedAt: null,
  }
}

function buildVersion(): KnowledgeVersion {
  return {
    id: "kv-router-2026-04-23",
    knowledgeBaseId: "kb-1",
    taskId: "task-1",
    name: "路由器 4 月 23 日草稿",
    status: "draft",
    buildProfile: "generic_customer_service",
    sourceSummary: {
      projectName: "客服项目",
      sourceCount: 6,
    },
    stageSummary: {
      sourceCount: 6,
      excludedCount: 1,
      rawRecordCount: 20,
      cleanedCount: 18,
      includeCount: 17,
      highRiskCount: 1,
      conflictCount: 1,
      pendingCount: 2,
      blockedCount: 1,
      approvedCount: 14,
      parentCount: 14,
      chunkCount: 28,
      coverage: 70,
      orphanCount: 2,
      ambiguityCount: 1,
      stageCounts: [
        { stage: "stage1_source_manifest", value: "6" },
        { stage: "stage2_raw_records", value: "20" },
        { stage: "stage10_parents", value: "14" },
        { stage: "stage11_coverage_audit", value: "70" },
      ],
    },
    coverageAudit: {
      coverage: 70,
      auditStatus: "warning",
      reasons: ["High-risk records require manual review before release"],
      orphanRecords: ["Agent Assist.xlsx 的平台说明尚未归入问答对"],
      ambiguityRecords: ["设备保修期多久？"],
    },
    qaPairCount: 14,
    parentCount: 14,
    chunkCount: 28,
    pendingCount: 2,
    blockedCount: 1,
    parentsFilePath: "/tmp/parents.jsonl",
    chunksFilePath: "/tmp/chunks.jsonl",
    manifestFilePath: "/tmp/manifest.json",
    createdAt: "2026-04-23T08:08:00.000Z",
    updatedAt: "2026-04-23T08:10:00.000Z",
    publishedAt: null,
    manifest: {
      generatedAt: "2026-04-23T08:08:00.000Z",
      profileKey: "generic_customer_service",
      projectName: "客服项目",
      sourceSummary: {
        sourceCount: 6,
      },
      stageSummary: {
        sourceCount: 6,
        excludedCount: 1,
        rawRecordCount: 20,
        cleanedCount: 18,
        includeCount: 17,
        highRiskCount: 1,
        conflictCount: 1,
        pendingCount: 2,
        blockedCount: 1,
        approvedCount: 14,
        parentCount: 14,
        chunkCount: 28,
        coverage: 70,
        orphanCount: 2,
        ambiguityCount: 1,
        stageCounts: [
          { stage: "stage1_source_manifest", value: "6" },
          { stage: "stage2_raw_records", value: "20" },
          { stage: "stage10_parents", value: "14" },
          { stage: "stage11_coverage_audit", value: "70" },
        ],
      },
      coverageAudit: {
        coverage: 70,
        auditStatus: "warning",
        reasons: ["High-risk records require manual review before release"],
        orphanRecords: ["Agent Assist.xlsx 的平台说明尚未归入问答对"],
        ambiguityRecords: ["设备保修期多久？"],
      },
      pendingRecords: [
        {
          id: "pending-1",
          question: "Agent Assist 平台说明",
          reason: "Repair requests remain pending because they have no approved answer yet",
          sourceFiles: ["Agent Assist.xlsx"],
        },
      ],
      blockedRecords: [
        {
          id: "blocked-1",
          question: "设备保修期多久？",
          reason: "Conflicting answers were detected for the same normalized question",
          sourceFiles: ["Hisense RV Fridge Policy 062722.docx"],
        },
      ],
      highRiskRecords: [
        {
          id: "risk-1",
          question: "退款政策说明",
          reason: "Matched generic high-risk policy keywords",
          sourceFiles: ["$20 Large TV Panel Destroy eGift Card Policy.docx"],
        },
      ],
      stageArtifacts: {
        conflictRecords: [
          {
            id: "blocked-1",
            question: "设备保修期多久？",
            answerPreview: "标准保修期为 24 个月，延保服务以销售订单中的服务条款为准。",
            sourceDocumentName: "Hisense RV Fridge Policy 062722.docx",
            sourceFiles: ["Hisense RV Fridge Policy 062722.docx"],
            blockedReason: "Conflicting answers were detected for the same normalized question",
          },
        ],
        promotedRecords: [
          {
            id: "risk-1",
            question: "退款政策说明",
            answerPreview: "退款需在 7 天内发起，并由财务二次确认。",
            sourceDocumentName: "$20 Large TV Panel Destroy eGift Card Policy.docx",
            sourceFiles: ["$20 Large TV Panel Destroy eGift Card Policy.docx"],
            riskReason: "Matched generic high-risk policy keywords",
          },
        ],
        parents: [
          {
            id: "parent-1",
            question: "路由器密码如何重置？",
            recordKind: "explicit_spreadsheet_faq",
            sourceFiles: ["Agent Assist.xlsx"],
            metadata: {
              questionSignature: "router_password_reset",
              intent: "how_to",
              domain: "设备支持",
              subject: "密码重置",
              device: "路由器",
              product_model: "通用",
              scope_terms: ["密码", "Reset"],
              is_exact_faq: true,
            },
          },
        ],
        chunks: [
          {
            id: "chunk-1",
            parentId: "parent-1",
            chunkOrder: 1,
            sectionTitle: "概述",
            chunkType: "answer",
            metadata: {},
          },
        ],
      },
      snapshotHash: "hash-1",
    },
    parents: [
      {
        id: "parent-1",
        knowledgeVersionId: "kv-router-2026-04-23",
        question: "路由器密码如何重置？",
        answer: "找到设备背面的 Reset 按钮，按住 10 秒钟后等待设备重启，再使用默认管理员账号登录。",
        questionAliases: ["路由器忘记密码怎么办"],
        metadata: {
          questionSignature: "router_password_reset",
          intent: "how_to",
          domain: "设备支持",
          subject: "密码重置",
          device: "路由器",
          product_model: "通用",
          scope_terms: ["密码", "Reset"],
          is_exact_faq: true,
        },
        sourceFiles: ["Agent Assist.xlsx"],
        sourceRecordIds: ["doc-1:sheet:FAQ:2"],
        reviewStatus: "approved",
        recordKind: "explicit_spreadsheet_faq",
        isHighRisk: false,
        inheritedRiskReason: "",
        createdAt: "2026-04-23T08:08:00.000Z",
        updatedAt: "2026-04-23T08:08:00.000Z",
      },
    ],
    chunks: [
      {
        id: "chunk-1",
        knowledgeVersionId: "kv-router-2026-04-23",
        parentId: "parent-1",
        chunkOrder: 1,
        sectionTitle: "概述",
        chunkText: "找到设备背面的 Reset 按钮，按住 10 秒钟后等待设备重启。",
        embeddingText: "主问题：路由器密码如何重置？",
        chunkType: "answer",
        metadata: {
          sourceFile: "Agent Assist.xlsx",
        },
        createdAt: "2026-04-23T08:08:00.000Z",
        updatedAt: "2026-04-23T08:08:00.000Z",
      },
    ],
  }
}

function buildBaseVersion(): KnowledgeVersion {
  return {
    id: "kv-router-2026-04-18",
    knowledgeBaseId: "kb-1",
    taskId: "task-0",
    name: "路由器 4 月 18 日已确认版本",
    status: "archived",
    buildProfile: "generic_customer_service",
    sourceSummary: {
      projectName: "客服项目",
      sourceCount: 4,
    },
    stageSummary: {
      sourceCount: 4,
      excludedCount: 0,
      rawRecordCount: 12,
      cleanedCount: 12,
      includeCount: 12,
      highRiskCount: 0,
      conflictCount: 0,
      pendingCount: 0,
      blockedCount: 0,
      approvedCount: 12,
      parentCount: 12,
      chunkCount: 20,
      coverage: 100,
      orphanCount: 0,
      ambiguityCount: 0,
      stageCounts: [],
    },
    coverageAudit: {
      coverage: 100,
      auditStatus: "normal",
      reasons: [],
      orphanRecords: [],
      ambiguityRecords: [],
    },
    qaPairCount: 12,
    parentCount: 12,
    chunkCount: 20,
    pendingCount: 0,
    blockedCount: 0,
    parentsFilePath: "/tmp/base-parents.jsonl",
    chunksFilePath: "/tmp/base-chunks.jsonl",
    manifestFilePath: "/tmp/base-manifest.json",
    createdAt: "2026-04-18T08:08:00.000Z",
    updatedAt: "2026-04-18T08:10:00.000Z",
    publishedAt: "2026-04-18T09:00:00.000Z",
    parents: [
      {
        id: "parent-base-1",
        knowledgeVersionId: "kv-router-2026-04-18",
        question: "设备保修期多久？",
        answer: "当前知识版本提供 18 个月标准保修，延保服务需要单独购买。",
        questionAliases: ["设备质保多久"],
        metadata: {},
        sourceFiles: ["历史 FAQ.xlsx"],
        sourceRecordIds: ["base:1"],
        reviewStatus: "approved",
        recordKind: "explicit_spreadsheet_faq",
        isHighRisk: false,
        inheritedRiskReason: "",
        createdAt: "2026-04-18T08:08:00.000Z",
        updatedAt: "2026-04-18T08:08:00.000Z",
      },
    ],
    chunks: [],
  }
}

function buildIndexVersion(): KnowledgeIndexVersion {
  return {
    id: "kiv-router-2026-04-23",
    knowledgeBaseId: "kb-1",
    knowledgeVersionId: "kv-router-2026-04-23",
    name: "路由器索引 v1",
    status: "ready",
    profileKey: "generic_customer_service",
    parentCount: 14,
    chunkCount: 28,
    stageSummary: {
      sourceCount: 6,
      excludedCount: 1,
      rawRecordCount: 20,
      cleanedCount: 18,
      includeCount: 17,
      highRiskCount: 1,
      conflictCount: 1,
      pendingCount: 2,
      blockedCount: 1,
      approvedCount: 14,
      parentCount: 14,
      chunkCount: 28,
      coverage: 70,
      orphanCount: 2,
      ambiguityCount: 1,
      stageCounts: [],
    },
    manifestFilePath: "/tmp/index-manifest.json",
    createdAt: "2026-04-23T08:10:00.000Z",
    updatedAt: "2026-04-23T08:10:00.000Z",
    builtAt: "2026-04-23T08:10:00.000Z",
    publishedAt: null,
  }
}

const customer = {
  id: "acme" as const,
  name: "客服项目",
  hasKnowledgeBase: true,
  knowledgeBaseName: "客服项目 知识库",
  currentVersion: "kv-router-2026-04-23",
}

describe("DetailView", () => {
  it("loads index drawer content through paged parent and per-parent chunk APIs", () => {
    const detailSource = readFileSync(
      join(process.cwd(), "src/components/knowledge-automation/detail-view.tsx"),
      "utf8",
    )

    expect(detailSource).toContain(".listKnowledgeVersionParents(selectedIndexVersion.knowledgeVersionId")
    expect(detailSource).toContain(".listKnowledgeVersionChunks(selectedIndexVersion.knowledgeVersionId")
    expect(detailSource).not.toContain("linkedVersion?.parents?.filter((parent)")
    expect(detailSource).not.toContain("(linkedVersion.chunks ?? []).filter((chunk) => chunk.parentId === selectedParent.id)")
  })

  it("shows loading before full task version detail is ready", () => {
    const task = buildTask()
    const summaryVersion = {
      ...buildVersion(),
      manifest: undefined,
      parents: undefined,
      chunks: undefined,
    }

    const html = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="risk"
        detailMode="candidate"
        activeTab="risk"
        task={task}
        version={summaryVersion}
        isVersionLoading
        hasVersionDetailLoaded={false}
        versions={[summaryVersion]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{}}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(html).toContain("正在加载任务详情")
    expect(html).not.toContain("设备保修期多久？")
  })

  it("renders risk and cleaned tabs from real task and manifest data instead of prototype drafts", () => {
    const task = buildTask()
    const version = buildVersion()
    const baseVersion = buildBaseVersion()

    const riskHtml = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="risk"
        detailMode="candidate"
        activeTab="risk"
        task={task}
        version={version}
        versions={[version, baseVersion]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{ [version.id]: version, [baseVersion.id]: baseVersion }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(riskHtml).toContain("设备保修期多久？")
    expect(riskHtml).toContain("退款政策说明")
    expect(riskHtml).toContain("Agent Assist.xlsx 的平台说明尚未归入问答对")
    expect(riskHtml).toContain("待归类与待补充")
    expect(riskHtml).toContain("合并冲突（1/1）")
    expect(riskHtml).toContain("高风险删除（1/1）")
    expect(riskHtml).toContain("待归类与待补充（2/2）")
    expect(riskHtml).not.toContain("待归类与待补充摘要")
    expect(riskHtml).not.toContain("当前知识版本中存在同题内容，请结合本次内容确认最终口径。")
    expect(riskHtml).not.toContain("系统建议保留的内容")
    expect(riskHtml).not.toContain("化学品泄漏事故")

    const cleanedHtml = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="review"
        detailMode="candidate"
        activeTab="cleaned"
        task={task}
        version={version}
        versions={[version, baseVersion]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{ [version.id]: version, [baseVersion.id]: baseVersion }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(cleanedHtml).toContain("路由器密码如何重置？")
    expect(cleanedHtml).toContain("Agent Assist.xlsx")
    expect(cleanedHtml).toContain("router_password_reset")
    expect(cleanedHtml).toContain("当前草稿 14 条")
    expect(cleanedHtml).toContain("当前页 1 条")
    expect(cleanedHtml).toContain("本轮生成 14 条")
    expect(cleanedHtml).toContain('aria-label="问答对草稿列表"')
    expect(cleanedHtml).toContain("max-h-[420px]")
    expect(cleanedHtml).toContain("overflow-y-auto")
    expect(cleanedHtml).not.toContain("年假申请规则")
  })

  it("renders rounds and index tabs from real versions and index versions", () => {
    const task = buildTask()
    const version = buildVersion()
    const indexVersion = buildIndexVersion()

    const roundsHtml = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="review"
        detailMode="candidate"
        activeTab="rounds"
        task={task}
        version={version}
        versions={[version]}
        indexVersions={[indexVersion]}
        versionDetails={{ [version.id]: version }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(roundsHtml).toContain("kv-router-2026-04-23")
    expect(roundsHtml).toContain("路由器 4 月 23 日草稿")
    expect(roundsHtml).not.toContain("Q4 第 2 轮内容草稿")

    const recallHtml = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="indexed"
        detailMode="stg"
        activeTab="recall"
        task={task}
        version={version}
        versions={[version]}
        indexVersions={[indexVersion]}
        versionDetails={{ [version.id]: version }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(recallHtml).toContain("kiv-router-2026-04-23")
    expect(recallHtml).toContain("路由器索引 v1")
    expect(recallHtml).not.toContain("Q4 政策批量更新索引 v2")
  })

  it("deduplicates repeated conflict items from the same source and answer in risk review", () => {
    const task = buildTask()
    const version = buildVersion()
    const baseVersion = buildBaseVersion()

    version.manifest.blockedRecords = [
      {
        id: "blocked-1",
        question: "设备保修期多久？",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["Hisense RV Fridge Policy 062722.docx"],
      },
      {
        id: "blocked-2",
        question: "设备保修期多久？",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["Hisense RV Fridge Policy 062722.docx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-1",
        question: "设备保修期多久？",
        answerPreview: "标准保修期为 24 个月，延保服务以销售订单中的服务条款为准。",
        sourceDocumentName: "Hisense RV Fridge Policy 062722.docx",
        sourceFiles: ["Hisense RV Fridge Policy 062722.docx"],
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
      {
        id: "blocked-2",
        question: "设备保修期多久？",
        answerPreview: "标准保修期为 24 个月，延保服务以销售订单中的服务条款为准。",
        sourceDocumentName: "Hisense RV Fridge Policy 062722.docx",
        sourceFiles: ["Hisense RV Fridge Policy 062722.docx"],
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
    ]

    const riskHtml = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="risk"
        detailMode="candidate"
        activeTab="risk"
        task={task}
        version={version}
        versions={[version, baseVersion]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{ [version.id]: version, [baseVersion.id]: baseVersion }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(riskHtml).toContain("合并冲突（1/1）")
  })

  it("counts only unresolved risk confirmation items", () => {
    expect(
      buildRuntimeRiskProgress({
        conflictItems: [{ id: "conflict-1" }, { id: "conflict-2" }],
        deleteItems: [{ id: "delete-1" }],
        supplementItems: [{ id: "supplement-1" }],
        resolvedResults: { "conflict-1": "已采用本次文档库内容" },
        supplementResults: { "supplement-1": "已标记新建问答对" },
      }),
    ).toEqual({
      unresolvedConflictCount: 1,
      unresolvedDeleteCount: 1,
      unresolvedSupplementCount: 0,
      pendingCount: 2,
    })
  })

  it("uses deduplicated runtime risk item counts for the header pending total", () => {
    const version = buildVersion()
    const task = {
      ...buildTask(),
      baseVersionId: null,
    }
    version.stageSummary = {
      ...version.stageSummary,
      highRiskCount: 15,
      blockedCount: 11,
      pendingCount: 0,
    }
    version.coverageAudit = {
      ...version.coverageAudit,
      orphanRecords: [],
      ambiguityRecords: [],
    }
    version.manifest.stageSummary = {
      ...version.manifest.stageSummary,
      highRiskCount: 15,
      blockedCount: 11,
      pendingCount: 0,
    }
    version.manifest.pendingRecords = []
    version.manifest.highRiskRecords = Array.from({ length: 15 }, (_, index) => ({
      id: `risk-${index}`,
      question: `High risk policy ${index}`,
      reason: "Matched generic high-risk policy keywords",
      answerPreview: `High risk answer ${index}`,
      sourceFiles: ["risk.xlsx"],
    }))
    version.manifest.blockedRecords = [
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `blocked-duplicate-${index}`,
        question: "What is a duplicate conflict?",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["conflict-a.xlsx"],
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        id: `blocked-unique-${index}`,
        question: `What is unique conflict ${index}?`,
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["conflict-a.xlsx"],
      })),
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `blocked-duplicate-${index}`,
        question: "What is a duplicate conflict?",
        answer: "Duplicate right answer.",
        sourceDocumentName: "conflict-a.xlsx",
        blockedReason: "Conflicting answers were detected for the same normalized question",
      })),
      {
        id: "paired-duplicate",
        question: "What is a duplicate conflict?",
        answer: "Duplicate left answer.",
        sourceDocumentName: "conflict-b.xlsx",
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
      ...Array.from({ length: 5 }, (_, index) => ({
        id: `blocked-unique-${index}`,
        question: `What is unique conflict ${index}?`,
        answer: `Unique right answer ${index}.`,
        sourceDocumentName: "conflict-a.xlsx",
        blockedReason: "Conflicting answers were detected for the same normalized question",
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        id: `paired-unique-${index}`,
        question: `What is unique conflict ${index}?`,
        answer: `Unique left answer ${index}.`,
        sourceDocumentName: "conflict-b.xlsx",
        blockedReason: "Conflicting answers were detected for the same normalized question",
      })),
    ]

    const html = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="risk"
        detailMode="candidate"
        activeTab="risk"
        task={task}
        version={version}
        versions={[version]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{ [version.id]: version }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(html).toContain("合并冲突（6/6）")
    expect(html).toContain("高风险删除（15/15）")
    expect(html).toMatch(/待确认[\s\S]{0,300}>21<\/p>/)
    expect(html).not.toMatch(/待确认[\s\S]{0,300}>26<\/p>/)
  })

  it("hydrates persisted risk review decisions so completed items stay resolved", () => {
    const task = {
      ...buildTask(),
      input: {
        ...buildTask().input,
        riskReviewDecisions: [
          {
            itemId: "blocked-1",
            itemType: "conflict" as const,
            result: "已采用本次文档库内容",
            resolvedAt: "2026-04-23T08:12:00.000Z",
          },
          {
            itemId: "risk-1",
            itemType: "delete" as const,
            result: "已保持删除",
            resolvedAt: "2026-04-23T08:12:00.000Z",
          },
          {
            itemId: "orphan-0",
            itemType: "supplement" as const,
            result: "已标记新建问答对",
            resolvedAt: "2026-04-23T08:12:00.000Z",
          },
          {
            itemId: "pending-0",
            itemType: "supplement" as const,
            result: "已标记暂不纳入本轮知识版本",
            resolvedAt: "2026-04-23T08:12:00.000Z",
          },
        ],
      },
    }

    const html = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="risk"
        detailMode="candidate"
        activeTab="risk"
        task={task}
        version={buildVersion()}
        versions={[buildVersion(), buildBaseVersion()]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{ [buildVersion().id]: buildVersion(), [buildBaseVersion().id]: buildBaseVersion() }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(html).toContain("待归类与待补充（0/2）")
    expect(html).toContain("合并冲突（0/1）")
    expect(html).toContain("高风险删除（0/1）")
    expect(html).toContain("风险与冲突已处理完成，可以进入清洗结果确认。")
  })

  it("keeps local risk review choices when the same task refreshes with stale decisions", () => {
    const merged = mergePersistedRiskReviewState({
      previousTaskId: "task-1",
      currentTaskId: "task-1",
      current: {
        resolvedResults: { "risk-1": "已恢复到本轮内容" },
        supplementResults: {},
        editableContents: { "risk-1": "Recovered answer" },
      },
      persisted: {
        resolvedResults: { "risk-1": "已保持删除" },
        supplementResults: {},
        editableContents: { "risk-1": "本轮继续保持删除，不纳入知识版本。" },
      },
    })

    expect(merged.resolvedResults["risk-1"]).toBe("已恢复到本轮内容")
    expect(merged.editableContents["risk-1"]).toBe("Recovered answer")
  })

  it("replaces hydrated risk review choices when switching tasks", () => {
    const merged = mergePersistedRiskReviewState({
      previousTaskId: "task-1",
      currentTaskId: "task-2",
      current: {
        resolvedResults: { "risk-1": "已恢复到本轮内容" },
        supplementResults: {},
        editableContents: { "risk-1": "Recovered answer" },
      },
      persisted: {
        resolvedResults: { "risk-2": "已保持删除" },
        supplementResults: {},
        editableContents: { "risk-2": "本轮继续保持删除，不纳入知识版本。" },
      },
    })

    expect(merged.resolvedResults).toEqual({ "risk-2": "已保持删除" })
    expect(merged.editableContents).toEqual({ "risk-2": "本轮继续保持删除，不纳入知识版本。" })
  })

  it("renders only the selected cleaned draft detail when question titles repeat", () => {
    const version = buildVersion()
    version.parents = [
      {
        ...version.parents![0],
        id: "parent-duplicate-1",
        question: "What ports does the TV have?",
        answer: "Answer for first scoped model.",
        sourceFiles: ["FAQ A.xlsx"],
      },
      {
        ...version.parents![0],
        id: "parent-duplicate-2",
        question: "What ports does the TV have?",
        answer: "Answer for second scoped model.",
        sourceFiles: ["FAQ B.xlsx"],
      },
    ]

    const html = renderToStaticMarkup(
      <DetailView
        customer={customer}
        detailState="review"
        detailMode="candidate"
        activeTab="cleaned"
        task={buildTask()}
        version={version}
        versions={[version]}
        indexVersions={[buildIndexVersion()]}
        versionDetails={{ [version.id]: version }}
        onTabChange={() => undefined}
        onBack={() => undefined}
        onSetState={() => undefined}
        onLoadVersionDetail={() => Promise.resolve()}
      />,
    )

    expect(html).toContain("Answer for first scoped model.")
    expect(html).not.toContain("Answer for second scoped model.")
  })

  it("labels first-version conflicts as current document content on both sides", () => {
    const version = buildVersion()

    version.manifest.blockedRecords = [
      {
        id: "blocked-current-1",
        question: "Does this TV support Dolby Vision?",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["Model FAQ A.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-current-1",
        question: "Does this TV support Dolby Vision?",
        answerPreview: "The 65M550KU supports Dolby Vision.",
        sourceDocumentName: "Model FAQ A.xlsx",
        sourceFiles: ["Model FAQ A.xlsx"],
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
      {
        id: "blocked-current-2",
        question: "Does this TV support Dolby Vision?",
        answerPreview: "Dolby Vision support depends on the selected model.",
        sourceDocumentName: "Model FAQ B.xlsx",
        sourceFiles: ["Model FAQ B.xlsx"],
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
    ]

    const items = buildRuntimeConflictItems(version, null)

    expect(items).toHaveLength(1)
    expect(items[0]).toEqual(
      expect.objectContaining({
        currentTitle: "本次文档库内容",
        currentSource: "Model FAQ B.xlsx",
        currentText: "Dolby Vision support depends on the selected model.",
        incomingTitle: "本次文档库内容",
        incomingSource: "Model FAQ A.xlsx",
        incomingText: "The 65M550KU supports Dolby Vision.",
      }),
    )
    expect(items[0]?.currentText).not.toContain("当前没有可直接对比的已发布知识版本内容")
  })

  it("uses review parents as the left side when full parents are not hydrated", () => {
    const version = buildVersion()
    version.parents = undefined
    version.reviewParents = [
      {
        ...buildVersion().parents![0],
        id: "parent-hdmi",
        question: "What is an ultra high speed HDMI cable?",
        answer: "This is an Ultra High-Speed category 3 HDMI Cable tested at data transfer rates up to 48 Gb/s.",
        questionAliases: [],
        metadata: { rowIndex: 440 },
        sourceFiles: ["toshiba.xlsx"],
        sourceRecordIds: ["toshiba:440:default"],
      },
    ]
    version.manifest.blockedRecords = [
      {
        id: "blocked-hdmi",
        question: "What Is an Ultra High-Speed HDMI Cable?",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["toshiba.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-hdmi",
        question: "What Is an Ultra High-Speed HDMI Cable?",
        answer: "Ultra High-Speed HDMI cables are a new cable type released for the HDMI 2.1 specification.",
        sourceDocumentName: "toshiba.xlsx",
        sourceFiles: ["toshiba.xlsx"],
        metadata: { rowIndex: 443 },
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
    ]
    version.manifest.stageArtifacts.mergedRecords = []
    version.manifest.stageArtifacts.gatedRecords = []
    version.manifest.stageArtifacts.promotedRecords = []

    const items = buildRuntimeConflictItems(version, null)

    expect(items).toHaveLength(1)
    expect(items[0]).toEqual(
      expect.objectContaining({
        currentTitle: "本次文档库内容",
        currentText: "This is an Ultra High-Speed category 3 HDMI Cable tested at data transfer rates up to 48 Gb/s.",
        incomingTitle: "本次文档库内容",
        incomingText: "Ultra High-Speed HDMI cables are a new cable type released for the HDMI 2.1 specification.",
      }),
    )
  })

  it("shows the accepted same-run answer from merged records when punctuation differs", () => {
    const version = buildVersion()
    version.parents = undefined
    version.manifest.blockedRecords = [
      {
        id: "blocked-hdmi-1",
        question: "What is HDMI 1.4?",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["CdmtoshibaQnADataset_4 27.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-hdmi-1",
        question: "What is HDMI 1.4?",
        answer: "HDMI 1.4 supports 4K video at 30Hz and Audio Return Channel. Therefore, ARC can send TV audio back to an AV receiver or soundbar.",
        answerPreview: "HDMI 1.4 supports 4K video at 30Hz and Audio Return Channel. Therefo",
        sourceDocumentName: "CdmtoshibaQnADataset_4 27.xlsx",
        sourceFiles: ["CdmtoshibaQnADataset_4 27.xlsx"],
        metadata: { sheetName: "Generic", rowIndex: 200, answerColumn: "default", answerColumnIndex: 3 },
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
    ]
    version.manifest.stageArtifacts.mergedRecords = [
      {
        id: "winner-hdmi-1",
        question: "what is HDMI 1.4",
        canonicalQuestion: "what is HDMI 1.4",
        answer: "HDMI 1.4 is an HDMI standard for transmitting video and audio signals. It supports increased resolutions and Audio Return Channel.",
        answerPreview: "HDMI 1.4 is an HDMI standard for transmitting video and audio signals. It supp",
        sourceDocumentName: "CdmtoshibaQnADataset_4 27.xlsx",
        sourceFiles: ["CdmtoshibaQnADataset_4 27.xlsx"],
        metadata: { sheetName: "Generic", rowIndex: 100, answerColumn: "default", answerColumnIndex: 3 },
      },
    ]

    const items = buildRuntimeConflictItems(version, null)

    expect(items).toHaveLength(1)
    expect(items[0]).toEqual(
      expect.objectContaining({
        currentTitle: "本次文档库内容",
        currentSource: expect.stringContaining("行 100"),
        currentText: "HDMI 1.4 is an HDMI standard for transmitting video and audio signals. It supports increased resolutions and Audio Return Channel.",
        incomingTitle: "本次文档库内容",
        incomingSource: expect.stringContaining("行 200"),
        incomingText: "HDMI 1.4 supports 4K video at 30Hz and Audio Return Channel. Therefore, ARC can send TV audio back to an AV receiver or soundbar.",
      }),
    )
    expect(items[0]?.currentSource).toEqual(expect.stringContaining("列 default"))
    expect(items[0]?.currentSource).toEqual(expect.stringContaining("第 3 列"))
    expect(items[0]?.incomingSource).toEqual(expect.stringContaining("列 default"))
    expect(items[0]?.incomingSource).toEqual(expect.stringContaining("第 3 列"))
  })

  it("shows the paired scoped answer for default-scope conflicts when full-build details are sampled", () => {
    const version = buildVersion()
    const defaultAnswer =
      'If your Hisense model has Google Assistant built-in on the remote you can press the mic button and say "open Netflix" to launch it directly'
    const scopedAnswer =
      "Using your voice to launch Netflix, or access and interact with Netflix content is currently not supported when using the Roku Action on Google. Other voice commands like those for adjusting volume are also not supported when using Netflix."

    version.parents = undefined
    version.manifest.blockedRecords = [
      {
        id: "cdmtv-row-1781-default-scope-conflict",
        question: "Can I launch Netflix with Google Voice?",
        reason: "Default answer differs from a scoped answer for the same matrix row",
        sourceFiles: ["Cdmtv rag data.matrix_cleaned.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "cdmtv-row-1781-default-scope-conflict",
        question: "Can I launch Netflix with Google Voice?",
        answer: defaultAnswer,
        answerPreview: defaultAnswer,
        sourceDocumentName: "Cdmtv rag data.matrix_cleaned.xlsx",
        sourceFiles: ["Cdmtv rag data.matrix_cleaned.xlsx"],
        metadata: {
          sheetName: "Matrix FAQ",
          rowIndex: 1781,
          answerColumn: "defalut",
          answerColumnIndex: 3,
          answerSource: "default_scope_conflict",
          conflictingAnswer: scopedAnswer,
          conflictingAnswerPreview: scopedAnswer.slice(0, 60),
          conflictingAnswerColumn: "Roku",
          conflictingAnswerColumnIndex: 228,
          scopeSignature: "platform=Roku TV",
        },
        blockedReason: "Default answer differs from a scoped answer for the same matrix row",
      },
    ]
    version.manifest.stageArtifacts.mergedRecords = []
    version.manifest.stageArtifacts.gatedRecords = []
    version.manifest.stageArtifacts.promotedRecords = []

    const items = buildRuntimeConflictItems(version, null)

    expect(items).toHaveLength(1)
    expect(items[0]).toEqual(
      expect.objectContaining({
        currentTitle: "本次文档库内容",
        currentText: scopedAnswer,
        incomingTitle: "本次文档库内容",
        incomingText: defaultAnswer,
      }),
    )
    expect(items[0]?.currentSource).toEqual(expect.stringContaining("列 Roku"))
    expect(items[0]?.currentSource).toEqual(expect.stringContaining("第 228 列"))
    expect(items[0]?.incomingSource).toEqual(expect.stringContaining("列 defalut"))
    expect(items[0]?.incomingSource).toEqual(expect.stringContaining("第 3 列"))
  })

  it("does not compare initial full-build conflicts against older versions when baseVersionId is empty", () => {
    const task = {
      ...buildTask(),
      taskType: "full" as const,
      baseVersionId: null,
    }
    const version = buildVersion()
    const baseVersion = buildBaseVersion()

    version.manifest.blockedRecords = [
      {
        id: "blocked-initial-1",
        question: "设备保修期多久？",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["本次 FAQ A.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-initial-1",
        question: "设备保修期多久？",
        answerPreview: "本次文档库答案 B：标准保修期为 24 个月。",
        sourceDocumentName: "本次 FAQ B.xlsx",
        sourceFiles: ["本次 FAQ B.xlsx"],
        blockedReason: "Conflicting answers were detected for the same normalized question",
      },
    ]
    version.manifest.stageArtifacts.mergedRecords = [
      {
        id: "winner-initial-1",
        question: "设备保修期多久？",
        answerPreview: "本次文档库答案 A：标准保修期为 12 个月。",
        sourceDocumentName: "本次 FAQ A.xlsx",
        sourceFiles: ["本次 FAQ A.xlsx"],
      },
    ]

    const referenceVersion = resolveReferenceVersion(task, version, [version, baseVersion], {
      [version.id]: version,
      [baseVersion.id]: baseVersion,
    })
    const items = buildRuntimeConflictItems(version, referenceVersion)

    expect(referenceVersion).toBeNull()
    expect(items).toHaveLength(1)
    expect(items[0]).toEqual(
      expect.objectContaining({
        currentTitle: "本次文档库内容",
        currentText: "本次文档库答案 A：标准保修期为 12 个月。",
        incomingTitle: "本次文档库内容",
        incomingText: "本次文档库答案 B：标准保修期为 24 个月。",
      }),
    )
  })

  it("labels same-run conflict actions by side instead of repeating document source wording", () => {
    const version = buildVersion()
    version.parents = undefined
    version.manifest.blockedRecords = [
      {
        id: "blocked-initial-1",
        question: "设备保修期多久？",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["本次 FAQ B.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-initial-1",
        question: "设备保修期多久？",
        answerPreview: "本次文档库答案 B：标准保修期为 24 个月。",
        sourceDocumentName: "本次 FAQ B.xlsx",
        sourceFiles: ["本次 FAQ B.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.mergedRecords = [
      {
        id: "winner-initial-1",
        question: "设备保修期多久？",
        answerPreview: "本次文档库答案 A：标准保修期为 12 个月。",
        sourceDocumentName: "本次 FAQ A.xlsx",
        sourceFiles: ["本次 FAQ A.xlsx"],
      },
    ]

    const [item] = buildRuntimeConflictItems(version, null)

    expect(buildConflictActionCopy(item)).toEqual(
      expect.objectContaining({
        leftLabel: "使用左侧内容",
        leftResult: "已使用左侧内容",
        rightLabel: "使用右侧内容",
        rightResult: "已使用右侧内容",
      }),
    )
  })

  it("does not pair same-run plus and minus panel button questions as the same conflict", () => {
    const version = buildVersion()
    version.parents = undefined
    version.manifest.blockedRecords = [
      {
        id: "blocked-channel-minus",
        question: "Function of Channel – panel button",
        reason: "Conflicting answers were detected for the same normalized question",
        sourceFiles: ["panel-buttons.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.conflictRecords = [
      {
        id: "blocked-channel-minus",
        question: "Function of Channel – panel button",
        answer: "Moves the highlighted item down in the current menu.",
        sourceDocumentName: "panel-buttons.xlsx",
        sourceFiles: ["panel-buttons.xlsx"],
      },
    ]
    version.manifest.stageArtifacts.mergedRecords = [
      {
        id: "winner-channel-plus",
        question: "Function of Channel + panel button",
        answer: "Moves the highlighted item up in the current menu.",
        sourceDocumentName: "panel-buttons.xlsx",
        sourceFiles: ["panel-buttons.xlsx"],
      },
    ]

    const items = buildRuntimeConflictItems(version, null)

    expect(items[0]).toEqual(
      expect.objectContaining({
        currentText: "本次文档库中没有可直接对比的另一条冲突内容。",
        incomingText: "Moves the highlighted item down in the current menu.",
      }),
    )
  })

  it("puts the specific high-risk match directly in the delete suggestion", () => {
    const version = buildVersion()
    version.manifest.highRiskRecords = [
      {
        id: "risk-delete-1",
        question: "Gift card destruction policy",
        reason: "Matched generic high-risk policy keywords",
        sourceFiles: ["$20 Large TV Panel Destroy eGift Card Policy.docx"],
      },
    ]
    version.manifest.stageArtifacts.promotedRecords = [
      {
        id: "risk-delete-1",
        question: "Gift card destruction policy",
        answerPreview: "Destroy the panel and issue a $20 eGift card.",
        sourceDocumentName: "$20 Large TV Panel Destroy eGift Card Policy.docx",
        sourceFiles: ["$20 Large TV Panel Destroy eGift Card Policy.docx"],
        riskReason: "Matched generic high-risk policy keywords",
      },
    ]

    expect(buildRuntimeDeleteItems(version)[0]).toEqual(
      expect.objectContaining({
        deleteSuggestion: expect.stringContaining("命中高风险关键词：gift card、destroy"),
      }),
    )
    expect(buildRuntimeDeleteItems(version)[0]).not.toHaveProperty("deleteReasonDetail")
  })
})
