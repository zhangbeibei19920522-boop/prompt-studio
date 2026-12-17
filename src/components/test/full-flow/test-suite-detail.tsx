"use client"

import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react"
import { ChevronDown, ChevronRight, Download, Loader2, Play, Plus } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { testCasesApi, testRunsApi, testSuitesApi } from "@/lib/utils/api-client"
import { exportTestRunHTML } from "@/lib/utils/pdf-export"
import { streamTestRun } from "@/lib/utils/sse-client"
import type { TestCase, TestCaseResult, TestRun, TestSuite } from "@/types/database"
import { TestCaseEditor } from "./test-case-editor"
import { ConversationPanel } from "./conversation-panel"
import { parseConversationOutput, parseExpectedConversationOutput, prependOnlineBotInitialMessages } from "./conversation-output"

interface Props {
  suite: TestSuite
  cases: TestCase[]
  latestRun: TestRun | null
  autoOpenAddCase: boolean
  onChange: () => void
  onCases: (items: TestCase[]) => void
}

type CaseDraft = Parameters<ComponentProps<typeof TestCaseEditor>["onSave"]>[0]

function getModel(item: TestCase) {
  const model = item.metadata?.onlineBotLivechatModel
  return typeof model === "string" ? model : ""
}

function ResultCard({ item, result, review, rerun, edit, remove, busy }: {
  item: TestCase
  result?: TestCaseResult
  review?: (passed: boolean) => void
  rerun?: () => void
  edit?: () => void
  remove?: () => void
  busy: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const pending = result?.reviewStatus === "pending"
  const expected = prependOnlineBotInitialMessages(
    parseExpectedConversationOutput(item.input, item.expectedOutput), item.metadata,
  )
  const actual = result ? parseConversationOutput(result.actualOutput, item.input, result) : []
  return (
    <Card className="gap-0 py-0">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
        className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm">
        {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
        {getModel(item) && <Badge variant="outline">{getModel(item)}</Badge>}
        {result && <Badge variant={pending || result.passed ? "secondary" : "destructive"}>
          {pending ? "Pending Review" : result.passed ? "Passed" : "Failed"}
        </Badge>}
      </button>
      {expanded && (
        <CardContent className="space-y-3 px-4 pb-4">
          {result?.cid && <p className="text-xs text-muted-foreground">CID · {result.cid}</p>}
          <div className={expected.length && actual.length ? "grid gap-3 md:grid-cols-2" : "space-y-3"}>
            {expected.length > 0
              ? <ConversationPanel title="Expected Conversation" turns={expected} showIntentBadges />
              : <p className="whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">{item.input}</p>}
            {actual.length > 0 && <ConversationPanel title="Bot Reply" turns={actual} showIntentBadges />}
          </div>
          {result && !pending && <p className="whitespace-pre-wrap text-sm">{result.reason}</p>}
          {review && result && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-zinc-50 p-3">
              <p className="mr-auto text-xs font-medium text-zinc-600">Manual Review</p>
              <Button size="sm" variant={!pending && result.passed ? "default" : "outline"} disabled={busy}
                onClick={() => review(true)}>Passed</Button>
              <Button size="sm" variant={!pending && !result.passed ? "destructive" : "outline"} disabled={busy}
                onClick={() => review(false)}>Failed</Button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            {rerun && <Button variant="outline" size="sm" onClick={rerun} disabled={busy}>Rerun Case</Button>}
            {edit && <Button variant="outline" size="sm" onClick={edit} disabled={busy}>Edit</Button>}
            {remove && <Button variant="destructive" size="sm" onClick={remove} disabled={busy}>Delete</Button>}
          </div>
        </CardContent>
      )}
    </Card>
  )
}

export function FullFlowDetail({ suite, cases, latestRun, autoOpenAddCase, onChange, onCases }: Props) {
  const [adding, setAdding] = useState(autoOpenAddCase)
  const [editing, setEditing] = useState<string | null>(null)
  const [runs, setRuns] = useState<TestRun[]>(latestRun ? [latestRun] : [])
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState("")
  const [error, setError] = useState("")
  const alive = useRef(true)
  const loadId = useRef(0)
  const latest = runs[0]
  const active = running || suite.status === "running" || latest?.status === "running"
  const locked = busy || active

  const loadRuns = useCallback(async () => {
    const id = ++loadId.current
    const next = await testRunsApi.listBySuite(suite.id)
    if (alive.current && id === loadId.current) setRuns(next)
  }, [suite.id])

  useEffect(() => {
    alive.current = true
    const load = () => loadRuns().catch(cause => setError(String(cause)))
    void load()
    const timer = active ? window.setInterval(load, 2500) : undefined
    return () => {
      alive.current = false
      window.clearInterval(timer)
    }
  }, [loadRuns, active])

  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The operation failed. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  async function refreshCases() {
    const items = await testCasesApi.listBySuite(suite.id)
    if (alive.current) onCases(items)
  }

  function save(data: CaseDraft, item?: TestCase) {
    if (locked) return
    void perform(async () => {
      const { onlineBotLivechatModel, ...fields } = data
      const payload = {
        ...fields, expectedOutput: data.expectedOutput ?? "",
        metadata: { ...item?.metadata, onlineBotLivechatModel: onlineBotLivechatModel ?? "" },
      }
      if (item) await testCasesApi.update(item.id, payload)
      else await testCasesApi.create(suite.id, payload)
      setAdding(false)
      setEditing(null)
      await refreshCases()
    })
  }

  function run(caseId?: string) {
    if (locked) return
    void perform(async () => {
      setRunning(true)
      setProgress("Starting…")
      let count = 0
      let total = caseId ? 1 : cases.length
      try {
        for await (const event of streamTestRun(suite.id, null, { caseId })) {
          if (event.type === "test-start") {
            total = event.data.totalCases
            onChange()
          }
          if (event.type === "test-case-start") setProgress("Running " + (count + 1) + "/" + total)
          if (event.type === "test-case-done") count++
          if (event.type === "eval-start") setProgress("Evaluating…")
          if (event.type === "test-error") setError(event.data.error)
        }
      } finally {
        setRunning(false)
        setProgress("")
        if (alive.current) {
          onChange()
          await loadRuns()
        }
      }
    })
  }

  function review(record: TestRun, item: TestCase) {
    if (record.status !== "completed") return undefined
    return (passed: boolean) => void perform(async () => {
      await testRunsApi.markCaseResult(record.id, { caseId: item.id, passed })
      await loadRuns()
    })
  }

  function editor(item?: TestCase) {
    return (
      <fieldset key={item?.id ?? "new"} disabled={locked}>
        <TestCaseEditor lineInputMode showExpectedOutput showContext={false} showOnlineBotModel={suite.config.onlineBotRuntime !== "livekit-cloud"}
          initialData={item ? { ...item, onlineBotLivechatModel: getModel(item) } : undefined}
          onSave={data => save(data, item)}
          onCancel={() => { setEditing(null); setAdding(false) }} />
      </fieldset>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="truncate text-xl font-semibold">{suite.name}</h2>
        <Badge variant="secondary">{suite.status}</Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          {suite.status === "draft" && (
            <Button size="sm" disabled={locked || !cases.length} onClick={() => void perform(async () => {
              await testSuitesApi.update(suite.id, { status: "ready" })
              onChange()
            })}>Confirm Test Suite</Button>
          )}
          {active ? (
            <Button variant="outline" size="sm" onClick={() => void perform(async () => {
              await testSuitesApi.stopRun(suite.id)
              onChange()
              await loadRuns()
            })}>Stop Test</Button>
          ) : (
            <Button size="sm" disabled={locked || !cases.length || adding || !!editing} onClick={() => run()}>
              <Play className="size-4" />Run Test
            </Button>
          )}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{suite.config.onlineBotRuntime === "livekit-cloud"
        ? "LiveKit Cloud · " + suite.config.onlineBotAgentName
        : "Online Bot (STG) · " + suite.config.onlineBotCustomerClient} · {suite.description}</p>
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {active && <p className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" />{progress || "Running…"}</p>}
      <Tabs defaultValue="current">
        <TabsList>
          <TabsTrigger value="current">Test Results</TabsTrigger>
          <TabsTrigger value="history">History ({runs.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="current" className="mt-3 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Test Cases ({cases.length})</h3>
            <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" disabled={locked || adding || !!editing}
              onClick={() => setAdding(true)}><Plus className="size-3" />Add Case</Button>
          </div>
          {!cases.length && !adding && (
            <div className="rounded-lg border border-dashed border-zinc-300 bg-zinc-50 p-5 text-sm text-zinc-600">
              <p className="font-medium text-zinc-900">This test suite has no test cases yet.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => setAdding(true)}>
                <Plus className="size-3" />Add First Case
              </Button>
            </div>
          )}
          {cases.map(item => {
            if (editing === item.id) return editor(item)
            const record = runs.find(entry => entry.results.some(result => result.testCaseId === item.id))
            const result = record?.results.find(entry => entry.testCaseId === item.id)
            return <ResultCard key={item.id} item={item} result={result} busy={locked || adding || !!editing}
              review={record && review(record, item)} rerun={result && (() => run(item.id))}
              edit={() => setEditing(item.id)} remove={() => {
                if (window.confirm("Delete this test case?")) void perform(async () => {
                  await testCasesApi.delete(item.id)
                  await refreshCases()
                })
              }} />
          })}
          {adding && editor()}
        </TabsContent>
        <TabsContent value="history" className="mt-3 space-y-3">
          {runs.length === 0 && <p className="text-sm text-muted-foreground">No test runs yet.</p>}
          {runs.map(record => (
            <details key={record.id} className="space-y-3 rounded-lg border p-4">
              <summary className="cursor-pointer text-sm">
                {new Date(record.startedAt).toLocaleString()} · {record.status} · {record.report?.summary ?? record.results.length + " results"}
              </summary>
              <Button variant="outline" size="sm" disabled={locked || !record.results.length} onClick={() => void perform(() =>
                exportTestRunHTML({ suiteName: suite.name, testRun: record,
                  testCases: record.results.flatMap(result => {
                    const saved = result.testCaseSnapshot ?? cases.find(item => item.id === result.testCaseId)
                    return saved ? [saved] : []
                  }) })
              )}><Download className="size-4" />Export HTML</Button>
              {record.results.map(result => {
                const item = result.testCaseSnapshot ?? cases.find(entry => entry.id === result.testCaseId)
                return item
                  ? <ResultCard key={item.id} item={item} result={result} busy={locked} review={review(record, item)} />
                  : <p key={result.testCaseId} className="whitespace-pre-wrap text-sm">{result.actualOutput}</p>
              })}
            </details>
          ))}
        </TabsContent>
      </Tabs>
    </div>
  )
}
