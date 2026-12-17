"use client"

import { testSuitesApi } from "@/lib/utils/api-client"
import { useEffect, useMemo, useState } from "react"
import { Check, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  buildGenerationSourceOptions,
  reconcileGenerationSourceIds,
  type SavedBusinessRules,
} from "./generation-source-options"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import type { TestSuiteRoutingConfig } from "@/types/database"

export type TestSuiteConfigDrawerSection = "full-flow" | "unit"
type TestStructure = "single" | "multi"
type TestConversationMode = "single-turn" | "multi-turn"
type TestSuiteCreationMode = "llm" | "manual" | "conversation"
type FullFlowTarget = "online-bot"

export interface TestSuiteConfigSubmitPayload {
  creationMode: TestSuiteCreationMode
  section: TestSuiteConfigDrawerSection
  structure: TestStructure
  name: string
  promptId: string | null
  routingConfig: TestSuiteRoutingConfig | null
  targetType: FullFlowTarget
  targetId: string | null
  embeddingRequestUrl: string | null
  embeddingModelName: string | null
  onlineBotAgentId?: string
  onlineBotCustomerClient: string | null
  onlineBotEnvironment: "stg"
  onlineBotLivechatModel: string | null
  onlineBotBaseUrl: string | null
  caseCount: number
  conversationMode: TestConversationMode
  minTurns: number | null
  maxTurns: number | null
  generationSourceIds: string[]
  conversationIds?: string[]
}

interface TestSuiteConfigDrawerProps {
  open: boolean
  section: TestSuiteConfigDrawerSection
  prompts: Array<{ id: string; title: string }>
  projectId: string | null
  businessRules: SavedBusinessRules | null
  businessRulesLoading: boolean
  businessRulesLoadError: unknown
  documents: Array<{ id: string; name: string }>
  customerKey: string
  onBind: (customerKey: string) => Promise<void>
  onClose: () => void
  onSubmit: (payload: TestSuiteConfigSubmitPayload) => Promise<void>
}

function getDrawerTitle(section: TestSuiteConfigDrawerSection) {
  return section === "unit" ? "New Unit Test Suite" : "New End-to-End Test Suite"
}

function getDrawerDescription(section: TestSuiteConfigDrawerSection) {
  return section === "unit"
    ? "Configure the test target, case scope, and generation sources."
    : "Configure the business flow, conversation scope, and case generation sources."
}

function parseConversationIdsInput(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\s,\uFF0C;\uFF1B]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
}

export function TestSuiteConfigDrawer({
  open,
  ...props
}: TestSuiteConfigDrawerProps) {
  if (!open) {
    return null
  }

  return <TestSuiteConfigDrawerContent open={open} {...props} />
}

function TestSuiteConfigDrawerContent({
  open,
  section,
  projectId,
  businessRules,
  businessRulesLoading,
  businessRulesLoadError,
  documents,
  prompts,
  customerKey,
  onBind,
  onClose,
  onSubmit,
}: TestSuiteConfigDrawerProps) {
  const [creationMode, setCreationMode] = useState<TestSuiteCreationMode>("llm")
  const [suiteName, setSuiteName] = useState("")
  const [conversationIdsText, setConversationIdsText] = useState("")
  const onlineBotBaseUrl = ""
  const [caseCount, setCaseCount] = useState("10")
  const [binding, setBinding] = useState(customerKey)
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([])
  const [agentId, setAgentId] = useState("")
  useEffect(() => {
    if (!projectId) return
    let current = true
    testSuitesApi.listLiveKitAgents(projectId)
      .then(data => { if (current) setAgents(data) })
      .catch(cause => { if (current) setError(cause.message) })
    return () => { current = false }
  }, [projectId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [conversationMode, setConversationMode] = useState<TestConversationMode>("single-turn")
  const [minTurns, setMinTurns] = useState("2")
  const [maxTurns, setMaxTurns] = useState("4")
  const [generationSourcePickerOpen, setGenerationSourcePickerOpen] = useState(false)
  const [generationSourceQuery, setGenerationSourceQuery] = useState("")
  const { options: generationSourceOptions, businessRulesState } = useMemo(
    () => buildGenerationSourceOptions({
      projectId,
      documents,
      prompts,
      businessRules,
      businessRulesLoading,
      businessRulesLoadError,
    }),
    [
      businessRules,
      businessRulesLoadError,
      businessRulesLoading,
      prompts,
      documents,
      projectId,
    ],
  )
  const [generationSourceIds, setGenerationSourceIds] = useState<string[]>([])
  const autoIncludeBusinessRules = section === "full-flow" && creationMode === "llm"
  const lockedRulesId = autoIncludeBusinessRules && businessRulesState.status === "available"
    ? businessRulesState.option.id
    : null
  const generationSourceOptionIdsKey = generationSourceOptions
    .map((option) => option.id)
    .join("\u0000")
  const [previousGenerationSourceOptionIdsKey, setPreviousGenerationSourceOptionIdsKey] = useState(
    generationSourceOptionIdsKey,
  )

  if (previousGenerationSourceOptionIdsKey !== generationSourceOptionIdsKey) {
    setPreviousGenerationSourceOptionIdsKey(generationSourceOptionIdsKey)
    setGenerationSourceIds((current) =>
      reconcileGenerationSourceIds(current, generationSourceOptions),
    )
  }

  const effectiveGenerationSourceIds = useMemo(
    () => {
      const selected = reconcileGenerationSourceIds(generationSourceIds, generationSourceOptions)
      return lockedRulesId && !selected.includes(lockedRulesId) ? [...selected, lockedRulesId] : selected
    },
    [generationSourceIds, generationSourceOptions, lockedRulesId],
  )
  const structure: TestStructure = "single"

  const numericCaseCount = Number(caseCount)
  const numericMinTurns = Number.parseInt(minTurns, 10)
  const numericMaxTurns = Number.parseInt(maxTurns, 10)
  const needsTurnRange = conversationMode === "multi-turn"
  const conversationIds = useMemo(() => parseConversationIdsInput(conversationIdsText), [conversationIdsText])

  const isBaseValid =
    Number.isSafeInteger(numericCaseCount) &&
    numericCaseCount > 0 &&
    effectiveGenerationSourceIds.length > 0 &&
    (!needsTurnRange ||
      (Number.isFinite(numericMinTurns) &&
        Number.isFinite(numericMaxTurns) &&
        numericMinTurns > 1 &&
        numericMaxTurns >= numericMinTurns))

  const selectedGenerationSources = generationSourceOptions.filter((option) =>
    effectiveGenerationSourceIds.includes(option.id)
  )
  const filteredGenerationSourceOptions = generationSourceOptions.filter((option) =>
    option.label.toLowerCase().includes(generationSourceQuery.trim().toLowerCase())
  )
  const filteredKnowledgeSources = filteredGenerationSourceOptions.filter((option) => option.group === "知识库")
  const filteredBusinessRulesSources = filteredGenerationSourceOptions.filter(
    (option) => option.group === "业务规则",
  )
  const generationSourceSummary =
    selectedGenerationSources.length === 0
      ? "No sources selected"
      : selectedGenerationSources.length === 1
        ? `Selected: ${selectedGenerationSources[0]?.label ?? "1 source"}`
        : `${selectedGenerationSources.length} sources selected`

  function toggleGenerationSource(optionId: string) {
    if (optionId === lockedRulesId) return
    setGenerationSourceIds((current) => {
      const effectiveCurrent = reconcileGenerationSourceIds(current, generationSourceOptions)
      return effectiveCurrent.includes(optionId)
        ? effectiveCurrent.filter((currentId) => currentId !== optionId)
        : [...effectiveCurrent, optionId]
    })
  }

  const canSubmit = !!projectId && (!!customerKey || !!agentId) && !busy &&
    (creationMode === "manual"
      ? suiteName.trim().length > 0
      : creationMode === "conversation"
        ? suiteName.trim().length > 0 && conversationIds.length > 0
        : isBaseValid)

  async function submit(action: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save. Please retry.")
    } finally {
      setBusy(false)
    }
  }

  function handleSubmit() {
    if (!canSubmit) return
    void submit(() => onSubmit({
      creationMode,
      section,
      structure,
      name: suiteName.trim() || "Online Bot Full-flow Test Suite",
      promptId: null,
      routingConfig: null,
      targetType: "online-bot" satisfies FullFlowTarget,
      targetId: null,
      embeddingRequestUrl: null,
      embeddingModelName: null,
      onlineBotAgentId: agentId || undefined,
      onlineBotCustomerClient: null,
      onlineBotEnvironment: "stg",
      onlineBotLivechatModel: null,
      onlineBotBaseUrl,
      caseCount: Number.isFinite(numericCaseCount) ? numericCaseCount : 0,
      conversationMode,
      minTurns: needsTurnRange ? numericMinTurns : null,
      maxTurns: needsTurnRange ? numericMaxTurns : null,
      generationSourceIds: effectiveGenerationSourceIds,
      conversationIds,
    }))
  }

  return (
    <>
      <div
        className={cn(
          "fixed inset-0 z-40 bg-black/10 transition-opacity",
          open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        )}
        onClick={onClose}
      />

      <aside
        className={cn(
          "fixed right-0 bottom-0 top-[52px] z-50 flex w-[min(720px,100vw)] flex-col border-l border-zinc-200 bg-white shadow-2xl transition-transform duration-200",
          open ? "translate-x-0" : "translate-x-full"
        )}
      >
        <div className="flex items-start gap-3 border-b border-zinc-200 px-6 py-5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold text-zinc-950">{getDrawerTitle(section)}</p>
            <p className="mt-1 text-sm text-zinc-500">{getDrawerDescription(section)}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
            aria-label="Close test suite configuration"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="space-y-6">
            <div className="space-y-3">
              <label className="text-sm font-medium">Creation Method</label>
              <div className="grid gap-2 md:grid-cols-3">
                <button
                  type="button"
                  onClick={() => setCreationMode("llm")}
                  className={cn(
                    "rounded-lg border px-3 py-3 text-left text-sm transition-colors",
                    creationMode === "llm"
                      ? "border-zinc-400 bg-zinc-50 text-zinc-950"
                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300"
                  )}
                >
                  <span className="font-medium">Generate Cases with LLM</span>
                  <span className="mt-1 block text-xs text-zinc-500">Automatically generate test cases from sources.</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreationMode("manual")}
                  className={cn(
                    "rounded-lg border px-3 py-3 text-left text-sm transition-colors",
                    creationMode === "manual"
                      ? "border-zinc-400 bg-zinc-50 text-zinc-950"
                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300"
                  )}
                >
                  <span className="font-medium">Create Cases Manually</span>
                  <span className="mt-1 block text-xs text-zinc-500">Create an empty test suite first, then enter cases manually.</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreationMode("conversation")}
                  className={cn(
                    "rounded-lg border px-3 py-3 text-left text-sm transition-colors",
                    creationMode === "conversation"
                      ? "border-zinc-400 bg-zinc-50 text-zinc-950"
                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300"
                  )}
                >
                  <span className="font-medium">Import from CID</span>
                  <span className="mt-1 block text-xs text-zinc-500">Each CID becomes one test case.</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
                <label className="text-sm font-medium">Test Suite Name</label>
                <Input
                  value={suiteName}
                  onChange={(event) => setSuiteName(event.target.value)}
                  placeholder="Enter test suite name"
                />
            </div>

            {creationMode === "conversation" ? (
              <div className="space-y-2">
                <label className="text-sm font-medium">CID List <span className="text-destructive">*</span></label>
                <Textarea
                  value={conversationIdsText}
                  onChange={(event) => setConversationIdsText(event.target.value)}
                  placeholder="Enter one CID per line"
                  className="min-h-32 resize-y"
                />
                <p className="text-xs text-zinc-500">
                  {conversationIds.length} CIDs detected. Import reads user messages from the production conversation service. Each CID creates one test case.
                </p>
              </div>
            ) : null}

            <div className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
              <div>
                <p className="text-sm font-medium">Current Bot</p>
                {agents.length > 0 && (
                  <select className="mt-2 w-full rounded-md border p-2 text-sm" aria-label="Online Bot"
                    value={agentId} onChange={event => setAgentId(event.target.value)}>
                    <option value="">CDM4O · STG</option>
                    {agents.map(agent => <option key={agent.id} value={agent.id}>LiveKit Cloud · {agent.name}</option>)}
                  </select>
                )}
                {!agentId && <p className="mt-1 text-xs text-zinc-500">
                  CDM4O · STG · {customerKey || "Bind this project to a customer before creating a test suite."}
                </p>}
                {!agentId && !customerKey && (
                  <div className="mt-2 flex gap-2">
                    <Input aria-label="Customer key" placeholder="Customer key" value={binding}
                      onChange={event => setBinding(event.target.value)} />
                    <Button type="button" variant="outline" disabled={busy || !/^[a-zA-Z0-9_-]+$/.test(binding.trim())}
                      onClick={() => void submit(() => onBind(binding.trim()))}>Bind to Project</Button>
                  </div>
                )}
              </div>
            </div>

            {creationMode === "llm" ? (
              <>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Test Case Count</label>
                  <Input
                    type="number"
                    min={1}
                    value={Number.isFinite(numericCaseCount) ? String(numericCaseCount) : caseCount}
                    onChange={(event) => setCaseCount(event.target.value)}
                    placeholder="Enter test case count"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-medium">Test Case Format</label>
                  <Select
                    value={conversationMode}
                    onValueChange={(value) => setConversationMode(value as TestConversationMode)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select test case format" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="single-turn">Single-turn Conversation</SelectItem>
                      <SelectItem value="multi-turn">Multi-turn Conversation</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {needsTurnRange ? (
                  <div className="space-y-2">
                    <label className="text-sm font-medium">Conversation Turn Range</label>
                    <div className="grid gap-3 md:grid-cols-2">
                      <Input
                        type="number"
                        min="2"
                        value={minTurns}
                        onChange={(event) => setMinTurns(event.target.value)}
                        placeholder="Minimum turns"
                      />
                      <Input
                        type="number"
                        min="2"
                        value={maxTurns}
                        onChange={(event) => setMaxTurns(event.target.value)}
                        placeholder="Maximum turns"
                      />
                    </div>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <label className="text-sm font-medium">Test Case Generation Sources</label>
                  <div className="rounded-lg border border-zinc-200 bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-zinc-950">{generationSourceSummary}</p>
                        <p className="mt-1 text-xs text-zinc-500">{autoIncludeBusinessRules ? "Select documents or prompts from this project. Saved business rules are included automatically." : "Knowledge Base and saved Business Rules can be selected together."}</p>
                      </div>
                      <Button type="button" variant="outline" onClick={() => setGenerationSourcePickerOpen(true)}>
                        Select Sources
                      </Button>
                    </div>

                    {selectedGenerationSources.length > 0 ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {selectedGenerationSources.slice(0, 4).map((option) => (
                          <span
                            key={option.id}
                            className="inline-flex items-center rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs text-zinc-600"
                          >
                            {option.label}
                          </span>
                        ))}
                        {selectedGenerationSources.length > 4 ? (
                          <span className="inline-flex items-center rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs text-zinc-600">
                            +{selectedGenerationSources.length - 4}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>

        <div className="border-t border-zinc-200 px-6 py-4">
          {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={handleSubmit} disabled={!canSubmit}>
              {creationMode === "manual"
                ? "Create Test Suite"
                : creationMode === "conversation"
                  ? "Import Test Suite"
                  : "Generate Test Suite"}
            </Button>
          </div>
        </div>
      </aside>

      <Dialog open={generationSourcePickerOpen} onOpenChange={setGenerationSourcePickerOpen}>
        <DialogContent className="max-w-2xl p-0 sm:max-w-2xl" showCloseButton={false}>
          <DialogHeader className="border-b border-zinc-200 px-6 py-5">
            <DialogTitle>Select Test Case Generation Sources</DialogTitle>
            <DialogDescription>{autoIncludeBusinessRules ? "Saved business rules are included automatically. Select documents or prompts for additional context." : "Knowledge Base and saved Business Rules can be selected together. Search and select in bulk."}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 px-6 py-5">
            <Input
              value={generationSourceQuery}
              onChange={(event) => setGenerationSourceQuery(event.target.value)}
              placeholder="Search documents, prompts or business rules"
            />

            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="text-zinc-500">{generationSourceSummary}</span>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setGenerationSourceIds([])}>
                  Clear
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setGenerationSourceIds(
                      filteredGenerationSourceOptions.map((option) => option.id)
                    )
                  }
                >
                  Select All Current Results
                </Button>
              </div>
            </div>

            <div className="max-h-[420px] space-y-5 overflow-y-auto pr-1">
              <div className="space-y-2">
                <p className="text-sm font-medium text-zinc-950">Documents and Prompts</p>
                <div className="space-y-2">
                  {filteredKnowledgeSources.length > 0 ? (
                    filteredKnowledgeSources.map((option) => {
                      const selected = effectiveGenerationSourceIds.includes(option.id)
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => toggleGenerationSource(option.id)}
                          className={cn(
                            "flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                            selected
                              ? "border-zinc-300 bg-zinc-50 text-zinc-950"
                              : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
                          )}
                        >
                          <span className="truncate">{option.label}</span>
                          <span
                            className={cn(
                              "ml-3 flex size-5 shrink-0 items-center justify-center rounded border",
                              selected
                                ? "border-zinc-950 bg-zinc-950 text-white"
                                : "border-zinc-300 bg-white text-transparent"
                            )}
                            aria-hidden="true"
                          >
                            <Check className="size-3.5" />
                          </span>
                        </button>
                      )
                    })
                  ) : (
                    <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-sm text-zinc-500">
                      No matching project documents or prompts.
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium text-zinc-950">Business Rules</p>
                <div className="space-y-2">
                  {businessRulesState.status === "loading" ? (
                    <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-sm text-zinc-500">
                      Loading saved Business Rules…
                    </div>
                  ) : businessRulesState.status === "error" ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-700">
                      <span>{businessRulesState.message}</span>
                      <Button type="button" variant="outline" size="sm" onClick={onClose}>
                        Close
                      </Button>
                    </div>
                  ) : businessRulesState.status === "empty" ? (
                    <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-sm text-zinc-500">
                      To include business rules, upload business-rules.md or 业务规则.md in the project document library.
                    </div>
                  ) : filteredBusinessRulesSources.length > 0 ? (
                    filteredBusinessRulesSources.map((option) => {
                      const selected = effectiveGenerationSourceIds.includes(option.id)
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => toggleGenerationSource(option.id)}
                          disabled={option.id === lockedRulesId}
                          className={cn(
                            "flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                            selected
                              ? "border-zinc-300 bg-zinc-50 text-zinc-950"
                              : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
                          )}
                        >
                          <span className="truncate">{option.label}</span>
                          <span
                            className={cn(
                              "ml-3 flex size-5 shrink-0 items-center justify-center rounded border",
                              selected
                                ? "border-zinc-950 bg-zinc-950 text-white"
                                : "border-zinc-300 bg-white text-transparent"
                            )}
                            aria-hidden="true"
                          >
                            <Check className="size-3.5" />
                          </span>
                        </button>
                      )
                    })
                  ) : (
                    <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-sm text-zinc-500">
                      No matching Business Rules found.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <DialogFooter className="border-t border-zinc-200 px-6 py-4">
            <Button type="button" variant="outline" onClick={() => setGenerationSourcePickerOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
