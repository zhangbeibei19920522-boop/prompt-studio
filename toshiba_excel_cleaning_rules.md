# Toshiba Excel Cleaning Rules

## 文件关系

原始文件：

```text
/Users/cs001/prompt-studio/toshiba2_data.xlsx
```

这是最初的多 sheet 源文件，包含 `Generic`、多个 `model - xxx`、`platform - Fire TV` 等 sheet。answer 字段保留原始结构，例如 `['...']` 或 `[{ '_id': ..., 'steps': [{ 'text': ... }] }]`。

宽表文件：

```text
/Users/cs001/prompt-studio/toshiba2_data.matrix_123.xlsx
```

这是从原始文件转换出来的 `Matrix FAQ` 宽表。只做结构转换，不清洗 answer 内容。

清洗后上传还原文件：

```text
/Users/cs001/prompt-studio/toshiba2_data.matrix_123.cleaned.uploaded.xlsx
```

这是上传到本地项目后的清洗版本，再从数据库中的上传解析文本还原成 Excel。它基于宽表文件继续清洗 C-N 列 answer。

整体链路：

```text
toshiba2_data.xlsx
  -> 转成 Matrix FAQ 宽表
toshiba2_data.matrix_123.xlsx
  -> 清洗 C-N 列 answer
toshiba2_data.matrix_123.cleaned.uploaded.xlsx
```

## 第一步：宽表转换规则

目标 sheet 名称固定为：

```text
Matrix FAQ
```

目标表头固定为：

```text
Question
Alternative Saying
defalut
model - 65M550KU
model - 32V35KU
model - 55M550KU
model - 55C350KU
model - 65C350KU
model - 75C350KU
model - 50C350KU
model - 43C350KU
model - 43V35KU
model - 75M550KU
platform - Fire TV
```

转换规则：

1. `Generic` sheet 的 `exp_voice_answer` 写入 `defalut` 列。
2. `model - xxx` sheet 的 `Answer` 写入同名 model 列。
3. `platform - Fire TV` sheet 的 `Answer` 写入 `platform - Fire TV` 列。
4. 使用 `Question` 作为合并主键，把不同 sheet 中相同问题合并为同一行。
5. `Alternative Saying` 优先保留已有非空内容。
6. 此阶段不解析、不清洗 answer，原始字符串原样保留。

## 第二步：C-N 列 Answer 清洗规则

清洗范围：

```text
C-N 列
```

也就是：

```text
defalut
model - 65M550KU
model - 32V35KU
model - 55M550KU
model - 55C350KU
model - 65C350KU
model - 75C350KU
model - 50C350KU
model - 43C350KU
model - 43V35KU
model - 75M550KU
platform - Fire TV
```

### 规则 1：带 `_id / steps / text` 的结构

如果 answer 是下面这种 list of dict 结构：

```json
[
  {
    "_id": "...",
    "name": "...",
    "is_quote": false,
    "steps": [
      {
        "text": "answer text 1",
        "follow_qna": []
      }
    ]
  },
  {
    "_id": "...",
    "name": "...",
    "is_quote": true,
    "steps": [
      {
        "text": "answer text 2",
        "follow_qna": []
      }
    ]
  }
]
```

只保留每个 `steps` 里面的 `text` 内容。

输出规则：

1. 按原始出现顺序收集所有 `text`。
2. 忽略 `_id`、`name`、`is_quote`、`follow_qna` 等字段。
3. 有几个 `text` 就输出几段。
4. 每段前面加编号：`1.`、`2.`、`3.`。
5. 多段之间用换行连接。

示例输出：

```text
1.answer text 1
2.answer text 2
```

### 规则 2：字符串列表

如果 answer 是下面这种格式：

```json
["You can press the Home button on your remote..."]
```

或：

```text
['The eARC supports passthrough surround sound 5.1.']
```

只保留列表里的纯文本内容。

如果列表里有多个字符串，按原始顺序合并，中间用空行分隔。

示例：

```text
The eARC supports passthrough surround sound 5.1.
```

### 规则 3：破损的字符串列表

如果 answer 类似下面这种破损格式：

```text
['AirDrop only works between Apple devices.
```

处理方式：

1. 去掉开头的 `['` 或 `["`。
2. 如果末尾有残留引号或 `']` / `"]`，一并去掉。
3. 保留剩余纯文本。

示例：

```text
AirDrop only works between Apple devices.
```

### 规则 4：已是纯文本

如果 answer 本身已经是纯文本，不是 list，也不是 dict 结构：

```text
Perform a factory reset. To do this, press the Home button on your remote...
```

直接保留原文。

## 清洗后应满足的检查项

清洗完成后，C-N 列应满足：

1. 不再保留原始 `[{...}]` 或 `['...']` answer 格式。
2. 不再保留结构字段：`'_id'`、`"_id"`、`'steps':`、`"steps":`。
3. `steps/text` 类型 answer 应转成编号文本。
4. 字符串列表类型 answer 应转成纯文本。
5. 行数和列数不应因为 answer 清洗发生变化。

当前清洗后文件维度：

```text
Sheet: Matrix FAQ
Rows: 2830
Columns: 14
```
