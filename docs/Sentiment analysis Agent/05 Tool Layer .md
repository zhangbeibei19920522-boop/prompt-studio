# Sentiment Analysis Agent 工具合集

## 1. 工具设计原则

Sentiment Analysis Agent 第一版不需要暴露很多细粒度工具。工具太多会增加 Agent 选择难度，也会让实现复杂度上升。

建议第一版保留 5 个核心工具：

| 工具 | 类型 | 作用 |
| --- | --- | --- |
| `query_metrics` | 数据工具 | 按时间窗口查询指标、排名、分布、趋势和对比 |
| `query_conversations` | 数据工具 | 查询风险会话、代表会话、会话详情和证据片段 |
| `search_knowledge` | 知识工具 | 从 knowledge 资产中检索相关 SOP、规则、培训材料和流程说明 |
| `analyze_knowledge_match` | 知识分析工具 | 判断检索到的知识是否真正匹配当前异常、原因和证据 |
| `generate_supervisor_guidance` | 建议生成工具 | 基于指标、证据和知识命中生成主管辅导建议、培训主题和跟进动作 |

Tool Layer 是在线工具门面，不做 Agent 决策、不做自然语言时间规划，也不直接沉淀底层资产。它只把 Runtime 已决定的工具调用转换成稳定的底层查询：

```text
数据工具
  -> 03 Data & Metrics Store
  -> 查询离线指标、窗口缓存、会话证据和数据缺口

知识工具
  -> 04 Knowledge & Evidence Engine
  -> 检索知识资产、分析知识和证据匹配、生成建议依据
```

不建议把 `ensure_data_window` 暴露成 Agent 显式工具。第一版的在线工具只内置数据可用性检查和缺口返回能力；真正的数据准备、清洗和补数放在 `03 Data & Metrics Store.md` 的离线流程里。

```text
query_metrics / query_conversations
  -> 接收 Runtime 传入的 resolved_tool_input
  -> 查询 Data & Metrics Store 的离线数据资产
  -> 如有 window cache / normalized data，返回结构化结果
  -> 如数据缺失，返回可解释的 unavailable / partial 状态
  -> 不在在线工具调用中重型拉取 raw data 或清洗入库
```

## 2. LangGraph 调用链路

Tool Layer 在第一版中不定义固定的 `parse -> plan -> fetch -> answer` 节点链路。工具调用由 `01 LangGraph Runtime.md` 中的 Agentic Loop 决定，Tool Layer 只负责对 Runtime 暴露稳定工具接口。

推荐调用关系：

```text
LangGraph Runtime.call_model
  -> LLM 输出 tool_use
  -> Runtime.execute_action
      -> validate_input_schema
      -> Time Window & Query Planner 标准化查询参数，输出 resolved_tool_input
      -> Tool Layer 使用 resolved_tool_input 执行对应工具
      -> normalize_tool_result
  -> Runtime.append_tool_result
  -> LangGraph Runtime.call_model
```

其中，Runtime 决定是否调用工具、调用哪个工具、是否继续循环。Tool Layer 不替 Runtime 做完整用户意图理解，也不直接生成最终回答。

链路上 Planner 在 Tool Layer 前面，但 Planner 不直接依赖 Tool Layer。Runtime 负责串联两者：`02` 只输出标准参数，`05` 只负责执行工具查询。

| 环节 | 说明 |
| --- | --- |
| `validate_input_schema` | 校验 LLM 生成的工具入参是否符合基础 schema |
| `Time Window & Query Planner` | 将语义化时间、scope、指标意图标准化为可执行参数 |
| `query_metrics` | 使用标准参数查询 Data & Metrics Store 中的指标、排名、分布、趋势和对比 |
| `query_conversations` | 使用标准参数查询 Data & Metrics Store 中的风险会话、代表会话、会话详情和证据 |
| `search_knowledge` | 使用 Knowledge & Evidence Engine 查询候选 SOP、规则、培训材料和流程知识 |
| `analyze_knowledge_match` | 使用 Knowledge & Evidence Engine 判断规则、知识和证据是否匹配 |
| `generate_supervisor_guidance` | 使用 Knowledge & Evidence Engine 生成主管辅导建议和跟进动作依据 |

### 2.1 Tool result 到 `AnswerContext` 的映射

Tool Layer 的每次返回都应该能被 Runtime 收敛进 `AnswerContext`。Tool Layer 不直接拼最终答案，但需要把回答层需要的事实、证据、限制和缺口表达清楚。

| 工具 | 进入 `AnswerContext` 的内容 |
| --- | --- |
| `query_metrics` | `metric_results`、`comparison`、`rankings`、`breakdowns`、`data_freshness`、`data_status`、`missing_data` |
| `query_conversations` | `evidence_set`、会话摘要、脱敏片段、conversation / turn 引用、证据限制 |
| `search_knowledge` | `knowledge_hits`、source docs、候选规则和培训材料 |
| `analyze_knowledge_match` | `knowledge_matches`、matched rules、service gaps、training topics、confidence |
| `generate_supervisor_guidance` | `supervisor_guidance`、coaching points、training topics、recommended actions、source refs |
| 所有工具公共字段 | `status`、`summary`、`limitations`、`data_request`、`user_message`、`fallback_available` |

Runtime 在 `observe_result` 阶段把这些 tool results 记录到 messages / trace / result refs；在最终回答前，由 `assemble_answer_context` 统一整理给 `06 Answer Composer & Fallback Policy.md`。

## 3. 时间窗口意图拆分

时间窗口不是 Tool Layer 自己解析的自然语言逻辑，而是由 `02 Time Window & Query Planner.md` 在工具执行前完成标准化。

Tool Layer 中的数据工具只接收标准化后的查询结构：

| 字段 | 说明 |
| --- | --- |
| `window` | 明确的 `start`、`end`、`timezone`、`granularity` |
| `comparison_window` | 对比窗口，例如昨天、上周同期、上一周期 |
| `scope` | 标准化后的 account、team、agent |
| `metrics` | 需要查询的指标集合 |
| `query_type` | overview / ranking / breakdown / timeseries / comparison |
| `freshness` | 数据新鲜度要求，例如 cache_first / realtime / historical |

标准查询对象示例：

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
  "freshness": "realtime"
}
```

自然语言时间表达、追问继承、对比窗口生成和指标意图映射规则统一放在 `02 Time Window & Query Planner.md` 中维护。

## 4. 工具一：`query_metrics`

### 4.1 作用

`query_metrics` 是核心指标查询工具，负责按标准时间窗口返回主管需要的指标事实。

它覆盖：

| 查询类型 | 说明 |
| --- | --- |
| `overview` | 总览指标 |
| `ranking` | 坐席 / 团队排名 |
| `breakdown` | 根因、问题类型、情绪触发点、服务失败阶段分布 |
| `timeseries` | 趋势 |
| `comparison` | 当前窗口和对比窗口比较 |

### 4.2 入参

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
    "frt_sla_compliance_rate",
    "frt_avg_response_time_seconds"
  ],
  "group_by": [],
  "rank": null,
  "limit": 20,
  "freshness": "cache_first"
}
```

### 4.3 输出

```json
{
  "status": "ready",
  "data_freshness": {
    "source": "cache",
    "last_synced_at": "2026-05-25T11:50:00+08:00"
  },
  "window": {
    "start": "2026-05-25T00:00:00+08:00",
    "end": "2026-05-25T11:55:00+08:00"
  },
  "metrics": {
    "conversation_count": 1200,
    "negative_rate": 0.18,
    "service_quality_avg": 82.4,
    "frt_sla_compliance_rate": 0.91,
    "frt_avg_response_time_seconds": 24.3
  },
  "comparison": {
    "negative_rate_delta": 0.03,
    "service_quality_avg_delta": -2.1
  },
  "notes": []
}
```

### 4.4 本地无数据兜底

如果本地没有数据，工具内部不在线拉取 raw data 或清洗入库，而是返回可解释的缺口状态：

```text
查 Data & Metrics Store 的 window cache
  -> 查 normalized / metrics data
  -> 如缺失，返回 unavailable / partial
  -> 告诉回答层缺少哪些数据、需要客户补充什么
```

如果仍不可用，返回：

```json
{
  "status": "unavailable",
  "reason": "missing_required_data",
  "missing_data": ["conversation_metrics", "frt_report"],
  "data_request": {
    "needed_data": [
      "会话列表数据，包含 conversation_id、时间、坐席、团队、客户线、情绪分、质量分",
      "FRT 报表数据，包含 SLA 达标率、平均 FRT、超时会话数",
      "数据字段说明或接口说明"
    ],
    "send_to": "Albert@cicada-speech.com"
  },
  "user_message": "当前时间窗口的数据还未完成接入或清洗，暂时无法给出完整分析。请提供会话列表、FRT 报表及字段说明，并发送到 Albert@cicada-speech.com。我们会尽快迭代需要的数据并上线，后续即可支持该维度查询。",
  "fallback_available": false
}
```

Agent 对用户的表达必须明确、服务化：

```text
这个时间窗口的数据当前还没有完成接入或清洗，所以我暂时不能给出可靠结论。请提供缺失的数据文件、字段字典或接口说明，并发送到 Albert@cicada-speech.com。我们会尽快迭代需要的数据并上线；当前我可以先基于已可用的数据维度做部分分析。
```

## 5. 工具二：`query_conversations`

### 5.1 作用

`query_conversations` 用于获取会话证据，不负责聚合指标。

它覆盖：

| 模式 | 说明 |
| --- | --- |
| `risk_samples` | 查询风险会话样本 |
| `conversation_detail` | 查询单个会话详情 |
| `evidence` | 查询关键证据片段 |

### 5.2 入参

```json
{
  "window": {
    "start": "2026-05-25T00:00:00+08:00",
    "end": "2026-05-25T11:55:00+08:00",
    "timezone": "Asia/Shanghai"
  },
  "scope": {
    "account": "hisensesentimentanalysis",
    "team": "Team A",
    "agent": "Agent Name"
  },
  "filters": {
    "risk_tags": ["negative_emotion", "frt_breach", "unresolved"],
    "root_cause": null,
    "sentiment": "negative"
  },
  "mode": "risk_samples",
  "limit": 5,
  "include_turns": true,
  "include_raw_text": false
}
```

### 5.3 输出

```json
{
  "status": "ready",
  "conversations": [
    {
      "conversation_id": "conversation_xxx",
      "agent": "Agent Name",
      "team": "Team A",
      "date": "2026-05-25T09:10:00+08:00",
      "risk_tags": ["negative_emotion", "unresolved"],
      "summary": "客户对退款周期不满，坐席解释政策但缺少情绪承接。",
      "evidence": [
        {
          "turn_id": "turn_12",
          "speaker": "agent",
          "snippet": "脱敏后的证据片段",
          "evidence_type": "lack_of_empathy"
        }
      ]
    }
  ]
}
```

### 5.4 本地无数据兜底

如果会话明细未同步，工具不在线调用 monorepo `sentimentDetail` 补齐，而是返回缺少会话详情的结构化状态。后续由离线入库 / 补数流程接入会话明细。

如果仍不可用，返回：

```json
{
  "status": "unavailable",
  "reason": "missing_conversation_detail",
  "data_request": {
    "needed_data": [
      "会话详情数据，包含 conversation_id、逐轮发言角色、发言时间、发言文本",
      "会话和坐席 / 团队 / 客户线之间的关联字段",
      "可用于脱敏处理的字段说明"
    ],
    "send_to": "Albert@cicada-speech.com"
  },
  "user_message": "当前可以看到部分指标，但缺少会话明细和证据片段，所以暂时不能做证据级分析。请提供会话详情数据、逐轮消息字段和关联字段说明，并发送到 Albert@cicada-speech.com。我们会尽快迭代会话明细数据接入并上线。"
}
```

## 6. 工具三：`search_knowledge`

### 6.1 作用

`search_knowledge` 从 knowledge 资产里找相关 SOP、规则、培训材料和流程知识。

它只负责“找候选知识”，不负责判断最终是否命中。

底层知识资产结构、wiki-grep provider、知识和证据关联逻辑由 `04 Knowledge & Evidence Engine.md` 定义。Tool Layer 只约束工具入参、出参和对 LangGraph 暴露的稳定接口。

### 6.2 Knowledge 目录内容

当前 knowledge 目录包含多类可用知识资产：

| 类型 | 文件例子 | 可沉淀资产 |
| --- | --- | --- |
| 合规与隐私 | `Customer Identity Verification & Data Privacy SOP`、`privacy policy training` | 身份验证规则、隐私红线、敏感信息处理规则 |
| 坐席表达规范 | `Customer Service Abbreviation Policy` | 禁止缩写、客户可见表达规范、专业表达标准 |
| 辱骂客户处理 | `SOP for Handling Abusive or Disrespectful Customer Behavior`、`Hisense Tier1 Customer Abusive Behavior Flowchart` | 警告话术、结束互动条件、主管通知条件 |
| 安全事件升级 | `updated Instruction Of Handling APS cases` | APS 判断条件、升级规则、禁止误处理场景 |
| 授权政策 | `T1 agent Empowerment` | T1 可授权范围、例外处理范围、升级边界 |
| 服务能力培训 | `Rapid Rapport Building`、`basics vs delight customer service`、`Reinforcement Mantras for Agents` | 同理心、安抚、rapport、服务体验提升建议 |
| 业务流程知识 | `Receipt Validation`、`HA FAQ`、`RV Fridge Policy`、`Failed SOS` | 退款、收据、维修、派单、产品流程判断 |
| 产品技术知识 | `Refrigeration Call Center Training`、`Sealed System Issue` | 产品故障判断、知识缺口、流程漏项 |

### 6.3 入参

```json
{
  "query": "退款周期解释不清，客户负面情绪升级，坐席缺少安抚",
  "categories": [
    "service_quality",
    "refund_process",
    "rapport_building"
  ],
  "evidence_tags": ["lack_of_empathy", "policy_explanation"],
  "limit": 5
}
```

### 6.4 输出

```json
{
  "status": "ready",
  "knowledge_hits": [
    {
      "knowledge_id": "refund_expectation_setting",
      "source_doc": "HA Frequently Asked Questions01022026",
      "category": "refund_process",
      "title": "Refund explanation and expectation setting",
      "summary": "退款需要经过管理和财务审核，并应向客户解释 2-4 周整体周期。",
      "relevance_score": 0.86
    }
  ]
}
```

## 7. 工具四：`analyze_knowledge_match`

### 7.1 作用

`analyze_knowledge_match` 判断候选知识是否真正匹配当前异常、原因和证据。

它负责把“候选知识”转成“命中的规则 / SOP / 培训点”。

### 7.2 推荐沉淀的数据资产

| 数据资产 | 用途 |
| --- | --- |
| `compliance_rules` | 识别坐席是否违反隐私、身份校验、缩写、辱骂处理、APS 等规则 |
| `coaching_playbooks` | 根据服务短板生成辅导建议 |
| `training_topics` | 根据团队/坐席共性问题生成培训主题 |
| `escalation_policies` | 判断是否需要升级主管、APS、Tier 2、财务等 |

### 7.3 入参

```json
{
  "anomalies": [
    {
      "type": "negative_rate_high",
      "severity": "high",
      "scope": {
        "agent": "Agent Name"
      }
    }
  ],
  "cause_explanations": [
    {
      "cause_type": "service_failure",
      "label": "lack_of_empathy",
      "description": "坐席直接进入政策解释，缺少情绪承接。"
    }
  ],
  "evidence_set": [
    {
      "conversation_id": "conversation_xxx",
      "turn_id": "turn_12",
      "speaker": "agent",
      "snippet": "脱敏后的证据片段",
      "risk_tags": ["lack_of_empathy"]
    }
  ],
  "knowledge_hits": [
    {
      "knowledge_id": "rapid_rapport_acknowledge_concern",
      "source_doc": "Rapid Rapport Building for Customer Success",
      "summary": "Acknowledge concern with customers before moving to resolution."
    }
  ]
}
```

### 7.4 输出

```json
{
  "status": "ready",
  "matched_rules": [
    {
      "rule_id": "rapid_rapport_acknowledge_concern",
      "source_doc": "Rapid Rapport Building for Customer Success",
      "category": "service_quality",
      "severity": "medium",
      "match_reason": "证据显示坐席直接解释政策，缺少对客户情绪的承接。",
      "evidence_refs": [
        {
          "conversation_id": "conversation_xxx",
          "turn_id": "turn_12"
        }
      ]
    }
  ],
  "service_gaps": ["lack_of_empathy", "policy_explanation_without_acknowledgement"],
  "training_topics": ["Rapport building and de-escalation"],
  "confidence": 0.82
}
```

## 8. 工具五：`generate_supervisor_guidance`

### 8.1 作用

`generate_supervisor_guidance` 负责生成主管可执行建议。

它不重新查数，不重新找知识，只基于以下输入组织建议：

```text
指标异常 + 会话证据 + 知识命中 + 管理上下文
```

### 8.2 入参

```json
{
  "analysis_context": {
    "date_range": {
      "start": "2026-05-25T00:00:00+08:00",
      "end": "2026-05-25T11:55:00+08:00"
    },
    "account": "hisensesentimentanalysis",
    "team": "Team A",
    "agent": "Agent Name",
    "question_intent": "agent_risk_explanation"
  },
  "metric_summary": {
    "negative_rate": 0.42,
    "service_quality_avg": 71,
    "frt_breach_rate": 0.2
  },
  "evidence_set": [
    {
      "conversation_id": "conversation_xxx",
      "turn_id": "turn_12",
      "speaker": "agent",
      "snippet": "脱敏后的证据片段",
      "risk_tags": ["lack_of_empathy"]
    }
  ],
  "knowledge_matches": {
    "matched_rules": [
      {
        "rule_id": "rapid_rapport_acknowledge_concern",
        "source_doc": "Rapid Rapport Building for Customer Success",
        "match_reason": "证据显示坐席直接解释政策，缺少对客户情绪的承接。"
      }
    ],
    "service_gaps": ["lack_of_empathy"],
    "training_topics": ["Rapport building and de-escalation"]
  }
}
```

### 8.3 输出

```json
{
  "status": "ready",
  "coaching_points": [
    {
      "topic": "Empathy before policy explanation",
      "message": "建议主管辅导坐席在解释退款或维修政策前，先复述客户问题并承接情绪。",
      "source_refs": ["Rapid Rapport Building for Customer Success"]
    }
  ],
  "training_topics": [
    {
      "title": "Rapport building and de-escalation",
      "priority": "high",
      "target_audience": "agent",
      "reason": "高风险会话中多次出现安抚不足。"
    }
  ],
  "recommended_actions": [
    {
      "action_type": "agent_coaching",
      "priority": "high",
      "message": "建议抽查该坐席最近 10 条负面会话，并选取 2 条进行一对一复盘。"
    }
  ],
  "customer_message_if_data_missing": null
}
```

## 9. 本地无数据兜底逻辑

因为这个 Agent 最终是服务客户的，不能在数据缺失时直接失败或胡编结论。所有数据工具都必须返回可解释状态。

### 9.1 工具层状态

| 状态 | 含义 |
| --- | --- |
| `ready` | 数据可用，可以正常分析 |
| `partial` | 有部分数据，可以做有限分析 |
| `unavailable` | 缺少关键数据，不能可靠分析 |
| `sync_failed` | 离线数据资产刷新失败、底层数据源不可用或最近一次同步失败 |

### 9.2 Agent 回答原则

| 场景 | 回答原则 |
| --- | --- |
| 完全无数据 | 明确说明当前维度还未接入或清洗，不能给出可靠结论 |
| 部分数据可用 | 说明哪些结论基于可用数据，哪些维度暂不可用 |
| 证据缺失 | 可以给指标结论，但不能给证据级判断 |
| 知识未命中 | 可以给通用建议，但要说明未找到明确 SOP / 培训材料支撑 |
| 同步失败 | 说明数据源暂时不可用，不编造结果 |

### 9.3 缺失数据请求结构

当工具返回 `partial`、`unavailable` 或 `sync_failed` 时，应尽量同时返回 `data_request`，告诉客户需要补充什么数据。

```json
{
  "data_request": {
    "needed_data": [
      "需要补充的数据名称",
      "关键字段",
      "时间范围",
      "字段说明或接口说明"
    ],
    "send_to": "Albert@cicada-speech.com",
    "note": "请尽量提供样例文件、字段字典、接口文档或可访问的数据源。"
  }
}
```

常见缺失数据和请求内容：

| 缺失数据 | 需要客户提供 |
| --- | --- |
| 会话列表 | `conversation_id`、会话时间、客户线、坐席、团队、会话标题、情绪标签、情绪分、质量分、FRT |
| 会话详情 | `conversation_id`、逐轮发言角色、发言时间、发言文本、逐轮情绪标签 / 分数 |
| FRT 报表 | SLA 阈值、SLA 达标率、平均 FRT、超时会话数、坐席级平均 FRT、坐席超时率 |
| 坐席 / 团队维表 | 坐席名称、团队归属、客户线、班组、是否在职、时间生效范围 |
| 工单 / 闭环结果 | 工单 ID、关联会话 ID、处理状态、升级状态、退款 / 维修 / 换货结果 |
| CSAT / NPS | 评价时间、评价分、评价文本、关联会话 ID 或客户 ID |
| 合规 / SOP / 培训材料 | 文档原件、版本日期、适用团队 / 业务线、规则解释 |
| 字段字典 | 字段名、字段含义、类型、枚举值、时区、是否脱敏 |

所有数据请求统一提示发送到：

```text
Albert@cicada-speech.com
```

### 9.4 推荐兜底话术

完整无数据：

```text
当前这个时间窗口的数据还没有完成接入或清洗，所以我暂时不能给出可靠结论。请提供 {needed_data}，并发送到 Albert@cicada-speech.com。我们会尽快迭代需要的数据并上线，后续即可支持这个维度的分析。
```

部分数据可用：

```text
当前可以基于已接入的数据做部分分析，但缺少 {missing_data}，所以关于 {unsupported_analysis} 的判断还不能完全确认。请补充 {needed_data}，并发送到 Albert@cicada-speech.com。我们会尽快补齐这部分数据并上线。
```

缺少证据：

```text
当前指标数据可用，但会话明细和证据片段还未完成接入，因此我只能给出趋势和风险判断，暂时不能下钻到具体对话证据。请提供会话详情数据，包括 conversation_id、逐轮发言角色、发言时间和发言文本，并发送到 Albert@cicada-speech.com。我们会尽快补齐明细数据。
```

知识未命中：

```text
我没有在当前知识资产中找到明确匹配的 SOP 或培训材料，因此下面建议仅作为一般服务管理建议。可以补充相关 SOP、合规规则或培训材料，并发送到 Albert@cicada-speech.com；后续接入后，建议会更可追溯。
```

同步失败：

```text
当前数据源暂时无法同步，所以我不能基于该时间窗口给出可靠结论。请确认数据接口、样例文件或字段说明是否可提供，并发送到 Albert@cicada-speech.com。我们会尽快排查并完成数据接入。
```

## 10. 第一版工具边界

第一版工具合集建议保持克制：

| 能力 | 第一版是否做 |
| --- | --- |
| 按自然语言识别时间窗口 | 做，由 `02 Time Window & Query Planner.md` 在工具执行前完成 |
| 离线数据准备 | 做，由 `03 Data & Metrics Store.md` 的离线入库、清洗和聚合流程完成 |
| 在线自动重拉和重型清洗 | 暂缓；在线工具只查询已沉淀数据并返回缺口状态 |
| 指标窗口查询 | 做 |
| 会话证据查询 | 做 |
| 知识检索 | 做 |
| 知识匹配分析 | 做 |
| 主管建议生成 | 做 |
| 复杂多 Agent 协作 | 暂缓 |
| 全量实时数仓 | 暂缓 |
| 预测排班 / 人力规划 | 暂缓 |

优先沉淀的知识资产：

| 优先级 | 资产 |
| --- | --- |
| P0 | 身份验证与隐私规则 |
| P0 | 缩写和客户可见表达规范 |
| P0 | 辱骂客户处理 SOP |
| P0 | APS 安全事件升级规则 |
| P1 | Rapport building / de-escalation playbook |
| P1 | Basics vs Delight 服务质量 playbook |
| P1 | Receipt validation / refund explanation |
