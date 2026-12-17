"use client"

import { Fragment } from "react"
import { Search, Tags } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { ConversationTurn, SourceReference } from "./conversation-output"

interface ConversationPanelProps {
  title: string
  turns: ConversationTurn[]
  showIntentBadges?: boolean
  roleLabels?: Partial<Record<ConversationTurn["role"], string>>
  canOpenRagRecall?: (turn: ConversationTurn) => boolean
  getRagRecallStatus?: (turn: ConversationTurn, index: number) => "yes" | "no" | "loading" | null
  onOpenRagRecall?: (turn: ConversationTurn) => void
  canAddKnowledgeVariant?: (turn: ConversationTurn, index: number) => boolean
  onAddKnowledgeVariant?: (turn: ConversationTurn, index: number) => void
}

function getTurnSourceReferences(turn: ConversationTurn): SourceReference[] {
  if (turn.sourceReferences) {
    return turn.sourceReferences
  }
  if (!turn.sourceName) {
    return []
  }
  return [
    {
      name: turn.sourceName,
      ...(turn.sourceQuestion ? { question: turn.sourceQuestion } : {}),
    },
  ]
}

function hasTurnBadges(turn: ConversationTurn, showIntentBadges: boolean): boolean {
  return (
    Boolean(turn.initialMessage) ||
    getTurnSourceReferences(turn).length > 0 ||
    Boolean(turn.ruleNames?.length) ||
    Boolean(showIntentBadges && turn.role === "assistant" && turn.intent) ||
    Boolean(turn.role === "assistant" && turn.stageName) ||
    Boolean(turn.role === "assistant" && turn.masterQuestion)
  )
}

export function ConversationPanel({
  title,
  turns,
  showIntentBadges = false,
  roleLabels,
  canOpenRagRecall,
  getRagRecallStatus,
  onOpenRagRecall,
  canAddKnowledgeVariant,
  onAddKnowledgeVariant,
}: ConversationPanelProps) {
  if (turns.length === 0) {
    return null
  }

  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground mb-1">{title}</p>
      <div className="rounded border bg-muted/20 divide-y">
        {turns.map((turn, idx) => {
          const showRagRecallAction = Boolean(canOpenRagRecall?.(turn))
          const ragRecallStatus = showRagRecallAction ? getRagRecallStatus?.(turn, idx) ?? null : null
          const showKnowledgeVariantAction = Boolean(ragRecallStatus === "no" && canAddKnowledgeVariant?.(turn, idx))
          return (
            <div key={idx} className="p-2">
              <span
                className={`inline-block text-xs font-medium rounded px-1.5 py-0.5 mb-1 ${
                  turn.role === "user"
                    ? "text-blue-700 bg-blue-100 dark:text-blue-300 dark:bg-blue-900/40"
                    : "text-emerald-700 bg-emerald-100 dark:text-emerald-300 dark:bg-emerald-900/40"
              }`}
            >
                {roleLabels?.[turn.role] ?? (turn.role === "user" ? "User" : "Assistant")}
              </span>
              {hasTurnBadges(turn, showIntentBadges) && (
                <div
                  data-testid="conversation-turn-badges"
                  className="mb-2 flex max-w-full flex-wrap items-start gap-2"
                >
                  {turn.initialMessage && (
                    <Badge
                      variant="outline"
                      className="border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                    >
                      Bot opening
                    </Badge>
                  )}
                  {getTurnSourceReferences(turn).map((sourceReference, sourceIndex) => (
                    <Fragment key={`${sourceReference.name}-${sourceReference.question ?? ""}-${sourceIndex}`}>
                      <Badge
                        variant="outline"
                        className="border-violet-200 bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-800"
                      >
                        Source: {sourceReference.name}
                      </Badge>
                      {sourceReference.question && (
                        <Badge
                          variant="outline"
                          className="max-w-full whitespace-normal break-words border-zinc-200 bg-white px-2.5 py-1 text-left text-[11px] font-semibold leading-snug text-zinc-700"
                        >
                          Q: {sourceReference.question}
                        </Badge>
                      )}
                    </Fragment>
                  ))}
                  {turn.role === "assistant" &&
                    turn.ruleNames?.map((ruleName) => (
                      <Badge
                        key={ruleName}
                        variant="outline"
                        className="max-w-full whitespace-normal break-words border-fuchsia-200 bg-fuchsia-50 px-2.5 py-1 text-left text-[11px] font-semibold leading-snug text-fuchsia-800"
                      >
                        Rule: {ruleName}
                      </Badge>
                    ))}
                  {showIntentBadges && turn.role === "assistant" && turn.intent && (
                    <Badge
                      variant="secondary"
                      className="bg-amber-100 text-amber-900 border border-amber-200 px-2.5 py-1 text-[11px] font-semibold tracking-[0.02em]"
                    >
                      {turn.intent}
                    </Badge>
                  )}
                  {turn.role === "assistant" && turn.stageName && (
                    <Badge
                      variant="outline"
                      className="max-w-full whitespace-normal break-words border-sky-200 bg-sky-50 px-2.5 py-1 text-left text-[11px] font-semibold leading-snug text-sky-800"
                    >
                      Stage: {turn.stageName}
                    </Badge>
                  )}
                  {turn.role === "assistant" && turn.masterQuestion && (
                    <Badge
                      variant="outline"
                      className="max-w-full whitespace-normal break-words border-emerald-200 bg-emerald-50 px-2.5 py-1 text-left text-[11px] font-semibold leading-snug text-emerald-800"
                    >
                      Master_Question: {turn.masterQuestion}
                    </Badge>
                  )}
                  {showRagRecallAction && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-xs"
                      aria-label="View RAG Recall"
                      className="border-sky-200 bg-white text-sky-700 hover:bg-sky-50 hover:text-sky-800"
                      onClick={() => onOpenRagRecall?.(turn)}
                    >
                      <Search className="size-3" />
                    </Button>
                  )}
                  {ragRecallStatus && (
                    <Badge
                      variant="outline"
                      className={[
                        "px-2.5 py-1 text-[11px] font-semibold",
                        ragRecallStatus === "yes"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : ragRecallStatus === "no"
                            ? "border-rose-200 bg-rose-50 text-rose-700"
                            : "border-zinc-200 bg-zinc-50 text-zinc-600",
                      ].join(" ")}
                    >
                      Recall: {ragRecallStatus === "yes" ? "Yes" : ragRecallStatus === "no" ? "No" : "..."}
                    </Badge>
                  )}
                  {showKnowledgeVariantAction && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-xs"
                      aria-label="Add as question variant"
                      title="Add as question variant"
                      className="border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800"
                      onClick={() => onAddKnowledgeVariant?.(turn, idx)}
                    >
                      <Tags className="size-3" />
                    </Button>
                  )}
                </div>
              )}
              <p
                data-testid="conversation-turn-content"
                className="w-full text-sm whitespace-pre-wrap break-words"
              >
                {turn.content}
              </p>
            </div>
          )
        })}
      </div>
    </div>
  )
}
