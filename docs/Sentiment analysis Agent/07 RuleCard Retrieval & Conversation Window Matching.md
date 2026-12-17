# RuleCard Retrieval & Conversation Window Matching

## 0. 文档定位

本文档承接 `04 Knowledge & Evidence Engine.md` 和 `Knowledge Wiki Build Plan.md`，定义 Sentiment analysis Agent 下一阶段的知识检索和对话匹配方案。

当前第一版 `wiki-grep` 已经能把用户问题或上游证据连接到 Markdown wiki，但产品上有一个明显问题：

> 当用户问题很宽泛时，例如“有没有合规问题”“哪些地方做得不好”，直接用用户 query 搜知识会非常泛，容易召回一批看似相关但无法落到具体对话证据的 SOP。

本文档提出的方向是：

```text
知识文档
  -> RuleCard
  -> RuleCard 检索
  -> 对话候选窗口检索
  -> LLM Rule Check
  -> 可解释输出
```

核心原则：

1. 不要求人工给所有对话打标签。
2. 不要求人工给所有知识穷举复杂标签。
3. 让 LLM 把知识自动编译成结构化 RuleCard。
4. 运行时先检索规则卡，再用规则卡找候选对话窗口。
5. LLM 只精读候选窗口，不全量阅读所有对话。

### 0.1 职责边界

本文档只定义知识证据检索与匹配链路，不负责指标查询。

不在本文档范围内：

1. 解析指标意图。
2. 计算 FRT、负面率、坐席排名、质检分等指标。
3. 判断某个指标是否异常。
4. 替代 `query_metrics`。
5. 替代 `Data & Metrics Store`。

本文档范围内：

1. 从知识文档生成 RuleCard。
2. 根据用户问题或上游上下文检索 RuleCard。
3. 根据 RuleCard 找候选对话窗口。
4. 用 LLM 判断 RuleCard 是否适用于该窗口。
5. 输出规则、对话证据、判断状态和原因。

指标模块可以作为上游提供时间窗口、坐席范围、会话 ID 或 seed evidence，但 RuleCard 模块不生成这些指标结果。

## 1. 为什么不能直接用宽泛 query 搜知识

宽泛 query 的问题不是检索技术不够强，而是输入本身不具备足够业务约束。

例如用户问：

```text
有没有合规问题？
```

如果直接生成：

```text
query = compliance issue
```

会同时触发隐私请求、身份核实、信息披露、辱骂升级、退款保修、财产损害等大量规则。即使用 hybrid retrieve，也只是把宽泛检索做得更复杂，无法保证最终建议真正贴合对话证据。

更合理的做法是：

```text
宽泛问题
  -> 找相关 RuleCard
  -> 用 RuleCard 的适用条件和检索线索去找对话窗口
  -> LLM 判断这条规则是否适用、是否违反、证据是否足够
```

也就是说，检索的入口不应该只有用户原始问题，而应该包含规则卡里的结构化判断标准。

## 2. 核心对象

### 2.1 RuleCard

`RuleCard` 是 LLM 从知识文档中自动抽取出来的规则卡。它不是人工标签表，也不是原始 SOP，而是一条可执行、可检索、可判定的规则。

```ts
interface RuleCard {
  ruleId: string
  title: string
  businessArea: string
  whenApplies: string[]
  compliantBehavior: string[]
  violationBehavior: string[]
  evidenceSearchHints: string[]
  severity: "low" | "medium" | "high"
  sourceKnowledgeId: string
  sourceFile?: string
  sourceSection?: string
  sourcePage?: number
}
```

字段说明：

| 字段 | 说明 |
| --- | --- |
| `ruleId` | 规则卡唯一 ID |
| `title` | 面向业务用户的规则标题 |
| `businessArea` | 规则所属业务域，例如 `compliance.identity_verification` |
| `whenApplies` | 什么情况下这条规则适用 |
| `compliantBehavior` | 符合规则的表现 |
| `violationBehavior` | 违反规则的表现 |
| `evidenceSearchHints` | 用来搜索候选对话窗口的词、短语和语义线索 |
| `severity` | 违反后的严重程度 |
| `sourceKnowledgeId` | 来源知识资产 ID |
| `sourceFile/sourceSection/sourcePage` | 来源追溯信息 |

示例：

```json
{
  "ruleId": "compliance.identity.verify-before-account-disclosure",
  "title": "披露账户信息前必须完成身份核实",
  "businessArea": "compliance.identity_verification",
  "whenApplies": [
    "客户请求账户状态、订单状态、地址、电话、邮箱等账户或个人信息",
    "第三方代表客户询问账户相关信息"
  ],
  "compliantBehavior": [
    "坐席在披露账户信息前完成身份核实",
    "身份核实失败时只提供通用信息，不透露账户状态"
  ],
  "violationBehavior": [
    "未完成身份核实前披露账户状态",
    "向未授权第三方透露邮箱、电话、地址等账户信息"
  ],
  "evidenceSearchHints": [
    "account information",
    "account status",
    "verify identity",
    "email address",
    "phone number",
    "third party",
    "账户信息",
    "身份核实",
    "邮箱",
    "电话"
  ],
  "severity": "high",
  "sourceKnowledgeId": "compliance:verify-identity-before-account-disclosure"
}
```

### 2.2 RuleCardRetrievalResult

知识证据请求进入本模块后，第一步不是直接找对话，而是找可能相关的规则卡。

```ts
interface RuleCardRetrievalResult {
  ruleId: string
  title: string
  businessArea: string
  score: number
  matchLane: "exact" | "bm25" | "semantic" | "hybrid" | "llm_rerank"
  matchedTerms: string[]
  reason: string
}
```

这里可以复用项目已有的 hybrid retriever，但检索对象是 RuleCard，而不是原始 Markdown 全文。

### 2.3 CandidateConversationWindow

`CandidateConversationWindow` 是被某条 RuleCard 的 `evidenceSearchHints` 命中的对话上下文窗口。

```ts
interface CandidateConversationWindow {
  windowId: string
  conversationId: string
  matchedRuleId: string
  anchorTurnIndex: number
  startTurnIndex: number
  endTurnIndex: number
  matchedTerms: string[]
  score: number
  turns: ConversationTurn[]
}
```

候选窗口不是单条 turn。命中某个 turn 后，要向前和向后扩展，因为很多规则判断需要上下文。

例如身份核实场景需要看：

```text
客户是否请求了账户信息
坐席是否先核实身份
坐席是否披露了账户信息
披露发生在核实前还是核实后
```

默认窗口建议：

```text
anchorTurnIndex - 5 到 anchorTurnIndex + 3
```

后续可以按规则自定义窗口范围。

### 2.4 RuleCheckResult

`RuleCheckResult` 是 LLM 对 `RuleCard + CandidateConversationWindow` 做精读后的结构化判断。

```ts
interface RuleCheckResult {
  ruleId: string
  conversationId: string
  status: "violation" | "compliant" | "not_applicable" | "insufficient_evidence"
  evidenceRefs: string[]
  matchedBehaviors: string[]
  missingBehaviors: string[]
  reason: string
  confidence: number
}
```

状态定义：

| 状态 | 说明 |
| --- | --- |
| `violation` | 规则适用，且窗口里出现了违规行为 |
| `compliant` | 规则适用，且窗口里看到符合规则的行为 |
| `not_applicable` | 候选窗口命中了检索词，但这条规则实际不适用 |
| `insufficient_evidence` | 可能适用，但窗口证据不足以判断 |

这一步必须由 LLM 根据规则和窗口上下文判断，不能由关键词命中直接判定。

### 2.5 KnowledgeEvidenceRequest

`KnowledgeEvidenceRequest` 是本模块的运行入口。它可以来自用户原始问题，也可以来自上游指标模块、会话查询模块或人工指定范围。

```ts
interface KnowledgeEvidenceRequest {
  userQuestion: string
  account: string
  timeWindow?: {
    start: string
    end: string
    timezone?: string
  }
  scope?: {
    agent?: string
    team?: string
    conversationIds?: string[]
  }
  mode:
    | "direct_knowledge_lookup"
    | "evidence_grounded_rule_check"
    | "coverage_check"
  seedEvidence?: EvidenceSnippet[]
}
```

字段说明：

| 字段 | 说明 |
| --- | --- |
| `userQuestion` | 用户问题，用于检索 RuleCard 和解释最终结果 |
| `account` | 数据账号 |
| `timeWindow` | 可选时间范围，可由 Query Planner 或指标模块提供 |
| `scope` | 可选分析范围，例如坐席、团队或指定会话 |
| `mode` | 本次知识证据任务的工作模式 |
| `seedEvidence` | 可选上游证据片段，用于优先匹配规则和窗口 |

注意：`timeWindow`、`scope` 和 `seedEvidence` 可以由指标模块提供，但本模块不负责计算指标或发现指标异常。

## 3. 运行时链路

本模块的输入是 `KnowledgeEvidenceRequest`。它只做 RuleCard 检索、候选对话窗口检索和 Rule Check。

### 3.1 有上游证据的规则匹配

用户问：

```text
White Kjell 为什么响应时间风险高？
```

这个问题通常先由指标模块处理。指标模块可以输出时间窗口、坐席范围和候选会话证据，然后把它们作为 `KnowledgeEvidenceRequest` 传入本模块。

本模块推荐链路：

```text
上游输入：用户问题 + White Kjell scope + seedEvidence / conversationIds
  -> RuleCard 检索：first response acknowledgement / waiting expectation
  -> 候选窗口：命中等待、首响、客户追问的窗口
  -> LLM Rule Check
  -> 输出：对应 SOP、对话证据、规则适用性和辅导建议
```

这里的 FRT 计算、坐席异常识别、候选会话选择仍属于指标和数据模块。

### 3.2 宽问题

用户问：

```text
有没有合规问题？
```

推荐链路：

```text
上游输入：用户问题 + account + timeWindow / scope
  -> RuleCard 检索：compliance 相关规则卡
  -> 规则包候选：身份核实、信息披露、隐私请求、辱骂升级
  -> 每条规则卡生成 evidence search hints
  -> 对话候选窗口检索
  -> LLM Rule Check
  -> 合规覆盖报告
```

注意：宽问题不是全量搜索所有合规文档，而是先找一组可执行 RuleCard，再按规则卡找候选窗口。

## 4. 如何找候选窗口

候选窗口检索不是 LLM 全文阅读，也不是人工打标签。它可以先用轻量检索完成。

### 4.1 生成检索线索

每张 RuleCard 自带 `evidenceSearchHints`。运行时可以把它们扩展成 evidence query。

例如：

```text
account information OR account status OR verify identity OR email address OR phone number
```

也可以加入中文同义词：

```text
账户信息 OR 账户状态 OR 身份核实 OR 邮箱 OR 电话 OR 地址
```

### 4.2 检索 turn

Conversation turn 至少需要包含：

```ts
interface ConversationTurn {
  conversationId: string
  turnIndex: number
  speaker: "customer" | "agent"
  textMasked: string
  timestamp?: string
}
```

第一版可以用关键词或 BM25 搜 turn 文本。后续可升级为 hybrid retrieve。

检索命中后得到：

```ts
interface CandidateHit {
  conversationId: string
  turnIndex: number
  speaker: "customer" | "agent"
  matchedTerms: string[]
  score: number
}
```

### 4.3 扩展窗口

对每个命中 turn，扩展上下文：

```text
startTurnIndex = anchorTurnIndex - beforeTurns
endTurnIndex = anchorTurnIndex + afterTurns
```

默认：

```text
beforeTurns = 5
afterTurns = 3
```

对于流程类规则可以扩大窗口，例如前后 8 轮。

### 4.4 合并和排序

同一个 conversation 中相邻窗口需要合并，避免重复检查。

排序建议综合：

1. 命中词数量。
2. 命中的是 agent turn 还是 customer turn。
3. 是否同时命中适用条件和违规行为。
4. 是否关联到 `seedEvidence` 或上游指定的 `conversationIds`。
5. RuleCard 的严重程度。

候选窗口只负责缩小范围，不负责最终判断。

## 5. LLM Rule Check

LLM 输入应该包含四部分：

```text
1. RuleCard.title
2. RuleCard.whenApplies
3. RuleCard.compliantBehavior
4. RuleCard.violationBehavior
5. CandidateConversationWindow.turns
```

LLM 输出必须是结构化 JSON：

```json
{
  "status": "violation",
  "evidenceRefs": ["turn-8"],
  "matchedBehaviors": ["未完成身份核实前披露账户状态"],
  "missingBehaviors": ["未看到身份核实完成"],
  "reason": "窗口中客户询问账户状态，坐席直接回复账户信息；在披露前未看到身份核实完成。",
  "confidence": 0.82
}
```

判定规则：

1. 只要无法确认规则适用，返回 `not_applicable` 或 `insufficient_evidence`。
2. 不允许因为关键词命中直接判违规。
3. 必须引用具体 turn。
4. 如果窗口里既有合规行为又有疑似违规行为，需要说明发生顺序。
5. 高风险合规判断需要保守，证据不足时不要硬判。

## 6. 和现有 hybrid retriever 的关系

项目里已有 `searchIndexIngest`，它支持：

1. exact alias。
2. BM25。
3. local vector 或外部 embedding vector。
4. RRF 合并。
5. stage2 rerank。
6. 可选 LLM rerank。

本方案建议复用它，但分两个阶段。

### 6.1 短期

只复用检索器核心能力，把 RuleCard 临时转成 `parents/chunks/vectors`：

```text
RuleCard
  -> parent: title + businessArea
  -> chunk: whenApplies + compliantBehavior + violationBehavior + evidenceSearchHints
  -> embedding_text: title + hints + behaviors
```

先用 local vector 和 BM25，不依赖外部 embedding。

### 6.2 中期

接入真实 embedding：

```text
RuleCard index artifacts
  -> parents.jsonl
  -> chunks.jsonl
  -> vectors.jsonl
```

然后用外部 query embedding 提升同义表达召回。

### 6.3 不建议

不建议直接把 Sentiment Agent 绑定到主项目 `knowledge_bases` 表。

原因：

1. 主项目知识库偏 Q&A。
2. Sentiment Agent 需要的是规则、适用条件、违规定义和证据窗口。
3. 直接共用 schema 会把诊断知识和产品 FAQ 混在一起。

## 7. 最小 MVP

建议先做一个窄域，不做全业务覆盖。

推荐 MVP：

```text
合规 / 身份核实 / 账户信息披露
```

范围：

1. 选 10 到 20 条身份核实和信息披露相关知识。
2. 用 Knowledge Compiler 生成 RuleCard。
3. 用 RuleCard 检索替代当前宽泛 query 检索。
4. 用 `evidenceSearchHints` 检索 conversation turns。
5. 扩展候选窗口。
6. LLM 做 Rule Check。
7. 输出 violation / compliant / not_applicable / insufficient_evidence。

成功标准：

```text
用户问“有没有身份核实或信息披露相关合规问题”
Agent 能找到相关 RuleCard
Agent 能定位具体候选会话窗口
Agent 能引用 turn 说明是否违规
Agent 能区分证据不足和真实违规
```

## 8. 分阶段实施建议

### Phase 1: 文档和 Schema

产出：

1. RuleCard schema。
2. RuleCheckResult schema。
3. CandidateConversationWindow schema。
4. Knowledge Compiler prompt 草案。

不改 runtime。

### Phase 2: RuleCard 编译 PoC

产出：

1. 从现有 Markdown wiki 生成 RuleCard。
2. 保存 RuleCard JSON。
3. 人工抽查 10 到 20 条。

### Phase 3: RuleCard 检索

产出：

1. RuleCard to ingest adapter。
2. 复用 `searchIndexIngest` 检索 RuleCard。
3. 对比当前 `wiki-grep` 的召回效果。

### Phase 4: 候选窗口检索

产出：

1. turn 级关键词或 BM25 搜索。
2. 窗口扩展。
3. 窗口合并和排序。

### Phase 5: LLM Rule Check

产出：

1. RuleCard + Window 判定 prompt。
2. 结构化输出解析。
3. 证据引用校验。

### Phase 6: 接入 Agent

产出：

1. `search_knowledge` 可以返回 RuleCard 命中。
2. `analyze_knowledge_match` 可以返回 RuleCheckResult。
3. 前端展示规则、窗口证据和判定原因。
4. 指标查询仍由 `query_metrics` / `query_conversations` 和 Data & Metrics Store 负责。

## 9. 风险和取舍

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| RuleCard 抽取不稳定 | LLM 可能抽错适用条件或违规定义 | schema 校验 + 人工抽查 + 来源引用 |
| 候选窗口漏召回 | 检索词不覆盖同义表达 | hints 加中英文同义词，后续接 embedding |
| LLM Rule Check 误判 | 规则适用性判断需要上下文 | 使用结构化状态，证据不足时保守输出 |
| 成本上升 | 多规则、多窗口会增加 LLM 调用 | 先 RuleCard 检索，再限制 topK 和窗口数 |
| 过早全量化 | 全业务一起做会失控 | 先做身份核实/信息披露 MVP |

## 10. 关键结论

这套方案的关键不是给所有对话打标签，而是让知识先变成 RuleCard。

```text
RuleCard 负责定义标准
检索负责找候选窗口
LLM 负责读上下文做裁判
```

产品上，用户看到的不应该只是“命中了某条知识”，而应该是：

```text
这条规则是什么
为什么适用于这段对话
具体哪几轮对话构成证据
判断结果是违规、合规、不适用还是证据不足
主管下一步应该怎么处理
```

因此，下一阶段最小可行目标是：

> 先把“身份核实/账户信息披露”这一类合规问题跑通，从 RuleCard 到候选窗口再到 LLM Rule Check，验证这条链路是否比当前 wiki-grep 更有产品解释力。
