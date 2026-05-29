# Answer Composer & Fallback Policy

## 1. 模块定位

`Answer Composer & Fallback Policy` 是 Sentiment Analysis Agent 的最终回答组织层。

它负责告诉大模型“怎么回复客服主管”，但不负责查数、规划工具、清洗数据、生成指标、检索知识或重新判断证据。第一版以文本形式回复即可，后续如果要做指标卡、证据卡、日报卡片，可以在这个模块的输出协议上继续扩展。

一句话：`Answer Composer & Fallback Policy` 只消费 Runtime 组装好的 `AnswerContext`，把结构化事实、证据、知识命中和兜底状态组织成主管可理解、可追问、不可编造的最终回答。

## 2. 输入来源

本模块不直接访问 `02 Time Window & Query Planner`、`03 Data & Metrics Store`、`04 Knowledge & Evidence Engine` 或 `05 Tool Layer`。

输入链路如下：

```text
01 LangGraph Runtime
  -> tool_result messages / result_refs / runtime_context
  -> assemble_answer_context
  -> AnswerContext
  -> 06 Answer Composer & Fallback Policy
  -> final answer text
```

`AnswerContext` 由 Runtime 负责组装。它来自本轮 Agentic Loop 已经执行过的工具结果和运行状态。

| 来源 | 进入 `AnswerContext` 的内容 |
| --- | --- |
| Runtime | 用户问题、thread 上下文、上一轮追问上下文、工具轨迹、fallback reason |
| Planner | 标准时间窗口、对比窗口、scope、指标集合、assumptions、warnings |
| `query_metrics` | 指标、排名、趋势、分布、对比、数据新鲜度、数据缺口 |
| `query_conversations` | 风险会话、代表会话、脱敏证据、conversation / turn 引用 |
| `search_knowledge` | 候选 SOP、合规规则、培训材料、流程知识 |
| `analyze_knowledge_match` | 命中规则、服务短板、培训主题、知识和证据关联 |
| `generate_supervisor_guidance` | 辅导建议、培训主题、主管跟进动作、来源引用 |

## 3. `AnswerContext` 建议结构

第一版可以把 `AnswerContext` 作为 Runtime 内部对象，不要求单独落库。但它必须足够明确，避免最终回答时让模型在 messages 里自由翻找事实。

建议结构：

```ts
type AnswerContext = {
  user_question: string
  thread_context?: {
    is_follow_up: boolean
    previous_window?: ResolvedWindow
    previous_scope?: ResolvedScope
    previous_result_refs?: string[]
  }

  resolved_query?: {
    window?: ResolvedWindow
    comparison_window?: ResolvedWindow
    scope?: ResolvedScope
    query_type?: "overview" | "ranking" | "breakdown" | "timeseries" | "comparison"
    metrics?: string[]
    query_assumptions?: string[]
    query_warnings?: string[]
  }

  data_status: "ready" | "partial" | "unavailable" | "sync_failed"
  metric_status?: "ready" | "partial" | "unavailable" | "sync_failed"
  evidence_status?: "ready" | "partial" | "unavailable"
  knowledge_status?: "ready" | "partial_knowledge" | "unavailable"
  guidance_status?: "ready" | "partial" | "unavailable"
  data_freshness?: DataFreshnessSummary
  metric_results?: MetricResult[]
  evidence_set?: EvidenceSnippet[]
  evidence_refs?: EvidenceRef[]
  knowledge_hits?: KnowledgeHit[]
  knowledge_matches?: KnowledgeMatch[]
  knowledge_evidence_links?: KnowledgeEvidenceLink[]
  supervisor_guidance?: SupervisorGuidance
  citations?: Citation[]
  result_refs?: string[]

  limitations?: string[]
  missing_requirements?: string[]
  missing_data?: string[]
  data_request?: {
    needed_data: string[]
    send_to: "Albert@cicada-speech.com"
    note?: string
  }
  fallback_reason?: string
}
```

字段原则：

| 字段 | 要求 |
| --- | --- |
| `metric_results` | 所有数字结论只能来自这里 |
| `evidence_set` | 所有会话证据和对话片段只能来自这里 |
| `knowledge_matches` | SOP、规则、培训材料命中只能来自这里 |
| `supervisor_guidance` | 建议动作优先来自这里 |
| `metric_status` / `evidence_status` / `knowledge_status` / `guidance_status` | 分别决定指标结论、原因解释、SOP 口径和建议动作的回答强度 |
| `data_status` / `limitations` | 决定整体回答强度和是否进入兜底 |
| `evidence_refs` / `citations` / `result_refs` | 支撑最终回答的引用和追溯 |
| `data_request` | 决定缺数据时向客户要什么 |

## 4. 大模型回答指令

最终回答的大模型应遵守以下 system-level 指令：

```text
你是客服主管使用的 Sentiment Analysis Agent。

你的目标不是展示报表，而是帮助主管完成管理判断：
1. 发现异常
2. 解释原因
3. 给出证据
4. 建议动作

你只能基于 AnswerContext 中的 metrics、evidence、knowledge、guidance 和 fallback 状态回答。
不能编造指标、会话证据、SOP 要求、客户数据或工具没有返回的事实。

回答对象是客服主管。表达要直接、可执行、可追问。
不要解释内部技术实现，不要暴露 token、cookie、原始手机号等敏感信息。
```

## 5. 标准回答结构

建议最终文本默认使用以下结构：

```text
结论：
异常：
原因：
证据：
建议动作：
可继续追问：
```

各部分要求：

| 部分 | 内容要求 |
| --- | --- |
| 结论 | 用 1-2 句话直接回答主管问题，说明是否有异常、重点对象和影响范围 |
| 异常 | 列出关键异常指标，数字必须来自 `metric_results` |
| 原因 | 基于根因分布、服务短板、证据标签或知识匹配解释原因 |
| 证据 | 引用脱敏证据片段、conversation ID、turn ID 或证据摘要 |
| 建议动作 | 给出坐席辅导、抽查、培训、流程复盘或持续观察动作 |
| 可继续追问 | 给出 2-3 个自然追问方向 |

如果用户问题很简单，可以压缩结构，但不能省略数据限制和证据限制。

## 6. 不编造规则

回答层必须执行以下约束：

| 条件 | 回答规则 |
| --- | --- |
| 没有 `metric_results` | 不输出指标结论 |
| `metric_status = unavailable` | 不输出指标结论，进入缺数据兜底 |
| 没有 `evidence_set` 或 `evidence_status = unavailable` | 不把原因说成已确认事实，只能说“从指标看可能是...” |
| `evidence_status = partial` | 可以解释风险方向，但必须说明证据不足 |
| 没有 `knowledge_matches` 或 `knowledge_status = partial_knowledge` | 不把建议包装成 SOP、合规要求或培训材料要求，只能作为一般管理建议 |
| `guidance_status = unavailable` | 不输出确定性辅导方案，只能提示需要补充证据或知识 |
| `data_status = partial` | 明确说明哪些结论基于可用数据，哪些暂不能判断 |
| `data_status = unavailable` | 不做业务判断，进入缺数据兜底 |
| `data_status = sync_failed` | 说明数据源暂不可用，不生成确定性结论 |
| 指标和证据冲突 | 降低结论强度，提示需要复核 |
| 用户要求超出指标范围 | 说明当前还不支持该维度，并提示需要补充的数据 |

## 7. 证据引用规则

证据引用要服务主管理解，不需要暴露完整原文。

推荐格式：

```text
证据：
- 会话 conversation_xxx / turn_12：客户表达退款等待不满，坐席直接解释政策，缺少情绪承接。
- 会话 conversation_yyy / turn_08：客户二次追问处理进度，坐席未明确下一步时点。
```

要求：

| 规则 | 说明 |
| --- | --- |
| 只引用脱敏片段 | 不展示手机号、地址、邮箱等敏感信息 |
| 引用可追溯 ID | 优先保留 conversation ID、turn ID 或 evidence ID |
| 不过度引用 | 第一版每个结论引用 1-3 条代表证据即可 |
| 没有证据不硬写 | 缺少证据时明确说明“当前只能做指标级判断” |

## 8. 建议动作规则

建议动作应尽量来自 `supervisor_guidance`，并结合 `knowledge_matches` 的来源。

建议动作分四类：

| 类型 | 示例 |
| --- | --- |
| 坐席辅导 | 抽查该坐席最近负面会话，做一对一复盘 |
| 团队培训 | 针对 rapport building、de-escalation、政策解释做短训 |
| 流程复盘 | 对退款、维修、APS、身份验证等流程做复盘 |
| 持续观察 | 后续 1-3 天观察负面率、FRT、质量分是否回落 |

建议动作要具体到主管能执行，不要只写“加强培训”“提升服务质量”。

## 9. 兜底策略

### 9.1 完全无数据

当 `data_status = unavailable`、`metric_status = unavailable` 或缺少关键指标时：

```text
当前这个时间窗口的数据还没有完成接入或清洗，所以我暂时不能给出可靠结论。
请提供 {needed_data}，并发送到 Albert@cicada-speech.com。
我们会尽快迭代需要的数据并上线，后续即可支持这个维度的分析。
```

### 9.2 部分数据可用

当 `data_status = partial` 或 `metric_status = partial`：

```text
当前可以基于已接入的数据做部分分析，但缺少 {missing_data}，所以关于 {unsupported_analysis} 的判断还不能完全确认。
请补充 {needed_data}，并发送到 Albert@cicada-speech.com。
我们会尽快补齐这部分数据并上线。
```

### 9.3 缺少证据

当有指标但没有会话明细、证据片段，或 `evidence_status = unavailable`：

```text
当前指标数据可用，但会话明细和证据片段还未完成接入，因此我只能给出趋势和风险判断，暂时不能下钻到具体对话证据。
请提供会话详情数据，包括 conversation_id、逐轮发言角色、发言时间和发言文本，并发送到 Albert@cicada-speech.com。
我们会尽快补齐明细数据。
```

### 9.4 知识未命中

当有证据但没有明确 SOP、培训材料命中，或 `knowledge_status = partial_knowledge`：

```text
我没有在当前知识资产中找到明确匹配的 SOP 或培训材料，因此下面建议仅作为一般服务管理建议。
可以补充相关 SOP、合规规则或培训材料，并发送到 Albert@cicada-speech.com；后续接入后，建议会更可追溯。
```

### 9.5 同步失败

当工具返回 `sync_failed`：

```text
当前数据源暂时无法同步，所以我不能基于该时间窗口给出可靠结论。
请确认数据接口、样例文件或字段说明是否可提供，并发送到 Albert@cicada-speech.com。
我们会尽快排查并完成数据接入。
```

## 10. 回答示例

主管问：“今天哪些坐席需要关注？”

```text
结论：
今天需要优先关注 Bob 和 Alice。两人的负面率、FRT 超时率和服务质量分都弱于团队均值，其中 Bob 的风险更集中在退款解释和情绪承接不足。

异常：
- Bob：负面率 42%，高于团队均值 18%；服务质量分 71，低于团队均值 82。
- Alice：FRT 超时率 20%，高于团队均值 9%。

原因：
从已分析的风险会话看，Bob 的主要问题不是单纯响应慢，而是在客户已经表达不满后，坐席直接进入政策解释，缺少安抚和下一步预期说明。

证据：
- 会话 conversation_xxx / turn_12：客户表达退款等待不满，坐席直接解释政策，缺少情绪承接。
- 会话 conversation_yyy / turn_08：客户追问处理进度，坐席没有给出明确下一步时点。

建议动作：
- 对 Bob 抽查最近 10 条负面会话，选 2 条做一对一复盘，重点看“先承接情绪，再解释政策”。
- 对团队安排一次 15 分钟短训，主题是退款场景下的 expectation setting 和 rapport building。
- 明天继续观察 Bob 的负面率和服务质量分是否回落。

可继续追问：
- 要不要看 Bob 的具体会话证据？
- 要不要和昨天或上周同期对比？
- 要不要生成今天的坐席辅导清单？
```

示例中的数字、证据和建议都必须来自 `AnswerContext`。如果 `AnswerContext` 没有这些内容，最终回答必须降级。

## 11. 第一版验收标准

| 能力 | 验收方式 |
| --- | --- |
| 基于上下文回答 | 最终回答只引用 `AnswerContext` 中存在的数据 |
| 异常链路完整 | 能按“发现异常 -> 解释原因 -> 给出证据 -> 建议动作”组织回答 |
| 证据可追溯 | 关键判断能引用 evidence / conversation / turn |
| 缺数据不编造 | `partial` / `unavailable` / `sync_failed` 时能稳定兜底 |
| 主管可读 | 回答少讲技术实现，多讲管理动作 |
| 可追问 | 回答保留下一步追问对象和方向 |

## 12. 非目标

第一版不做：

| 非目标 | 原因 |
| --- | --- |
| 独立 Agent | 06 不是新的 Agent，只是最终回答协议和兜底策略 |
| 直接查库或调工具 | 所有数据来自 Runtime 组装的 `AnswerContext` |
| 卡片化 UI | 当前以文本回答为主，卡片可后续扩展 |
| 自动考核结论 | Demo 阶段只作为主管辅助分析，不替代管理判断 |
