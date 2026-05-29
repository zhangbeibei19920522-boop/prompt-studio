# Sentiment Analysis Agent 项目背景与现状

## 1. 项目背景

当前项目要在 `prompt-studio` 里做一个 Sentiment Analysis Agent Demo，目标用户是客服主管。

这个 Demo 不是单纯复刻 monorepo 里的 Sentiment Analysis 页面，也不是只做一个固定报表。它的目标是让客服主管可以通过对话交互，围绕一线坐席服务情况进行分析、追问和复盘。

主管最核心的使用诉求是：

| 主管问题 | Agent 需要支持的能力 |
| --- | --- |
| 今天服务整体有没有异常 | 汇总服务量、FRT、负面率、质量分、风险会话 |
| 哪些坐席或团队需要关注 | 按坐席 / 团队聚合风险、排名、相对差异 |
| 客户为什么不满意 | 从负面会话中抽取触发点、痛点和根因 |
| 是坐席服务问题还是业务问题 | 区分服务链路问题、产品问题、流程问题、政策问题 |
| 我应该怎么跟进 | 给出证据会话、辅导建议、培训主题、复盘优先级 |

这里的关键链路是：

```text
发现异常 -> 解释原因 -> 给出证据 -> 建议动作
```

这条链路属于 Agent 层要完成的事情。指标和清洗层只负责提供可靠的数据、可解释的中间结果和可追溯的证据。

## 2. 项目边界

### 2.1 prompt-studio 的职责

`prompt-studio` 是 Demo 的承载项目，后续需要在这里完成：

| 职责 | 说明 |
| --- | --- |
| 数据拉取 | 调用 monorepo 现有接口获取原始会话、历史评分和报表数据 |
| 数据清洗 | 标准化字段、时间、客户线、坐席、团队、评分和标签 |
| 指标沉淀 | 把原始数据和历史评分转换成主管可用的指标 |
| 证据组织 | 将指标和会话、轮次、脱敏片段关联起来 |
| Agent 对接 | 让 LangGraph 工作流可以查询指标、下钻证据、生成回答 |
| Demo 展示 | 面向客服主管提供对话式分析体验 |

### 2.2 monorepo 的职责

monorepo 在这个 Demo 中作为上游数据源使用，不作为 Agent 的实现位置。

monorepo 主要提供：

| 能力 | 用途 |
| --- | --- |
| 会话列表 | 获取会话 ID、坐席、团队、时间、情绪、质量相关字段 |
| 会话详情 | 获取逐轮消息、角色、文本、时间和历史逐轮情绪信息 |
| 坐席表现报表 | 复用已有坐席表现分和质量分 |
| 团队表现报表 | 复用已有团队维度聚合结果 |
| FRT 报表 | 复用整体和坐席维度的首响 SLA 指标 |

## 3. 当前已确认的数据来源

### 3.1 会话和情绪相关接口

当前已确认 monorepo 中存在 Sentiment Analysis 相关接口：

| 接口 | 作用 | 当前用途 |
| --- | --- | --- |
| `/api/sentimentSearch/` | 查询会话列表 | 获取会话元数据、历史情绪分、会话级 FRT |
| `/api/sentimentDetail/` | 查询会话详情 | 获取逐轮消息和证据文本 |
| `/api/agent_performance/` | 查询坐席表现 | 复用坐席质量分和表现分 |
| `/api/team_performance/` | 查询团队表现 | 复用团队维度表现数据 |
| `/api/sentiment_frt_report/` | 查询整体 FRT 报表 | 复用整体首响 SLA、平均 FRT、超时数 |
| `/api/sentiment_agent_frt_report/` | 查询坐席 FRT 报表 | 复用坐席平均 FRT、超时率、达标状态 |

对应 monorepo 代码位置：

| 类型 | 路径 |
| --- | --- |
| 后端路由 | `/Users/cs001/oppo_support/monorepo/customer-portal/backend/portal/reports/urls.py` |
| 后端视图 | `/Users/cs001/oppo_support/monorepo/customer-portal/backend/portal/reports/views.py` |
| 报表计算 | `/Users/cs001/oppo_support/monorepo/customer-portal/backend/portal/reports/sentiment.py` |
| 前端 API 定义 | `/Users/cs001/oppo_support/monorepo/customer-portal/frontend/src/apis/sentiment.js` |
| FRT 页面 | `/Users/cs001/oppo_support/monorepo/customer-portal/frontend/src/views/Sentiment Analysis/components/FirstResponseQualityReport.jsx` |

### 3.2 已验证的会话数据字段

`sentimentSearch` 可提供的主要字段：

| 字段 | 用途 |
| --- | --- |
| `conversation_id` | 会话唯一标识 |
| `agent` | 坐席 |
| `team` | 团队 |
| `conversation_title` | 会话标题 |
| `date` | 会话时间 |
| `phone` | 用户标识，后续只做脱敏关联 |
| `areas` | 地区 |
| `duration` | 会话时长 |
| `sentiment` | 历史情绪标签，可复用 |
| `score` | 历史情绪分，可复用 |
| `category` | 历史分类，可作为弱标签 |
| `account` | 客户线 / 业务线 |
| `frt` | 会话级首响时间 |

`sentimentDetail` 可提供的主要字段：

| 字段 | 用途 |
| --- | --- |
| `conversation_id` | 会话唯一标识 |
| `conversation_title` | 会话标题 |
| `date` | 会话时间 |
| `agent` | 坐席 |
| `phone` | 用户标识，后续只做脱敏关联 |
| `areas` | 地区 |
| `duration` | 会话时长 |
| `category` | 历史分类 |
| `sentiment` | 历史情绪标签 |
| `sentiment_score` | 历史情绪分 |
| `message` | 逐轮消息列表 |

`message[]` 可提供的主要字段：

| 字段 | 用途 |
| --- | --- |
| `event` | 发言角色，通常区分 `agent` / `user` |
| `text` | 发言文本 |
| `time` | 发言时间 |
| `label` | 历史逐轮情绪标签，可作为弱标签复用 |
| `score` | 历史逐轮情绪分，可作为弱标签复用 |
| `label_sub_words` | 历史情绪触发词，可作为弱证据参考 |

### 3.3 已确认可复用的 FRT 报表字段

整体 FRT 报表 `/api/sentiment_frt_report/`：

| 字段 | 说明 |
| --- | --- |
| `sla_compliance_rate` | FRT SLA 达标率 |
| `agv_response_time` | 平均首响时间；当前接口字段名是 `agv_response_time` |
| `sla_breaches` | FRT 超阈值会话数 |

坐席 FRT 报表 `/api/sentiment_agent_frt_report/`：

| 字段 | 说明 |
| --- | --- |
| `agent` | 坐席名称 |
| `avg_frt` | 坐席平均首响时间 |
| `total_conversations` | 坐席纳入 FRT 统计的会话数 |
| `breaches` | 坐席 FRT 超阈值会话数 |
| `breach_rate` | 坐席 FRT 超阈值占比 |
| `status` | 坐席 FRT 是否达标，当前值为 `Met` / `No Met` |

## 4. 当前接口验证现状

接口验证已经完成到可以支撑 Demo 设计的程度。

当前验证结论：

| 项目 | 结论 |
| --- | --- |
| 网络访问 | 需要通过本机 v2rayN 代理访问实时环境 |
| 登录 | 登录接口可用 |
| 业务接口鉴权 | 业务接口需要同时带 `Authorization: Token <token>` 和 `sessionid` cookie |
| 会话列表 | `/api/sentimentSearch/` 可返回数据 |
| 会话详情 | `/api/sentimentDetail/` 可返回逐轮消息 |
| 坐席表现 | `/api/agent_performance/` 可返回坐席表现数据 |
| 团队表现 | `/api/team_performance/` 可返回团队表现数据 |
| FRT 报表 | `/api/sentiment_frt_report/` 和 `/api/sentiment_agent_frt_report/` 在代码中确认可用 |

已验证样本时间范围：

```text
2026-01-01 00:00:00 到 2026-03-01 00:00:00
```

已验证客户线样本：

| 客户线 | 结果 |
| --- | --- |
| `hisensesentimentanalysis` | `sentimentSearch` 返回 26214 条 |
| `tcltvus` | `sentimentSearch` 返回 23589 条 |
| `hisense` | 测试时间窗内返回 0 条 |
| `hisensetv` | 测试时间窗内返回 0 条 |
| `tpv` | 测试时间窗内返回 0 条 |

已抽样验证过一条 `hisensesentimentanalysis` 会话详情，返回 `message_count = 22`，说明逐轮对话内容可以作为证据和后续 Agent 追问的基础。

## 5. 当前产品判断

### 5.1 已有数据足够支撑 Demo 第一版

当前 monorepo 已经能提供以下基础：

| 能力 | 状态 |
| --- | --- |
| 会话级数据 | 可用 |
| 逐轮消息 | 可用 |
| 历史情绪标签和分数 | 可复用 |
| 历史质量分和表现分 | 可复用 |
| 坐席 / 团队聚合 | 可复用 |
| FRT / SLA 报表 | 可复用 |
| 证据下钻 | 可通过会话详情支持 |

这意味着 Demo 第一版不需要从零构造数据体系，可以先复用 monorepo 已有数据，再在 `prompt-studio` 内做标准化、聚合、补充标签和 Agent 可查询的数据结构。

### 5.2 当前缺口主要在管理语义层

monorepo 当前更像报表和明细系统，能回答“有什么数据”。但客服主管更需要回答“该怎么管理”。

当前缺口包括：

| 缺口 | 说明 |
| --- | --- |
| 异常解释 | 需要把负面率、FRT、质量分变化解释成具体原因 |
| 证据组织 | 需要把每个结论关联到具体会话和对话片段 |
| 根因归纳 | 需要区分产品、政策、流程、物流、坐席沟通等根因 |
| 管理动作 | 需要给主管提供坐席辅导、团队培训、流程优化等建议 |
| 对话追问 | 需要支持主管继续问“为什么”“给我例子”“和昨天比怎样” |
| 每日洞察 | 需要把多项指标组织成可以直接阅读和追问的日报 |

这些不是单个接口能直接返回的内容，应该由 `prompt-studio` 的清洗层、指标层和 Agent 层共同完成。

## 6. 指标层和 Agent 层分工

### 6.1 指标层负责提供事实

指标层要沉淀的是结构化事实，包括：

| 类型 | 示例 |
| --- | --- |
| 聚合指标 | 会话量、负面率、质量分、FRT 达标率、超时数 |
| 坐席指标 | 坐席质量分、FRT 超时率、负面会话占比、未闭环风险 |
| 团队指标 | 团队质量分、团队负面率、团队 FRT、团队根因分布 |
| 会话指标 | 单会话情绪、质量、FRT、根因、风险、证据 |
| 证据索引 | 会话 ID、轮次、脱敏片段、支撑结论 |

指标层不负责把这些指标包装成完整管理结论。

### 6.2 Agent 层负责完成管理链路

Agent 层要把指标组织成主管能用的管理链路：

```text
发现异常 -> 解释原因 -> 给出证据 -> 建议动作
```

对应能力如下：

| 链路环节 | Agent 行为 |
| --- | --- |
| 发现异常 | 主动识别负面率升高、FRT 超标、质量分下降、异常坐席 |
| 解释原因 | 调用根因、情绪触发点、服务质量子项等指标解释异常 |
| 给出证据 | 下钻到会话和逐轮消息，引用脱敏证据 |
| 建议动作 | 给出坐席辅导、会话复盘、流程修正、培训主题等建议 |

因此，指标文档只定义“可以查询什么数据”。Agent 层需要定义“如何规划任务、调用工具、组合证据、生成回答”，并通过 LangGraph 把这个流程稳定编排起来。

## 7. 第一版模块划分

第一版建议拆成 6 个模块。这里先只保留 Agent Demo 必要模块，不单独拆 `Config / Auth`、`Daily Insight Job`、`Admin / Data Ops`。

模块口径如下：

| 模块 | 是否合并 | 说明 |
| --- | --- | --- |
| `LangGraph Runtime` | 独立 | Agent 编排核心，负责 Prompt-driven Agentic Loop、用户意图理解、自主工具选择、状态机、追问上下文、checkpoint 和可恢复执行 |
| `Time Window & Query Planner` | 独立 | 负责把 Runtime / LLM 形成的查询意图标准化为可执行的时间窗口、对象范围、指标集合和工具参数，并做参数校验与补齐；不独立承担完整用户意图理解 |
| `Data & Metrics Store` | 合并 `Data Ingestion` + `Storage Schema` + `Metrics Engine` | 离线数据资产层，负责拉 raw data、清洗 normalized data、存储、窗口聚合、指标生成和标准查询 |
| `Knowledge & Evidence Engine` | 合并 `Knowledge Processor` + `Evidence Builder` | 负责沉淀知识资产、抽取证据、做知识和证据关联 |
| `Tool Layer` | 独立 | 对 Graph 暴露统一工具接口，屏蔽底层存储、知识和证据实现细节 |
| `Answer Composer & Fallback Policy` | 合并 `Prompt / Policy Layer` + `Answer Composer` + 兜底策略 | 负责最终回答组织、不能编造、证据引用、缺数据提示和客户可理解的兜底话术 |

这 6 个模块的关系如下：

```text
LangGraph Runtime
  -> execute_action
      -> Time Window & Query Planner
          -> resolved_tool_input
      -> Tool Layer
          -> query_metrics / query_conversations -> Data & Metrics Store
          -> search_knowledge / analyze_knowledge_match / generate_supervisor_guidance -> Knowledge & Evidence Engine
  -> assemble_answer_context
  -> Answer Composer & Fallback Policy
```

其中，`LangGraph Runtime` 是“脑”和执行循环，负责理解问题、决定下一步调用什么工具、什么时候继续查数据、什么时候查知识、什么时候生成最终回答。`Time Window & Query Planner` 是查询参数标准化层，不是另一个意图理解中心；它在工具执行前把语义化入参转成 `resolved_tool_input`。`Tool Layer` 是在线工具门面，负责拿标准参数查询底层能力。`Data & Metrics Store` 是离线数据资产层，不理解自然语言，也不直接暴露给 Runtime。

链路上 `02 Time Window & Query Planner` 在 `05 Tool Layer` 前面，但代码依赖上不建议让 `02` 直接 import 或调用 `05`。更清晰的实现是由 `LangGraph Runtime.execute_action` 串起两步：先调用 `02` 生成标准参数，再把标准参数交给 `05` 执行工具。

最终回答前，`LangGraph Runtime` 还需要把 Planner、Tool Layer、Data Store 和 Knowledge Engine 的输出统一收敛成 `AnswerContext`。`06 Answer Composer & Fallback Policy.md` 只消费这个上下文，不直接查数据或调用工具。

`Monorepo Connector` 不作为一级模块拆出，第一版可以作为 `Data & Metrics Store` 内部的数据接入 adapter。`prompt-studio` 的聊天 UI 和 SSE 也不作为 Agent 核心模块拆出，作为 Demo 接入层复用现有能力即可。

第一版实现优先级建议：

1. 先打通 `Data & Metrics Store` 的离线数据资产，确保 raw、normalized、window cache 和核心指标结果可查。
2. 再实现 `Time Window & Query Planner` 的参数标准化能力，保证 LLM 生成的查询意图可以转换成时间窗口、范围、指标集合和工具入参。
3. 然后实现 `Tool Layer`，让 Graph 只能通过统一工具拿结构化数据、证据和知识结果；数据工具通过标准参数查询 `Data & Metrics Store`。
4. 接着实现 `LangGraph Runtime` 的基础循环，让 LLM 在 Prompt 约束下自主决定工具调用、接收工具结果、继续推理或生成回答。
5. 再完善 `Knowledge & Evidence Engine`，支持知识命中、证据关联、培训主题和辅导依据。
6. 最后完善 `Answer Composer & Fallback Policy`，完成“发现异常 -> 解释原因 -> 给出证据 -> 建议动作”的可追问回答，并在缺数据时稳定兜底。

## 8. Agent 层架构

### 8.1 技术选型

Agent 层建议采用 LangGraph-first，但编排方式不做成一条固定的 `parse -> plan -> fetch -> answer` 节点链路，而是采用“预计算指标 + 在线 LangGraph Agentic Loop”。

在线 Runtime 的核心思想是接近 Claude Code 的模式：把工具能力、工具使用约束、必须满足的回答要求和失败策略写进 System Prompt，让 LLM 先理解主管问题，再自主决定是否查指标、是否下钻证据、是否检索知识库、是否继续循环，直到满足回答条件或触发兜底。

```text
主管提问
  -> Runtime 组装 Prompt 和对话上下文
  -> LLM 判断下一步：查数据 / 查证据 / 查知识 / 追问 / 生成回答
  -> 工程层执行工具并校验结果
  -> 工具结果写回 messages / trace / checkpoint
  -> LLM 基于结果继续循环，或判断已经可以回答
  -> Runtime 组装 AnswerContext
  -> Answer Composer 输出最终回答
```

相比单纯使用 LangChain `createAgent()`，LangGraph 更适合第一版 Demo，原因是它可以把循环、状态、checkpoint、工具执行、错误中断恢复和前端过程事件显式控制住；同时又不需要用大量规则替代 LLM 对用户意图的理解。

| 技术 | 定位 |
| --- | --- |
| LangGraph | Agent 编排核心，负责 Agentic Loop、状态机、checkpoint、工具循环、追问上下文和可恢复执行 |
| LangChain tools | 工具定义、工具调用协议和工具结果消息 |
| LangChain ChatModel | 统一接入 LLM provider |
| Zod schema | 定义工具入参、工具输出、Runtime trace 和结构化结果 |
| prompt-studio 现有 SSE | 复用现有流式对话体验，并承载产品化的 Agent 过程事件 |
| prompt-studio 现有存储 | 复用 session / message / settings 等基础能力 |

后续实现时预计需要新增依赖：

| 依赖 | 用途 |
| --- | --- |
| `@langchain/langgraph` | 构建 `StateGraph`、状态管理、checkpointer |
| `@langchain/core` | 消息、工具、模型接口等核心类型 |
| `@langchain/openai` 或其他 provider 包 | 接入实际 LLM |
| `zod` | 工具参数和节点输出 schema |

### 8.2 总体结构

```text
客服主管
  |
  v
prompt-studio Chat UI
  |
  v
Next.js Sentiment Agent SSE API
  |
  v
SentimentSupervisorGraph
  |
  +-- LangGraph Runtime
  |     - assemble_system_prompt
  |     - call_model
  |     - route_model_output
  |     - execute_action
  |     - observe_result
  |     - verify_requirements
  |     - checkpoint
  |     - emit_runtime_events
  |
  +-- Time Window & Query Planner
  |     - normalize_time_window
  |     - normalize_scope
  |     - normalize_metric_intent
  |     - validate_tool_query_params
  |
  +-- Tool Layer
  |     - query_metrics
  |     - query_conversations
  |     - search_knowledge
  |     - analyze_knowledge_match
  |     - generate_supervisor_guidance
  |
  +-- Data & Metrics Store
  |     - raw data
  |     - normalized data
  |     - metrics tables
  |     - window cache
  |     - monorepo connector adapter
  |
  +-- Knowledge & Evidence Engine
  |     - evidence_snippets
  |     - coaching_knowledge_assets
  |     - knowledge matching
  |
  +-- Answer Composer & Fallback Policy
        - consume_answer_context
        - compose_answer
        - evidence citation
        - missing data fallback
        - no fabrication policy
```

### 8.3 Graph 节点设计

第一版 Runtime 不把“理解问题、规划分析、发现异常、解释原因、生成建议”全部拆成固定节点。更推荐把这些能力放进 LLM 的 Prompt 和工具选择策略里，让 Graph 只控制稳定的工程骨架。

| 节点 | 职责 | 主要输入 | 主要输出 |
| --- | --- | --- | --- |
| `load_context` | 加载 session、用户问题、上一轮追问上下文和必要配置 | `thread_id`、用户消息 | `messages`、`runtime_context` |
| `assemble_prompt` | 组装 System Prompt、工具说明、回答要求、兜底策略和当前上下文 | `messages`、工具定义、业务配置 | LLM 可用的完整 prompt context |
| `call_model` | 调用 LLM，让模型判断下一步是工具调用、追问还是最终回答 | prompt context | `assistant_message` 或 `tool_calls` |
| `route_model_output` | 判断模型输出类型，并决定进入工具执行、追问、最终回答或错误处理 | LLM 输出 | `next_action` |
| `execute_action` | 工程层执行工具调用，先调用 Planner 生成 `resolved_tool_input`，再交给 Tool Layer 执行，并做权限、schema、参数和超时控制 | `tool_calls` | 原始工具执行结果 |
| `observe_result` | 把工具结果整理成模型可理解、可追踪、可存储的 `tool_result` | 工具执行结果 | `tool_result_message`、`result_refs` |
| `verify_requirements` | 检查必需工具是否已执行、数据是否足够、证据是否满足回答要求 | messages、tool trace、回答约束 | `can_answer`、`missing_requirements`、`fallback_reason` |
| `assemble_answer_context` | 汇总用户问题、标准查询参数、工具结果、证据、知识命中、建议和兜底状态，形成最终回答唯一输入 | messages、tool trace、result refs、runtime context | `AnswerContext` |
| `checkpoint` | 保存 messages、tool trace、result refs、运行状态和可恢复位置 | 当前 Graph State | checkpoint record |
| `emit_runtime_events` | 向前端输出产品化过程事件，展示 Agent 正在查什么、查到了什么、下一步在做什么 | Graph State、tool trace | SSE / UI event |
| `persist_final_answer` | 保存最终回答、引用证据、工具结果引用和可追问上下文 | 最终回答、state | answer record、updated thread state |

其中 `execute_action`、`observe_result`、`verify_requirements` 是工程层必须实现的控制节点；`call_model` 中的 LLM 负责理解意图、选择工具、决定是否继续循环和生成回答。这样既保留 Agent 自主性，又能通过 schema、必需工具、最大循环次数、证据要求和兜底策略控制风险。

`Time Window & Query Planner` 不再作为 `parse_question` 或 `plan_analysis` 这种固定前置节点存在。它应该在 Runtime 的 `execute_action` 阶段被调用，用来把模型生成的查询意图标准化为可执行参数，例如 `today` 转换为明确日期窗口、`A 组` 转换为团队过滤条件、`负面高` 转换为指标集合和排序方式。Planner 不直接查数，也不直接调用 Data & Metrics Store。

### 8.4 Graph 状态

LangGraph State 至少需要维护以下字段。注意：指标结果、证据结果和知识命中不必全部展开成固定 state 字段，可以优先以 `tool_result` message 和 `result_ref` 的形式保存，避免状态结构被每一种分析场景绑死。

| 状态 | 说明 |
| --- | --- |
| `run_id` | 当前 Runtime 执行 ID |
| `thread_id` | 当前主管对话线程 |
| `messages` | 对话消息历史 |
| `account` | 当前客户线 / 业务线 |
| `runtime_context` | 当前业务配置、可用工具、用户权限、默认时间窗口等上下文 |
| `iteration_count` | 当前 Agentic Loop 已循环次数 |
| `max_iterations` | 最大循环次数，避免无限循环 |
| `tool_trace` | 已调用工具、入参、结果引用、耗时、错误和重试记录 |
| `result_refs` | 指向指标结果、证据结果、知识命中和日报洞察的引用 |
| `required_tool_status` | 必需工具执行状态，例如某些问题必须查指标，生成辅导建议必须查知识 |
| `missing_requirements` | 仍缺少的数据、证据、知识或上下文 |
| `fallback_reason` | 触发兜底的原因，例如数据为空、证据不足、工具失败 |
| `checkpoint_cursor` | 可恢复执行的位置 |
| `runtime_events` | 发给前端的过程事件摘要 |
| `last_ranked_agents` | 上一轮风险坐席列表，用于追问 |
| `last_evidence_set` | 上一轮证据集合，用于追问 |

这样主管追问“为什么 A 坐席负面高”“给我具体例子”“和昨天比呢”时，Graph 可以复用上一轮状态，不需要用户重复时间范围、团队或坐席条件。

### 8.5 Tool Layer

Tool Layer 是 Graph 节点调用数据的唯一入口。所有工具必须返回结构化 JSON，且工具内部完成数据计算和过滤，不能让 LLM 自己从原始明细里手算指标。

建议第一版工具：

| Tool | 输入 | 输出 | 用途 |
| --- | --- | --- | --- |
| `query_metrics` | 时间窗口、客户线、团队、坐席、指标、查询类型 | 指标、排名、趋势、分布、对比 | 查询主管分析所需的结构化指标 |
| `query_conversations` | 时间窗口、范围、风险过滤、会话 ID | 风险会话、代表会话、会话详情、证据片段 | 获取支撑结论的会话证据 |
| `search_knowledge` | 查询文本、类别、证据标签 | 候选 SOP、规则、培训材料、流程知识 | 找到可能相关的知识资产 |
| `analyze_knowledge_match` | 异常、原因、证据、候选知识 | 命中的规则、服务短板、培训主题 | 判断知识是否真正匹配当前问题 |
| `generate_supervisor_guidance` | 指标摘要、证据、知识命中、管理上下文 | 辅导建议、培训主题、主管跟进动作 | 把分析结果转成主管可执行建议 |

数据准备能力不作为单独的 Agent 显式工具。第一版运行时不做重型在线清洗和重拉数据，`query_metrics` 和 `query_conversations` 只检查并查询 `Data & Metrics Store` 已沉淀的离线数据资产；如果窗口、明细或指标缺失，工具返回结构化 unavailable / partial 状态，由回答层给出客户可理解的数据缺口提示。

### 8.6 Monorepo Connector Adapter

Monorepo Connector 不作为一级模块拆出，而是作为 `Data & Metrics Store` 内部的数据接入 adapter。它只服务离线入库、刷新或补数流程，负责封装 monorepo API，避免 Graph 节点或工具直接拼 HTTP 请求。

建议封装：

| Connector 方法 | 对应接口 | 说明 |
| --- | --- | --- |
| `searchConversations()` | `/api/sentimentSearch/` | 查询会话列表和会话级指标 |
| `getConversationDetail()` | `/api/sentimentDetail/` | 查询逐轮消息和证据 |
| `getAgentPerformance()` | `/api/agent_performance/` | 查询坐席表现 |
| `getTeamPerformance()` | `/api/team_performance/` | 查询团队表现 |
| `getFrtReport()` | `/api/sentiment_frt_report/` | 查询整体 FRT 报表 |
| `getAgentFrtReport()` | `/api/sentiment_agent_frt_report/` | 查询坐席 FRT 报表 |

Connector adapter 只返回标准化后的内部对象，不把上游接口字段直接暴露给 Agent。

### 8.7 工作流示例

主管问：“今天哪些坐席需要关注？”

```text
load_context
  -> 加载当前主管、客户线、默认时间窗口和上一轮追问上下文

call_model / loop 1
  -> LLM 判断这是坐席风险榜问题，需要先查今日总览和坐席排名
  -> tool_call: query_metrics(query_type=overview, time_expression=today)
  -> tool_call: query_metrics(query_type=agent_ranking, time_expression=today, metrics=[negative_rate, quality_score, frt_timeout_rate])

execute_action / observe_result
  -> Time Window & Query Planner 把 today 标准化成明确日期窗口，输出 resolved_tool_input
  -> Tool Layer 使用 resolved_tool_input 查询 Data & Metrics Store 中的预计算指标并返回结构化结果
  -> Runtime 保存 tool_result、result_refs 和 trace

call_model / loop 2
  -> LLM 基于排名结果发现高风险坐席，需要下钻代表会话作为证据
  -> tool_call: query_conversations(mode=risk_samples, agent_ids=[...], time_expression=today)

call_model / loop 3
  -> 如果需要给辅导建议，LLM 继续检索知识库
  -> tool_call: search_knowledge(query=高频原因和服务短板)
  -> tool_call: analyze_knowledge_match(evidence_refs=[...], knowledge_refs=[...])
  -> tool_call: generate_supervisor_guidance(metric_summary=..., evidence_refs=[...], knowledge_matches=[...])

verify_requirements
  -> 已查指标、已有证据、辅导建议有知识依据，可以进入回答

assemble_answer_context
  -> Runtime 汇总指标、证据、知识命中、辅导建议、result_refs 和兜底状态

compose_final_answer
  -> Answer Composer 基于 AnswerContext 输出结论、异常坐席、原因、证据引用、建议动作和可继续追问项

persist_final_answer
  -> 保存最终回答、证据引用、result_refs 和追问上下文
```

### 8.8 日报洞察流程

每日洞察是后续入口形态，不作为第一版独立模块拆出。它也走同一套 LangGraph Runtime，只是入口不是主管即时提问，而是系统生成一条请求，例如“为今天生成主管每日洞察”。Runtime 仍然通过 Agentic Loop 自主决定查哪些指标、是否下钻证据、是否匹配知识和何时生成洞察；最终仍需组装 `AnswerContext`，再由 Answer Composer 生成洞察文本。

```text
daily_insight_trigger
  -> create_runtime_run(prompt=生成今日主管洞察)
  -> call_model
  -> query_metrics(overview / frt / agent_risk / team_comparison / root_causes)
  -> query_conversations(risk_samples / evidence)
  -> search_knowledge / analyze_knowledge_match
  -> verify_requirements
  -> assemble_answer_context
  -> compose_daily_insight
  -> save_daily_insights
```

`save_daily_insights` 只是后续把回答结果保存成可追问洞察资产的持久化动作，不代表新增 `Daily Insight Job` 一级模块。日报结果应该保存成可追问的洞察对象，每条洞察包含：

| 字段 | 说明 |
| --- | --- |
| `insight_type` | 风险、根因、对比、改善、优秀案例 |
| `priority_score` | 洞察优先级 |
| `summary` | 洞察摘要 |
| `metric_values` | 相关指标值 |
| `affected_scope` | 影响范围 |
| `root_causes` | 根因标签 |
| `evidence` | 脱敏证据 |
| `matched_coaching_guidance` | 命中的合规规则、SOP、培训主题和辅导建议 |
| `recommended_actions` | 建议动作 |

### 8.9 Answer Composer & Fallback Policy 原则

Runtime 中所有 LLM 输出、工具循环和最终回答需要遵守以下原则。最终回答层只消费 Runtime 组装好的 `AnswerContext`，不直接访问 02-05，也不重新计算指标或重新检索知识。

| 原则 | 要求 |
| --- | --- |
| 数据优先 | 任何数字结论必须来自工具返回 |
| 证据优先 | 高风险判断必须能下钻到会话或证据片段 |
| 不手算 | 不让模型从原始明细中自行计算聚合指标 |
| 不编造 | 数据缺失时明确说明缺口 |
| 管理口径 | 回答要面向主管，突出异常、原因、证据、动作 |
| 隐私保护 | 不展示手机号等敏感信息 |
| 可追问 | 回答中保留可追问的对象，例如坐席、团队、会话 ID |
| 知识约束 | 辅导建议优先基于已命中的合规规则、SOP 和培训材料 |

建议最终回答结构：

```text
结论：
异常：
原因：
证据：
建议动作：
可继续追问：
```

### 8.10 和现有 prompt-studio 的集成方式

当前 `prompt-studio` 已有自研 Agent 流程和 SSE 聊天能力，后续不需要推翻现有 UI。

建议集成方式：

| 模块 | 处理方式 |
| --- | --- |
| Chat UI | 复用现有聊天区和流式消息展示 |
| SSE API | 新增 Sentiment Agent 专用 route，或接入现有 Agent route 的任务分支 |
| Provider 设置 | 复用现有模型配置能力 |
| 消息存储 | 复用现有 session / message 存储 |
| LangGraph Runtime | 新增独立 `src/lib/sentiment-agent`，不要混进现有 prompt 生成 Agent |
| 证据卡片 | 后续可新增专用消息事件，用于展示会话证据和指标卡 |

第一版推荐新增独立 Sentiment Agent 入口，降低对现有 Prompt Agent 的影响。

### 8.11 错误处理和防护

| 场景 | 处理方式 |
| --- | --- |
| monorepo 接口失败 | 返回数据源异常，并提示哪些指标不可用 |
| 登录态失效 | 返回需要重新认证，不暴露 token 或 cookie |
| 数据为空 | 明确说明当前时间范围 / 客户线无数据，并提示需要补充的数据类型和接收邮箱 `Albert@cicada-speech.com` |
| 工具参数不完整 | Runtime 先调用 Planner 基于 thread context 补齐，仍缺失时再追问 |
| 证据不足 | 降低结论强度，不给确定性管理建议 |
| 指标冲突 | 标记为需要复核，例如历史评分和文本证据不一致 |
| 敏感信息 | 电话等字段只用脱敏值或哈希，不在回答中展示 |

## 9. Demo 第一版建议范围

第一版 Demo 建议聚焦客服主管最容易感知价值的场景：

| 场景 | 必要数据 |
| --- | --- |
| 今日服务总览 | 会话量、FRT 达标率、平均 FRT、负面率、质量分 |
| 坐席风险榜 | 坐席负面率、质量分、FRT 超时率、未闭环风险 |
| 团队对比 | 团队质量分、团队负面率、团队 FRT、团队根因分布 |
| 负面原因分析 | 负面会话、情绪触发点、客户痛点、根因标签 |
| 证据追问 | 会话 ID、轮次、脱敏片段、上下文摘要 |
| 每日洞察预留 | 异常摘要、影响范围、原因、证据、建议动作；第一版先沉淀指标和 AnswerContext，后续作为可追问洞察入口 |

第一版不建议优先做过重的能力：

| 暂缓能力 | 原因 |
| --- | --- |
| 全量工单闭环 | 当前主要数据是会话，未确认完整工单状态 |
| 完整 CSAT / NPS 体系 | 当前未确认是否有稳定评价数据源 |
| 复杂排班和人力预测 | 超出 Sentiment Analysis Agent 第一版边界 |
| 全自动考核结论 | Demo 阶段应先作为主管辅助分析，不直接替代管理判断 |

## 10. 当前文档资产

当前已沉淀的文档：

| 文档 | 说明 |
| --- | --- |
| `project-background-and-status.md` | 当前文档，说明项目背景、数据现状、边界、第一版模块划分、LangGraph-first Agent 架构和 Demo 第一版范围 |
| `01 LangGraph Runtime.md` | LangGraph Runtime 模块说明，包含 Prompt-driven Agentic Loop、工具循环、checkpoint、结果存放和前端过程事件 |
| `02 Time Window & Query Planner.md` | 查询参数标准化模块说明，包含 Runtime 交互链路、时间窗口、对比窗口、scope、指标意图、追问继承和校验兜底 |
| `03 Data & Metrics Store.md` | 数据和指标模块说明，包含 raw、normalized、window query、指标沉淀和证据数据来源 |
| `04 Knowledge & Evidence Engine.md` | 知识和证据模块说明，包含 knowledge asset、evidence snippet、wiki-grep provider、知识证据关联和 provider 升级路径 |
| `05 Tool Layer .md` | 工具层说明，包含 `query_metrics`、`query_conversations`、`search_knowledge`、`analyze_knowledge_match`、`generate_supervisor_guidance` 和数据缺失兜底逻辑 |
| `06 Answer Composer & Fallback Policy.md` | 最终回答层说明，包含 `AnswerContext`、文本回答结构、不编造规则、证据引用和缺数据兜底话术 |

## 11. 当前结论

当前项目可以按以下判断推进：

1. monorepo 提供的数据足够支撑 Sentiment Analysis Agent Demo 第一版。
2. 情绪分、质量分、坐席表现分和 FRT 报表都可以复用。
3. `prompt-studio` 应负责把这些数据清洗成更适合主管问答的数据层。
4. Agent 的核心价值不是重新算所有指标，而是把指标组织成“发现异常 -> 解释原因 -> 给出证据 -> 建议动作”的对话式管理流程。
5. 后续实现时应优先做数据拉取、指标沉淀、证据索引和 Prompt-driven LangGraph Runtime，而不是先做复杂 UI。
