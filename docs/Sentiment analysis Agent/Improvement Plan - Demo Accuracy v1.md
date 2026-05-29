# 07 Improvement Plan — Demo 阶段答得准、答得稳

> 时间窗：2026-05-29 起，本地 Demo 阶段。
> 数据假设：先用固定数据集做测试，上游接口和鉴权暂不动。
> 目标：让 Sentiment Agent 在**任意提问**下都能答得出、答得准；不局限于 8–10 组预设问题。

---

## 1. 为什么写这份文档

第一版 Sentiment Agent 已经能跑通"提问 → Agent 调用工具 → 生成结论"的主路径，Demo 也能演示固定题目。但通过对 `src/lib/sentiment-agent`、`src/app/api/sentiment-agent`、面板组件的代码审查，我们发现一组会让 Demo "看起来像在工作，实际答案不可靠"的问题：

- **数据回灌可能静默漏抓** — 翻页判停规则不稳，会让"过去 N 天"在某些情况下少抓数据，主管不会感知。
- **Agent 可以绕开数据自己编结论** — 模型只要在回答末尾贴一个 `result_ref`，系统就直接采用模型原文，不再校验数字是否来自工具结果。
- **Planner 内部错误漏到答复** — 时间/范围解析失败时，内部解释字段会被混进给主管的中文回答里。
- **失败状态对外不透明** — Agent 卡壳、模型解析失败、工具崩了，对外都显示成"部分结论"，调用方分不清。
- **三处时区算法不一致** — 回灌、规划、回答各写一份，跨时区或夏令时下"今天"会对不上。
- **指标命名/字段在多处重复维护** — `metric-catalog`、`resolve-metric-intent`、`prompt`、工具结果四处漂移，模型经常调出工具不认的指标 id。

更根本的一个限制：**Demo 现在只在 8–10 组固定问题上跑得稳**。这是因为 Agent 对"开放提问"的鲁棒性靠 prompt 兜底，没有把"必须用工具数据答 / 答不出就主动反问"做进硬约束。要让任何主管随便问都能答得对，必须把 grounding 和澄清反问做成系统级保障，而不是依赖模型自觉。

---

## 2. Demo 阶段不解决的事

为了不分散精力，下列问题在本轮**先记账、不动**：

- 接口鉴权、CSRF、限流（`/api/sentiment-agent/{chat,ingest,sessions}`）
- 上游分页接口的鲁棒性（已记入第 5 节"已知风险"）
- 数据库膨胀清理策略（`SentimentRuntimeResult` 整段落库）
- 知识库 wiki 路径硬编码（`docs/Sentiment analysis Agent/knowledge-wiki`）
- 邮件兜底里写死的 `Albert@cicada-speech.com`
- 跨 DST 时区的 `addDays`、Intl 兜底
- 工具结果重复定义的 `asRecord`/`asArray` 等小工具

上线前再统一治理。

---

## 3. 改造目标

**一句话目标：让 Sentiment Agent 对任何主管问题，要么给出有数据支撑的精准回答，要么主动反问，不允许"看起来合理但数据没对上"的答复出现。**

具体三条可验收标准：

1. **答案里出现的所有数字、坐席名、团队名、时间窗口，都必须能在工具返回的数据里找到来源**；找不到的，自动改走兜底/反问。
2. **同一道题反复跑 5 次**，结论文字可以差异，但关键数字和结论方向一致（消除"幻觉漂移"）。
3. **不在 8–10 题清单里的开放提问**也能跑：要么得到数据支撑的答复，要么 Agent 反问澄清。不允许直接走兜底丢句"请发邮件到 …"应付过去。

---

## 4. 改造项（按收益 × 改造成本排序）

### 4.1 [P0] 改造 grounding：数字和实体必须可追溯

**问题位置**
- `src/lib/sentiment-agent/runtime/graph.ts:367-389` `groundedModelFinalAnswer`
- `src/lib/sentiment-agent/runtime/answer-composer.ts:331-389` `composeAnswer`

**当前行为**
模型输出的 `final_answer` 只要包含一个 `resultRef` 字符串，系统就直接采用模型原文。等于"模型说了算"，工具数据反而没在最终发送前被校验。

**改造方式（Demo 阶段两步走）**

第一步（半天可完成）：
- 在 `groundedModelFinalAnswer` 里抽取模型回答中的所有百分比、整数、坐席/团队 token，与本轮工具结果的 `data` 做集合校验；任一项找不到归属字段，丢弃模型原文，走 `composeAnswer` 模板兜底。
- 同时强制：模型回答里至少出现一个工具实际返回过的 `resultRef`，否则丢弃。

第二步（推荐，1 天）：
- 在 prompt 里把 `final_answer` 的输出格式从自由文本改成**结构化 JSON**：
  ```
  {
    "conclusion": "...",
    "key_metrics": [{"name":"negative_rate","value":0.12,"source_ref":"result_ref_xxx"}],
    "evidence_refs": ["result_ref_xxx"],
    "caveats": ["..."]
  }
  ```
- 由代码把这段 JSON 渲染成最终中文答复。这样数字一定来自工具数据、引用一定有出处，模型即使想编也编不进数字。

**收益**
解决"答得不准"的根因。Demo 中每一道开放题的稳定性都会显著提升。

---

### 4.2 [P0] 工具结果回传：字段统一 + 自带自然语言摘要

**问题位置**
- `src/lib/sentiment-agent/runtime/graph.ts:82-96` `toModelMessages`
- `src/lib/sentiment-agent/runtime/graph.ts:151-180` `appendToolResultMessages`
- `src/lib/sentiment-agent/runtime/answer-composer.ts:68-130` 字段读取

**当前问题**

1. 工具结果的 JSON 字段命名 camelCase / snake_case 混着出现（`negativeRate` vs `negative_rate`、`agentRanking` vs `agent_ranking`），模型对同一指标二选一选错时，后续答案数字就对不上。
2. `role: "tool"` 的消息回发时被强制改写成 `role: "user"`，`toolName` / `toolCallId` 字段被吞掉。配多家 OpenAI 兼容 provider 时，工具调用关联会偶发对不上。
3. 工具返回的 `data` 是结构化数字，模型每次都要自己重算"整体负面率 / TopN 坐席"，容易算错。

**改造方式**

- 在工具适配层（`tool-layer/index.ts`）统一所有工具结果字段为 snake_case，并在 `RuntimeToolResult` 里固定字段集合（`metrics`, `top_entities`, `comparisons`, `data_freshness`, `evidence`）。
- 给每个工具结果增加 `natural_summary: string` 字段，由代码生成（例如："过去 15 天共 480 通会话；整体负面率 12.3%（环比 +1.8pp）；TopN 坐席：王明 / 李华 …"）。模型在写最终答复时优先引用这句话，不再自己算。
- 保留 `role: "tool"` 角色发送给支持的 provider；只对不支持 tool role 的 provider 做降级，不再无差别全转 user。

**收益**
- 消除"模型选错字段名"导致的数字漂移；
- 模型写答复时不再做算术，准确率上一个台阶；
- Demo 中"同一题跑 5 次答案抖动"问题大幅收敛。

---

### 4.3 [P0] Planner 失败 → 主动反问，而不是兜底答复

**问题位置**
- `src/lib/sentiment-agent/runtime/graph.ts:350-365` `plannerResultForToolCall`
- `src/lib/sentiment-agent/runtime/answer-composer.ts:276-301` `missingDataAnswer` / `syncFailedAnswer`

**当前问题**
当 planner 解析失败（例如时间窗口含糊、范围 entity 不在白名单），整个 planner 错误对象被塞进 `RuntimeToolResult.data`，再被 `composeAnswer` 当业务数据扫——结果是用户偶尔看到 `clarificationQuestion` / `userMessage` 等内部字段被渲染进答复里。

而在 Demo 阶段，这种 case 恰恰应该让 Agent **主动反问一次**（"你说的'上月'是 4 月 1–30 日吗？"），而不是直接走兜底"请联系 Albert@…"。

**改造方式**

- planner 失败时，`RuntimeToolResult.data` 留空；只填 `summary` 和 `user_message: "需要澄清：…"`。
- Runtime 检测到 `status:"unavailable"` 且 `user_message` 形如澄清问句时，跳过 `final_answer`，改走新增的 `clarify_user` 节点：直接把澄清问句作为本轮 final answer 返回给主管。
- 反问最多触发一次；如果用户已经在 thread context 里给过明确范围还是失败，再走兜底。

**收益**
- 答非所问、内部话术夹带的两类难看 case 消失；
- 开放提问场景下 Agent 表现更"懂事"，Demo 时观感大幅提升。

---

### 4.4 [P0] 失败状态可观测：区分 completed / partial / failed / clarifying

**问题位置**
- `src/lib/sentiment-agent/runtime/types.ts:237`
- `src/lib/sentiment-agent/runtime/graph.ts:586`

**当前问题**
`SentimentRuntimeResult.status` 类型上声明了 `"failed"`，但 `graph.ts` 永远只赋值 `partial` 或 `completed`。模型解析失败、超出 max iterations、工具异常全部被报告成 `partial`，Demo 时调用方根本看不出"是 Agent 没做完，还是数据真的不全"。

**改造方式**

| 终态 | 何时使用 |
| --- | --- |
| `completed` | 数据齐、答出结论、grounding 校验通过 |
| `partial` | 部分数据缺失，给出可信的部分结论 |
| `clarifying` | Agent 主动反问，需要主管补充信息（新增） |
| `failed` | 模型 parse 失败 / 工具全挂 / 触发硬上限 |

- `RuntimeEvent.status` 同步补齐 `failed` / `clarifying` 的事件类型。
- 面板组件根据 status 渲染不同样式（例如 clarifying 用问号图标，failed 用红色 banner）。

**收益**
内部演示和后续接入 dashboard/告警都需要这层语义。

---

### 4.5 [P1] 指标目录单一来源（Single Source of Truth）

**问题位置**
- `src/lib/sentiment-agent/metric-catalog.ts`
- `src/lib/sentiment-agent/planner/resolve-metric-intent.ts:120-130`
- `src/lib/sentiment-agent/runtime/prompt.ts`

**当前问题**
指标 id 列表在三个文件里各写一份，prompt 里描述工具时又写一遍。任何新增指标要改三处，漂移导致模型调出 planner 不认的指标。

**改造方式**
- 把 `metric-catalog.ts` 作为唯一来源，导出 `availableMetricIds()` / `formatMetricCatalogForPrompt()`。
- `resolve-metric-intent` 和 prompt 组装都消费这两个 API。
- 加一个测试：`new Set(metricCatalogIds()) === new Set(plannerWhitelist())`。

**收益**
开放提问时模型选错指标 id 的失败几乎归零。

---

### 4.6 [P1] 时区算法收敛到一处

**问题位置**
- `src/lib/sentiment-agent/local-runtime.ts:19-22`（写死上海 +08:00）
- `src/lib/sentiment-agent/planner/date-utils.ts:8-18`（只识别 Asia/Shanghai）
- `src/app/api/sentiment-agent/ingest/route.ts:55-107`（用 Intl 通用算法）

**改造方式**
把 ingest route 里那套 `Intl.DateTimeFormat` 的 timezone → offset 算法抽到 `planner/date-utils.ts`，三处统一调用。Demo 阶段固定上海时区不会出问题，但只要 Demo 一旦切到别的时区或别的客户，就立刻爆雷。

---

### 4.7 [P1] 上下文记忆链路验证（追问场景）

**问题位置**
- `src/lib/sentiment-agent/runtime/graph.ts:309-348` `focusMemoryFromTrace` / `latestPlannerThreadContext`
- `src/lib/sentiment-agent/session-store.ts` `plannerThreadContext` 持久化

**当前情况**
代码里写了 `focusEntity` / `lastResultSet` / `lastWindow` 等上下文字段，理论上能让"小王最近怎么样" → "那他这周呢" 这样追问联起来。但 Demo 中追问偶尔没接上，怀疑某一环（trace → plannerThreadContext → 下一轮 prompt）丢字段。

**改造方式**
- 写一个端到端测试：连续 3 轮提问，第 2/3 轮只用代词或省略主语，断言 planner 收到的 `threadContext.focusEntity` 不为空。
- 加一个 dev-only 调试事件 `context_carried`，把传给下一轮 planner 的关键字段打到 RuntimeEvent，便于在面板里肉眼验证。

---

### 4.8 [P2] Ingestion 翻页判停修复

**问题位置**
- `src/lib/sentiment-agent/data-store/ingestion.ts:107-134`

**当前问题**
`total = count` 每轮都覆盖。若上游某页返回的 `count` 偶发偏小，循环会立刻退出，丢掉后续页。

**改造方式**
- 仅在第一页拿 total，作为常量参与判停；
- 或彻底放弃用 total，仅依赖 `list.length < pageSize` 判停，并在 `maxPages` 触顶时主动报警。

Demo 阶段固定数据集影响小，但 demo 之后跑生产数据的第一天就会暴露。一并改掉。

---

### 4.9 [P2] 测试覆盖补强

**问题位置**
- `src/lib/sentiment-agent/runtime/__tests__/answer-composer.test.ts:98-99`
  - 现在的断言把两个独立短语 `join("")` 后做 `not.toContain`，几乎永远成立——测试形同虚设。
- `src/lib/sentiment-agent/__tests__/session-store.test.ts`
  - 直接用全局 `getDb()`，测试间存在相互污染风险。

**改造方式**
- 修正错误断言，每条短语单独 `not.toContain`。
- 给 session-store 测试加专用 in-memory db 或 fixture cleanup。

---

## 5. 已知风险与未解决项（记账）

| 项 | 影响范围 | 处理时机 |
| --- | --- | --- |
| API 路由无鉴权 | 公网部署不安全 | 上线前必修 |
| Wiki 路径硬编码 | 容器/Windows/迁移失效 | 产品化时修 |
| `Albert@…` 兜底邮箱写死 | 换接洽人改代码 | 产品化时修 |
| `runtime` 落库无 TTL | 长期使用 DB 膨胀 | 跑量后修 |
| `addDays` 跨 DST | 海外客户失效 | 出海前修 |
| 工具/composer 重复 utils | 维护成本 | 顺手清理 |

---

## 6. 验收清单（Demo 完成判定）

跑完改造后，按下表逐项打钩：

- [ ] 8–10 题固定题目，每题跑 5 次，关键数字一致、结论方向一致；
- [ ] 抽样 20 道**完全开放**的主管提问（不在题库里），覆盖率：
  - 至少 70% 给出数据支撑的答复（status=`completed` 或 `partial`）；
  - 剩余 30% 走 `clarifying`，反问内容合理；
  - 没有任何一题被静默兜底或夹带内部字段。
- [ ] 在面板里能直观看到 status：completed / partial / clarifying / failed 四种态各自的 UI；
- [ ] grep 全代码库，确认指标 id 只在 `metric-catalog.ts` 一处定义；
- [ ] grep `Asia/Shanghai`，runtime / planner / ingest 只剩一份偏移量计算实现；
- [ ] CI 跑通，新增的 grounding 校验测试和上下文链路测试都有断言。

---

## 7. 工作排期建议（参考）

按 1 人 4 个工作日计划：

| Day | 内容 |
| --- | --- |
| Day 1 | 4.1 第一步（grounding 强校验）+ 4.2（工具结果字段 + natural_summary） |
| Day 2 | 4.1 第二步（结构化 final_answer） + 4.3（澄清反问）+ 4.4（status 四态） |
| Day 3 | 4.5（指标目录） + 4.6（时区） + 4.7（上下文链路验证） |
| Day 4 | 4.8（翻页修复）+ 4.9（测试） + 验收清单跑一遍 + 录制 Demo 演示 |

如果只能投入 2 天：先做 4.1 + 4.2 + 4.3 + 4.4，效果已经够撑住开放提问的 Demo。剩余项排进上线前一轮。
