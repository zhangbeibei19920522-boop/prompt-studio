# Scoped Answer Matrix 清洗设计

## 背景

Toshiba 这类 FAQ Excel 会使用矩阵表表达同一个主问题在不同 scope 下的答案。最常见的 scope 是产品型号，也可以是平台、地区、渠道、产品品类或应用版本：

```text
Question | Alternative Saying | default | model 1 | model 2 | ...
Question | Alias | default | Roku | Google | Fire
Question | Alias | default | US | CA | MX
```

现有清洗逻辑已经支持普通 FAQ、sheet scoped FAQ、简单矩阵 FAQ 和 scope 映射，但它对这种表头的语义判断不够准确：

- `Alternative Saying` 目前没有进入 `question_aliases`。
- `default/defalut` 目前不会被当作默认答案列。
- `model 1 / model 2`、`Roku / Google`、`US / CA` 这类列目前只会作为普通变体列或普通列头，不会稳定转成 scope。
- 如果走现有 `faq_matrix`，除 `Question` 以外的所有列都会被当作答案列，导致 `Alternative Saying` 被误清洗成答案。
- Excel 单元格内换行会破坏当前基于文本行的 workbook 中间格式，导致带多行别名的记录被拆坏。

## 目标

1. 正确支持 `Question | Alternative Saying | default | scope value...` 矩阵 FAQ。
2. 一个主问题、多 scope 答案最终清洗成多条 scoped parent/chunk。
3. `Alternative Saying` 表示主问题的问法变体，写入 `question_aliases`。
4. `default/defalut` 表示整行兜底答案，只在该行所有 scope answer 都为空时生成一条无 scope 通用 parent/chunk。
5. 如果该行已有任意 scope 专属答案，default 不生成、不继承给空 scope 列，避免重复召回。
6. 保留已有 metadata/tag/scope 字段，不因为新清洗规则覆盖历史字段。
7. 输出清洗诊断，让运营能看到 default 兜底、跳过、冲突和无法解析的原因。

## 非目标

- 不引入 LLM 解析表结构。
- 不把多个 scope 答案塞进同一个 parent 的 object answer。
- 不改变 RAG 的 parent/chunk 基本结构。
- 不强制每个清洗任务都上传映射表。
- 不把 `Alternative Saying` 当作 platform/model 变体。

## 术语

- 主问题：`Question` 列。
- 问法别名：`Alternative Saying` 列，按换行拆成多个 `question_aliases`。
- 默认答案：`default` 或拼写错误的 `defalut` 列。
- scope 答案：除保留列之外的矩阵答案列，每个列头代表一个 scope value，例如 `productModel=65M550KU` 或 `platform=Roku TV`。
- 默认兜底答案：该行所有 scope answer 单元格都为空但 default 有值时，生成一条无 scope 通用 parent/chunk。

## 与现有布局的关系

`scoped_answer_matrix` 不包含旧的 `faq_table`、`faq_matrix`、`sheet_scoped_faq` 和 `spec_table`。更通用的关系是：它们都是 spreadsheet cleaner 下的不同 extractor。

```text
通用 spreadsheet cleaner
├─ faq_table：question + answer
├─ alias_faq：question + alias + answer
├─ scoped_answer_matrix：question + alias + default + answer variants by scope
├─ sheet_scoped_faq：sheetName 提供 scope + question/answer
└─ spec_table：model + specTerm + specValue
```

实现上应该先做列角色识别，再选择 extractor。列角色包括：

```text
question
alias
default_answer
answer_variant
scope
ignored
```

这样 Toshiba 的 model 矩阵只是 `scoped_answer_matrix` 的一个实例，不是专用规则。

## 表头识别

新增一种布局类型：

```ts
type FaqSheetLayout =
  | "faq_table"
  | "faq_matrix"
  | "scoped_answer_matrix"
  | "sheet_scoped_faq"
  | "spec_table"
  | "ignore"
  | "unsupported"
```

`scoped_answer_matrix` 的识别条件：

- 有一个问题列：`Question`、`Q`、`Main Question`、`主问题` 等。
- 有可选别名列：`Alternative Saying`、`Alternative Sayings`、`Alias`、`Aliases`、`同义问`、`相似问法` 等。
- 有可选默认答案列：`default`、`defalut`、`fallback`、`通用答案`、`默认答案`。
- 至少有一个 scope answer 列。

保留列不参与 scope answer 生成：

```text
Question
Alternative Saying
default / defalut
显式 scope 列：model / platform / region / channel / productCategory 等
metadata 列：intent / domain / subject / device / product_model / tags 等
```

scope answer 列的列头需要被规范化成 scope key/value。第一阶段优先支持：

- `65M550KU`、`model - 65M550KU` -> `productModel=65M550KU`
- `Roku`、`Google`、`Fire` -> `platform=Roku TV|Google TV|Fire TV`
- `US`、`CA` 这类明确地区列 -> `region=US|CA`

无法识别 scope key 的答案列仍可生成 parent，但需要写 `variantLabel` 和 warning diagnostic，提醒运营补充映射或确认列语义。

## 输出结构

每个有值的 scope answer 列生成一条 parent。一个 scope value 对应一个 answer，如果 answer 较长，后续仍由现有 chunk 逻辑拆成多个 chunk。default 列只在该行所有 scope answer 都为空时生成一条无 scope 通用 parent。

目标产物必须是可以直接 ingest 到当前 retrieval 的 snake_case 结构。检索关键字段需要展平到 parent/chunk 顶层，同时在 `metadata` 中保留来源、矩阵列、answer source 和标准化 scope。

scope 专属答案和 default 兜底答案使用同一套 parent/chunk 结构。区别是：

- scope 专属答案：`scope_terms`、`scope_text` 有值，`metadata.scope` 有结构化 scope。
- default 兜底答案：`scope_terms = []`、`scope_text = ""`、`metadata.scope = {}`、`metadata.scopeSignature = ""`。

### Parent Artifact

```ts
type ScopedAnswerParentArtifact = {
  doc_id: string

  question_raw: string
  question_clean: string
  question_normalized: string
  question_signature: string
  question_aliases: string[]
  question_alias_signatures: string[]

  answer_raw: string
  answer_clean: string

  scope_terms: string[]
  scope_text: string

  source_files: string[]
  source_record_ids: string[]
  source_parent_questions: string[]

  record_kind: string
  is_exact_faq: boolean
  review_status: "approved" | "pending" | "blocked"

  metadata: {
    sourceType: "document" | "manual" | "repair"
    documentId?: string
    documentType?: string
    sheetName?: string
    sheetLayout?: "faq_table" | "faq_matrix" | "scoped_answer_matrix" | "sheet_scoped_faq" | "spec_table"
    rowIndex?: number

    variantLabel?: string
    answerColumn?: string
    answerSource?: "scope_column" | "default_only" | "manual" | "repair"
    defaultAnswerPreview?: string

    scope: {
      productModel?: string[]
      platform?: string[]
      region?: string[]
      channel?: string[]
      productCategory?: string[]
      deviceCategory?: string[]
      appVersion?: string[]
      [key: string]: string[] | undefined
    }
    scopeSignature: string
    scopeRaw?: Record<string, unknown>
    scopeSource?: Record<string, unknown>

    [key: string]: unknown
  }
}
```

### Chunk Artifact

```ts
type ScopedAnswerChunkArtifact = {
  chunk_id: string
  parent_id: string
  chunk_order: number

  question_raw: string
  question_clean: string
  question_normalized: string
  question_signature: string
  question_aliases: string[]
  question_alias_signatures: string[]

  chunk_text: string
  embedding_text: string
  chunk_type: "answer" | string
  section_title: string

  scope_terms: string[]
  scope_text: string

  source_files: string[]
  source_record_ids: string[]
  source_parent_questions: string[]
  record_kind: string
  is_exact_faq: boolean

  metadata?: Record<string, unknown>
}
```

### Scope Terms

`metadata.scope` 是标准结构，顶层 `scope_terms` 和 `scope_text` 是检索入口。不要再额外要求顶层 `product_model` 等平铺字段；型号等结构化值保留在 `metadata.scope` 里。

`scope_terms` 用 snake_case key 和 normalized value：

```text
product_model:65m550ku
platform:google_tv
region:us
product_category:tv
```

`scope_text` 用可读文案：

```text
Applicable product model: 65M550KU
Applicable platform: Google TV; product model: 65M550KU
```

### Example

Parent：

```json
{
  "doc_id": "parent_001",
  "question_raw": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_normalized": "doesthistvsupportdolbyvision",
  "question_signature": "does this tv support dolby vision",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "question_alias_signatures": [
    "can it play dolby vision",
    "is dolby vision available"
  ],
  "answer_raw": "The 65M550KU supports Dolby Vision.",
  "answer_clean": "The 65M550KU supports Dolby Vision.",
  "scope_terms": [
    "product_model:65m550ku"
  ],
  "scope_text": "Applicable product model: 65M550KU",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": ["CdmtoshibaQnADataset_4 27.xlsx"],
  "source_record_ids": ["doc_001:sheet:FAQ:12:65M550KU"],
  "record_kind": "explicit_spreadsheet_faq",
  "is_exact_faq": true,
  "review_status": "approved",
  "metadata": {
    "sourceType": "document",
    "documentId": "doc_001",
    "documentType": "xlsx",
    "sheetName": "FAQ",
    "sheetLayout": "scoped_answer_matrix",
    "rowIndex": 12,
    "variantLabel": "65M550KU",
    "answerColumn": "65M550KU",
    "answerSource": "scope_column",
    "scope": {
      "productModel": ["65M550KU"]
    },
    "scopeSignature": "productModel=65M550KU",
    "scopeRaw": {
      "sheetName": "FAQ",
      "variantLabel": "65M550KU",
      "answerColumn": "65M550KU"
    }
  }
}
```

Chunk：

```json
{
  "chunk_id": "chunk_001",
  "parent_id": "parent_001",
  "chunk_order": 1,
  "question_raw": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_normalized": "doesthistvsupportdolbyvision",
  "question_signature": "does this tv support dolby vision",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "question_alias_signatures": [
    "can it play dolby vision",
    "is dolby vision available"
  ],
  "chunk_text": "The 65M550KU supports Dolby Vision.",
  "embedding_text": "Question: Does this TV support Dolby Vision?\nAliases: Can it play Dolby Vision?; Is Dolby Vision available?\nScope: product_model:65m550ku\nAnswer: The 65M550KU supports Dolby Vision.",
  "chunk_type": "answer",
  "section_title": "Overview",
  "scope_terms": [
    "product_model:65m550ku"
  ],
  "scope_text": "Applicable product model: 65M550KU",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": ["CdmtoshibaQnADataset_4 27.xlsx"],
  "source_record_ids": ["doc_001:sheet:FAQ:12:65M550KU"],
  "record_kind": "explicit_spreadsheet_faq",
  "is_exact_faq": true
}
```

### Default Fallback Example

default 只在该行所有 scope answer 都为空时生成一条无 scope 通用 parent/chunk。

Default parent：

```json
{
  "doc_id": "parent_default_001",
  "question_raw": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_normalized": "doesthistvsupportdolbyvision",
  "question_signature": "does this tv support dolby vision",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "question_alias_signatures": [
    "can it play dolby vision",
    "is dolby vision available"
  ],
  "answer_raw": "Please check the technical specifications for this model.",
  "answer_clean": "Please check the technical specifications for this model.",
  "scope_terms": [],
  "scope_text": "",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": ["CdmtoshibaQnADataset_4 27.xlsx"],
  "source_record_ids": ["doc_001:sheet:FAQ:12:default"],
  "record_kind": "explicit_spreadsheet_faq",
  "is_exact_faq": true,
  "review_status": "approved",
  "metadata": {
    "sourceType": "document",
    "documentId": "doc_001",
    "documentType": "xlsx",
    "sheetName": "FAQ",
    "sheetLayout": "scoped_answer_matrix",
    "rowIndex": 12,
    "variantLabel": "default",
    "answerColumn": "default",
    "answerSource": "default_only",
    "scope": {},
    "scopeSignature": "",
    "scopeRaw": {
      "sheetName": "FAQ",
      "variantLabel": "default",
      "answerColumn": "default"
    }
  }
}
```

Default chunk：

```json
{
  "chunk_id": "chunk_default_001",
  "parent_id": "parent_default_001",
  "chunk_order": 1,
  "question_raw": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_normalized": "doesthistvsupportdolbyvision",
  "question_signature": "does this tv support dolby vision",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "question_alias_signatures": [
    "can it play dolby vision",
    "is dolby vision available"
  ],
  "chunk_type": "answer",
  "section_title": "Overview",
  "chunk_text": "Please check the technical specifications for this model.",
  "scope_terms": [],
  "scope_text": "",
  "embedding_text": "Question: Does this TV support Dolby Vision?\nAliases: Can it play Dolby Vision?; Is Dolby Vision available?\nAnswer: Please check the technical specifications for this model.",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": ["CdmtoshibaQnADataset_4 27.xlsx"],
  "source_record_ids": ["doc_001:sheet:FAQ:12:default"],
  "record_kind": "explicit_spreadsheet_faq",
  "is_exact_faq": true
}
```

## 答案选择规则

按行、按 scope answer 列处理：

1. scope answer 单元格有值：生成 scoped parent，`answerSource = "scope_column"`。
2. 该行至少有一个 scope answer 单元格有值：只生成这些有值的 scoped parent；空 scope 列不继承 default，default 不生成通用 parent。
3. 该行所有 scope answer 单元格都为空，default 有值：生成一条无 scope 通用 parent/chunk，`answerSource = "default_only"`。
4. 该行所有 scope answer 单元格都为空，default 也为空：该行进入 blocked diagnostic，原因是缺少答案。
5. scope answer 单元格和 default 都有值：scope answer 优先；default 不进入主 answer，可在 metadata 中保存 `defaultAnswerPreview` 便于审核，但不参与 embedding。

## Scope 与标签保留

`scope` 表示适用范围，不表示答案一定不同。只有 scope 专属答案才写 `metadata.scope` 和顶层 `scope_terms/scope_text`。default 兜底答案是通用答案，必须保持 `metadata.scope = {}`、`metadata.scopeSignature = ""`、`scope_terms = []`、`scope_text = ""`。

scope 合并优先级：

```text
人工编辑确认 > 文档显式 scope 列 > scope answer 列头 > sheetName > mapping version > 空 scope
```

实现时必须保留已有 metadata 字段，例如：

```json
{
  "tags": ["audio"],
  "scope_terms": ["HDMI"],
  "labels": ["support"]
}
```

这些字段不应被新生成的 scope 覆盖。新逻辑只追加或合并，并同步生成 retrieval 需要的顶层 snake_case 字段：

- `metadata.scope`
- `metadata.scopeSignature`
- `metadata.scopeSource`
- `metadata.variantLabel`
- `metadata.answerSource`
- `metadata.answerColumn`
- `scope_terms`
- `scope_text`

顶层 `scope_terms` 是新生成的检索字段，不应和历史 metadata 中的 `scope_terms` 混用覆盖。如果历史 metadata 里已有 `scope_terms`，需要保留在 metadata，并把规范化后的适用范围写入顶层 `scope_terms`。

## 通用 Metadata 覆盖

清洗链路需要有一层独立的 metadata enrichment，不能依赖 OPPO 专用的 `faq_metadata.py`。这层逻辑面向所有知识库，按优先级处理：

1. 源文件显式 metadata 列优先，例如 `intent`、`domain`、`subject`、`device`、`product_model`、`tags`。
2. 源文件没有给值时，再用通用规则从 question、answer、scope 推断。
3. 通用规则只补空字段，不覆盖源文件已有字段。
4. metadata 列是保留列，不应被 `faq_matrix` 或 `scoped_answer_matrix` 当成 answer variant。

通用规则第一阶段只做轻量、可解释的启发式补齐：

- `intent`：识别 `how_to`、`definition`、`compatibility`、`troubleshooting`、`specification`、`policy`。
- `domain`：识别 connectivity、audio、video、gaming、remote_control、power、setup、warranty 等通用领域。
- `subject`：从问题句式中抽取主题，例如 `What is HDMI 1.4?` -> `HDMI 1.4`。
- `device`：从 TV、phone、router、appliance、wearable、audio device 等通用设备词推断。
- `product_model`：优先来自 `metadata.scope.productModel` 或源文件 product model 字段，再从问答文本中识别型号形态。

输出需要写回 parent/chunk 的 `metadata`，例如：

```json
{
  "intent": "definition",
  "domain": "connectivity",
  "subject": "HDMI 1.4",
  "device": "tv",
  "product_model": "65M550KU",
  "metadataSource": "generic_rules"
}
```

如果源文件已有字段，则保留源值并标记来源：

```json
{
  "intent": "source_how_to",
  "subject": "Source HDMI ARC",
  "domain": "Source Domain",
  "device": "Source Device",
  "metadataSource": "source"
}
```

## Question Alias

`Alternative Saying` 按换行拆成多条别名：

```text
Can I use Alexa?
How to set up Alexa?
Connect TV to Alexa
```

输出：

```json
{
  "question_aliases": [
    "Can I use Alexa?",
    "How to set up Alexa?",
    "Connect TV to Alexa"
  ]
}
```

别名需要参与：

- parent 顶层的 `question_aliases`
- parent 顶层的 `question_alias_signatures`
- chunk 顶层的 `question_aliases`
- chunk 顶层的 `question_alias_signatures`
- parent/chunk 顶层的 `source_parent_questions`
- `embedding_text`，至少加入 `Aliases: ...`
- 检索时的 parent/question alias 匹配

别名不参与：

- answer 生成
- scope 判断
- conflict key 中的 primary question 替代

## Workbook 解析

当前 `parseWorkbookBuffer` 会把单元格用 ` | ` 拼成文本，再按换行解析，这会破坏多行 `Alternative Saying`。

设计上需要引入结构化 workbook 中间表示，至少在知识清洗链路内保留：

```ts
interface ParsedWorkbook {
  sheets: Array<{
    name: string
    rows: string[][]
  }>
}
```

如果短期仍复用文本格式，需要对单元格内换行做可逆转义，避免一行 Excel 被拆成多条 workbook rows。但推荐直接让 builder 走结构化 workbook rows，减少 delimiter 和换行歧义。

## Conflict 规则

冲突检测应继续使用 `question_signature + metadata.scopeSignature + metadata.variantLabel + metadata.sheetName`。`question_raw` 和 `question_aliases` 不替代主问题 signature。

对于 scoped answer matrix：

- 同一主问题、同一 scopeSignature、不同答案：冲突。
- 同一主问题、不同 scopeSignature、不同答案：不是冲突。
- 同一主问题、同一空 scopeSignature、不同 default_only 答案：冲突。
- scoped answer 和 default_only answer 的 scopeSignature 不同；default_only 只作为无 scope 兜底，不作为某个 model 的低优先级候选。

## Manifest 与诊断

manifest 增加或复用以下诊断：

```json
{
  "documentDiagnostics": [
    {
      "status": "warning",
      "reason": "Default answer emitted because no scoped answer exists",
      "metadata": {
        "sheetName": "FAQ",
        "rowIndex": 12,
        "answerColumn": "default"
      }
    }
  ]
}
```

建议统计字段：

- `scopedMatrixRowCount`
- `scopeSpecificAnswerCount`
- `defaultOnlyAnswerCount`
- `skippedScopedAnswerCount`
- `aliasCount`

这些统计写入 `stageSummary` 或 manifest 的 `cleaningStats`，用于解释为什么 Excel 行数和 parent 数不同。

## 示例

输入：

```text
Question | Alternative Saying | defalut | 65M550KU | 32V35KU
Does it support Dolby Vision? | Can it play Dolby Vision?
Is Dolby Vision available? | Check the product specs. | It supports Dolby Vision. |
```

输出规则：
如果这一行 `65M550KU` 有专属答案、`32V35KU` 为空、default 有值，只生成 `65M550KU` 的 scoped parent。default 不生成，也不继承给 `32V35KU`。

```text
Parent A
question = Does it support Dolby Vision?
question_aliases = [Can it play Dolby Vision?, Is Dolby Vision available?]
answer = It supports Dolby Vision.
scope.productModel = 65M550KU
answerSource = scope_column
```

如果这一行所有 scope answer 都为空且 default 有值，只生成一条无 scope 的 default parent：

```text
Default Parent
question = Does it support Dolby Vision?
question_aliases = [Can it play Dolby Vision?, Is Dolby Vision available?]
answer = Check the product specs.
scope_terms = []
scope_text = ""
metadata.scope = {}
metadata.scopeSignature = ""
answerSource = default_only
```

## API 与 UI 影响

API 不需要新增清洗任务入参。现有 `documentIds`、`mappingId`、`mappingVersionId` 足够。

清洗产物需要直接满足当前 index ingest/retriever 的字段约定：

- parent 使用顶层 `doc_id`，retriever 需要兼容 `id` 和 `doc_id`。
- chunk 使用顶层 `chunk_id` 和 `parent_id`，retriever 需要兼容 `id` 和 `chunk_id`。
- exact 召回读取顶层 `question_aliases`、`question_alias_signatures`、`source_parent_questions`、`is_exact_faq`。
- scope 召回读取顶层 `scope_terms` 和 `scope_text`，并可用 `metadata.scope` 做结构化过滤。
- 数据库/API 如果仍使用 camelCase，需要在落库和读取时做双向映射；artifact/index 层以 snake_case 为准。

版本详情 UI 需要：

- 展示 `question_aliases` 数量和内容。
- 展示 `scope` 中的 productModel/platform/region 等适用范围。
- 展示顶层 `scope_terms`、`scope_text` 或其转换后的可读适用范围。
- 展示 `answerSource`，区分 scope 专属和 default 兜底。
- 首版构建时，如果没有参考版本，不应把本次候选内容标成“当前知识版本内容”。
  - 对同一个首版任务内的冲突，左右两侧都应显示“本次文档库内容”，用来源文件、sheet、行号或 answerSource 区分。
  - 底层 comparison 逻辑不应在 `referenceVersion` 为空时把当前候选 version 当作历史版本。

## 测试计划

新增 builder 单测：

1. `Question | Alternative Saying | default | 65M550KU | 32V35KU` 被识别为 `scoped_answer_matrix`。
2. `Alternative Saying` 多行内容进入 `question_aliases`。
3. scope answer 有答案时使用 scope answer，`answerSource = scope_column`。
4. 只要一行存在任意 scope answer，default 不生成也不继承给空 scope 列。
5. 所有 scope answer 都为空且 default 有值时，只生成一条无 scope default parent/chunk，`answerSource = default_only`。
6. 同一主问题不同 scope 不触发冲突。
7. 同一主问题同一 scope 不同答案触发冲突。
8. 旧 metadata 的 `tags`、`scope_terms` 等字段被保留。
9. workbook 单元格内换行不会拆坏行数。
10. `defalut` 拼写错误被当作 default 列。
11. 首版全量构建无 reference version 时，冲突确认卡不显示“当前知识版本内容”。
12. parent 顶层生成 `doc_id`、`question_raw`、`question_normalized`、`question_signature`、`answer_raw`、`answer_clean`、`scope_terms`、`scope_text`、`source_parent_questions`、`is_exact_faq`、`review_status`。
13. chunk 顶层生成 `chunk_id`、`question_*`、`scope_terms`、`scope_text`、`source_parent_questions`、`record_kind`、`is_exact_faq`。
14. retriever 能从顶层 snake_case 字段读取 alias、scope 和 exact flags。

新增回归数据：

- 使用一个小型 xlsx fixture，包含多行 alias、空 scope answer、scope-specific answer、拼写错误 `defalut`。
- 断言 parent 数、chunk 数、alias 数、default 兜底数、scopeSignature。

## 推荐实施顺序

1. 抽出结构化 workbook row parser，避免换行破坏行。
2. 增加 header classifier，识别 question、alias、default、scope、answer variant columns。
3. 实现 `scoped_answer_matrix` 抽取器。
4. 将 aliases 和 scope 检索字段写入 parent/chunk 顶层 snake_case 字段。
5. 让 retriever/index ingest 兼容 `doc_id`、`chunk_id` 和顶层 exact/scope 字段。
6. 保持数据库/API camelCase 映射兼容，避免 UI 读取断裂。
7. 调整 conflict key 和诊断统计。
8. 更新版本详情 UI 的展示文案。
9. 用 Toshiba 小样本和现有 builder/retriever 单测做回归。
