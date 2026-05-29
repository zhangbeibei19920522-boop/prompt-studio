# Knowledge & Evidence Engine

## 1. 模块定位

`Knowledge & Evidence Engine` 是 Sentiment Analysis Agent 的知识和证据关联层。

它不直接暴露给 LangGraph 调用，也不是一个独立 Agent。它被 `Tool Layer` 包装成三个知识相关工具：

| 工具 | Engine 提供的能力 |
| --- | --- |
| `search_knowledge` | 从知识资产中召回候选 SOP、规则、培训材料和流程知识 |
| `analyze_knowledge_match` | 判断候选知识是否真正匹配当前异常、原因和证据 |
| `generate_supervisor_guidance` | 给建议生成提供可追溯的规则依据、培训主题和证据引用 |

模块边界如下：

```text
LangGraph Runtime
  -> Tool Layer
      -> search_knowledge
      -> analyze_knowledge_match
      -> generate_supervisor_guidance
          -> Knowledge & Evidence Engine
              -> Knowledge Assets
              -> Evidence Snippets
              -> Knowledge Search Provider
              -> Knowledge Evidence Linker
```

一句话：`Knowledge & Evidence Engine` 负责把“主管看到的异常和证据”连接到“可执行的 SOP、合规要求、培训主题和辅导建议”。

## 2. 和其他模块的关系

| 上下游模块 | 关系 |
| --- | --- |
| `Data & Metrics Store` | 提供会话、轮次、异常、根因、证据片段等事实数据 |
| `Tool Layer` | 对外暴露稳定工具接口，屏蔽 Engine 内部的 grep、FTS、retrieve 或 GraphRAG 实现 |
| `Answer Composer & Fallback Policy` | 使用 Engine 输出的知识命中、证据引用和兜底状态组织最终回答 |
| `LangGraph Runtime` | 只决定什么时候调用知识工具，不直接访问 wiki、grep 或知识文件 |

因此，`wiki-grep` 属于本模块内部的 `Knowledge Search Provider`，不是六大模块之外的新模块。

## 3. 核心目标

`Knowledge & Evidence Engine` 要支撑主管完成这条链路：

```text
发现异常
  -> 解释原因
  -> 给出证据
  -> 命中规则 / SOP / 培训点
  -> 建议动作
```

第一版重点不是做复杂知识图谱，而是保证建议有依据、证据可追溯、数据不足时不编造。

## 4. 知识资产分层

当前 `knowledge/` 目录里主要是 PDF、DOCX 等原始文件。`wiki-grep` 不应该直接检索这些二进制文件，而应该检索清洗后的 Markdown wiki。

建议分成四层：

| 层级 | 资产 | 说明 |
| --- | --- | --- |
| L0 Raw Knowledge | `knowledge/` 下的 PDF、DOCX 原始文件 | 客户提供的 SOP、培训材料、政策和流程文档 |
| L1 Markdown Wiki | 清洗后的 Markdown 知识页 | 面向 grep / FTS / retrieve 的可检索文本 |
| L2 Knowledge Asset | 结构化知识对象 | 带 `knowledge_id`、分类、标签、摘要、规则和适用范围 |
| L3 Knowledge Evidence Link | 知识和证据的关联结果 | 说明某条证据为什么命中某条规则或培训点 |

第一版可以先手动或半自动把重点知识文件沉淀成 Markdown wiki。后续再升级为自动解析 PDF / DOCX、向量检索或 GraphRAG。

## 5. Markdown Wiki 规范

每个 wiki 页面建议是一条可独立引用的知识资产，而不是整份 PDF 的全文堆叠。

推荐文件结构：

```text
knowledge-wiki/
  compliance/
    privacy-verification.md
    abusive-customer-handling.md
  service-quality/
    rapid-rapport-building.md
    basics-vs-delight.md
  process/
    receipt-validation.md
    refund-expectation.md
```

推荐 frontmatter：

```md
---
knowledge_id: rapid_rapport_acknowledge_concern
category: service_quality
risk_tags:
  - lack_of_empathy
  - escalation_risk
scenario_tags:
  - complaint
  - negative_sentiment
training_topic: Rapport building and de-escalation
source_doc: Rapid Rapport Building for Customer Success.pdf
source_section: Acknowledge concern before resolution
version: 2026-01-01
applicable_scope:
  - Tier 1
  - customer service
---

# Acknowledge Concern Before Resolution

## Rule

When customers show frustration, the agent should acknowledge the concern before moving into policy explanation or resolution steps.

## Do

- Restate the customer's concern.
- Acknowledge the impact.
- Then explain the next step.

## Avoid

- Jumping directly to policy language.
- Repeating process constraints without acknowledging emotion.
```

这样 `wiki-grep` 可以同时检索标题、标签、规则、推荐动作和来源信息。

## 6. 核心对象

### 6.1 `knowledge_asset`

| 字段 | 说明 |
| --- | --- |
| `knowledge_id` | 知识资产唯一 ID |
| `source_doc` | 来源文档名 |
| `source_section` | 来源章节或页码 |
| `category` | 合规、隐私、服务表达、投诉处理、授权政策、业务流程、产品知识等 |
| `title` | 可读标题 |
| `summary` | 知识摘要 |
| `rule_text` | 可执行规则或 SOP 要点 |
| `do_actions` | 推荐坐席做法 |
| `avoid_actions` | 禁止或不建议做法 |
| `training_topic` | 可沉淀的培训主题 |
| `risk_tags` | 风险标签 |
| `scenario_tags` | 适用场景标签 |
| `applicable_scope` | 适用客户线、团队、产品或流程 |
| `version` | 文档版本或更新时间 |

### 6.2 `evidence_snippet`

| 字段 | 说明 |
| --- | --- |
| `evidence_id` | 证据唯一 ID |
| `conversation_id` | 会话 ID |
| `turn_id` | 轮次 ID |
| `speaker` | `agent` / `user` |
| `snippet` | 脱敏后的文本片段 |
| `context_summary` | 证据上下文摘要 |
| `risk_tags` | 风险标签，例如 `lack_of_empathy`、`privacy_risk`、`policy_explanation` |
| `cause_tags` | 根因标签，例如 `service_failure`、`process_gap`、`product_issue` |
| `sentiment_signal` | 情绪信号，例如负面升级、强烈不满、投诉倾向 |
| `quality_signal` | 服务质量信号，例如未安抚、未解释清楚、未升级 |
| `redaction_status` | 脱敏状态 |

### 6.3 `knowledge_evidence_link`

| 字段 | 说明 |
| --- | --- |
| `link_id` | 关联 ID |
| `knowledge_id` | 命中的知识资产 |
| `evidence_id` | 支撑证据 |
| `match_type` | 规则命中、流程命中、培训主题命中、风险提醒 |
| `match_reason` | 为什么这条证据和这条知识相关 |
| `confidence` | 匹配置信度 |
| `supervisor_use` | 主管可用方式，例如抽查、辅导、培训、升级、流程复盘 |

## 7. Wiki Grep Provider

### 7.1 定位

`Wiki Grep Provider` 是第一版 `Knowledge Search Provider`。

它是底层能力，不直接给 Agent 调用。Agent 只能通过 `Tool Layer` 的 `search_knowledge` 使用它。

```text
search_knowledge
  -> Knowledge & Evidence Engine
      -> Wiki Grep Provider
          -> Markdown wiki files
```

### 7.2 为什么第一版用 wiki-grep

| 方案 | 判断 |
| --- | --- |
| 直接接 GraphRAG | 对第一版 Demo 偏重，需要离线索引、parquet 产物和 Python 运行时 |
| 直接复用 prompt-studio retrieve | 能复用部分检索思想，但当前更偏 FAQ / QA，需要改 ingestion 和 schema |
| wiki-grep | 最轻，能快速验证知识资产和建议链路，后续可替换 provider |

第一版的目标是先把工具接口和知识证据链路跑通，不把复杂检索系统作为前置依赖。

### 7.3 和 Claude Code Grep 的关系

`/Users/cs001/claude-code` 里的 `GrepTool` 可以作为实现参考，但不建议直接搬进 `prompt-studio`。

可复用的设计思路：

| 能力 | 是否复用 |
| --- | --- |
| 用 `ripgrep` 作为底层搜索能力 | 复用 |
| 用 `execFile` / `spawn` 传参数数组，避免拼 shell 字符串 | 复用 |
| 支持 `glob`、大小写、上下文行、分页和输出限制 | 复用 |
| 排除 `.git` 等无关目录 | 复用 |
| 直接复用 Claude Code 的 `GrepTool` 框架 | 不复用 |
| 直接复用 Claude Code 的 UI、权限、telemetry、bundled ripgrep 逻辑 | 不复用 |

在 `prompt-studio` 里应该实现一个更小的 provider：

```ts
type WikiGrepProviderInput = {
  query: string
  rootDir: string
  glob?: string
  caseInsensitive?: boolean
  contextLines?: number
  limit?: number
  offset?: number
}

type WikiGrepProviderResult = {
  file: string
  line: number
  snippet: string
  matched_terms: string[]
}
```

### 7.4 检索入参

`search_knowledge` 传给 Engine 的输入建议如下：

```json
{
  "query": "退款周期解释不清，客户负面情绪升级，坐席缺少安抚",
  "categories": ["service_quality", "refund_process"],
  "risk_tags": ["lack_of_empathy", "negative_escalation"],
  "scenario_tags": ["refund", "complaint"],
  "evidence_terms": ["refund", "upset", "policy explanation"],
  "limit": 5,
  "offset": 0
}
```

Engine 内部把这些字段转成 grep 查询词：

| 输入 | 用途 |
| --- | --- |
| `query` | 自然语言查询，拆成关键词 |
| `categories` | 优先匹配 frontmatter 的 `category` |
| `risk_tags` | 优先匹配 frontmatter 和正文中的风险标签 |
| `scenario_tags` | 优先匹配适用场景 |
| `evidence_terms` | 用证据里的关键词增强召回 |

### 7.5 检索输出

Provider 原始输出不直接给 Agent。Engine 需要解析 frontmatter、聚合文件命中、计算分数，然后输出 `knowledge_hits`。

```json
{
  "status": "ready",
  "provider": "wiki_grep",
  "knowledge_hits": [
    {
      "knowledge_id": "rapid_rapport_acknowledge_concern",
      "title": "Acknowledge Concern Before Resolution",
      "category": "service_quality",
      "risk_tags": ["lack_of_empathy", "escalation_risk"],
      "scenario_tags": ["complaint", "negative_sentiment"],
      "summary": "客户表达不满时，坐席应先承接情绪，再进入政策解释或解决步骤。",
      "matched_terms": ["concern", "acknowledge", "policy"],
      "snippet": "When customers show frustration, the agent should acknowledge the concern before moving into policy explanation.",
      "source_file": "knowledge-wiki/service-quality/rapid-rapport-building.md",
      "source_doc": "Rapid Rapport Building for Customer Success.pdf",
      "relevance_score": 0.82
    }
  ]
}
```

## 8. 简单评分规则

第一版不需要复杂模型排序，可以先用可解释规则打分。

| 命中位置 | 建议分值 |
| --- | --- |
| `knowledge_id` / 标题命中 | +5 |
| `category` / `risk_tags` / `scenario_tags` 命中 | +4 |
| `training_topic` / `summary` 命中 | +3 |
| `rule_text` / `do_actions` / `avoid_actions` 命中 | +2 |
| 正文普通命中 | +1 |
| 同时命中证据标签和用户 query | +2 |
| 文件版本或适用范围不匹配 | -2 |

排序只用于候选召回。最终是否命中，必须由 `analyze_knowledge_match` 结合证据判断。

## 9. 处理链路

Knowledge & Evidence Engine 的处理链路分成四步：

| 步骤 | 输入 | 处理 | 输出 |
| --- | --- | --- | --- |
| 知识资产结构化 | SOP、培训材料、政策文档、流程说明 | 文档切分、摘要、分类、标签化、版本记录 | `knowledge_asset` |
| 证据片段结构化 | 会话详情、逐轮消息、异常和根因结果 | 脱敏、截取上下文、打风险标签、关联指标 | `evidence_snippet` |
| 知识和证据关联 | `knowledge_asset`、`evidence_snippet`、异常原因 | 标签、关键词、规则类别和场景约束匹配 | `knowledge_evidence_link` |
| 建议依据生成 | 指标摘要、证据、知识命中 | 归纳服务短板、培训主题和管理动作 | 给 `generate_supervisor_guidance` 的结构化输入 |

推荐调用关系：

```text
fetch_evidence
  -> query_conversations
  -> evidence_set

search_coaching_knowledge
  -> search_knowledge(query + cause_tags + evidence_tags)
  -> knowledge_hits

analyze_coaching_match
  -> analyze_knowledge_match(knowledge_hits + evidence_set + anomalies + cause_explanations)
  -> knowledge_matches + knowledge_evidence_links

recommend_actions
  -> generate_supervisor_guidance(metric_summary + evidence_set + knowledge_matches)
  -> coaching_points + training_topics + recommended_actions
```

## 10. 三个知识工具的职责边界

| 工具 | 使用 knowledge 的方式 | 使用 evidence 的方式 | 输出重点 |
| --- | --- | --- | --- |
| `search_knowledge` | 根据问题、根因标签、风险标签和场景检索候选知识 | 可使用证据标签和上下文摘要增强检索 query，但不判断最终命中 | 候选 SOP、规则、培训材料、流程知识 |
| `analyze_knowledge_match` | 判断候选知识是否适用当前场景，提取命中的规则、培训点和升级边界 | 用具体证据片段验证规则是否真的被触发，生成 `knowledge_evidence_link` | 命中规则、服务短板、培训主题、置信度 |
| `generate_supervisor_guidance` | 使用已确认命中的知识作为建议依据和引用来源 | 使用证据说明为什么要辅导、培训或升级，避免空泛建议 | 主管跟进动作、辅导建议、培训主题、兜底说明 |

## 11. 数据传递原则

| 原则 | 要求 |
| --- | --- |
| 证据先脱敏 | 所有进入知识匹配和回答生成的文本片段都必须先脱敏 |
| 候选和命中分离 | `search_knowledge` 只返回候选，最终是否命中由 `analyze_knowledge_match` 判断 |
| 建议必须可追溯 | `generate_supervisor_guidance` 输出的建议要尽量带 `source_refs` 和 `evidence_refs` |
| 不用知识反推事实 | 知识资产只能解释规则和建议，不能替代会话证据或指标事实 |
| 数据不足要降级 | 缺少 evidence 时只能给指标级建议，缺少 knowledge 时只能给通用管理建议 |
| Provider 可替换 | `search_knowledge` 的输出结构保持稳定，底层可从 `wiki_grep` 替换为 FTS、retrieve 或 GraphRAG |

## 12. 面向 `AnswerContext` 的输出

Knowledge & Evidence Engine 不直接生成最终回答。它通过 Tool Layer 的三个知识工具，把知识、证据匹配和建议依据输出给 Runtime，再由 Runtime 收敛进 `AnswerContext`。

建议进入 `AnswerContext` 的内容：

| Engine 输出 | `AnswerContext` 字段 | 用途 |
| --- | --- | --- |
| `knowledge_hits` | `knowledge_hits` | 告诉回答层有哪些候选 SOP、规则、培训材料 |
| `matched_rules` | `knowledge_matches.matched_rules` | 支撑“命中了哪些规则 / SOP / 培训点” |
| `service_gaps` | `knowledge_matches.service_gaps` | 支撑服务短板和 coaching 主题 |
| `training_topics` | `knowledge_matches.training_topics` / `supervisor_guidance.training_topics` | 支撑团队培训或坐席辅导建议 |
| `knowledge_evidence_links` | `knowledge_evidence_links` | 说明某条知识为什么和某条证据相关 |
| `recommended_actions` | `supervisor_guidance.recommended_actions` | 支撑最终建议动作 |
| `source_refs` / `evidence_refs` | `citations` | 让最终回答可以引用来源 |
| `partial_evidence` | `evidence_status`、`limitations` | 让回答层避免把原因说成已确认事实 |
| `partial_knowledge` / `unavailable` | `knowledge_status`、`fallback_reason`、`limitations` | 让回答层降低结论强度或生成知识缺口提示 |

回答层不能用知识资产反推事实。知识只能解释规则、SOP、培训主题和建议依据，不能替代指标和会话证据。

## 13. 状态和兜底

Knowledge & Evidence Engine 需要向上游工具返回可解释状态。

| 状态 | 含义 | 允许的输出 |
| --- | --- | --- |
| `ready` | 知识和证据都可用 | 可以输出证据级判断和可追溯建议 |
| `partial_evidence` | 有指标和部分会话，但证据不足 | 可以输出风险判断，但要降低证据强度 |
| `partial_knowledge` | 有证据，但没有明确 SOP / 培训材料命中 | 可以输出通用建议，并提示知识缺口 |
| `unavailable` | 缺少关键证据或知识资产 | 不输出确定性辅导结论，返回数据请求和兜底话术 |

知识未命中时，建议向 `Answer Composer & Fallback Policy` 返回：

```json
{
  "status": "partial_knowledge",
  "reason": "no_matching_sop_or_training_asset",
  "customer_message": "我没有在当前知识资产中找到明确匹配的 SOP 或培训材料，因此下面建议仅作为一般服务管理建议。可以补充相关 SOP、合规规则或培训材料，并发送到 Albert@cicada-speech.com；后续接入后，建议会更可追溯。"
}
```

Runtime 收敛 `AnswerContext` 时，应把 Engine 状态分别映射到 `evidence_status`、`knowledge_status` 和 `guidance_status`，不要只用一个全局 `data_status` 表达所有降级原因。

## 14. 后续升级路径

`wiki-grep` 是第一版实现，不是最终形态。建议保留 provider 接口，后续按需要升级。

| 阶段 | Provider | 适用场景 |
| --- | --- | --- |
| P0 | `WikiGrepProvider` | Demo 第一版，知识量小，快速验证工具链路 |
| P1 | `SQLiteFtsProvider` | 知识页数量上来后，需要更稳定的全文检索和字段过滤 |
| P2 | `PromptStudioRetrieveProvider` | 复用现有知识库 / retrieve 能力，但需要调整 ingestion 和 schema |
| P3 | `GraphRagProvider` | SOP、流程、规则之间关系复杂，需要多跳解释和社区摘要 |

Provider 升级不应该影响 LangGraph 节点，也不应该改变 `search_knowledge` 的对外输出结构。
