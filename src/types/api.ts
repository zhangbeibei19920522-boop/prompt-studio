import type {
  KnowledgeBase,
  KnowledgeBuildTask,
  KnowledgeChunk,
  KnowledgeCoverageAudit,
  KnowledgeIndexVersion,
  KnowledgeManualDraftInput,
  KnowledgeParentPage,
  KnowledgeRepairQuestionInput,
  KnowledgeRiskReviewDecision,
  KnowledgeScopeMapping,
  KnowledgeScopeMappingRecord,
  KnowledgeScopeMappingDetail,
  KnowledgeScopeMappingVersion,
  KnowledgeStageSummary,
  KnowledgeTaskType,
  KnowledgeVersion,
  Memory,
  MessageReference,
  Project,
  Prompt,
  TestConversationMode,
  TestGenerationDocumentRouteMode,
  TestGenerationTargetType,
  TestGenerationSection,
  TestGenerationStructure,
  TestSuiteConfig,
  TestSuiteGenerationJob,
  TestSuiteRoutingConfig,
  TestSuiteWorkflowMode,
  TestSuite,
} from './database'

// 通用 API 响应
export interface ApiResponse<T> {
  success: boolean
  data: T | null
  error: string | null
}

// 创建/更新请求类型
export type CreateProjectRequest = Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'customerKey'> & {
  customerKey?: string
}
export type UpdateProjectRequest = Partial<CreateProjectRequest>

export type CreatePromptRequest = Omit<Prompt, 'id' | 'version' | 'createdAt' | 'updatedAt'>
export type UpdatePromptRequest = Partial<Omit<CreatePromptRequest, 'projectId'>>

// AI 聊天请求
export interface ChatRequest {
  sessionId: string
  content: string
  references: MessageReference[]
}

// 记忆请求类型
export type CreateMemoryRequest = Pick<Memory, 'scope' | 'category' | 'content'> & {
  projectId?: string
}

export type UpdateMemoryRequest = Partial<Pick<Memory, 'content' | 'category'>>

// AI 应用修改请求
export interface ApplyPromptRequest {
  sessionId: string
  action: 'create' | 'update'
  promptId?: string
  projectId: string
  title: string
  content: string
  description: string
  tags: string[]
  variables: Prompt['variables']
  changeNote: string
}

// 测试集请求类型
export interface CreateTestSuiteRequest {
  onlineBotAgentId?: string
  targetType?: 'online-bot'
  section?: TestGenerationSection
  name: string
  description?: string
  sessionId?: string
  workflowMode?: TestSuiteWorkflowMode
  routingConfig?: TestSuiteRoutingConfig | null
}

export interface GenerateConfiguredTestSuiteRequest {
  onlineBotAgentId?: string
  section: TestGenerationSection
  suiteName: string
  suiteLanguage: 'zh' | 'en'
  structure: TestGenerationStructure
  promptId: string | null
  routingConfig: TestSuiteRoutingConfig | null
  targetType: TestGenerationTargetType
  targetId: string | null
  embeddingRequestUrl?: string | null
  embeddingModelName?: string | null
  caseCount: number
  conversationMode: TestConversationMode
  minTurns: number | null
  maxTurns: number | null
  generationSourceIds: string[]
  generationDocumentRouteModes?: TestGenerationDocumentRouteMode[]
}

export interface GenerateConfiguredTestSuiteResponse {
  suite: TestSuite
  job: TestSuiteGenerationJob
}

export interface UpdateTestSuiteRequest {
  name?: string
  description?: string
  promptId?: string
  promptVersionId?: string
  workflowMode?: TestSuiteWorkflowMode
  routingConfig?: TestSuiteRoutingConfig | null
  config?: TestSuiteConfig
  status?: 'draft' | 'ready' | 'running' | 'completed'
}

export interface CreateTestCaseRequest {
  metadata?: Record<string, unknown>
  title: string
  context?: string
  input: string
  expectedOutput: string
  expectedOutputDiagnostics?: import('./database').TestCaseRoutingStep[] | null
  expectedIntent?: string | null
  sortOrder?: number
}

export interface UpdateTestCaseRequest {
  metadata?: Record<string, unknown>
  title?: string
  context?: string
  input?: string
  expectedOutput?: string
  expectedOutputDiagnostics?: import('./database').TestCaseRoutingStep[] | null
  expectedIntent?: string | null
  sortOrder?: number
}

export interface RunTestRequest {
  promptId: string
}

export interface ConversationAuditParseSummary {
  knowledgeFileCount: number
  conversationCount: number
  turnCount: number
  invalidRowCount: number
}

export interface CreateConversationAuditJobRequest {
  name: string
}

export interface RunConversationAuditResponse {
  jobId: string
  status: 'running'
}

export interface CreateKnowledgeBaseRequest {
  name: string
  profileKey?: string
  profileConfig?: Partial<KnowledgeBase['profileConfig']>
  repairConfig?: Record<string, unknown>
}

export interface UpdateKnowledgeBaseRequest {
  name?: string
  profileKey?: string
  profileConfig?: Partial<KnowledgeBase['profileConfig']>
  repairConfig?: Record<string, unknown>
  currentDraftVersionId?: string | null
  currentStgVersionId?: string | null
  currentProdVersionId?: string | null
  currentStgIndexVersionId?: string | null
  currentProdIndexVersionId?: string | null
}

export interface CreateKnowledgeBuildTaskRequest {
  name: string
  taskType: KnowledgeTaskType
  baseVersionId?: string | null
  documentIds?: string[]
  mappingId?: string | null
  mappingVersionId?: string | null
  mappingRecords?: KnowledgeScopeMappingRecord[]
  manualDrafts?: KnowledgeManualDraftInput[]
  repairQuestions?: KnowledgeRepairQuestionInput[]
}

export interface CreateKnowledgeScopeMappingRequest {
  name: string
  fileName: string
  content: string
}

export type UpdateKnowledgeScopeMappingRequest = Partial<Pick<KnowledgeScopeMapping, 'name'>>

export interface CreateKnowledgeScopeMappingRecordRequest {
  lookupKey: string
  scope: Record<string, string[]>
  raw?: Record<string, unknown>
}

export interface UpdateKnowledgeScopeMappingRecordRequest {
  lookupKey?: string
  scope?: Record<string, string[]>
  raw?: Record<string, unknown>
}

export interface KnowledgeScopeMappingResponse {
  mapping: KnowledgeScopeMappingDetail
}

export interface CreateKnowledgeMappingVersionRequest {
  name: string
  fileName: string
  content: string
}

export interface CreateKnowledgeMappingVersionResponse {
  mappingVersion: KnowledgeScopeMappingVersion
}

export interface CreateKnowledgeBuildTaskResponse {
  task: KnowledgeBuildTask
  version: KnowledgeVersion | null
}

export interface UpdateKnowledgeBuildTaskRequest {
  status?: KnowledgeBuildTask['status']
  currentStep?: string
  progress?: number
  knowledgeVersionId?: string | null
  knowledgeIndexVersionId?: string | null
  stageSummary?: KnowledgeStageSummary | null
  errorMessage?: string | null
}

export interface KnowledgeRiskReviewDecisionInput {
  itemId: string
  itemType: KnowledgeRiskReviewDecision['itemType']
  result: string
  content?: string
}

export interface CompleteKnowledgeRiskReviewRequest {
  decisions: KnowledgeRiskReviewDecisionInput[]
  complete?: boolean
}

export interface UpdateKnowledgeVersionRequest {
  status?: KnowledgeVersion['status']
  stageSummary?: KnowledgeStageSummary
  coverageAudit?: KnowledgeCoverageAudit
  publishedAt?: string | null
}

export interface CreateKnowledgeIndexVersionRequest {
  knowledgeVersionId: string
  name: string
}

export interface KnowledgeVersionPushResponse {
  knowledgeBase: KnowledgeBase
  version: KnowledgeVersion
  indexVersion: KnowledgeIndexVersion
}

export type KnowledgeVersionParentsResponse = KnowledgeParentPage
export type KnowledgeVersionChunksResponse = KnowledgeChunk[]
