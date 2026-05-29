# Time Window & Query Planner

## 1. 模块定位

`Time Window & Query Planner` 是 Sentiment Analysis Agent 的查询参数标准化模块。

它服务于 `LangGraph Runtime` 和 `Tool Layer`，负责把 Runtime / LLM 形成的语义化工具调用转换成稳定、可校验、可执行的查询参数。

运行链路上它位于 `Tool Layer` 前面，但代码依赖上不建议让 Planner 直接 import 或调用 Tool。第一版由 `LangGraph Runtime.execute_action` 负责串联：先调用 Planner 生成 `resolved_tool_input`，再把标准参数交给 Tool Layer。

本模块不作为独立 Agent，也不作为固定前置节点。第一版不采用：

```text
parse_question -> plan_analysis -> fixed_fetch_nodes
```

而采用接近 Claude Code 的 Agentic Loop 模式：

```text
LLM 负责理解问题和选择工具
Runtime 负责执行工具循环
Time Window & Query Planner 负责在工具执行前标准化查询参数
Tool Layer 负责用标准参数查询数据和证据
```

一句话：`LangGraph Runtime` 决定“要不要查、查哪个工具、查完是否继续”，`Time Window & Query Planner` 负责“这个工具调用里的时间、对象、指标和查询类型到底是什么”。

## 2. 和 01 LangGraph Runtime 的交互链路

`Time Window & Query Planner` 不在用户问题入口处强行解析完整意图，而是在 Runtime 执行 tool call 前被调用。

推荐链路：

```text
用户提问
  -> 01 LangGraph Runtime.load_context
      加载 thread 历史、默认客户线、上一轮 window、scope、tool result

  -> 01 LangGraph Runtime.call_model
      LLM 在 Prompt 和工具契约约束下理解问题，并决定下一步工具调用

  -> LLM 输出 tool_use
      例如 query_metrics({
        time_expression: "today",
        scope_expression: "Bob",
        metric_intent: "agent risk",
        query_type: "ranking"
      })

  -> 01 LangGraph Runtime.execute_action
      Runtime 找到 Tool Layer 工具，并做基础 schema 校验

  -> 02 Time Window & Query Planner.normalize_tool_query_params
      标准化 time / comparison / scope / metrics / query_type / freshness

  -> 05 Tool Layer.query_metrics
      使用标准化后的参数查询 Data & Metrics Store

  -> 01 LangGraph Runtime.append_tool_result
      Runtime 把 tool result 回注到 messages、trace 和 checkpoint

  -> 01 LangGraph Runtime.call_model
      LLM 根据结果决定继续查证据、查知识，或生成最终回答
```

因此，`02` 是 Runtime 工具执行阶段的参数标准化组件，不是 `01` 的替代品。

## 3. 模块边界

| 模块 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| `01 LangGraph Runtime` | Agentic Loop、Prompt、工具选择、状态、checkpoint、追问上下文、错误恢复 | 不负责具体时间规则、指标映射和查询参数标准化 |
| `02 Time Window & Query Planner` | 标准化时间窗口、对比窗口、对象范围、指标集合、查询类型和 freshness | 不决定完整分析路径，不直接查数，不生成最终回答 |
| `05 Tool Layer` | 暴露 `query_metrics`、`query_conversations` 等工具接口，接收 `resolved_tool_input` 并查询底层服务 | 不承载复杂自然语言时间解析规则，不直接处理语义化时间 |
| `03 Data & Metrics Store` | 接收标准 window query，查询离线沉淀的指标结果和窗口缓存 | 不理解自然语言时间表达，不作为在线 Agent 工具 |

## 4. 输入

Planner 的输入来自 Runtime 执行工具时的上下文和 LLM 生成的 tool input。

建议接口：

```ts
type NormalizeToolQueryParamsInput = {
  toolName: "query_metrics" | "query_conversations"
  rawInput: SemanticToolInput
  runtimeContext: PlannerRuntimeContext
}

type SemanticToolInput = {
  time_expression?: string
  comparison_expression?: string
  scope_expression?: string
  metric_intent?: string
  query_type?: string
  metrics?: string[]
  filters?: Record<string, unknown>
  limit?: number
  freshness?: "realtime" | "cache_first" | "historical"
}

type PlannerRuntimeContext = {
  now: string
  timezone: string
  defaultAccount?: string
  threadContext?: {
    lastWindow?: ResolvedWindow
    lastComparisonWindow?: ResolvedWindow
    lastScope?: ResolvedScope
    lastMetricIntent?: string
    lastQueryType?: string
    lastRankedAgents?: string[]
    lastTeams?: string[]
  }
}
```

`rawInput` 可以是语义化的，例如 `today`、`Bob`、`risk ranking`。Planner 的职责是把它们转成工具和数据层可直接执行的结构。

## 5. 输出

Planner 输出标准化后的工具入参。

```ts
type NormalizeToolQueryParamsResult =
  | {
      status: "ready" | "adjusted"
      resolvedInput: ResolvedToolInput
      assumptions: string[]
      warnings: string[]
    }
  | {
      status: "needs_clarification" | "invalid" | "unsupported"
      reason: string
      missingFields?: string[]
      clarificationQuestion?: string
      userMessage: string
    }

type ResolvedToolInput = {
  window: ResolvedWindow
  comparison_window?: ResolvedWindow
  scope: ResolvedScope
  query_type: "overview" | "ranking" | "breakdown" | "timeseries" | "comparison"
  metrics: string[]
  group_by?: string[]
  filters?: Record<string, unknown>
  freshness: "realtime" | "cache_first" | "historical"
  limit?: number
}

type ResolvedWindow = {
  label: string
  start: string
  end: string
  timezone: string
  granularity: "none" | "hour" | "day" | "week"
}

type ResolvedScope = {
  account?: string
  team?: string | null
  agent?: string | null
}
```

当 `status = ready` 或 `adjusted` 时，Runtime 继续执行对应工具。

当 `status = needs_clarification`、`invalid` 或 `unsupported` 时，Runtime 不应该直接查数，而应把 Planner 的结果作为 tool result 回注给 LLM，让 LLM 追问用户或生成可解释兜底。

Planner 输出中需要进入最终 `AnswerContext` 的字段如下：

| Planner 输出 | `AnswerContext` 字段 | 用途 |
| --- | --- | --- |
| `resolvedInput.window` | `resolved_query.window` | 告诉回答层本次结论对应的明确时间窗口 |
| `resolvedInput.comparison_window` | `resolved_query.comparison_window` | 支撑同比、环比、上一周期对比表达 |
| `resolvedInput.scope` | `resolved_query.scope` | 标明客户线、团队、坐席范围 |
| `resolvedInput.query_type` | `resolved_query.query_type` | 说明本次是总览、排名、趋势、分布还是对比 |
| `resolvedInput.metrics` | `resolved_query.metrics` | 约束回答只能围绕已查询或计划查询的指标展开 |
| `assumptions` | `query_assumptions` | 当用户表达不完整时，告诉回答层采用了哪些默认假设 |
| `warnings` | `query_warnings` | 提醒回答层说明窗口、范围或 freshness 的限制 |
| `needs_clarification` / `invalid` / `unsupported` | `fallback_reason`、`missing_requirements` | 让回答层生成追问或可解释兜底 |

本模块只提供查询语义的标准化结果，不直接生成面向主管的最终文本。

## 6. 时间窗口标准化

时间窗口必须转成明确的 `start`、`end`、`timezone`，不能把 `today`、`this week`、`最近` 这类自然语言传给 Data & Metrics Store。

默认规则：

| 用户表达 | 标准化方式 |
| --- | --- |
| 今天 / 今日 | 当前时区当天 00:00 到 `now` |
| 昨天 | 当前时区昨天 00:00 到今天 00:00 |
| 最近 7 天 | 从 `now` 向前滚动 7 天到 `now` |
| 最近 30 天 | 从 `now` 向前滚动 30 天到 `now` |
| 本周 | 当前时区本周起始到 `now` |
| 上周 | 上一个完整自然周 |
| 本月 | 当前时区本月 1 日 00:00 到 `now` |
| 上月 | 上一个完整自然月 |
| 某一天 | 该日期 00:00 到下一天 00:00 |
| 自定义起止日期 | 使用用户给出的开始和结束时间 |

示例：假设 `now = 2026-05-26T10:30:00+08:00`，用户说“今天”：

```json
{
  "label": "today",
  "start": "2026-05-26T00:00:00+08:00",
  "end": "2026-05-26T10:30:00+08:00",
  "timezone": "Asia/Shanghai",
  "granularity": "none"
}
```

窗口边界原则：

| 原则 | 说明 |
| --- | --- |
| 显式时区 | 所有窗口必须包含 `timezone` |
| 实时窗口 | “今天”“本周”“本月”这类未完成周期，`end = now` |
| 完整历史窗口 | “昨天”“上周”“上月”使用完整自然周期 |
| 数据层只收标准窗口 | Data & Metrics Store 不处理自然语言时间表达 |

## 7. 对比窗口生成

如果用户表达对比意图，Planner 需要生成 `comparison_window`。

| 用户表达 | comparison window |
| --- | --- |
| 和昨天比 | 昨天同时间段 |
| 和上周同期比 | 上周同时间段 |
| 和上一周期比 | 与 target window 等长的上一个窗口 |
| 比上周 | 上一个完整自然周，适用于当前窗口是本周或用户明确说本周 |
| 比上月 | 上一个完整自然月，适用于当前窗口是本月或用户明确说本月 |

示例：`target_window = 2026-05-26T00:00:00+08:00` 到 `2026-05-26T10:30:00+08:00`，用户说“和昨天比”：

```json
{
  "label": "previous_day_same_time",
  "start": "2026-05-25T00:00:00+08:00",
  "end": "2026-05-25T10:30:00+08:00",
  "timezone": "Asia/Shanghai",
  "granularity": "none"
}
```

## 8. 聚合粒度

Planner 需要根据用户问题和窗口长度设置 `granularity`。

| 场景 | granularity |
| --- | --- |
| 单点总览、排名、根因分布 | `none` |
| 今日实时趋势 | `hour` |
| 最近 7 天 / 最近 30 天趋势 | `day` |
| 周期级历史趋势 | `week` |
| 用户明确要求“按小时” | `hour` |
| 用户明确要求“按天” | `day` |

`granularity` 只决定聚合方式，不改变 target window。

## 9. Scope 标准化

Scope 标准化负责把用户表达映射成可查询的 `account`、`team`、`agent`。

优先级：

1. 使用用户本轮明确指定的对象。
2. 如果本轮没有指定，继承 thread context 中上一轮 scope。
3. 如果仍没有客户线，使用 `defaultAccount`。
4. 如果没有默认客户线，返回 `needs_clarification`。

示例：

| 用户表达 | 标准化结果 |
| --- | --- |
| Bob | `scope.agent = "Bob"` |
| A 组 | `scope.team = "A 组"` |
| hisensesentimentanalysis | `scope.account = "hisensesentimentanalysis"` |
| 那 Bob 呢 | 继承上一轮 window / account，只替换 `agent = "Bob"` |
| 和昨天比呢 | 继承上一轮 scope / metrics，只新增 comparison window |

如果存在坐席重名、团队别名或 account 别名，第一版可以先做轻量字典映射；匹配不到时不要猜测，返回可追问错误。

## 10. 指标意图映射

Planner 需要把主管自然语言中的业务意图映射到 `query_type` 和 `metrics`。

第一版建议先支持以下映射：

| 用户说法 | query_type | metrics |
| --- | --- | --- |
| 今天整体怎么样 / 今日服务总览 | `overview` | `conversation_count`、`negative_rate`、`service_quality_avg`、`frt_sla_compliance_rate`、`frt_avg_response_time_seconds` |
| 哪些坐席要关注 / 坐席风险榜 | `ranking` | `agent_negative_rate`、`agent_service_quality_avg`、`agent_frt_breach_rate`、`agent_unresolved_rate` |
| 哪些团队有问题 / 团队对比 | `ranking` | `team_negative_rate`、`team_service_quality_avg`、`frt_sla_compliance_rate`、`team_unresolved_rate` |
| 为什么负面高 / 负面原因 | `breakdown` | `daily_top_root_causes`、`daily_top_negative_triggers`、`service_failure_stage`、`issue_category_new` |
| 最近趋势 / 这几天变化 | `timeseries` | `negative_rate`、`service_quality_avg`、`frt_sla_compliance_rate` |
| 和昨天比 / 和上周比 | `comparison` | 继承当前指标集合，并生成 delta |
| 给我具体例子 / 看证据 | `breakdown` 或传给 `query_conversations` | `evidence_snippets`、`negative_trigger_turns` |
| 这个坐席怎么 coach | `breakdown`，后续由 Runtime 继续调用知识工具 | `agent_negative_rate`、`agent_service_quality_avg`、`top_root_causes`、`service_failure_stage` |

指标名称必须和 `03 Data & Metrics Store.md` 中定义的指标保持一致。Planner 只选择指标，不计算指标。

## 11. Freshness 策略

`freshness` 告诉 Tool Layer / Data & Metrics Store 是优先查缓存，还是要求返回当前已接入数据里的最新可用结果。

| 场景 | freshness |
| --- | --- |
| 今天、现在、实时、当前 | `realtime` |
| 昨天、上周、历史日期 | `historical` |
| 没有明确实时要求的普通查询 | `cache_first` |
| 追问上一轮结果 | 默认继承上一轮 freshness |

`freshness = realtime` 不代表运行时要在线清洗或重拉数据。Data & Metrics Store 仍需要返回 `data_freshness`、数据覆盖情况和缺口状态。

## 12. 校验和兜底

Planner 只做参数级兜底，不做数据级兜底。

| 场景 | Planner 行为 |
| --- | --- |
| 未指定时间 | 优先继承上一轮窗口；没有上一轮则默认 `today` 并记录 assumption |
| 未指定 account | 使用 `defaultAccount`；没有默认值则 `needs_clarification` |
| 时间表达无法解析 | 返回 `needs_clarification` |
| 坐席或团队名称模糊 | 返回 `needs_clarification`，提示用户指定对象 |
| 指标意图不支持 | 返回 `unsupported`，交给 Runtime / Answer Composer 兜底 |
| 窗口过大 | 允许执行，但设置 `freshness = historical` 并记录 warning |

可追问错误示例：

```json
{
  "status": "needs_clarification",
  "reason": "missing_account",
  "missingFields": ["account"],
  "clarificationQuestion": "你想查看哪个客户线的数据？",
  "userMessage": "当前问题缺少客户线，暂时无法确定查询范围。请指定 account，或配置默认客户线后再查询。"
}
```

Runtime 收到这个结果后，不应该让工具继续查数据，而应把这个结果作为 tool result 回注给 LLM。

## 13. 追问继承

Planner 需要支持主管连续追问。

追问继承原则：

| 追问 | 继承 | 替换 / 新增 |
| --- | --- | --- |
| 那 Bob 呢 | 继承上一轮 window、account、metric intent | `scope.agent = Bob` |
| 和昨天比呢 | 继承上一轮 window、scope、metrics | 新增 `comparison_window`，`query_type = comparison` |
| 给我具体例子 | 继承上一轮 window、scope、风险对象 | 切换到 `query_conversations` 的 evidence / risk_samples 模式 |
| 为什么高 | 继承上一轮异常对象和窗口 | `query_type = breakdown`，补充根因和触发点指标 |
| 这个怎么 coach | 继承上一轮证据和异常对象 | Runtime 后续应调用知识工具 |

Planner 只负责继承和标准化参数。是否继续查证据、查知识、生成建议，由 Runtime 的 Agentic Loop 决定。

## 14. 示例

### 14.1 今日坐席风险榜

LLM tool call：

```json
{
  "tool_name": "query_metrics",
  "time_expression": "today",
  "metric_intent": "agent risk ranking",
  "query_type": "ranking"
}
```

Planner 输出：

```json
{
  "status": "adjusted",
  "resolvedInput": {
    "window": {
      "label": "today",
      "start": "2026-05-26T00:00:00+08:00",
      "end": "2026-05-26T10:30:00+08:00",
      "timezone": "Asia/Shanghai",
      "granularity": "none"
    },
    "scope": {
      "account": "hisensesentimentanalysis",
      "team": null,
      "agent": null
    },
    "query_type": "ranking",
    "metrics": [
      "agent_negative_rate",
      "agent_service_quality_avg",
      "agent_frt_breach_rate",
      "agent_unresolved_rate"
    ],
    "freshness": "realtime",
    "limit": 20
  },
  "assumptions": [
    "未指定客户线，使用默认 account: hisensesentimentanalysis"
  ],
  "warnings": []
}
```

### 14.2 追问 Bob 为什么高

上一轮 context：

```json
{
  "lastWindow": {
    "label": "today",
    "start": "2026-05-26T00:00:00+08:00",
    "end": "2026-05-26T10:30:00+08:00",
    "timezone": "Asia/Shanghai",
    "granularity": "none"
  },
  "lastScope": {
    "account": "hisensesentimentanalysis"
  },
  "lastMetricIntent": "agent risk ranking"
}
```

用户追问：

```text
那 Bob 为什么高？
```

Planner 输出：

```json
{
  "status": "ready",
  "resolvedInput": {
    "window": {
      "label": "today",
      "start": "2026-05-26T00:00:00+08:00",
      "end": "2026-05-26T10:30:00+08:00",
      "timezone": "Asia/Shanghai",
      "granularity": "none"
    },
    "scope": {
      "account": "hisensesentimentanalysis",
      "team": null,
      "agent": "Bob"
    },
    "query_type": "breakdown",
    "metrics": [
      "agent_negative_rate",
      "top_root_causes",
      "negative_trigger_turns",
      "service_failure_stage",
      "agent_frt_breach_rate"
    ],
    "freshness": "realtime",
    "limit": 20
  },
  "assumptions": [
    "追问未指定时间窗口，继承上一轮 window: today"
  ],
  "warnings": []
}
```

## 15. 实现建议

第一版建议实现为纯函数 + 少量配置，不需要独立 LLM。

建议文件结构：

```text
src/lib/sentiment-agent/planner/
  normalize-tool-query-params.ts
  resolve-time-window.ts
  resolve-comparison-window.ts
  resolve-scope.ts
  resolve-metric-intent.ts
  schemas.ts
```

内部处理顺序：

```text
1. 读取 rawInput 和 runtimeContext
2. 解析 / 继承 window
3. 解析 comparison_window
4. 解析 / 继承 scope
5. 映射 metric_intent 到 query_type 和 metrics
6. 判断 freshness 和 granularity
7. 校验必需字段
8. 返回 resolvedInput 或 needs_clarification
```

第一版不需要引入复杂规则引擎。时间表达、scope 别名、指标映射都可以先用可测试的确定性代码实现；后续如果自然语言表达明显变多，再考虑增加 LLM 辅助解析。

## 16. 非目标

第一版不做：

| 非目标 | 原因 |
| --- | --- |
| 独立 Planner Agent | 会和 Runtime 的 Agentic Loop 重叠 |
| 固定完整分析计划 | 主管问题变化大，固定计划容易脆弱 |
| 直接访问数据库 | 数据访问属于 Tool Layer 和 Data & Metrics Store |
| 生成最终回答 | 回答组织属于 Runtime 和 Answer Composer |
| 复杂多语言日期解析 | Demo 第一版先覆盖中英文常见表达 |
| 全量实体消歧系统 | 第一版先用默认 account、上下文继承和轻量别名表 |

## 17. 第一版验收标准

| 能力 | 验收方式 |
| --- | --- |
| 时间标准化 | “今天、昨天、最近 7 天、本周、上周”能转成明确窗口 |
| 对比窗口 | “和昨天比、和上周同期比”能生成 comparison window |
| 追问继承 | “那 Bob 呢”“和昨天比呢”“给我具体例子”能继承上一轮上下文 |
| 指标映射 | 总览、坐席风险、团队对比、根因、趋势能映射到正确指标集合 |
| 参数校验 | 缺 account、时间不明、对象不明时返回可解释状态 |
| Runtime 兼容 | 不改变 Runtime 的 Agentic Loop，只在 tool execution 前标准化参数 |
| Tool Layer 兼容 | `query_metrics` 和 `query_conversations` 只接收标准化参数执行查询 |
