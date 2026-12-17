"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Database } from "lucide-react"

import type {
  KnowledgeBase,
  KnowledgeBuildTask,
  KnowledgeIndexVersion,
  CustomerMappingSummary,
  KnowledgeVersion,
} from "@/types/database"
import type { CompleteKnowledgeRiskReviewRequest } from "@/types/api"
import { knowledgeApi } from "@/lib/utils/api-client"

import { CreateView, type CreateKnowledgeTaskPayload } from "./create-view"
import { DetailView } from "./detail-view"
import { ListView, type KnowledgeListSection } from "./list-view"
import {
  buildKnowledgeTaskRows,
  buildKnowledgeVersionRows,
  resolveEffectiveTaskState,
} from "./model"
import { VersionDetailView } from "./version-detail-view"
import { type DetailMode, type DetailState, type DetailTab, type PrototypeView } from "./prototype-data"

export interface KnowledgeAutomationSourceDocument {
  id: string
  name: string
  type: string
}

interface KnowledgeAutomationPanelProps {
  projectId: string | null
  projectName: string
  documents: KnowledgeAutomationSourceDocument[]
  section?: KnowledgeListSection
  initialData?: {
    knowledgeBase: KnowledgeBase | null
    tasks: KnowledgeBuildTask[]
    versions: KnowledgeVersion[]
    indexVersions: KnowledgeIndexVersion[]
    scopeMappings?: CustomerMappingSummary[]
  }
}

export function KnowledgeAutomationPanel({
  projectId,
  projectName,
  documents,
  section = "versions",
  initialData,
}: KnowledgeAutomationPanelProps) {
  const [view, setView] = useState<PrototypeView | "version-detail">("list")
  const [detailState, setDetailState] = useState<DetailState>("risk")
  const [detailMode, setDetailMode] = useState<DetailMode>("candidate")
  const [activeTab, setActiveTab] = useState<DetailTab>("risk")
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedKnowledgeVersionId, setSelectedKnowledgeVersionId] = useState<string | null>(null)
  const [knowledgeBase, setKnowledgeBase] = useState<KnowledgeBase | null>(initialData?.knowledgeBase ?? null)
  const [tasks, setTasks] = useState<KnowledgeBuildTask[]>(initialData?.tasks ?? [])
  const [versions, setVersions] = useState<KnowledgeVersion[]>(initialData?.versions ?? [])
  const [indexVersions, setIndexVersions] = useState<KnowledgeIndexVersion[]>(initialData?.indexVersions ?? [])
  const [scopeMappings, setScopeMappings] = useState<CustomerMappingSummary[]>(initialData?.scopeMappings ?? [])
  const [versionDetails, setVersionDetails] = useState<Record<string, KnowledgeVersion>>({})
  const [loadingVersionIds, setLoadingVersionIds] = useState<Record<string, boolean>>({})
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(Boolean(projectId) && !initialData)
  const [isSubmittingTask, setIsSubmittingTask] = useState(false)
  const [isGeneratingIndexVersionId, setIsGeneratingIndexVersionId] = useState<string | null>(null)
  const loadRequestIdRef = useRef(0)
  const activeProjectIdRef = useRef<string | null>(projectId)
  activeProjectIdRef.current = projectId

  const versionRows = useMemo(() => buildKnowledgeVersionRows(versions, indexVersions), [versions, indexVersions])
  const taskRows = useMemo(() => buildKnowledgeTaskRows(tasks, versions), [tasks, versions])
  const selectedVersion = selectedKnowledgeVersionId
    ? versionDetails[selectedKnowledgeVersionId] ?? versions.find((version) => version.id === selectedKnowledgeVersionId) ?? null
    : null
  const selectedTask = selectedTaskId ? tasks.find((task) => task.id === selectedTaskId) ?? null : null
  const selectedTaskVersion = selectedTask?.knowledgeVersionId
    ? versionDetails[selectedTask.knowledgeVersionId] ??
      versions.find((version) => version.id === selectedTask.knowledgeVersionId) ??
      null
    : null

  const resolveReferenceVersionIdForTask = useCallback((task: KnowledgeBuildTask | null) => {
    if (!task?.knowledgeVersionId) return null
    if (task.baseVersionId) return task.baseVersionId

    const orderedVersions = [...versions].sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""))
    const currentIndex = orderedVersions.findIndex((item) => item.id === task.knowledgeVersionId)
    if (currentIndex < 0) return null
    return orderedVersions.slice(currentIndex + 1).find((item) => item.id !== task.knowledgeVersionId)?.id ?? null
  }, [versions])

  const selectedTaskReferenceVersionId = resolveReferenceVersionIdForTask(selectedTask)
  const selectedTaskVersionDetailReady = selectedTask?.knowledgeVersionId
    ? Boolean(versionDetails[selectedTask.knowledgeVersionId]) &&
      (!selectedTaskReferenceVersionId || Boolean(versionDetails[selectedTaskReferenceVersionId]))
    : true
  const selectedTaskVersionLoading = selectedTask?.knowledgeVersionId
    ? Boolean(loadingVersionIds[selectedTask.knowledgeVersionId]) ||
      Boolean(selectedTaskReferenceVersionId && loadingVersionIds[selectedTaskReferenceVersionId]) ||
      !selectedTaskVersionDetailReady
    : false

  const hasKnowledgeBase = Boolean(knowledgeBase)
  const currentVersionLabel =
    versionRows.find((row) => row.status === "PROD")?.knowledgeVersionId ??
    versionRows.find((row) => row.status === "STG")?.knowledgeVersionId ??
    versionRows[0]?.knowledgeVersionId ??
    ""
  const customer = {
    id: "acme" as const,
    name: projectName,
    hasKnowledgeBase,
    knowledgeBaseName: knowledgeBase?.name ?? `${projectName} 知识库`,
    currentVersion: currentVersionLabel,
  }

  const resetProjectScopedState = useCallback(() => {
    setView("list")
    setSelectedTaskId(null)
    setSelectedKnowledgeVersionId(null)
    setKnowledgeBase(null)
    setTasks([])
    setVersions([])
    setIndexVersions([])
    setScopeMappings([])
    setVersionDetails({})
    setLoadingVersionIds({})
    setActionNotice(null)
    setIsGeneratingIndexVersionId(null)
  }, [])

  const loadKnowledgeData = useCallback(async (options?: { reset?: boolean }) => {
    const requestId = ++loadRequestIdRef.current
    if (!projectId) {
      resetProjectScopedState()
      setIsLoading(false)
      return
    }

    if (options?.reset) {
      resetProjectScopedState()
    }
    setIsLoading(true)
    try {
      const [nextKnowledgeBase, nextTasks, nextVersions, nextIndexVersions, nextScopeMappings] = await Promise.all([
        knowledgeApi.getKnowledgeBase(projectId),
        knowledgeApi.listKnowledgeTasks(projectId),
        knowledgeApi.listKnowledgeVersions(projectId),
        knowledgeApi.listKnowledgeIndexVersions(projectId),
        knowledgeApi.listProjectCustomerMappings(projectId),
      ])

      if (requestId !== loadRequestIdRef.current) return
      setKnowledgeBase(nextKnowledgeBase)
      setTasks(nextTasks)
      setVersions(nextVersions)
      setIndexVersions(nextIndexVersions)
      setScopeMappings(nextScopeMappings)
    } catch (error) {
      if (requestId !== loadRequestIdRef.current) return
      setActionNotice(error instanceof Error ? error.message : "加载知识库数据失败")
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setIsLoading(false)
      }
    }
  }, [projectId, resetProjectScopedState])

  useEffect(() => {
    void loadKnowledgeData({ reset: true })
  }, [loadKnowledgeData, projectId])

  const ensureVersionDetail = useCallback(async (knowledgeVersionId: string) => {
    if (versionDetails[knowledgeVersionId]) return versionDetails[knowledgeVersionId]

    const requestProjectId = projectId
    setLoadingVersionIds((current) => ({ ...current, [knowledgeVersionId]: true }))
    try {
      const version = await knowledgeApi.getKnowledgeVersion(knowledgeVersionId)
      if (requestProjectId !== activeProjectIdRef.current) return version
      setVersionDetails((current) => ({ ...current, [knowledgeVersionId]: version }))
      return version
    } finally {
      if (requestProjectId === activeProjectIdRef.current) {
        setLoadingVersionIds((current) => ({ ...current, [knowledgeVersionId]: false }))
      }
    }
  }, [projectId, versionDetails])

  useEffect(() => {
    if (!projectId) return
    if (!tasks.some((task) => task.status === "running")) return

    const timer = window.setInterval(() => {
      void loadKnowledgeData()
    }, 1000)

    return () => window.clearInterval(timer)
  }, [loadKnowledgeData, projectId, tasks])

  useEffect(() => {
    if (!selectedTask?.knowledgeVersionId) return

    const relatedVersionIds = [
      selectedTask.knowledgeVersionId,
      resolveReferenceVersionIdForTask(selectedTask),
    ].filter((value): value is string => Boolean(value))

    const missingVersionIds = relatedVersionIds.filter((knowledgeVersionId) => !versionDetails[knowledgeVersionId])
    if (missingVersionIds.length === 0) return

    void Promise.allSettled(missingVersionIds.map((knowledgeVersionId) => ensureVersionDetail(knowledgeVersionId))).catch(() => {
      setActionNotice("加载任务关联知识版本失败")
    })
  }, [ensureVersionDetail, resolveReferenceVersionIdForTask, selectedTask, versionDetails])

  function resolveTaskDetailState(task: KnowledgeBuildTask, linkedVersion: KnowledgeVersion | null): {
    state: DetailState
    tab: DetailTab
    mode: DetailMode
  } {
    const effectiveTask = resolveEffectiveTaskState(task, linkedVersion ? [linkedVersion] : versions)

    if (linkedVersion?.status === "prod") {
      return { state: "ready", tab: "rounds", mode: "prod" }
    }

    if (linkedVersion?.status === "stg") {
      return { state: "indexed", tab: "recall", mode: "stg" }
    }

    if (effectiveTask.currentStep === "risk_review") {
      return { state: "risk", tab: "risk", mode: "candidate" }
    }

    if (effectiveTask.currentStep === "result_review") {
      return { state: "review", tab: "cleaned", mode: "candidate" }
    }

    if (effectiveTask.currentStep === "index_generated") {
      return { state: "indexed", tab: "recall", mode: "candidate" }
    }

    if (effectiveTask.currentStep === "completed") {
      return { state: "indexed", tab: "recall", mode: "history" }
    }

    return { state: "risk", tab: "risk", mode: "candidate" }
  }

  function openTaskDetail(task: KnowledgeBuildTask) {
    const linkedVersion = task.knowledgeVersionId
      ? versionDetails[task.knowledgeVersionId] ??
        versions.find((version) => version.id === task.knowledgeVersionId) ??
        null
      : null
    const next = resolveTaskDetailState(task, linkedVersion)

    setSelectedTaskId(task.id)
    setDetailState(next.state)
    setDetailMode(next.mode)
    setActiveTab(next.tab)
    setView("detail")

    const relatedVersionIds = [
      task.knowledgeVersionId,
      resolveReferenceVersionIdForTask(task),
    ].filter((value): value is string => Boolean(value))

    const missingVersionIds = relatedVersionIds.filter((knowledgeVersionId) => !versionDetails[knowledgeVersionId])
    if (missingVersionIds.length > 0) {
      void Promise.allSettled(missingVersionIds.map((knowledgeVersionId) => ensureVersionDetail(knowledgeVersionId))).catch(() => {
        setActionNotice("加载任务关联知识版本失败")
      })
    }
  }

  async function openDetail(taskId: string) {
    const task = tasks.find((item) => item.id === taskId)
    if (!task) return

    openTaskDetail(task)
  }

  async function openVersionDetail(knowledgeVersionId: string, nextMode: DetailMode = "history") {
    setSelectedKnowledgeVersionId(knowledgeVersionId)
    setDetailMode(nextMode)
    setView("version-detail")
    if (!versionDetails[knowledgeVersionId]) {
      void ensureVersionDetail(knowledgeVersionId).catch((error) => {
        setActionNotice(error instanceof Error ? error.message : "加载知识版本详情失败")
      })
    }
  }

  async function handleSubmitTask(payload: CreateKnowledgeTaskPayload) {
    if (!projectId) return

    setIsSubmittingTask(true)
    try {
      let ensuredKnowledgeBase = knowledgeBase
      if (!ensuredKnowledgeBase) {
        ensuredKnowledgeBase = await knowledgeApi.createKnowledgeBase(projectId, {
          name: `${projectName} 知识库`,
        })
        setKnowledgeBase(ensuredKnowledgeBase)
      }

      const result = await knowledgeApi.createKnowledgeTask(projectId, {
        name: payload.name,
        taskType: payload.taskType,
        baseVersionId: payload.baseVersionId,
        documentIds: payload.documentIds,
        mappingId: payload.mappingId,
        manualDrafts: payload.manualDrafts,
        repairQuestions: payload.repairQuestions,
      })

      await loadKnowledgeData()
      setActionNotice(`已启动任务：${result.task.name}`)
      openTaskDetail(result.task)
    } catch (error) {
      setActionNotice(error instanceof Error ? error.message : "启动任务失败")
      throw error
    } finally {
      setIsSubmittingTask(false)
    }
  }

  async function handleGenerateIndex(knowledgeVersionId: string) {
    setIsGeneratingIndexVersionId(knowledgeVersionId)
    try {
      const result = await knowledgeApi.generateKnowledgeIndex(knowledgeVersionId)
      setActionNotice(`已生成索引：${result.indexVersion.id}`)
      await loadKnowledgeData()
      const version = await knowledgeApi.getKnowledgeVersion(knowledgeVersionId)
      setVersionDetails((current) => ({ ...current, [knowledgeVersionId]: version }))
      return result.indexVersion
    } catch (error) {
      setActionNotice(error instanceof Error ? error.message : "生成索引失败")
      throw error
    } finally {
      setIsGeneratingIndexVersionId(null)
    }
  }

  async function handleSaveRiskReview(taskId: string, request: CompleteKnowledgeRiskReviewRequest) {
    const updatedTask = await knowledgeApi.saveKnowledgeRiskReview(taskId, request)
    setTasks((current) => current.map((task) => (task.id === updatedTask.id ? updatedTask : task)))
    setActionNotice(request.complete === false ? "风险处理结果已保存" : "风险与冲突已处理完成")
  }

  return (
    <div className="space-y-5">
      {!hasKnowledgeBase && !isLoading && documents.length === 0 && view === "list" ? (
        <div className="rounded-lg border border-dashed border-zinc-300 bg-zinc-50 p-8 text-center">
          <Database className="mx-auto mb-3 size-8 text-zinc-500" />
          <h3 className="text-base font-semibold text-zinc-900">文档库暂无可选文档</h3>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-zinc-600">
            清洗与索引任务会基于当前项目的文档库创建。请先在文档库补充资料，再进入这里选择来源并生成索引。
          </p>
        </div>
      ) : null}

      {isLoading && view === "list" ? (
        <div className="rounded-lg border border-zinc-200 bg-white px-5 py-4 text-sm text-zinc-500">
          正在加载知识库数据...
        </div>
      ) : null}

      {(!isLoading || view !== "list") && (documents.length > 0 || hasKnowledgeBase || view !== "list") && (
        <>
          {view === "list" && (
            <ListView
              customer={customer}
              section={section}
              versionRows={versionRows}
              taskRows={taskRows}
              notice={actionNotice}
              onCreate={() => setView("create")}
              onOpenDetail={(taskId) => void openDetail(taskId)}
              onOpenVersionDetail={(knowledgeVersionId, mode) => void openVersionDetail(knowledgeVersionId, mode)}
            />
          )}
          {view === "create" && (
            <CreateView
              customer={customer}
              sourceDocuments={documents}
              scopeMappings={scopeMappings}
              versionOptions={versionRows
                .filter((row) => row.status !== "草稿")
                .map((row) => ({
                  value: row.knowledgeVersionId,
                  label: `${row.knowledgeVersionId} / ${row.status}`,
                }))}
              isSubmitting={isSubmittingTask}
              onBack={() => setView("list")}
              onSubmit={(payload) => handleSubmitTask(payload)}
            />
          )}
          {view === "detail" && (
            <DetailView
              customer={customer}
              detailState={detailState}
              detailMode={detailMode}
              activeTab={activeTab}
              task={selectedTask}
              version={selectedTaskVersion}
              isVersionLoading={selectedTaskVersionLoading}
              hasVersionDetailLoaded={selectedTaskVersionDetailReady}
              versions={versions}
              indexVersions={indexVersions}
              versionDetails={versionDetails}
              onTabChange={setActiveTab}
              onBack={() => setView("list")}
              onSetState={setDetailState}
              onGenerateIndex={async (knowledgeVersionId) => {
                await handleGenerateIndex(knowledgeVersionId)
              }}
              onSaveRiskReview={async (taskId, request) => {
                await handleSaveRiskReview(taskId, request)
              }}
              isGeneratingIndex={Boolean(
                selectedTaskVersion?.id && selectedTaskVersion.id === isGeneratingIndexVersionId,
              )}
              onLoadVersionDetail={async (knowledgeVersionId) => {
                await ensureVersionDetail(knowledgeVersionId)
              }}
            />
          )}
          {view === "version-detail" && (
            <VersionDetailView version={selectedVersion} onBack={() => setView("list")} />
          )}
        </>
      )}
    </div>
  )
}
