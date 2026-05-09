# Model Matrix FAQ 清洗设计

## 背景

Toshiba 这类 FAQ Excel 会使用矩阵表表达同一个主问题在不同型号下的答案：

```text
Question | Alternative Saying | default | model 1 | model 2 | ...
```

现有清洗逻辑已经支持普通 FAQ、sheet scoped FAQ、简单矩阵 FAQ 和 scope 映射，但它对这种表头的语义判断不够准确：

- `Alternative Saying` 目前没有进入 `question_aliases`。
- `default/defalut` 目前不会被当作默认答案列。
- `model 1 / model 2` 目前只会作为普通变体列或普通列头，不会稳定转成 `scope.productModel`。
- 如果走现有 `faq_matrix`，除 `Question` 以外的所有列都会被当作答案列，导致 `Alternative Saying` 被误清洗成答案。
- Excel 单元格内换行会破坏当前基于文本行的 workbook 中间格式，导致带多行别名的记录被拆坏。

## 目标

1. 正确支持 `Question | Alternative Saying | default | model...` 矩阵 FAQ。
2. 一个主问题、多 model 答案最终清洗成多条 scoped parent/chunk。
3. `Alternative Saying` 表示主问题的问法变体，写入 `question_aliases`。
4. `default/defalut` 表示默认答案，只作为 model 空答案的继承来源。
5. 默认不额外生成无 scope 的通用 parent，避免和 model scoped parent 重复召回。
6. 保留已有 metadata/tag/scope 字段，不因为新清洗规则覆盖历史字段。
7. 输出清洗诊断，让运营能看到继承、跳过、冲突和无法解析的原因。

## 非目标

- 不引入 LLM 解析表结构。
- 不把多个 model 答案塞进同一个 parent 的 object answer。
- 不改变 RAG 的 parent/chunk 基本结构。
- 不强制每个清洗任务都上传映射表。
- 不把 `Alternative Saying` 当作 platform/model 变体。

## 术语

- 主问题：`Question` 列。
- 问法别名：`Alternative Saying` 列，按换行拆成多个 `question_aliases`。
- 默认答案：`default` 或拼写错误的 `defalut` 列。
- 型号答案：除保留列之外的 model 列，每个列头代表一个 `productModel`。
- 继承答案：model 单元格为空但 default 有值时，为该 model 生成 parent，answer 使用 default。

## 表头识别

新增一种布局类型：

```ts
type FaqSheetLayout =
  | "faq_table"
  | "faq_matrix"
  | "model_matrix_faq"
  | "sheet_scoped_faq"
  | "spec_table"
  | "ignore"
  | "unsupported"
```

`model_matrix_faq` 的识别条件：

- 有一个问题列：`Question`、`Q`、`Main Question`、`主问题` 等。
- 有可选别名列：`Alternative Saying`、`Alternative Sayings`、`Alias`、`Aliases`、`同义问`、`相似问法` 等。
- 有可选默认答案列：`default`、`defalut`、`fallback`、`通用答案`、`默认答案`。
- 至少有一个 model answer 列。

保留列不参与 model answer 生成：

```text
Question
Alternative Saying
default / defalut
显式 scope 列：model / platform / region / channel / productCategory 等
```

model answer 列的列头需要规范化为 `productModel` 值。列头如果是 `model - 65M550KU`，取 `65M550KU`；如果是 `65M550KU`，直接使用。

## 输出结构

每个 model answer 列生成一条 parent。一个 model 对应一个 answer，如果 answer 较长，后续仍由现有 chunk 逻辑拆成多个 chunk。

示例：

```json
{
  "question": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "answer": "The 65M550KU supports Dolby Vision.",
  "metadata": {
    "sheetName": "FAQ",
    "sheetLayout": "model_matrix_faq",
    "variantLabel": "65M550KU",
    "scope": {
      "productModel": ["65M550KU"]
    },
    "scopeSignature": "productModel=65M550KU",
    "answerSource": "model_column",
    "answerColumn": "65M550KU"
  }
}
```

model 单元格为空并继承 default 时：

```json
{
  "question": "Does this TV support Dolby Vision?",
  "question_aliases": ["Can it play Dolby Vision?"],
  "answer": "Please check the technical specifications for this model.",
  "metadata": {
    "sheetLayout": "model_matrix_faq",
    "variantLabel": "32V35KU",
    "scope": {
      "productModel": ["32V35KU"]
    },
    "scopeSignature": "productModel=32V35KU",
    "answerSource": "default_inherited",
    "answerColumn": "default",
    "inheritedForColumn": "32V35KU"
  }
}
```

默认答案本身不生成无 scope parent。

## 答案选择规则

按行、按 model 列处理：

1. model 单元格有值：生成 model scoped parent，`answerSource = "model_column"`。
2. model 单元格为空，default 有值：生成 model scoped parent，answer 使用 default，`answerSource = "default_inherited"`。
3. model 单元格为空，default 也为空：不生成该 model parent，写 skipped diagnostic。
4. 整行没有任何 model 答案且 default 也为空：该行进入 blocked diagnostic，原因是缺少答案。
5. model 单元格和 default 都有值：model 单元格优先；default 不进入主 answer，可在 metadata 中保存 `defaultAnswerPreview` 便于审核，但不参与 embedding。

## Scope 与标签保留

`scope` 表示适用范围，不表示答案一定不同。即使 answer 继承 default，`scope.productModel` 仍然有意义，因为它告诉检索层这条答案适用于哪个 model。

scope 合并优先级：

```text
人工编辑确认 > 文档显式 scope 列 > model answer 列头 > sheetName > mapping version > 空 scope
```

实现时必须保留已有 metadata 字段，例如：

```json
{
  "tags": ["audio"],
  "scope_terms": ["HDMI"],
  "labels": ["support"]
}
```

这些字段不应被新生成的 scope 覆盖。新逻辑只追加或合并：

- `metadata.scope`
- `metadata.scopeSignature`
- `metadata.scopeSource`
- `metadata.variantLabel`
- `metadata.answerSource`
- `metadata.answerColumn`
- `metadata.inheritedForColumn`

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

- parent 的 `question_aliases`
- parent metadata 的 `questionAliasSignatures`
- chunk metadata 的 `questionAliases`
- `embedding_text`，至少加入 `相似问法：...`
- 检索时的 parent/question alias 匹配

别名不参与：

- answer 生成
- model scope 判断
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

冲突检测应继续使用 `question + scopeSignature + variantLabel + sheetName`。

对于 model matrix FAQ：

- 同一主问题、同一 model、不同答案：冲突。
- 同一主问题、不同 model、不同答案：不是冲突。
- 同一主问题、同一 model，一个 model answer，一个 default inherited answer：model answer 优先；如果两条记录都存在，保留 model answer，default inherited 作为低优先级候选丢弃并记录诊断。

## Manifest 与诊断

manifest 增加或复用以下诊断：

```json
{
  "documentDiagnostics": [
    {
      "status": "warning",
      "reason": "Default answer inherited for model",
      "metadata": {
        "sheetName": "FAQ",
        "rowIndex": 12,
        "modelColumn": "32V35KU"
      }
    }
  ]
}
```

建议统计字段：

- `modelMatrixRowCount`
- `modelSpecificAnswerCount`
- `defaultInheritedAnswerCount`
- `skippedModelAnswerCount`
- `aliasCount`

这些统计写入 `stageSummary` 或 manifest 的 `cleaningStats`，用于解释为什么 Excel 行数和 parent 数不同。

## 示例

输入：

```text
Question | Alternative Saying | defalut | 65M550KU | 32V35KU
Does it support Dolby Vision? | Can it play Dolby Vision?
Is Dolby Vision available? | Check the product specs. | It supports Dolby Vision. |
```

输出两条 parent：

```text
Parent A
question = Does it support Dolby Vision?
question_aliases = [Can it play Dolby Vision?, Is Dolby Vision available?]
answer = It supports Dolby Vision.
scope.productModel = 65M550KU
answerSource = model_column
```

```text
Parent B
question = Does it support Dolby Vision?
question_aliases = [Can it play Dolby Vision?, Is Dolby Vision available?]
answer = Check the product specs.
scope.productModel = 32V35KU
answerSource = default_inherited
```

不生成第三条无 scope default parent。

## API 与 UI 影响

API 不需要新增清洗任务入参。现有 `documentIds`、`mappingId`、`mappingVersionId` 足够。

版本详情 UI 需要：

- 展示 `question_aliases` 数量和内容。
- 展示 `scope.productModel`。
- 展示 `answerSource`，区分 model 专属和 default 继承。
- 首版构建时，如果没有参考版本，不应把本次候选内容标成“当前知识版本内容”。

## 测试计划

新增 builder 单测：

1. `Question | Alternative Saying | default | 65M550KU | 32V35KU` 被识别为 `model_matrix_faq`。
2. `Alternative Saying` 多行内容进入 `question_aliases`。
3. model 有答案时使用 model answer，`answerSource = model_column`。
4. model 空、default 有值时继承 default，`answerSource = default_inherited`。
5. default 不额外生成无 scope parent。
6. 同一主问题不同 model 不触发冲突。
7. 同一主问题同一 model 不同答案触发冲突。
8. 旧 metadata 的 `tags`、`scope_terms` 等字段被保留。
9. workbook 单元格内换行不会拆坏行数。
10. `defalut` 拼写错误被当作 default 列。

新增回归数据：

- 使用一个小型 xlsx fixture，包含多行 alias、空 model answer、model-specific answer、拼写错误 `defalut`。
- 断言 parent 数、chunk 数、alias 数、继承数、scopeSignature。

## 推荐实施顺序

1. 抽出结构化 workbook row parser，避免换行破坏行。
2. 增加 header classifier，识别 question、alias、default、scope、model answer columns。
3. 实现 `model_matrix_faq` 抽取器。
4. 将 aliases 写入 parent/chunk/embedding metadata。
5. 调整 conflict key 和诊断统计。
6. 更新版本详情 UI 的展示文案。
7. 用 Toshiba 小样本和现有 builder 单测做回归。
