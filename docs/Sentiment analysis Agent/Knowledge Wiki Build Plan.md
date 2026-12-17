# Knowledge Wiki Build Plan

## 0. 文档定位

本文档承接 `04 Knowledge & Evidence Engine.md` 的 P0 wiki-grep 设计，回答一个具体问题：

> 21 份客户培训材料（`docs/Sentiment analysis Agent/knowledge/`）已经在仓库里，wiki 框架（frontmatter schema、wiki-grep provider、三个 knowledge tools）也已经实现，但 `knowledge-wiki/` 下只有 3 个样板 md。要怎么把这 21 份 PDF/DOCX 沉淀成可被 sentiment-agent 检索、关联证据、生成可追溯建议的 wiki 资产？

本文档定义从样本验证到产品化交付的完整路径：A → F。每一阶段标明输入、产出、成本、关键决策点，允许在任何阶段判定不再继续。

## 1. 现状摘要（动手前的事实）

| 项 | 现状 |
| --- | --- |
| L0 原始材料 | `knowledge/` 下 21 份 PDF/DOCX，覆盖合规、服务质量、异常处理、政策、产品 FAQ |
| L1 Markdown wiki | `knowledge-wiki/` 下 3 个样板（rapid-rapport / first-response-acknowledgement / privacy-verification）|
| L2 Knowledge Asset 结构 | frontmatter schema 已定（`04 Knowledge & Evidence Engine.md` §5），wiki-grep 已按此评分 |
| L3 Knowledge Evidence Link | 工具已注册，但因 wiki 内容不足，几乎不命中 |
| 检索 Provider | `WikiGrepProvider` 已实现，分词 + 权重评分 + 多语种 query 英文归一化，对应设计 P0 |
| 三个 knowledge tools | `search_knowledge` / `analyze_knowledge_match` / `generate_supervisor_guidance` 已注册 |
| 现象 | 用户问“坐席在哪些方面表现不好”→ search_knowledge 返回 `wiki_grep:no-match` → composer 降级，只输出指标排名 |

**断点结论**：框架对、工具对、数据缺。下一步要做两件事：补齐 wiki 内容，并保证任何语种的用户问题都能先归一化成英文检索词再进入 wiki-grep。

## 2. 设计原则（贯穿 A–F）

1. **不复用主项目 knowledge_bases**。它的 profile 是 Q&A，schema 与诊断不匹配，且与 Hisense cdmtv 产品库共用一张表会污染检索。`04` 文档第 411 行已经把“复用 prompt-studio retrieve”定为 P2，不是 P0。
2. **保留 wiki-grep 接口契约**。所有内容生成、检索升级、规则抽取都不改 `search_knowledge` 的对外输出结构。Provider 可替换。
3. **半自动 ≥ 全自动 ≥ 全人工**。`04` 文档第 70 行钦定半自动路线。LLM 抽，人审，进 wiki。不接受 LLM 直出当成品；不接受全人工写 100 多页。
4. **借鉴 oppo_support/llm_wiki 的两步抽取**。先抽结构化摘要，再按 frontmatter 渲染 md。中间产物可审。
5. **可追溯优先于全面性**。每条 wiki 资产必须能反查 PDF 原文位置（`source_doc` + `source_section` + 页码），否则不入 wiki。
6. **诊断场景不要 RAG 的 chunking 范式**。一条 wiki = 一条可执行规则 / 一个培训主题，不是按 token 数切的 chunk。
7. **检索语言归一化**。培训材料和 wiki 正文以英文为主，用户可以用中文、英文或混合语种提问；`search_knowledge` 底层必须先把 query 扩展为英文检索词，再做 grep 评分。P0 用规则词典，后续可替换为 LLM query translation，但不改变 tool 入参。

## 3. 阶段总览

| 阶段 | 名称 | 时长 | 关键产出 | 关键决策点 |
| --- | --- | --- | --- | --- |
| A | 抽样验证 | 0.5 天 | 1 份 PDF → 5–10 个 wiki md 草稿 | LLM 抽取质量是否值得继续 |
| B | 批量草稿 | 1 天 | 21 份 → 100–200 个 md 草稿 | 覆盖率是否达标 |
| C | 人工审稿入库 | 1–2 天 | 50–100 个生产质量 wiki 资产 | 内容质量是否能交付 |
| D | 端到端诊断验证 | 0.5 天 | 浏览器 demo 跑通诊断链路 | 产品体验是否符合预期 |
| E | 诊断链路 Guardrail | 1–2 天 | runtime / prompt / composer 约束完整诊断链路 | 诊断稳定性是否到 demo 级 |
| F | 规则评估表（可选） | 1 周 | sentiment_training_rules + evaluations 表 | 是否做量化诊断 |

**从 D 起进入“产品体验”阶段，前面 ABC 都是数据准备。** 任何阶段验证不通过都允许止损。

---

## 4. 阶段 A — 抽样验证（0.5 天）

### 4.1 目标

用 1 份代表性 PDF 跑通“两步 LLM 抽取”的脚本骨架，验证产出能否当 wiki 资产用。**这是整个建设的 go/no-go 决策点。**

### 4.2 选样原则

挑结构最清晰、规则颗粒度最高的一份做样本。推荐：

`Customer Identity Verification & Data Privacy SOP (Agent Training) 01022026.pdf`

理由：合规类 SOP 规则边界最清晰，"必须做 / 禁止做" 容易抽，便于人眼判断质量。如果连这种最规范的 SOP 都抽不好，其它的也别浪费时间。

### 4.3 两步抽取（参考 oppo_support/llm_wiki）

**Step 1：理解（structured summary）**

输入：PDF 全文（pdf-parse 解析）

输出：一个 JSON 摘要

```json
{
  "doc_summary": "本 SOP 规定坐席在修改客户账户、查询订单、退款前必须完成的身份核实流程。",
  "category": "compliance",
  "rule_points": [
    {
      "title": "Verify identity before account changes",
      "rule_text": "When a customer requests changes to account information (address, payment method, name), the agent must verify the customer's identity before making any changes.",
      "do_actions": [
        "Ask for full name + order number",
        "Cross-check with the order in CRM",
        "Document the verification in the case log"
      ],
      "avoid_actions": [
        "Making changes based only on a phone number match",
        "Skipping verification when the customer sounds upset or rushed"
      ],
      "source_section": "Section 3.2",
      "source_page": 12,
      "aliases": ["身份核实", "账户修改前验证"],
      "search_terms": ["identity verification", "account change", "account disclosure"],
      "risk_tags": ["privacy_breach", "unauthorized_change"],
      "scenario_tags": ["account_change", "address_update"],
      "training_topic": "Identity verification before sensitive operations",
      "applicable_scope": ["Tier 1", "customer service"],
      "confidence": "high"
    }
  ]
}
```

字段约束：`source_section` / `source_page` 必填；编不出来就 `confidence: low`，不允许空。

**Step 2：渲染（frontmatter md）**

输入：Step 1 的 JSON

输出：每个 rule_point 一个 md 文件，到 `knowledge-wiki/_draft/<category>/<knowledge_id>.md`

文件格式严格按 `04 Knowledge & Evidence Engine.md` §5 的 frontmatter 规范，外加：

- `source_page` 字段（设计文档没要求但极有用，加上）
- `aliases` 字段：用户常用中文说法、业务别名、缩写
- `search_terms` 字段：英文检索词，供任意语种 query 归一化后稳定命中
- 文件末尾，对 `confidence != high` 的条目加 `## REVIEW` 块（学 llm_wiki）

```markdown
---
knowledge_id: identity_verify_before_account_change
category: compliance
aliases:
  - 身份核实
  - 账户修改前验证
search_terms:
  - identity verification
  - account change
  - account disclosure
risk_tags:
  - privacy_breach
  - unauthorized_change
scenario_tags:
  - account_change
  - address_update
training_topic: Identity verification before sensitive operations
source_doc: Customer Identity Verification & Data Privacy SOP (Agent Training) 01022026.pdf
source_section: Section 3.2
source_page: 12
version: 2026-01-02
applicable_scope:
  - Tier 1
  - customer service
confidence: high
---

# Verify Identity Before Account Changes

## Rule

When a customer requests changes to account information (address, payment method, name), the agent must verify the customer's identity before making any changes.

## Do

- Ask for full name + order number
- Cross-check with the order in CRM
- Document the verification in the case log

## Avoid

- Making changes based only on a phone number match
- Skipping verification when the customer sounds upset or rushed
```

低 confidence 加：

```markdown
## REVIEW

> AI 推断：原文未明确写 "must document the verification"，但同节多处提到 case log，因此推测此 do_action 应保留。请人工确认是否进入正式 wiki。
```

### 4.4 实现

新增 CLI：`scripts/extract-wiki.ts`，注册为 `npm run knowledge:extract`。

签名：

```
npm run knowledge:extract -- \
  --source "knowledge/Customer Identity Verification & Data Privacy SOP (Agent Training) 01022026.pdf" \
  --output "knowledge-wiki/_draft" \
  --model gpt-4o-mini \
  --dry-run
```

`--dry-run` 只打印结构化摘要不写文件。

依赖：`pdf-parse`（已在依赖里）+ 主项目的 `lib/ai` provider（OpenAI 兼容调用）。

### 4.5 通过标准

- 产出 5 ~ 10 个 md 草稿
- 每个 md 至少有：title、do、avoid、source_section、source_page、aliases、search_terms
- 抽样 3 个 md，回原 PDF 对应位置查证：规则文字一致，没有编造
- 用 3 个中文/英文混合 query 验证 `search_knowledge` 能命中新草稿
- 至少 70% 的草稿可以直接进 wiki（最多需要轻量改 risk_tags 用词）

任何一条不满足，**回到 §4.3 调提示词，不进入 B**。

### 4.6 输出物

- `scripts/extract-wiki.ts`
- `knowledge-wiki/_draft/compliance/*.md`（5–10 个）
- 一份口头/简短文本的 review 记录：哪些好、哪些差、提示词要改什么

---

## 5. 阶段 B — 批量草稿（1 天）

### 5.1 目标

用 A 验证过的脚本跑完剩余 20 份材料，得到全量 wiki 草稿。

### 5.2 分类预设

按 `04` 文档目录结构（§5）+ 实际材料分布：

```
knowledge-wiki/_draft/
├── compliance/        # 合规 / 隐私 / 验证 / 缩写规范
│   ├── identity-verification SOP
│   ├── privacy-policy training
│   └── abbreviation-policy
├── service-quality/   # 服务态度 / 共情 / 信任建立 / 强化语
│   ├── basics-vs-delight
│   ├── rapid-rapport-building
│   ├── reinforcement-mantras
│   └── t1-empowerment
├── escalation/        # 异常处理 / abusive customer / APS / SOS
│   ├── abusive-behavior-flowchart
│   ├── abusive-behavior-SOP
│   ├── APS-handling
│   └── 1st-failed-SOS
├── process/           # 流程 / 政策 / 退款 / 验证
│   ├── receipt-validation
│   ├── egift-card-policy
│   ├── RV-fridge-policy
│   └── refrigeration-call-center
└── product/           # 产品知识（诊断价值低，但留着以防用得上）
    ├── HA-FAQ
    ├── hose-assembly
    ├── sealed-system-issue
    └── wine-bev-cooler
```

由 LLM 在 Step 1 输出的 `category` 字段决定文件落到哪个子目录。

### 5.3 批量执行

```
npm run knowledge:extract -- --all --output knowledge-wiki/_draft
```

并发控制：3–5 并发，避免 API 限流。失败重试 ≤ 2 次，最终失败的写到 `_draft/_failed.json` 由人工重跑。

### 5.4 通过标准

- 21 份材料全部至少跑出 1 个 md（不能整份失败）
- 至少 80 个 md 草稿（按平均每份 4–10 条规则估）
- 高 confidence 占比 ≥ 60%

### 5.5 输出物

- `knowledge-wiki/_draft/**/*.md`（约 100–200 个）
- `knowledge-wiki/_draft/_summary.json`：每份 PDF 抽出多少条、confidence 分布、耗时和 token 成本

---

## 6. 阶段 C — 人工审稿入库（1–2 天）

### 6.1 目标

把 `_draft/` 的草稿过一遍，移入 `knowledge-wiki/` 正式目录。

### 6.2 审稿四件事

按工作量从大到小：

1. **删错抽的**：原文里没有的"规则"被 LLM 编出来 → 删
2. **合并重复的**：同一条规则被两份 PDF 都讲过 → 保留 source 更权威的一份，另一份的 `source_doc` 加到 `related:`
3. **修标签**：`risk_tags` 用词要和 sentiment-agent 已有的标签对齐（参考 `data-store/store.ts` `buildRiskTags`：`negative_emotion`, `frt_breach`, `privacy_risk` 等）
4. **降 REVIEW**：低 confidence 的条目，要么补完进正式 wiki，要么删

### 6.3 审稿流程

每个 `_draft/` 下的文件二选一：

- **通过** → `git mv _draft/<category>/<id>.md <category>/<id>.md`，`confidence` 字段去掉
- **拒绝** → `rm`，原因写到 `_draft/_rejected.log`（用于改提示词）

可以辅助的工具（不是必须）：

- 一个简单的 Next.js 页面，左 PDF 预览右 md 编辑，按钮 approve / reject。但**先别造**——文件量没大到值得做 UI 之前，VS Code + 双窗口足够。

### 6.4 通过标准

- 50 ~ 100 个 md 进入 `knowledge-wiki/` 正式目录
- 所有正式 md 都没有 `confidence` 字段（已清理）
- 所有正式 md 都没有 `## REVIEW` 块（已审完）
- `risk_tags` 与 `data-store/store.ts` 中已有标签对齐
- 抽样 5 个 md 反查 PDF 原文，规则、do、avoid 都能对上

### 6.5 输出物

- `knowledge-wiki/<category>/*.md`（生产质量）
- `_draft/_rejected.log`（用于迭代提示词）

---

## 7. 阶段 D — 端到端诊断验证（0.5 天）

### 7.1 目标

wiki 内容补齐后，第一次在浏览器跑通完整诊断链路，确认产品体验。**这是 A 之后真正能看到价值的节点。**

### 7.2 验证用例

在 sentiment-agent 对话里逐个问：

| 问题 | 期望链路 |
| --- | --- |
| 根据培训材料，坐席在隐私核实方面表现如何？ | search_knowledge 命中 compliance 规则 → query_conversations 取证据 → analyze_match 关联 → composer 输出规则+证据+建议 |
| 哪些坐席有合规风险，违反了什么？ | 命中合规规则 + 逐轮证据定位 |
| 客服在情绪安抚上做得怎么样？ | 命中 service-quality 规则 + 负面会话证据 |

### 7.3 期望输出形态

不再是只有指标排名的降级回答，而是：

```
Bob 在【账户修改前必须先核实身份】上有 3 次未达标。
证据：conv-1234 turn-7「直接修改了客户的退款地址，未确认身份」
依据：Customer Identity Verification SOP, Section 3.2
建议：复盘该 SOP 第 3.2 节，对 Bob 做一次身份核实流程的 1v1 辅导。

来源：knowledge:identity_verify_before_account_change、evidence:conv-1234
```

### 7.4 通过标准

- `search_knowledge` 不再返回 `wiki_grep:no-match`
- `knowledgeStatus` 进入 `ready` 或 `partial`，不再 `unavailable`
- composer investigationTemplate 输出“为什么 / 证据 / 建议”三段，而不只是 headline
- 建议带 `source_refs`（wiki knowledge_id）和 `evidence_refs`（conversation/turn）
- 抽查证据：引用的 turn 确实存在于 sentiment_turns，规则确实存在于 wiki
- 对“根据培训材料，坐席们在哪个方面表现不好”这类问题，不能退化成 conversation_count / agent ranking；缺证据时也要说明缺的是证据关联，不是输出无关排名。

### 7.5 可能暴露的问题与去向

| 问题 | 去向 |
| --- | --- |
| LLM 有时不调 search_knowledge | → 阶段 E（诊断链路 guardrail） |
| 命中规则但没关联到具体 turn | → analyze_knowledge_match 实现需补逐轮证据匹配 |
| wiki 检索召回不准（grep 评分糙） | → 阶段 G（升 SQLite FTS，本文档不展开） |
| 想量化“合规率最低的坐席” | → 阶段 F（规则评估表，可选） |

### 7.6 输出物

- 一份 demo 录屏或截图记录（3–5 个诊断问答）
- 一份问题清单，决定是否进入 E / F

---

## 8. 阶段 E — 诊断链路 Guardrail（1–2 天）

### 8.1 目标

如果 D 的效果好但不稳定（LLM 时调时不调、拿指标排名替代诊断、命中知识后没有继续找证据），加一层运行时和回答层 guardrail，让诊断式问题稳定走完整链路。这里不再新增穷举式意图枚举，也不要求 planner 硬编码所有诊断 query_type；LLM 仍负责理解用户问题和规划工具，系统只约束“诊断答案需要具备哪些上下文”。

### 8.2 改动范围

| 层 | 改动 |
| --- | --- |
| runtime/prompt.ts | 告诉 LLM：培训材料、合规、服务规范、辅导建议、表现短板类问题，应优先 search_knowledge；需要判断坐席表现时继续 query_conversations / analyze_knowledge_match / generate_supervisor_guidance |
| LangGraph Runtime | 记录 tool trace 和 AnswerContext，发现 knowledge 命中但 evidence/guidance 缺失时，允许继续追问工具而不是提前结束 |
| Tool Layer | 保持通用工具接口：LLM 选择工具，tool 只负责返回结构化上下文，不做硬编码意图判断 |
| answer-composer | 增加诊断答案 guardrail：没有 `knowledge_refs` 不能声称“根据培训材料”；没有 `evidence_refs` 不能点名坐席违规；不能用 agent ranking 伪装培训短板诊断 |
| fallback policy | 缺数据时说明缺的是“知识命中 / 会话证据 / 证据关联”中的哪一类，并给出需要补充的数据，不输出无关排名 |

### 8.3 诊断答案输出结构

```
<period>坐席在<category>方面的诊断：

【规则 A：账户修改前必须核实身份】
- Bob：3 次未达标，证据 conv-1234 turn-7
- Alice：1 次未达标，证据 conv-5678 turn-3

【规则 B：敏感操作需记录 case log】
- Carol：2 次未达标，证据 conv-9012 turn-5

培训建议：针对规则 A，对 Bob/Alice 做身份核实流程辅导。
来源：knowledge:...、evidence:...
```

### 8.4 通过标准

- 对培训材料、合规、服务规范、辅导建议类问题，连续 10 次都至少尝试 `search_knowledge`
- 命中知识后，如果用户要求“哪些坐席 / 都说了什么 / 哪些方面不好”，继续尝试会话证据和知识匹配工具
- composer 不退化成指标排名；无法给结论时只说明缺失环节
- 单元测试覆盖 runtime tool planning prompt、AnswerContext guardrail、composer 渲染

### 8.5 输出物

- prompt / runtime / composer 改动 + 测试
- 诊断场景测试用例（加到 answer-composer.test.ts + graph.test.ts）

---

## 9. 阶段 F — 规则评估表（可选，1 周）

### 9.1 目标

把 wiki 里“可判定的规则”提取到结构化表，离线批量评估每个坐席对每条规则的遵守情况，支撑量化诊断（“哪个坐席合规率最低”能直接出榜）。这不是当前 Agentic Demo 的必要前置；当前版本优先让 Agent 基于 wiki + 原始对话自己挖掘证据。

### 9.2 表结构

```sql
CREATE TABLE sentiment_training_rules (
  rule_id TEXT PRIMARY KEY,
  source_wiki_id TEXT NOT NULL,        -- 关联 knowledge-wiki 的 knowledge_id
  category TEXT NOT NULL,
  applies_when TEXT NOT NULL,          -- 触发场景（自然语言判定条件）
  must_do TEXT,
  must_not_do TEXT,
  severity TEXT NOT NULL DEFAULT 'medium',  -- high / medium / low
  risk_tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sentiment_rule_evaluations (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES sentiment_training_rules(rule_id),
  conversation_id TEXT NOT NULL,
  turn_id TEXT,
  agent TEXT NOT NULL,
  outcome TEXT NOT NULL,               -- hit / miss / n_a
  reason TEXT,
  evaluated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

### 9.3 评估 batch job

1. 从 wiki 抽 `sentiment_training_rules`（可在阶段 C 的 frontmatter 基础上再抽 applies_when / must_do / must_not_do）
2. 对每条规则，按 `risk_tags` / `applies_when` 圈定相关会话和 turns
3. LLM 逐条评估 turn：outcome = hit / miss / n_a，附 reason
4. 写入 `sentiment_rule_evaluations`，结果缓存（规则或数据变了才重跑）

### 9.4 新增指标

catalog 加动态指标：

- `agent_rule_compliance_rate(rule_id)` — 某坐席对某规则的达标率
- `agent_overall_compliance_rate` — 跨规则加权（按 severity）

这些指标进 ranking，于是“哪个坐席合规率最低”能直接出榜，且每条都能下钻到证据。

### 9.5 通过标准

- 两张表建好，rules 从 wiki 抽出 ≥ 30 条
- batch job 能跑完全量 turns 并写 evaluations
- “合规率最低坐席”ranking 能出，且能下钻到 conv/turn 证据
- 评估有缓存，重复跑不重算

### 9.6 输出物

- schema.sql 两张新表
- 规则抽取脚本 + 评估 batch job
- catalog 新指标 + composer 支持
- 测试

---

## 10. 升级路径（F 之后，本文档不展开）

按 `04 Knowledge & Evidence Engine.md` §14 的 Provider 升级路线：

| 阶段 | Provider | 触发条件 |
| --- | --- | --- |
| P0（现在） | WikiGrepProvider | wiki < 100 页 |
| P1 | SQLiteFtsProvider | wiki 页数上来，grep 评分变糙 |
| P2 | PromptStudioRetrieveProvider | 需要语义召回，复用主项目 retrieve |
| P3 | GraphRagProvider | 规则/流程多跳关系复杂 |

Provider 升级不改 `search_knowledge` 对外契约，不影响 LangGraph 节点。

## 11. 决策检查点小结

| 检查点 | 通过则 | 不通过则 |
| --- | --- | --- |
| A 后 | 抽取质量 ≥ 70% 可用 → 进 B | 调提示词重跑 A，或转全人工 |
| C 后 | 50–100 生产 wiki → 进 D | 补抽 / 补审 |
| D 后 | 诊断链路跑通且体验好 → 视情况进 E/F | 修 analyze_match 或检索 |
| E 后 | 诊断稳定到 demo 级 | 继续调 runtime/composer guardrail |
| F 后 | 量化诊断可用 | 评估口径迭代 |

**最便宜的验证是 A，最关键的体验节点是 D。** 建议先做 A，用真实产出决定后续投入。

