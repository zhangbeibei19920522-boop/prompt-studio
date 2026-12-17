export type GenerationSourceGroup = "知识库" | "业务规则"

export interface GenerationSourceOption {
  id: string
  label: string
  group: GenerationSourceGroup
}

export interface SavedBusinessRules {
  projectId: string
  id: string
  fileName: string
  content: string
  updatedAt?: string | null
}

export type BusinessRulesSourceState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "empty" }
  | { status: "available"; option: GenerationSourceOption }

interface BusinessRulesSourceStateInput {
  projectId: string | null
  businessRules: SavedBusinessRules | null
  businessRulesLoading: boolean
  businessRulesLoadError: unknown
}

export interface GenerationSourceOptionsInput extends BusinessRulesSourceStateInput {
  documents: Array<{ id: string; name: string }>
  prompts: Array<{ id: string; title: string }>
}

export interface GenerationSourceOptionsResult {
  options: GenerationSourceOption[]
  businessRulesState: BusinessRulesSourceState
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === "string" && error.trim()) return error.trim()
  return "读取业务规则失败"
}

export function buildBusinessRulesSourceState({
  projectId,
  businessRules,
  businessRulesLoading,
  businessRulesLoadError,
}: BusinessRulesSourceStateInput): BusinessRulesSourceState {
  if (businessRulesLoading) return { status: "loading" }
  if (businessRulesLoadError !== null && businessRulesLoadError !== undefined) {
    return { status: "error", message: getErrorMessage(businessRulesLoadError) }
  }

  if (
    !projectId ||
    !businessRules ||
    businessRules.projectId !== projectId ||
    !businessRules.content.trim()
  ) {
    return { status: "empty" }
  }

  return {
    status: "available",
    option: {
      id: "document:" + businessRules.id,
      label: businessRules.fileName.trim() || "business-rules.md",
      group: "业务规则",
    },
  }
}

export function buildGenerationSourceOptions({
  projectId,
  documents,
  prompts,
  businessRules,
  businessRulesLoading,
  businessRulesLoadError,
}: GenerationSourceOptionsInput): GenerationSourceOptionsResult {
  const businessRulesState = buildBusinessRulesSourceState({
    projectId,
    businessRules,
    businessRulesLoading,
    businessRulesLoadError,
  })
  const candidates: GenerationSourceOption[] = [
    ...documents.filter(doc => doc.id !== businessRules?.id).map(doc => ({
      id: "document:" + doc.id,
      label: doc.name,
      group: "知识库" as const,
    })),
    ...prompts.map(prompt => ({
      id: "prompt:" + prompt.id,
      label: "Prompt · " + prompt.title,
      group: "知识库" as const,
    })),
    ...(businessRulesState.status === "available" ? [businessRulesState.option] : []),
  ]
  const seenIds = new Set<string>()

  return {
    options: candidates.filter((option) => {
      if (seenIds.has(option.id)) return false
      seenIds.add(option.id)
      return true
    }),
    businessRulesState,
  }
}

export function reconcileGenerationSourceIds(
  selectedIds: string[],
  availableOptions: ReadonlyArray<Pick<GenerationSourceOption, "id">>,
) {
  const availableIds = new Set(availableOptions.map((option) => option.id))
  const seenIds = new Set<string>()

  const reconciledIds = selectedIds.filter((id) => {
    if (!availableIds.has(id) || seenIds.has(id)) return false
    seenIds.add(id)
    return true
  })

  return reconciledIds.length === selectedIds.length
    ? selectedIds
    : reconciledIds
}
