# Sentiment Analysis Agent 指标定义

## 1. 指标范围

本文只定义 Sentiment Analysis Agent Demo 第一阶段需要沉淀的指标内容，不包含 Agent 架构、LangChain 执行流程、前端交互和接口实现。

本 Demo 的指标在 `prompt-studio` 内基于 monorepo 提供的会话数据进行重新清洗和沉淀。monorepo 中已有的情绪评分和服务质量评分可以复用，作为历史基线、弱标签和聚合对比输入；`prompt-studio` 负责做标准化、异常校验、缺失补算、证据关联和面向主管的派生指标输出。

可复用的历史评分字段包括：

| 字段 | 处理方式 |
| --- | --- |
| `sentiment` | 作为历史情绪标签复用，进入标准化后的情绪指标 |
| `score` / `sentiment_score` | 作为历史情绪分复用，进入情绪分归一化和趋势计算 |
| `agent_quality_score` | 作为历史服务质量分复用，进入质量基线和坐席对比 |
| `agent_performance_score` | 作为历史坐席表现分复用，进入表现基线和团队对比 |
| `message[].label` / `message[].score` / `label_sub_words` | 作为逐轮历史情绪弱标签复用，用于情绪轨迹和触发点分析 |

不使用的人工修正字段包括：

| 字段 | 处理方式 |
| --- | --- |
| `is_edit` | 不使用 |
| `reason_for_change` / `detailed_reason` | 不使用 |
| `sentiment_edit_history` | 不使用 |

## 2. 当前可用输入信号

新指标基于以下会话原始信号和可复用历史评分信号生成：

| 信号类别 | 字段 | 用途 |
| --- | --- | --- |
| 会话标识 | `conversation_id` | 会话去重、指标聚合、证据定位 |
| 客户线 | `account` | 不同业务线、品牌或项目维度聚合 |
| 时间 | `date` | 日报、趋势、同比环比、班次分析 |
| 坐席 | `agent` | 坐席维度表现分析 |
| 团队 | `team` | 团队维度对比分析 |
| 地区 | `areas` | 地区维度问题分布和情绪差异 |
| 会话时长 | `duration` | 效率、复杂度、异常长会话识别 |
| 首响 | `frt` | 首次响应效率；后续可用 transcript 重新校验 |
| FRT 整体报表 | `/api/sentiment_frt_report/` | 可复用整体首响 SLA、平均 FRT、超时会话数 |
| FRT 坐席报表 | `/api/sentiment_agent_frt_report/` | 可复用坐席级平均 FRT、超时率、达标状态 |
| 会话标题 | `conversation_title` | 辅助问题归类和主题摘要 |
| 分类 | `category` | 可作为弱标签参考，不直接作为最终问题分类 |
| 用户标识 | `phone` | 仅用于脱敏后的去重或复访判断，不直接展示 |
| 逐轮角色 | `message[].event` | 区分用户和坐席发言 |
| 逐轮文本 | `message[].text` | 情绪、服务质量、根因、证据抽取 |
| 逐轮时间 | `message[].time` | 响应间隔、等待时间、对话阶段划分 |
| 轮次顺序 | message 顺序 | 对话轨迹、情绪变化、问题推进分析 |
| 历史会话情绪 | `sentiment` | 复用为历史情绪标签 |
| 历史会话情绪分 | `score` / `sentiment_score` | 复用为历史情绪基线 |
| 历史逐轮情绪 | `message[].label` / `message[].score` | 复用为逐轮情绪弱标签 |
| 历史质量分 | `agent_quality_score` | 复用为历史服务质量基线 |
| 历史表现分 | `agent_performance_score` | 复用为历史坐席表现基线 |

当前 FRT 报表接口可直接复用的字段：

| 接口 | 字段 | 说明 |
| --- | --- | --- |
| `/api/sentiment_frt_report/` | `sla_compliance_rate` | FRT SLA 达标率 |
| `/api/sentiment_frt_report/` | `agv_response_time` | 平均首响时间，接口字段名当前为 `agv_response_time` |
| `/api/sentiment_frt_report/` | `sla_breaches` | FRT 超阈值会话数 |
| `/api/sentiment_agent_frt_report/` | `agent` | 坐席名称 |
| `/api/sentiment_agent_frt_report/` | `avg_frt` | 坐席平均首响时间 |
| `/api/sentiment_agent_frt_report/` | `total_conversations` | 坐席纳入 FRT 统计的会话数 |
| `/api/sentiment_agent_frt_report/` | `breaches` | 坐席 FRT 超阈值会话数 |
| `/api/sentiment_agent_frt_report/` | `breach_rate` | 坐席 FRT 超阈值占比 |
| `/api/sentiment_agent_frt_report/` | `status` | 坐席 FRT 是否达标，当前为 `Met` / `No Met` |

## 3. Data & Metrics Store

`Data & Metrics Store` 是 Sentiment Analysis Agent 的数据和指标层，负责把 monorepo 原始数据转成 Agent 可以稳定查询的本地数据资产。

这个模块是离线数据资产层，不直接服务自然语言请求，也不直接暴露给 `LangGraph Runtime`。运行时只能通过 `05 Tool Layer .md` 查询它；时间、scope、指标意图必须先由 `02 Time Window & Query Planner.md` 标准化。

这个模块合并以下职责：

| 职责 | 说明 |
| --- | --- |
| Raw data 拉取 | 按时间窗口、客户线、团队、坐席从 monorepo 获取原始数据 |
| Raw data 落库 | 保存上游接口原始返回，支持追溯和重跑 |
| Normalized data 清洗 | 标准化会话、逐轮消息、时间、坐席、团队、评分、FRT |
| Metrics 生成 | 生成会话级、坐席级、团队级、业务线级指标 |
| Window query | 按 Planner 标准化后的时间窗口查询指标 |
| Window cache | 对高频窗口聚合结果做缓存，减少重复计算 |
| 数据缺失兜底 | 本地没有数据时返回明确缺口，供 Tool Layer 和回答层提示客户需要补充的数据 |

### 3.1 数据分层

第一版建议分 4 层，不需要一开始引入外部数仓。

| 层级 | 数据对象 | 作用 |
| --- | --- | --- |
| L0 Raw | `sentiment_raw_fetches`、`sentiment_raw_conversations`、`sentiment_raw_details`、`sentiment_raw_reports` | 保存 monorepo 原始返回，支持审计、追溯和重跑 |
| L1 Normalized | `sentiment_conversations`、`sentiment_turns`、`sentiment_frt_reports`、`sentiment_agent_performance`、`sentiment_team_performance` | 标准化后的事实表 |
| L2 Metrics | `sentiment_conversation_metrics`、`sentiment_agent_metrics`、`sentiment_team_metrics`、`sentiment_evidence_snippets` | 可解释的会话级和实体级指标 |
| L3 Window Cache | `sentiment_metric_windows`、`sentiment_metric_window_items` | 按任意时间窗口缓存聚合结果 |

### 3.2 Raw data 怎么落

Raw 层只做最少加工，核心目标是保留 monorepo 原始返回。

建议 Raw 表：

| 表 | 来源 | 粒度 | 说明 |
| --- | --- | --- | --- |
| `sentiment_raw_fetches` | 所有接口 | 一次拉取任务 | 记录拉取参数、时间窗口、状态、错误、数据量 |
| `sentiment_raw_conversations` | `/api/sentimentSearch/` | 会话 | 保存会话列表原始 item |
| `sentiment_raw_details` | `/api/sentimentDetail/` | 会话详情 | 保存逐轮消息原始 detail |
| `sentiment_raw_reports` | FRT / performance 报表接口 | 报表结果 | 保存报表原始 JSON |

Raw 层关键字段：

| 字段 | 说明 |
| --- | --- |
| `id` | 本地记录 ID |
| `source` | 来源接口，例如 `sentimentSearch`、`sentimentDetail`、`sentiment_frt_report` |
| `account` | 客户线 |
| `window_start` / `window_end` | 拉取时间窗口 |
| `timezone` | 时间解释所用时区 |
| `conversation_id` | 会话 ID，适用于会话相关数据 |
| `request_params_json` | 请求参数 |
| `raw_json` | 原始返回 |
| `fetched_at` | 拉取时间 |
| `status` | `success` / `partial` / `failed` |
| `error_message` | 错误信息 |

Raw 层幂等规则：

| 数据 | 幂等键 |
| --- | --- |
| 会话列表 item | `source + account + conversation_id` |
| 会话详情 | `source + account + conversation_id` |
| FRT 整体报表 | `source + account + window_start + window_end + request_hash` |
| 坐席 FRT 报表 | `source + account + window_start + window_end + request_hash` |
| performance 报表 | `source + account + window_start + window_end + request_hash` |

### 3.3 Normalized data 怎么清洗

Normalized 层把不同接口字段统一为内部稳定字段。

建议清洗规则：

| 清洗动作 | 说明 |
| --- | --- |
| 时间标准化 | 保存 `event_time_utc`、`local_date`、`timezone`，避免跨时区统计错误 |
| 会话去重 | 以 `account + conversation_id` 去重 |
| 坐席标准化 | 去除空白、统一大小写策略、保留 `agent_raw` 和 `agent_normalized` |
| 团队标准化 | 保留原始团队和标准团队，允许缺失 |
| 客户线标准化 | 统一 `account` / `customer` 概念 |
| 电话脱敏 | 不直接展示 `phone`，保存 `phone_hash` 或 masked 值 |
| 时长标准化 | `duration` 统一为秒 |
| FRT 标准化 | `frt`、`avg_frt`、`agv_response_time` 统一映射为秒 |
| 情绪标准化 | `sentiment`、`score`、`sentiment_score` 保留原始值并映射统一枚举 / 分值 |
| 质量分标准化 | `agent_quality_score`、`agent_performance_score` 保留原始值并映射统一量纲 |
| 逐轮消息排序 | 按 `message[].time` 和原始顺序生成 `turn_index` |
| 逐轮角色标准化 | `message[].event` 映射为 `user` / `agent` / `system` / `unknown` |

建议 Normalized 表：

| 表 | 粒度 | 关键内容 |
| --- | --- | --- |
| `sentiment_conversations` | 会话 | 会话 ID、时间、客户线、坐席、团队、时长、FRT、历史情绪和质量字段 |
| `sentiment_turns` | 逐轮消息 | 会话 ID、轮次、角色、时间、文本、历史逐轮情绪弱标签 |
| `sentiment_frt_reports` | FRT 报表 | 窗口、客户线、整体 SLA、平均 FRT、超时数、坐席 FRT |
| `sentiment_agent_performance` | 坐席表现 | 窗口、坐席、质量分、表现分、会话量 |
| `sentiment_team_performance` | 团队表现 | 窗口、团队、质量分、表现分、会话量 |

### 3.4 Metrics 怎么生成

Metrics 层不保存原始明细，而保存 Agent 可查询的指标事实。

建议指标生成粒度：

| 表 | 粒度 | 说明 |
| --- | --- | --- |
| `sentiment_conversation_metrics` | 单会话 | 情绪、质量、FRT、根因、风险、证据索引 |
| `sentiment_agent_metrics` | 坐席 + 窗口 | 坐席会话量、负面率、质量分、FRT、未闭环风险 |
| `sentiment_team_metrics` | 团队 + 窗口 | 团队会话量、负面率、质量分、FRT、根因分布 |
| `sentiment_evidence_snippets` | 证据片段 | 会话 ID、轮次、脱敏文本、证据类型、关联指标 |

会话级指标建议优先从 Normalized 会话和 turn 生成：

| 指标 | 来源 |
| --- | --- |
| 情绪类 | 历史 `sentiment` / `score` / `sentiment_score` + 逐轮文本 |
| 服务质量类 | 历史质量分 / 表现分 + 坐席文本特征 |
| FRT 类 | 会话 `frt` + FRT 报表 |
| 根因类 | 会话标题、分类、用户文本、坐席回复 |
| 风险类 | 负面情绪、升级意图、超时、未闭环、合规风险 |
| 证据类 | 逐轮消息抽取出的关键片段 |

### 3.5 Window query 怎么查

时间窗口由 `02 Time Window & Query Planner.md` 在工具执行前标准化。Data & Metrics Store 不解析自然语言时间表达，只接收标准 window query。

标准查询对象：

```json
{
  "window": {
    "start": "2026-05-25T00:00:00+08:00",
    "end": "2026-05-25T11:55:00+08:00",
    "timezone": "Asia/Shanghai",
    "granularity": "none"
  },
  "comparison_window": {
    "start": "2026-05-24T00:00:00+08:00",
    "end": "2026-05-24T11:55:00+08:00"
  },
  "scope": {
    "account": "hisensesentimentanalysis",
    "team": null,
    "agent": null
  },
  "query_type": "overview",
  "metrics": [
    "conversation_count",
    "negative_rate",
    "service_quality_avg",
    "frt_sla_compliance_rate"
  ],
  "group_by": [],
  "limit": 20
}
```

查询流程：

```text
1. 接收标准 window query
2. 检查 `sentiment_metric_windows` 是否已有相同窗口和 scope 的缓存
3. 如果缓存可用，直接返回
4. 如果缓存不存在，基于 L1/L2 数据即时聚合
5. 如果 L1/L2 数据缺失，返回明确的数据缺口和需要客户补充的数据
6. 离线入库 / 补数流程后续再拉取 monorepo raw data、清洗并生成 L1/L2 数据
7. 离线流程完成后重新聚合并写入 window cache
```

Window cache 不能只支持固定的 today / yesterday。它应该支持 Planner 标准化后的任意窗口：

| 窗口类型 | 示例 |
| --- | --- |
| 当天实时 | 今天 00:00 到当前时间 |
| 单日 | 昨天、某个指定日期 |
| 滚动窗口 | 最近 7 天、最近 30 天 |
| 自然周期 | 本周、上周、本月 |
| 对比窗口 | 和昨天比、和上周同期比、和上一周期比 |
| 自定义窗口 | 2026-01-01 到 2026-03-01 |

### 3.6 Window cache 设计

`sentiment_metric_windows` 用于记录窗口查询缓存元信息。

| 字段 | 说明 |
| --- | --- |
| `window_id` | 窗口缓存 ID |
| `window_start` / `window_end` | 时间窗口 |
| `timezone` | 时区 |
| `granularity` | 聚合粒度 |
| `account` / `team` / `agent` | 查询范围 |
| `query_type` | overview / ranking / breakdown / timeseries / comparison |
| `metrics_hash` | 查询指标集合 hash |
| `data_status` | ready / partial / unavailable / sync_failed |
| `last_built_at` | 最近构建时间 |
| `source_watermark` | 来源数据最新时间 |
| `missing_data_json` | 缺失数据说明 |

`sentiment_metric_window_items` 用于保存窗口查询结果。

| 字段 | 说明 |
| --- | --- |
| `window_id` | 关联窗口 |
| `entity_type` | account / team / agent / conversation / root_cause |
| `entity_id` | 实体 ID |
| `metric_name` | 指标名 |
| `metric_value` | 指标值 |
| `comparison_value` | 对比窗口值 |
| `delta_value` | 差值 |
| `rank` | 排名 |
| `evidence_refs_json` | 证据引用 |

### 3.7 数据缺失兜底

当本地数据资产缺失，且离线补数流程尚未完成或最近一次同步失败时，Data & Metrics Store 必须返回可解释结果，而不是让 Agent 编造。

返回结构建议：

```json
{
  "status": "unavailable",
  "reason": "missing_required_data",
  "missing_data": [
    "conversation_details",
    "frt_report"
  ],
  "data_request": {
    "needed_data": [
      "会话详情数据，包含 conversation_id、逐轮发言角色、发言时间、发言文本",
      "FRT 报表数据，包含 SLA 阈值、平均 FRT、超时会话数",
      "字段字典或接口说明"
    ],
    "send_to": "Albert@cicada-speech.com"
  }
}
```

Agent 对用户的表达口径：

```text
当前这个时间窗口的数据还没有完成接入或清洗，所以我暂时不能给出可靠结论。请提供缺失的数据文件、字段字典或接口说明，并发送到 Albert@cicada-speech.com。我们会尽快迭代需要的数据并上线。
```

### 3.8 面向 `AnswerContext` 的输出

Data & Metrics Store 不直接给大模型组织回答，但它通过 Tool Layer 返回的结构化结果必须能被 Runtime 收敛进 `AnswerContext`。

建议进入 `AnswerContext` 的内容：

| Data & Metrics Store 输出 | `AnswerContext` 字段 | 用途 |
| --- | --- | --- |
| 窗口聚合指标 | `metric_results` | 支撑异常、趋势、排名、对比等数字结论 |
| `data_status` | `data_status` | 标记数据是 `ready`、`partial`、`unavailable` 还是 `sync_failed` |
| `data_freshness` / `source_watermark` | `data_freshness` | 告诉主管数据最新到什么时间 |
| `missing_data_json` | `missing_data` | 让回答层说明缺少哪些数据 |
| `data_request` | `data_request` | 让回答层提示客户需要补充的数据和接收邮箱 |
| `evidence_refs_json` | `evidence_refs` | 支撑后续会话证据下钻和引用 |
| 指标限制和异常状态 | `limitations` | 避免回答层把部分数据包装成完整结论 |

回答层不能从 Raw 或 Normalized 明细中自行手算指标；所有数字结论都应来自 Metrics 或 Window Cache 的结构化输出。

## 4. 建议沉淀的会话覆盖指标

本节指标不是 monorepo 已全部直接提供的现成字段，而是基于第 2 节输入信号在 `prompt-studio` 内清洗、聚合后形成的指标。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `total_conversations` | 日 / 坐席 / 团队 / 业务线 | `conversation_id` | 去重后的会话数 | 判断工作量和样本规模 |
| `analyzable_conversations` | 日 / 坐席 / 团队 | `message[].text` | 有有效 transcript 的会话数 | 判断可分析样本量 |
| `analyzable_conversation_rate` | 日 / 坐席 / 团队 | 会话数、可分析会话数 | 可分析会话数 / 总会话数 | 识别数据缺失或接口异常 |
| `active_agents` | 日 / 团队 / 业务线 | `agent` | 有会话的坐席去重数 | 判断当日参与服务的人数 |
| `active_teams` | 日 / 业务线 | `team` | 有会话的团队去重数 | 判断团队覆盖范围 |
| `conversation_by_account` | 日 | `account` | 按业务线聚合会话数 | 判断不同项目服务量 |
| `conversation_by_category` | 日 / 团队 | `category`、新问题分类 | 按问题类型聚合会话数 | 判断主要咨询或投诉类型 |

## 5. 建议沉淀的交互效率指标

本节指标优先复用 monorepo 已有 FRT 报表数据，再结合 `duration`、会话级 `frt`、逐轮消息时间和发言角色补充生成。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `frt_sla_compliance_rate` | 日 / 团队 / 业务线 | FRT 整体报表 `sla_compliance_rate` | 直接复用 FRT 报表达标率 | 判断整体首响 SLA 是否健康 |
| `frt_avg_response_time_seconds` | 日 / 团队 / 业务线 | FRT 整体报表 `agv_response_time` | 直接复用 FRT 报表平均首响时间，字段名保持来源映射 | 判断整体平均首响水平 |
| `frt_sla_breaches` | 日 / 团队 / 业务线 | FRT 整体报表 `sla_breaches` | 直接复用 FRT 报表超阈值会话数 | 判断当天超时规模 |
| `agent_avg_frt_seconds` | 坐席 / 日 | FRT 坐席报表 `avg_frt` | 直接复用坐席平均 FRT | 找出首响慢的坐席 |
| `agent_frt_breach_rate` | 坐席 / 日 | FRT 坐席报表 `breach_rate` | 直接复用坐席 FRT 超阈值占比 | 判断坐席是否稳定达标 |
| `agent_frt_breaches` | 坐席 / 日 | FRT 坐席报表 `breaches` | 直接复用坐席 FRT 超阈值会话数 | 定位需要抽查的超时会话 |
| `agent_frt_status` | 坐席 / 日 | FRT 坐席报表 `status` | 直接复用 `Met` / `No Met` 状态 | 支持主管快速筛选异常坐席 |
| `first_response_time_seconds` | 会话 / 坐席 / 团队 | `frt`、首个用户和坐席消息时间 | 会话级优先使用 `frt`，聚合级优先使用 FRT 报表，可用逐轮时间重新校验 | 判断首响效率 |
| `avg_agent_response_gap_seconds` | 会话 / 坐席 / 团队 | `message[].event`、`message[].time` | 用户发言后下一条坐席回复的平均间隔 | 判断响应稳定性 |
| `max_user_wait_seconds` | 会话 | `message[].time` | 用户等待坐席回复的最大间隔 | 识别明显等待过长会话 |
| `long_wait_count` | 会话 / 坐席 | 响应间隔、FRT 超时标记 | 超过阈值的用户等待次数，首响超时优先对齐 FRT 报表口径 | 识别服务中断或拖延 |
| `conversation_duration_seconds` | 会话 / 坐席 / 团队 | `duration` | 标准化为秒 | 识别复杂会话和异常长会话 |
| `turn_count` | 会话 | message 顺序 | 会话总轮次数 | 判断问题复杂度 |
| `user_turn_count` | 会话 | `message[].event` | 用户发言轮次数 | 判断用户表达成本 |
| `agent_turn_count` | 会话 | `message[].event` | 坐席发言轮次数 | 判断坐席介入程度 |
| `agent_talk_share` | 会话 | `message[].text` | 坐席文本长度 / 总文本长度 | 判断坐席是否过度解释或回应不足 |
| `user_talk_share` | 会话 | `message[].text` | 用户文本长度 / 总文本长度 | 判断用户是否反复解释、问题未被快速定位 |

## 6. 建议沉淀的情绪指标

本节指标会复用 monorepo 已有情绪标签和情绪分，但需要在 `prompt-studio` 内完成标准化、置信度判断、缺失补算和派生分析。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `legacy_sentiment_label` | 会话 | `sentiment` | 复用 monorepo 历史情绪标签，统一枚举值 | 保留历史口径，便于快速筛选 |
| `legacy_sentiment_score` | 会话 / 逐轮 | `score`、`sentiment_score`、`message[].score` | 复用历史情绪分，统一量纲 | 作为情绪趋势和对比的基础分 |
| `normalized_sentiment_score` | 会话 / 逐轮 / 日 | 历史情绪分、用户发言文本 | 将不同来源的情绪分归一化到统一区间 | 支持跨业务线、跨团队对比 |
| `sentiment_confidence` | 会话 / 逐轮 | 历史分、文本证据、上下文 | 判断历史情绪分是否可信，缺失或异常时降低置信度 | 避免主管被异常分误导 |
| `customer_emotion_score` | 会话 / 片段 / 日 | 历史情绪分、用户发言文本、上下文 | 优先复用历史情绪分，结合文本校验和缺失补算形成最终客户情绪分 | 判断客户总体情绪状态 |
| `final_customer_emotion` | 会话 | 末段用户发言 | 判断会话结束时客户情绪 | 判断是否带着负面情绪离开 |
| `emotion_start_score` | 会话 | 历史逐轮情绪、前 20%-30% 用户发言 | 会话初始情绪分 | 判断用户进入会话时情绪 |
| `emotion_mid_score` | 会话 | 历史逐轮情绪、中段用户发言 | 会话中段情绪分 | 判断服务过程是否改善 |
| `emotion_end_score` | 会话 | 历史逐轮情绪、末段用户发言 | 会话结束情绪分 | 判断服务结果 |
| `emotion_delta` | 会话 | 起始分、结束分 | 结束情绪分 - 起始情绪分 | 判断情绪改善或恶化 |
| `emotion_deterioration_flag` | 会话 | 情绪轨迹 | 中后段显著低于前段时标记 | 识别服务过程中造成不满的会话 |
| `emotion_recovery_flag` | 会话 | 情绪轨迹 | 前段负面、后段明显改善时标记 | 识别有效安抚案例 |
| `high_negative_intensity_count` | 会话 / 坐席 | 用户发言文本 | 高强度负面表达次数 | 识别高风险会话 |
| `negative_trigger_turns` | 逐轮 / 会话 | 用户发言、前后文 | 抽取负面情绪出现或升级的关键轮次 | 支持主管追问和证据定位 |
| `escalation_intent_flag` | 会话 | 用户发言文本 | 检测投诉、升级、主管、退款、取消、法律等意图 | 识别需要管理介入的风险 |
| `positive_resolution_signal` | 会话 | 末段用户发言 | 检测感谢、确认解决、接受方案等正向收尾 | 判断服务闭环质量 |
| `sentiment_score_gap_flag` | 会话 | 历史情绪分、文本校验分 | 历史分和文本判断明显冲突时标记 | 识别评分异常或需要复核的会话 |

## 7. 建议沉淀的服务质量指标

本节指标会复用 monorepo 已有质量分和坐席表现分，但服务质量子项、异常标记和综合解释需要在 `prompt-studio` 内补充生成。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `legacy_quality_score` | 会话 / 坐席 / 团队 | `agent_quality_score` | 复用 monorepo 历史质量分，统一量纲 | 保留历史服务质量口径 |
| `legacy_performance_score` | 坐席 / 团队 | `agent_performance_score` | 复用 monorepo 历史坐席表现分 | 支持坐席和团队表现对比 |
| `normalized_quality_score` | 会话 / 坐席 / 团队 | 历史质量分、历史表现分 | 将质量和表现分统一到可比较区间 | 支持跨团队排序 |
| `empathy_score` | 会话 / 坐席 | 坐席发言、用户情绪上下文 | 坐席是否识别并回应用户情绪 | 判断安抚能力 |
| `clarity_score` | 会话 / 坐席 | 坐席发言 | 表达是否清晰、具体、可理解 | 判断沟通质量 |
| `problem_diagnosis_score` | 会话 / 坐席 | 坐席追问、用户问题 | 是否有效定位问题、确认关键信息 | 判断诊断能力 |
| `next_step_quality_score` | 会话 / 坐席 | 坐席方案和动作 | 是否给出明确下一步、时间、责任方 | 判断推进能力 |
| `ownership_score` | 会话 / 坐席 | 坐席发言 | 是否主动承担跟进，而不是简单转移责任 | 判断服务责任感 |
| `policy_explanation_score` | 会话 / 坐席 | 坐席解释内容 | 涉及规则或政策时是否解释充分 | 判断政策沟通能力 |
| `resolution_support_score` | 会话 / 坐席 | 全会话文本 | 是否提供实质解决路径或有效替代方案 | 判断解决能力 |
| `professionalism_score` | 会话 / 坐席 | 坐席发言 | 是否保持礼貌、专业、无刺激性表达 | 判断基础服务规范 |
| `repetition_penalty` | 会话 / 坐席 | 用户重复表达、坐席重复回复 | 用户反复说明同一问题或坐席机械重复时扣分 | 识别低效沟通 |
| `avoidance_or_deflection_penalty` | 会话 / 坐席 | 坐席发言 | 回避问题、无效转接、只说规则不处理时扣分 | 识别推诿风险 |
| `unresolved_ending_risk` | 会话 | 末段文本、方案状态 | 结束时仍无明确方案或用户不接受时标记 | 识别未闭环会话 |
| `overall_service_quality_score` | 会话 / 坐席 / 团队 | 历史质量分、历史表现分、服务质量子指标 | 优先复用历史质量分，结合文本证据和服务质量子项形成综合评分 | 给主管一个可排序的综合评分 |
| `quality_score_gap_flag` | 会话 / 坐席 | 历史质量分、文本校验分 | 历史质量分和文本判断明显冲突时标记 | 识别评分异常或需要复核的会话 |

## 8. 建议沉淀的问题和根因指标

本节指标主要不是 monorepo 现成字段，需要基于会话标题、分类、用户文本、坐席回复和上下文进行抽取。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `issue_category_new` | 会话 | 用户诉求、标题、上下文 | 重新归类问题类型，不直接沿用历史 `category` | 统一问题口径 |
| `primary_customer_pain_point` | 会话 | 用户发言 | 抽取用户最核心不满或诉求 | 支持快速理解会话 |
| `root_cause_tags` | 会话 / 日 / 团队 | 全会话文本 | 多标签抽取根因，例如产品故障、物流、政策限制、价格、安装、售后流程等 | 支持根因分布分析 |
| `service_failure_stage` | 会话 | 对话阶段、情绪变化 | 标记失败发生阶段：接待、诊断、解释、方案、升级、收尾 | 判断服务链路短板 |
| `business_failure_stage` | 会话 | 用户问题和根因 | 标记业务链路阶段：购买前、安装、使用、维修、退换、保修、物流等 | 判断问题来自服务还是业务 |
| `repeat_contact_risk` | 会话 / 用户哈希 | 脱敏用户标识、相似问题 | 同一用户或相似问题重复出现时标记 | 判断问题是否一次解决 |
| `evidence_turn_ids` | 指标证据 | message 顺序 | 保存支撑根因和评分的轮次位置 | 支持主管追问和可解释性 |
| `evidence_snippets` | 指标证据 | `message[].text` | 脱敏后的短证据片段 | 支持日报和问答引用 |

## 9. 建议沉淀的坐席和团队对比指标

本节指标是对会话级指标、历史评分和服务过程指标做坐席 / 团队维度聚合后的管理指标。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `agent_conversation_count` | 坐席 / 日 | 会话数 | 坐席当日处理会话数 | 判断样本量和工作量 |
| `agent_negative_rate` | 坐席 / 日 | 复用后的情绪指标 | 负面或高风险会话数 / 可分析会话数 | 排查高负面坐席 |
| `agent_emotion_recovery_rate` | 坐席 / 日 | 情绪轨迹 | 情绪恢复会话数 / 初始负面会话数 | 判断安抚能力 |
| `agent_service_quality_avg` | 坐席 / 日 | 复用后的服务质量分 | 坐席会话服务质量均值 | 排序坐席服务表现 |
| `agent_unresolved_rate` | 坐席 / 日 | 未闭环风险 | 未闭环会话数 / 可分析会话数 | 识别闭环能力问题 |
| `agent_vs_team_quality_delta` | 坐席 / 日 | 坐席均分、团队均分 | 坐席服务质量均分 - 所属团队均分 | 判断坐席相对水平 |
| `agent_vs_team_negative_delta` | 坐席 / 日 | 坐席负面率、团队负面率 | 坐席负面率 - 所属团队负面率 | 判断异常负面风险 |
| `team_service_quality_avg` | 团队 / 日 | 复用后的服务质量分 | 团队会话服务质量均值 | 团队横向对比 |
| `team_negative_rate` | 团队 / 日 | 复用后的情绪指标 | 团队负面或高风险会话占比 | 团队风险监控 |
| `top_risk_agents` | 日 | 坐席聚合指标 | 按负面率、未闭环率、质量分、样本量综合排序 | 主管优先关注对象 |
| `top_improving_agents` | 日 / 周 | 连续日期聚合指标 | 服务质量或情绪恢复率改善幅度 | 发现改善样本 |
| `recurring_issue_by_agent` | 坐席 / 日 | 根因标签 | 坐席维度高频根因 | 判断是否有能力或知识缺口 |
| `recurring_issue_by_team` | 团队 / 日 | 根因标签 | 团队维度高频根因 | 判断团队级培训或流程问题 |

## 10. 建议沉淀的每日洞察指标

本节指标是面向主管日报和 Agent 主动总结的高层指标，需要基于第 3-8 节结果进一步汇总生成。

| 指标 | 粒度 | 输入 | 计算口径 | 主管用途 |
| --- | --- | --- | --- | --- |
| `daily_risk_conversation_count` | 日 | 高风险会话标记 | 高负面、升级意图、未闭环等会话数 | 当日风险总览 |
| `daily_risk_rate` | 日 | 高风险会话数、可分析会话数 | 高风险会话数 / 可分析会话数 | 判断当天风险水平 |
| `daily_top_root_causes` | 日 | 根因标签 | 当日高频根因 Top N | 主管每日重点关注 |
| `daily_top_negative_triggers` | 日 | 负面触发轮次 | 汇总导致负面升级的常见触发点 | 指导服务改进 |
| `daily_agent_watchlist` | 日 | 坐席对比指标 | 需要关注的坐席列表及原因 | 支持主管跟进 |
| `daily_team_watchlist` | 日 | 团队对比指标 | 需要关注的团队列表及原因 | 支持团队管理 |
| `daily_quality_gap_summary` | 日 | 服务质量子项 | 当日服务质量短板汇总 | 支持培训主题选择 |
| `daily_positive_cases` | 日 | 情绪恢复、正向收尾 | 优质会话样本 | 支持复盘优秀案例 |
| `daily_insight_priority_score` | 洞察项 | 风险、影响面、变化幅度 | 对每条洞察计算优先级 | 决定日报排序和 Agent 主动提示顺序 |

## 11. 推荐输出对象

### 11.1 会话级指标

每个会话生成一条结构化指标结果，用于 Agent 回答单个会话、坐席详情和证据追溯。

| 字段 | 说明 |
| --- | --- |
| `conversation_id` | 会话 ID |
| `account` | 业务线 |
| `date` | 会话时间 |
| `agent` | 坐席 |
| `team` | 团队 |
| `duration_seconds` | 会话时长 |
| `first_response_time_seconds` | 首响时间 |
| `frt_breach_flag` | 是否 FRT 超阈值 |
| `legacy_sentiment_label` | 历史情绪标签 |
| `legacy_sentiment_score` | 历史情绪分 |
| `customer_emotion_score` | 复用并标准化后的客户情绪分 |
| `emotion_delta` | 情绪变化 |
| `emotion_flags` | 情绪恶化、情绪恢复、升级意图等标签 |
| `legacy_quality_score` | 历史服务质量分 |
| `legacy_performance_score` | 历史坐席表现分 |
| `service_quality_score` | 复用并标准化后的服务质量总分 |
| `service_quality_subscores` | 服务质量子项 |
| `issue_category_new` | 新问题分类 |
| `root_cause_tags` | 根因标签 |
| `unresolved_ending_risk` | 未闭环风险 |
| `evidence` | 支撑评分和结论的脱敏证据 |

### 11.2 坐席日指标

每个坐席每天生成一条聚合指标，用于主管问答和日报。

| 字段 | 说明 |
| --- | --- |
| `date` | 日期 |
| `agent` | 坐席 |
| `team` | 团队 |
| `conversation_count` | 会话量 |
| `analyzable_conversation_count` | 可分析会话量 |
| `negative_rate` | 复用后情绪指标计算出的负面会话占比 |
| `emotion_recovery_rate` | 情绪恢复率 |
| `service_quality_avg` | 复用并标准化后的平均服务质量分 |
| `unresolved_rate` | 未闭环会话占比 |
| `avg_first_response_time_seconds` | 平均首响 |
| `frt_breach_rate` | FRT 超阈值占比 |
| `frt_status` | FRT 达标状态 |
| `top_root_causes` | 高频根因 |
| `agent_vs_team_delta` | 相对团队差异 |
| `watchlist_reason` | 是否进入关注名单及原因 |

### 11.3 团队日指标

每个团队每天生成一条聚合指标，用于团队横向对比。

| 字段 | 说明 |
| --- | --- |
| `date` | 日期 |
| `team` | 团队 |
| `conversation_count` | 会话量 |
| `active_agent_count` | 活跃坐席数 |
| `frt_sla_compliance_rate` | FRT SLA 达标率 |
| `frt_avg_response_time_seconds` | 平均首响时间 |
| `frt_sla_breaches` | FRT 超阈值会话数 |
| `negative_rate` | 复用后情绪指标计算出的团队负面会话占比 |
| `service_quality_avg` | 复用并标准化后的团队平均服务质量分 |
| `unresolved_rate` | 团队未闭环占比 |
| `top_root_causes` | 团队高频根因 |
| `top_risk_agents` | 团队内高风险坐席 |
| `quality_gap_summary` | 团队服务质量短板 |

### 11.4 每日洞察指标

每日洞察面向主管，要求可以直接被 Agent 用来回答“今天有什么问题”“哪个团队风险高”“为什么负面升高”等问题。

| 字段 | 说明 |
| --- | --- |
| `date` | 日期 |
| `insight_id` | 洞察 ID |
| `insight_type` | 风险、根因、对比、改善、优秀案例 |
| `priority_score` | 洞察优先级 |
| `summary` | 洞察摘要 |
| `affected_scope` | 影响范围：坐席、团队、业务线、地区 |
| `metric_values` | 相关指标值 |
| `root_causes` | 根因标签 |
| `evidence` | 脱敏证据 |
| `recommended_actions` | 建议主管采取的动作 |

## 12. 指标原则

所有新指标需要满足以下原则：

| 原则 | 要求 |
| --- | --- |
| 复用评分 | 复用 monorepo 旧情绪分和旧质量分，但需要标准化、校验和证据关联 |
| 排除人工修正 | 不使用人工修正字段和修改历史作为新指标输入 |
| 可解释 | 每个评分和标签都应保留证据轮次或证据片段 |
| 可追问 | 聚合指标必须能下钻到会话、轮次和文本证据 |
| 可对比 | 坐席、团队、业务线、日期维度口径保持一致 |
| 可脱敏 | 电话等用户标识只保留哈希或内部关联键，不直接展示 |
| 可日报化 | 每日洞察指标可以直接生成主管日报 |
| 可对话化 | 指标名称、解释和证据结构要方便 Agent 进行自然语言问答 |
