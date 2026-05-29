# LangGraph Runtime

## 1. 模块定位

`LangGraph Runtime` 是 Sentiment Analysis Agent 的执行编排中心。

它负责把一次主管提问转成一轮可追踪、可恢复、可审计的 Agent 执行过程。第一版采用接近 Claude Code 的 `Agentic Loop` 模式：让 LLM 在 Sentiment 专用 Prompt 和工具契约约束下自主理解用户意图、决定工具调用顺序、观察工具结果并继续追查，直到可以生成最终回答。

本模块不直接计算指标、不直接检索知识、不直接生成证据。它只负责：

| 职责 | 说明 |
| --- | --- |
| Prompt 组装 | 组装 Sentiment Agent system prompt、历史上下文、可用工具说明 |
| Agentic Loop | 调用 LLM，让模型决定下一步是否调用工具、调用哪个工具、是否继续追查 |
| Tool execution | 执行模型发出的 tool use，校验入参，标准化 tool result |
| State 管理 | 管理同一轮执行中的 messages、tool results、trace、iteration count |
| 追问上下文 | 加载 thread 历史、上一轮工具结果和最终回答，支持“那 Bob 呢？”这类追问 |
| Checkpoint | 在关键节点保存状态，支持失败后恢复或降级 |
| Error recovery | 处理工具失败、数据缺失、超时、循环过深、模型异常 |
| Runtime events | 产生前端可消费的进度事件，用于展示 Agent 正在做什么 |
| Transcript 持久化 | 保存 user message、assistant message、tool use、tool result、final answer |

一句话：`LangGraph Runtime` 负责“怎么跑”，不负责“怎么算”和“查什么库”。

## 2. 设计决策

第一版不采用强规则的 `parse_question -> build_task_contract -> fixed nodes` 模式。

原因是主管问题很难穷举，例如：

| 用户问题 | 隐含复杂度 |
| --- | --- |
| Bob 最近为什么不好？ | 可能涉及情绪、FRT、质量、问题类型、团队对比、历史窗口 |
| 今天有什么要注意的？ | 可能是日报、异常检测、watchlist 或风险摘要 |
| 这个 agent 怎么 coach？ | 可能需要指标、证据、知识库、培训建议 |
| 和上周比呢？ | 依赖上一轮上下文和当前比较窗口 |

如果把这些意图全部写成规则，会很快变成脆弱的条件分支。第一版应该让 LLM 负责语义理解和工具选择，工程层只做稳定边界约束。

最终设计原则：

```text
LLM 负责理解、规划、选择工具和组织回答
工程层负责执行、校验、保存、恢复、限流和兜底
Prompt 负责业务约束
Tool result 负责事实 grounding
Transcript 负责追问和审计
```

## 3. 总体流程

完整执行流程：

```text
用户提问
  -> create_run
  -> load_thread_context
  -> assemble_system_prompt
  -> load_available_tools
  -> agentic_loop
      -> call_model
      -> route_model_output
      -> execute_tool_calls
      -> append_tool_results
      -> checkpoint
      -> call_model ...
  -> verify_requirements
  -> assemble_answer_context
  -> compose_final_answer
  -> persist_transcript_and_trace
  -> return_to_ui
```

LangGraph 可以表达为一个有循环边的图：

```text
START
  -> load_context
  -> call_model
  -> route_model_output

route_model_output:
  tool_use -> execute_tools -> append_tool_results -> checkpoint -> call_model
  ready_to_answer -> verify_requirements -> assemble_answer_context -> compose_final_answer -> persist_final_answer -> END
  error -> assemble_fallback_context -> compose_fallback_answer -> persist_final_answer -> END
```

这里的 `call_model` 不是简单回答节点，而是 Agent 的自主决策节点。它可以选择直接回答，也可以选择调用一个或多个工具。

## 4. Agentic Loop

`Agentic Loop` 是本模块的核心。

循环规则：

```text
while true:
  1. Runtime 把当前 messages、system prompt、tools 交给 LLM
  2. LLM 判断下一步
  3. 如果 LLM 返回 tool_use:
       Runtime 执行工具
       Runtime 把 tool_result 追加回 messages
       Runtime 保存 checkpoint 和 trace
       继续下一轮
  4. 如果 LLM 判断已经可以回答:
       Runtime 先 verify_requirements
       Runtime 再 assemble_answer_context
       Answer Composer 基于 AnswerContext 生成最终回答
       Runtime 保存最终回答
       结束
```

示例：

```text
用户：Bob 这周为什么情绪下降？我该怎么 coach？

Loop 1:
  LLM -> query_metrics
  Runtime -> 返回 Bob 本周和上周的情绪、负面率、FRT、质量指标

Loop 2:
  LLM 观察指标后发现负面率上升
  LLM -> query_conversations
  Runtime -> 返回相关负面对话证据

Loop 3:
  LLM 观察证据后判断需要辅导建议
  LLM -> search_knowledge
  Runtime -> 返回相关 SOP、培训材料和流程知识

Loop 4:
  LLM 基于 metrics、evidence、knowledge 生成最终回答
```

### 4.1 前端可视化事件

`Agentic Loop` 的过程需要在前端对话页做产品化展示，降低主管等待时的焦虑感。

这个能力的 UI 呈现属于前端对话页面或 Answer Composer 相关模块，不在 `LangGraph Runtime` 内完成。但 Runtime 必须输出结构化事件，供前端消费。

建议事件类型：

| 事件 | 触发时机 | 前端可展示文案 |
| --- | --- | --- |
| `run_started` | 创建 run 后 | 正在理解你的问题 |
| `model_thinking` | 调用 LLM 前 | 正在规划分析路径 |
| `tool_call_started` | 开始执行工具 | 正在查询指标 / 正在查找证据 / 正在检索知识 |
| `tool_call_completed` | 工具成功返回 | 已找到指标结果 / 已找到相关对话 / 已找到相关知识 |
| `tool_call_failed` | 工具失败 | 当前数据源暂不可用，正在尝试降级 |
| `loop_continued` | 工具结果回注后继续循环 | 正在基于结果继续分析 |
| `answer_started` | 模型开始最终回答 | 正在组织主管建议 |
| `run_completed` | 最终回答完成 | 分析完成 |
| `run_fallback` | 进入兜底回答 | 数据不足，正在生成可解释的部分回答 |

注意：前端展示的是产品化进度，不展示模型隐藏推理过程。可以展示“正在查询指标”“正在匹配知识”“找到 5 条相关证据”，不要展示原始 chain-of-thought。

事件对象建议：

```json
{
  "run_id": "run_123",
  "thread_id": "thread_456",
  "sequence": 4,
  "event_type": "tool_call_started",
  "label": "正在查询指标",
  "tool_name": "query_metrics",
  "status": "running",
  "metadata": {
    "window_label": "this_week",
    "scope": {
      "agent": "Bob"
    }
  },
  "created_at": "2026-05-26T10:00:00+08:00"
}
```

## 5. System Prompt 约束

本设计把原先部分固定节点职责下沉到 Sentiment Agent system prompt。

Prompt 需要明确 Agent 的业务目标：

```text
你是客服主管使用的 Sentiment Analysis Agent。

你的目标是帮助主管：
1. 发现异常
2. 解释原因
3. 给出证据
4. 匹配 SOP / 培训 / 流程知识
5. 生成可执行的辅导建议
```

Prompt 还需要约束工具使用：

| 场景 | Prompt 约束 |
| --- | --- |
| 指标、趋势、排名、对比 | 必须先调用 `query_metrics` |
| 原因解释 | 必须基于 metrics，并尽量调用 `query_conversations` 查证据 |
| coaching 建议 | 应先查 evidence，再调用 `search_knowledge` 或相关知识工具 |
| 证据引用 | 必须来自 `query_conversations` 或工具返回的 evidence |
| 数据缺失 | 必须说明数据覆盖范围、缺口和不能判断的部分 |
| 工具失败 | 不得编造结果，应说明工具状态并给出可执行下一步 |
| 追问 | 优先复用上一轮 thread context、时间窗口、scope 和 tool results |

Prompt 不应该规定死板工具顺序。它应该规定“回答这类问题时必须有事实依据”，让 LLM 自主决定具体怎么查。

## 6. 工具调用契约

Runtime 只执行 LLM 发出的工具调用，但工具必须有稳定契约。

工具调用链路：

```text
LLM tool_use
  -> find_tool
  -> validate_input_schema
  -> normalize_query_params
  -> execute_tool
  -> normalize_tool_result
  -> append tool_result message
  -> persist message / trace
```

其中 `normalize_query_params` 只适用于 `query_metrics`、`query_conversations` 这类数据查询工具，由 `02 Time Window & Query Planner.md` 负责把语义化时间、scope、指标意图转换为标准查询参数。Runtime 仍然只负责工具执行流程，不把它变成固定前置 Planner 节点。

第一版工具由 `Tool Layer` 提供：

| 工具 | Runtime 视角 |
| --- | --- |
| `query_metrics` | 指标、趋势、排名、对比查询 |
| `query_conversations` | 风险会话、代表会话、证据片段查询 |
| `search_knowledge` | SOP、培训、流程知识检索 |
| `analyze_knowledge_match` | 判断知识和证据是否匹配 |
| `generate_supervisor_guidance` | 生成主管辅导建议结构化草案 |

每个工具结果都需要包含：

| 字段 | 说明 |
| --- | --- |
| `status` | `ready` / `partial` / `unavailable` / `sync_failed` |
| `summary` | 给 LLM 快速阅读的结果摘要 |
| `data` | 结构化结果 |
| `evidence` | 可引用证据，若适用 |
| `data_freshness` | 数据来源、更新时间、覆盖窗口 |
| `limitations` | 数据缺失、样本不足、查询降级等说明 |
| `next_suggestions` | 工具建议的后续可查方向，供 LLM 自主选择 |

工具失败也必须返回可读结果，而不是只抛异常：

```json
{
  "status": "unavailable",
  "summary": "当前窗口的数据未同步完成，无法计算 Bob 本周情绪趋势。",
  "data": null,
  "limitations": [
    "本地没有 2026-05-20 到 2026-05-26 的 Bob 会话数据",
    "上游接口拉取失败"
  ],
  "next_suggestions": [
    "改查最近一个已同步窗口",
    "生成数据缺失说明"
  ]
}
```

## 7. Runtime State

Runtime state 不需要保存强规则 task contract，但需要保存循环执行所需状态。

建议字段：

```ts
type SentimentAgentRuntimeState = {
  runId: string
  threadId: string
  account?: string
  userQuestion: string
  messages: RuntimeMessage[]

  iterationCount: number
  maxIterations: number
  toolCallCount: number
  maxToolCalls: number

  lastToolCalls: ToolCallRecord[]
  toolStatuses: Record<string, ToolStatus>

  dataFreshness?: DataFreshnessSummary
  lastMetricResultRef?: string
  lastEvidenceResultRef?: string
  lastKnowledgeResultRef?: string
  answerContext?: AnswerContext

  fallbackReason?: string
  abortSignal?: AbortSignal
}
```

`messages` 是最重要的状态。它包含：

| 消息 | 说明 |
| --- | --- |
| user message | 主管原始问题 |
| assistant tool_use | LLM 选择的工具调用 |
| tool_result | 工具返回的结构化结果 |
| assistant final answer | 最终回答 |
| system / meta message | 数据新鲜度、计划提示、兜底提醒等运行时信息 |

### 7.1 `AnswerContext` 组装责任

`Answer Composer & Fallback Policy` 不直接访问 Planner、Tool Layer、Data Store 或 Knowledge Engine。Runtime 需要在最终回答前，把本轮工具循环中已经得到的结构化结果收敛成统一的 `AnswerContext`。

推荐链路：

```text
tool_result messages / result_refs / runtime_context
  -> assemble_answer_context
  -> Answer Composer & Fallback Policy
  -> final answer
```

`assemble_answer_context` 是 Runtime 的职责。它不重新计算指标、不重新检索知识，只做结构化汇总和来源标记。

| 来源 | 进入 `AnswerContext` 的内容 |
| --- | --- |
| 用户问题和 thread context | `user_question`、追问上下文、上一轮 window / scope / result refs |
| `02 Time Window & Query Planner` | `resolved_query`、时间窗口、对比窗口、scope、指标集合、assumptions、warnings |
| `query_metrics` | `metric_results`、排名、趋势、对比、`data_freshness`、`data_status` |
| `query_conversations` | `evidence_set`、会话摘要、脱敏片段、conversation / turn 引用 |
| `search_knowledge` | `knowledge_hits` |
| `analyze_knowledge_match` | `knowledge_matches`、命中规则、服务短板、培训主题 |
| `generate_supervisor_guidance` | `supervisor_guidance`、建议动作、培训主题、source refs |
| 工具状态和错误 | `missing_data`、`fallback_reason`、`limitations`、`data_request` |

最终回答只能基于 `AnswerContext` 组织文本。这样可以保证回答内容有来源、证据可追溯，且数据缺失时不会让模型自行补事实。

## 8. 追问上下文和 Memory

本模块负责短期对话记忆，不负责长期数据资产。

### 8.1 短期 thread context

用于支持：

```text
那 Bob 呢？
和上周比呢？
给我具体证据。
这个怎么 coach？
```

Runtime 在新 run 开始时加载：

| 上下文 | 说明 |
| --- | --- |
| 最近用户问题 | 判断是否追问 |
| 最近 final answer | 保留上一轮结论 |
| 最近 tool results | 复用指标、证据、知识命中 |
| 最近 scope | 例如 account、team、agent |
| 最近 time window | 例如 today、this week、previous week |

这些上下文作为 messages 或 compact summary 注入给 LLM，不需要写死追问解析规则。

### 8.2 长期分析资产

以下内容不属于 LangGraph Runtime 主职责：

| 内容 | 所属模块 |
| --- | --- |
| daily insight | Data & Metrics Store |
| watchlist | Data & Metrics Store |
| window cache | Data & Metrics Store |
| historical insight | Data & Metrics Store |
| knowledge asset | Knowledge & Evidence Engine |
| evidence snippet | Knowledge & Evidence Engine / Data & Metrics Store |

Runtime 可以读取这些资产，但不负责生成和维护它们。

## 9. Checkpoint 和恢复

Checkpoint 的目标是避免工具失败、网络中断或模型异常后整轮分析完全丢失。

建议 checkpoint 时机：

| 时机 | 保存内容 |
| --- | --- |
| `run_started` | user question、thread context、system prompt version |
| `tool_call_started` | tool name、tool input、sequence |
| `tool_call_completed` | tool result、duration、status |
| `loop_continued` | 当前 messages、iteration count |
| `final_answer_created` | final answer、引用的 tool results |
| `run_failed` | error、fallback reason、最后成功节点 |

恢复策略：

| 失败位置 | 恢复方式 |
| --- | --- |
| LLM 调用前失败 | 从最近 messages 重试 |
| 工具执行中失败 | 保存失败 tool result，让 LLM 决定降级或换查法 |
| 工具成功后失败 | 从已保存 tool result 继续下一轮 |
| 最终回答前失败 | 用已有 tool results 重新组装 `AnswerContext`，再调用 Answer Composer |
| 超过最大循环 | 生成 partial answer，说明已完成和未完成部分 |

## 10. 错误和兜底策略

Runtime 不应该吞掉错误，也不应该让 LLM 在无数据时编造。

基础兜底：

| 情况 | Runtime 行为 |
| --- | --- |
| 工具不存在 | 返回 tool error message，提示可用工具 |
| 入参不合法 | 返回 schema validation error，让 LLM 修正参数 |
| 工具超时 | 返回 `partial` 或 `unavailable` tool result |
| 数据未同步 | 返回数据覆盖缺口 |
| 底层数据源或离线同步失败 | 返回 `sync_failed` 和可重试建议 |
| max iterations | 结束循环，生成 partial answer |
| 用户中断 | 保存 interrupted 状态 |

最终回答必须遵守：

```text
没有 metrics，不回答指标结论。
没有 evidence，不把原因说成事实。
没有 knowledge，不把 coaching 建议包装成 SOP 要求。
数据不足时，明确说明缺口。
```

这些约束优先写进 system prompt，同时由工具结果中的 `status`、`limitations` 和 `data_freshness` 支撑。

## 11. Transcript 和 Trace 存储

第一版结果存放参考 Claude Code 的 transcript 思路，不强制先生成独立 `analysis_result`。

建议三类表：

### 11.1 `sentiment_agent_runs`

| 字段 | 说明 |
| --- | --- |
| `run_id` | 单次主管提问执行 ID |
| `thread_id` | 对话线程 ID |
| `account` | 客户线 |
| `user_question` | 用户问题 |
| `final_answer` | 最终回答 |
| `status` | `running` / `completed` / `partial` / `failed` / `interrupted` |
| `fallback_reason` | 兜底原因 |
| `created_at` / `completed_at` | 时间 |

### 11.2 `sentiment_agent_messages`

| 字段 | 说明 |
| --- | --- |
| `message_id` | 消息 ID |
| `run_id` | 所属 run |
| `thread_id` | 所属 thread |
| `sequence` | 顺序 |
| `role` | `system` / `user` / `assistant` / `tool` |
| `content` | 文本内容或摘要 |
| `tool_name` | 工具名，若适用 |
| `tool_input_json` | 工具入参 |
| `tool_result_json` | 工具结果 |
| `created_at` | 时间 |

### 11.3 `sentiment_agent_trace`

| 字段 | 说明 |
| --- | --- |
| `trace_id` | trace ID |
| `run_id` | 所属 run |
| `sequence` | 顺序 |
| `event_type` | runtime event 类型 |
| `label` | 给前端展示的短文案 |
| `status` | `running` / `completed` / `failed` |
| `duration_ms` | 耗时 |
| `metadata_json` | 非敏感元数据 |
| `error_message` | 错误信息 |

后续如果需要 daily insight、watchlist 或报告复用，可以从 transcript 中抽取结构化 `analysis_result`，但第一版不强制。

## 12. 和其他模块的边界

| 模块 | Runtime 如何使用 |
| --- | --- |
| Time Window & Query Planner | 第一版不做独立强规则节点；Runtime 在 `execute_action` 阶段调用它，对数据工具入参做时间、scope、指标和 freshness 标准化 |
| Data & Metrics Store | Runtime 通过 `query_metrics`、`query_conversations` 间接访问 |
| Knowledge & Evidence Engine | Runtime 通过 `search_knowledge`、`analyze_knowledge_match`、`generate_supervisor_guidance` 间接访问 |
| Tool Layer | Runtime 执行工具，但不理解工具内部实现 |
| Answer Composer & Fallback Policy | Runtime 先组装 `AnswerContext`，再交给回答层生成最终文本；第一版可由一次受约束的 LLM composer 调用承担 |
| 前端对话页面 | Runtime 输出事件；前端负责把事件展示成 Agent 查询过程 |

## 13. 第一版验收标准

第一版 Runtime 应该能支持：

| 能力 | 验收方式 |
| --- | --- |
| 自主工具选择 | 用户问不同问题时，LLM 能自主选择 `query_metrics`、`query_conversations`、`search_knowledge` |
| 多轮工具循环 | 一次问题中可以连续调用多个工具 |
| 追问 | 用户追问时能复用上一轮时间窗口、对象和工具结果 |
| 数据 grounding | 最终回答能引用工具返回的指标、证据和知识 |
| 兜底 | 数据缺失或工具失败时不编造 |
| Trace | 每次 tool use、tool result、final answer 都有记录 |
| 前端进度事件 | Runtime 能输出可展示的进度事件 |
| 循环保护 | 超过最大轮数或工具数时能 partial answer |

## 14. 非目标

第一版不做：

| 非目标 | 原因 |
| --- | --- |
| 穷举意图规则引擎 | 规则无法覆盖主管自然语言问题 |
| 固定节点链路 | 会限制 LLM 自主编排能力 |
| 复杂多 Agent | 当前场景先用单 Agent + tools 足够 |
| 强制 `analysis_result` 表 | transcript 已能支持追问和审计 |
| 前端可视化 UI 实现 | Runtime 只产出事件，UI 属于前端模块 |
| 真实 chain-of-thought 展示 | 只展示产品化进度，不展示隐藏推理 |
