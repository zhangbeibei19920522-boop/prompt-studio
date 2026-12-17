"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

interface TestCaseEditorProps {
  initialData?: {
    title: string
    context: string
    input: string
    expectedIntent?: string | null
    expectedOutput?: string
    onlineBotLivechatModel?: string
  }
  showExpectedIntent?: boolean
  showExpectedOutput?: boolean
  showContext?: boolean
  showOnlineBotModel?: boolean
  lineInputMode?: boolean
  onSave: (data: {
    title: string
    context: string
    input: string
    expectedIntent?: string | null
    expectedOutput?: string
    onlineBotLivechatModel?: string
  }) => void
  onCancel: () => void
}

export function normalizeLineInputToTranscript(value: string): string {
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  return lines.map((line) => `User: ${line}\nAssistant:`).join("\n")
}

export function formatTranscriptForLineInput(value: string): string {
  const userTurns = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.toLowerCase().startsWith("user:"))
    .map((line) => line.replace(/^user:\s*/i, "").trim())
    .filter(Boolean)

  return userTurns.length > 0 ? userTurns.join("\n") : value
}

export function getExpectedOutputForSave(input: {
  showExpectedOutput: boolean
  currentExpectedOutput: string
  initialExpectedOutput?: string
}): string {
  if (input.showExpectedOutput) {
    return input.currentExpectedOutput.trim()
  }
  return input.initialExpectedOutput ?? ""
}

export function TestCaseEditor({
  initialData,
  showExpectedIntent = false,
  showExpectedOutput = true,
  showContext = true,
  showOnlineBotModel = false,
  lineInputMode = false,
  onSave,
  onCancel,
}: TestCaseEditorProps) {
  const [title, setTitle] = useState(initialData?.title ?? "")
  const [context, setContext] = useState(initialData?.context ?? "")
  const [input, setInput] = useState(
    lineInputMode ? formatTranscriptForLineInput(initialData?.input ?? "") : initialData?.input ?? ""
  )
  const [expectedIntent, setExpectedIntent] = useState(initialData?.expectedIntent ?? "")
  const [expectedOutput, setExpectedOutput] = useState(initialData?.expectedOutput ?? "")
  const [onlineBotLivechatModel, setOnlineBotLivechatModel] = useState(initialData?.onlineBotLivechatModel ?? "")
  const isValid =
    title.trim().length > 0 &&
    input.trim().length > 0 &&
    (!showExpectedIntent || expectedIntent.trim().length > 0)

  function handleSave() {
    onSave({
      title: title.trim(),
      context: context.trim(),
      input: lineInputMode ? normalizeLineInputToTranscript(input) : input.trim(),
      expectedIntent: showExpectedIntent ? expectedIntent.trim() : null,
      expectedOutput: getExpectedOutputForSave({
        showExpectedOutput,
        currentExpectedOutput: expectedOutput,
        initialExpectedOutput: initialData?.expectedOutput,
      }),
      onlineBotLivechatModel: showOnlineBotModel ? onlineBotLivechatModel.trim() : undefined,
    })
  }

  return (
    <div className="space-y-4 rounded-lg border bg-card p-4">
      <div className="flex flex-col gap-2">
        <label className="text-sm font-medium" htmlFor="tc-title">
          Title <span className="text-destructive">*</span>
        </label>
        <Input
          id="tc-title"
          placeholder="Test case title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>

      {showContext ? (
        <div className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="tc-context">
            Context
          </label>
          <Textarea
            id="tc-context"
            placeholder="Optional test context"
            value={context}
            onChange={(e) => setContext(e.target.value)}
            rows={2}
            className="text-sm resize-none"
          />
        </div>
      ) : null}

      {showOnlineBotModel ? (
        <div className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="tc-online-model">
            Model <span className="text-xs font-normal text-muted-foreground">Optional</span>
          </label>
          <Input
            id="tc-online-model"
            placeholder="For example, 75u8qg; can be empty"
            value={onlineBotLivechatModel}
            onChange={(e) => setOnlineBotLivechatModel(e.target.value)}
          />
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <label className="text-sm font-medium" htmlFor="tc-input">
          {lineInputMode ? "User Inputs (one per line)" : "Input"} <span className="text-destructive">*</span>
        </label>
        <Textarea
          id="tc-input"
          placeholder={lineInputMode ? "Enter one user input per line. Multiple lines are sent to the bot as one conversation." : "Test input content"}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          rows={lineInputMode ? 5 : 3}
          className="text-sm resize-none"
        />
      </div>

      {showExpectedIntent && (
        <div className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="tc-expected-intent">
            Expected Intent <span className="text-destructive">*</span>
          </label>
          <Input
            id="tc-expected-intent"
            placeholder="For example, after_sale"
            value={expectedIntent}
            onChange={(e) => setExpectedIntent(e.target.value)}
          />
        </div>
      )}

      {showExpectedOutput ? (
        <div className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="tc-expected">
            Expected Output <span className="text-xs font-normal text-muted-foreground">Optional</span>
          </label>
          <Textarea
            id="tc-expected"
            placeholder="Optional. LLM-generated cases include expected replies automatically."
            value={expectedOutput}
            onChange={(e) => setExpectedOutput(e.target.value)}
            rows={3}
            className="text-sm resize-none"
          />
        </div>
      ) : null}

      <div className="flex gap-2 pt-1">
        <Button size="sm" onClick={handleSave} disabled={!isValid}>
          Save
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
