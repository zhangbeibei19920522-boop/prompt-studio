# Scoped Answer Matrix JSONL Retrieval Contract

Date: 2026-05-11

## Background

Scoped Answer Matrix files use one question row with multiple answer columns, for example:

```text
Question | Alternative Saying | default | 65M550KU | 32V35KU
```

The cleaner must convert this matrix into parent/chunk JSONL records that can be used directly by the current retrieve pipeline.

The main rule is:

- Top-level fields are the retrieval contract.
- `metadata` is for source tracing, debugging, and compatibility.
- Do not rely on `metadata` as the only location for fields used by retrieve.

`product_model` must not be written as a top-level field. Product model scope is represented by top-level `scope_terms` and structured `metadata.scope`.

## Retrieval Contract Fields

Parent and chunk records must both contain these top-level fields:

```text
scope_terms
scope_text
intent
subject
device
domain
question_aliases
source_parent_questions
is_exact_faq
```

Current retrieve primarily uses:

```text
scope_terms
scope_text
intent
subject
device
is_exact_faq
question_aliases
source_parent_questions
```

`domain` is retained as an observable and future rerank field. It is not required to affect current scoring.

## Global Data Rules

1. `id` must be unique across records of the same JSONL file.
2. Parent `id` must equal parent `doc_id`.
3. Chunk `id` must equal chunk `chunk_id`.
4. Chunk `parent_id` must equal the target parent `doc_id`.
5. All enum-like values must be trimmed. No leading or trailing whitespace is allowed.
6. `answerSource` values must be exact strings such as `scope_column` and `default_only`.
7. `scope_terms` must be normalized and stable:
   - key is `snake_case`
   - value is lowercase
   - no leading or trailing whitespace
   - no extra internal whitespace
   - format is `key:value`
8. Valid examples:

```json
["product_model:65m550ku", "platform:fire_tv"]
```

9. Invalid examples:

```json
["productModel:65M550KU", "Product Model: 65M550KU", "product_model:65M550KU "]
```

## Scoped Answer Generation Rules

When one or more scoped answer columns have values:

1. Generate one parent/chunk pair per non-empty scoped answer column.
2. Do not generate a default parent for that row, even if the `default` cell has a value.
3. Set top-level scope fields from the scoped answer column:

```json
{
  "scope_terms": ["product_model:65m550ku"],
  "scope_text": "Applicable product model: 65M550KU"
}
```

4. Set metadata source fields:

```json
{
  "variantLabel": "65M550KU",
  "answerColumn": "65M550KU",
  "answerColumnIndex": 4,
  "answerSource": "scope_column"
}
```

5. Keep structured scope in metadata:

```json
{
  "scope": {
    "productModel": ["65M550KU"]
  },
  "scopeSignature": "productModel=65M550KU"
}
```

## Default-Only Generation Rules

When all scoped answer columns are empty and the `default` cell has a value:

1. Generate exactly one parent/chunk pair for the row.
2. Do not generate one default copy per model.
3. Set top-level scope fields to empty values:

```json
{
  "scope_terms": [],
  "scope_text": ""
}
```

4. Set metadata source fields:

```json
{
  "variantLabel": "default",
  "answerColumn": "default",
  "answerSource": "default_only",
  "scope": {},
  "scopeSignature": "",
  "scope_terms": [],
  "scope_text": ""
}
```

5. Default-only `embedding_text` must not include a `Scope:` line.

## Embedding Text Format

Scoped answer chunks must use this format:

```text
Question: Does this TV support Dolby Vision?
Aliases: Can it play Dolby Vision?; Is Dolby Vision available?
Scope: product_model:65m550ku
Answer: The 65M550KU supports Dolby Vision.
```

Default-only chunks must use this format:

```text
Question: Does this TV support Dolby Vision?
Aliases: Can it play Dolby Vision?; Is Dolby Vision available?
Answer: Please check the technical specifications for this model.
```

The `Scope:` line must never be split into:

```text
Scope:
product_model:65m550ku
```

In JSONL, the value must be a single JSON string using `\n` between semantic lines:

```json
"embedding_text": "Question: Does this TV support Dolby Vision?\nAliases: Can it play Dolby Vision?; Is Dolby Vision available?\nScope: product_model:65m550ku\nAnswer: The 65M550KU supports Dolby Vision."
```

## Scoped Parent Complete Structure

```json
{
  "id": "parent_001",
  "doc_id": "parent_001",
  "question": "Does this TV support Dolby Vision?",
  "question_raw": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_normalized": "doesthistvsupportdolbyvision",
  "question_signature": "does this tv support dolby vision",
  "answer": "The 65M550KU supports Dolby Vision.",
  "answer_raw": "The 65M550KU supports Dolby Vision.",
  "answer_clean": "The 65M550KU supports Dolby Vision.",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "question_alias_signatures": [
    "can it play dolby vision",
    "is dolby vision available"
  ],
  "scope_terms": [
    "product_model:65m550ku"
  ],
  "scope_text": "Applicable product model: 65M550KU",
  "intent": "lookup",
  "subject": "Dolby Vision",
  "device": "tv",
  "domain": "display",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": [
    "CdmtoshibaQnADataset_4 27.processed.xlsx"
  ],
  "source_record_ids": [
    "doc_001:sheet:Matrix FAQ:12:65M550KU"
  ],
  "record_kind": "explicit_spreadsheet_faq",
  "review_status": "approved",
  "is_exact_faq": true,
  "is_high_risk": false,
  "inherited_risk_reason": "",
  "metadata": {
    "sourceType": "document",
    "documentId": "doc_001",
    "documentType": "xlsx",
    "sheetName": "Matrix FAQ",
    "sheetLayout": "scoped_answer_matrix",
    "rowIndex": 12,
    "variantLabel": "65M550KU",
    "answerColumn": "65M550KU",
    "answerColumnIndex": 4,
    "answerSource": "scope_column",
    "scope": {
      "productModel": [
        "65M550KU"
      ]
    },
    "scopeSignature": "productModel=65M550KU",
    "scope_terms": [
      "product_model:65m550ku"
    ],
    "scope_text": "Applicable product model: 65M550KU",
    "intent": "lookup",
    "subject": "Dolby Vision",
    "device": "tv",
    "domain": "display",
    "question_aliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "questionAliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "question_alias_signatures": [
      "can it play dolby vision",
      "is dolby vision available"
    ],
    "questionAliasSignatures": [
      "can it play dolby vision",
      "is dolby vision available"
    ],
    "source_parent_questions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "sourceParentQuestions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "is_exact_faq": true,
    "isExactFaq": true,
    "question_normalized": "doesthistvsupportdolbyvision",
    "questionNormalized": "doesthistvsupportdolbyvision",
    "question_signature": "does this tv support dolby vision",
    "questionSignature": "does this tv support dolby vision"
  }
}
```

## Scoped Chunk Complete Structure

```json
{
  "id": "chunk_001",
  "chunk_id": "chunk_001",
  "parent_id": "parent_001",
  "chunk_order": 1,
  "section_title": "Overview",
  "chunk_text": "The 65M550KU supports Dolby Vision.",
  "embedding_text": "Question: Does this TV support Dolby Vision?\nAliases: Can it play Dolby Vision?; Is Dolby Vision available?\nScope: product_model:65m550ku\nAnswer: The 65M550KU supports Dolby Vision.",
  "chunk_type": "answer",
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
  "scope_terms": [
    "product_model:65m550ku"
  ],
  "scope_text": "Applicable product model: 65M550KU",
  "intent": "lookup",
  "subject": "Dolby Vision",
  "device": "tv",
  "domain": "display",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": [
    "CdmtoshibaQnADataset_4 27.processed.xlsx"
  ],
  "source_record_ids": [
    "doc_001:sheet:Matrix FAQ:12:65M550KU"
  ],
  "record_kind": "explicit_spreadsheet_faq",
  "is_exact_faq": true,
  "metadata": {
    "sourceType": "document",
    "documentId": "doc_001",
    "documentType": "xlsx",
    "sheetName": "Matrix FAQ",
    "sheetLayout": "scoped_answer_matrix",
    "rowIndex": 12,
    "variantLabel": "65M550KU",
    "answerColumn": "65M550KU",
    "answerColumnIndex": 4,
    "answerSource": "scope_column",
    "scope": {
      "productModel": [
        "65M550KU"
      ]
    },
    "scopeSignature": "productModel=65M550KU",
    "scope_terms": [
      "product_model:65m550ku"
    ],
    "scope_text": "Applicable product model: 65M550KU",
    "intent": "lookup",
    "subject": "Dolby Vision",
    "device": "tv",
    "domain": "display",
    "question": "Does this TV support Dolby Vision?",
    "question_aliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "questionAliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "source_parent_questions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "sourceParentQuestions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "is_exact_faq": true,
    "isExactFaq": true,
    "chunkKind": "answer",
    "chunk_kind": "answer",
    "chunkRole": "answer",
    "chunk_role": "answer",
    "chunkIndex": 1,
    "chunk_index": 1,
    "chunkTotal": 1,
    "chunk_total": 1,
    "section_title": "Overview"
  }
}
```

## Default-Only Parent Complete Structure

```json
{
  "id": "parent_default_001",
  "doc_id": "parent_default_001",
  "question": "Does this TV support Dolby Vision?",
  "question_raw": "Does this TV support Dolby Vision?",
  "question_clean": "Does this TV support Dolby Vision?",
  "question_normalized": "doesthistvsupportdolbyvision",
  "question_signature": "does this tv support dolby vision",
  "answer": "Please check the technical specifications for this model.",
  "answer_raw": "Please check the technical specifications for this model.",
  "answer_clean": "Please check the technical specifications for this model.",
  "question_aliases": [
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "question_alias_signatures": [
    "can it play dolby vision",
    "is dolby vision available"
  ],
  "scope_terms": [],
  "scope_text": "",
  "intent": "lookup",
  "subject": "Dolby Vision",
  "device": "tv",
  "domain": "display",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": [
    "CdmtoshibaQnADataset_4 27.processed.xlsx"
  ],
  "source_record_ids": [
    "doc_001:sheet:Matrix FAQ:12:default"
  ],
  "record_kind": "explicit_spreadsheet_faq",
  "review_status": "approved",
  "is_exact_faq": true,
  "is_high_risk": false,
  "inherited_risk_reason": "",
  "metadata": {
    "sourceType": "document",
    "documentId": "doc_001",
    "documentType": "xlsx",
    "sheetName": "Matrix FAQ",
    "sheetLayout": "scoped_answer_matrix",
    "rowIndex": 12,
    "variantLabel": "default",
    "answerColumn": "default",
    "answerColumnIndex": 3,
    "answerSource": "default_only",
    "scope": {},
    "scopeSignature": "",
    "scope_terms": [],
    "scope_text": "",
    "intent": "lookup",
    "subject": "Dolby Vision",
    "device": "tv",
    "domain": "display",
    "question_normalized": "doesthistvsupportdolbyvision",
    "questionNormalized": "doesthistvsupportdolbyvision",
    "question_signature": "does this tv support dolby vision",
    "questionSignature": "does this tv support dolby vision",
    "question_aliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "questionAliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "question_alias_signatures": [
      "can it play dolby vision",
      "is dolby vision available"
    ],
    "questionAliasSignatures": [
      "can it play dolby vision",
      "is dolby vision available"
    ],
    "source_parent_questions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "sourceParentQuestions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "is_exact_faq": true,
    "isExactFaq": true
  }
}
```

## Default-Only Chunk Complete Structure

```json
{
  "id": "chunk_default_001",
  "chunk_id": "chunk_default_001",
  "parent_id": "parent_default_001",
  "chunk_order": 1,
  "section_title": "Overview",
  "chunk_text": "Please check the technical specifications for this model.",
  "embedding_text": "Question: Does this TV support Dolby Vision?\nAliases: Can it play Dolby Vision?; Is Dolby Vision available?\nAnswer: Please check the technical specifications for this model.",
  "chunk_type": "answer",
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
  "scope_terms": [],
  "scope_text": "",
  "intent": "lookup",
  "subject": "Dolby Vision",
  "device": "tv",
  "domain": "display",
  "source_parent_questions": [
    "Does this TV support Dolby Vision?",
    "Can it play Dolby Vision?",
    "Is Dolby Vision available?"
  ],
  "source_files": [
    "CdmtoshibaQnADataset_4 27.processed.xlsx"
  ],
  "source_record_ids": [
    "doc_001:sheet:Matrix FAQ:12:default"
  ],
  "record_kind": "explicit_spreadsheet_faq",
  "is_exact_faq": true,
  "metadata": {
    "sourceType": "document",
    "documentId": "doc_001",
    "documentType": "xlsx",
    "sheetName": "Matrix FAQ",
    "sheetLayout": "scoped_answer_matrix",
    "rowIndex": 12,
    "variantLabel": "default",
    "answerColumn": "default",
    "answerColumnIndex": 3,
    "answerSource": "default_only",
    "scope": {},
    "scopeSignature": "",
    "scope_terms": [],
    "scope_text": "",
    "intent": "lookup",
    "subject": "Dolby Vision",
    "device": "tv",
    "domain": "display",
    "question": "Does this TV support Dolby Vision?",
    "question_aliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "questionAliases": [
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "source_parent_questions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "sourceParentQuestions": [
      "Does this TV support Dolby Vision?",
      "Can it play Dolby Vision?",
      "Is Dolby Vision available?"
    ],
    "is_exact_faq": true,
    "isExactFaq": true,
    "chunkKind": "answer",
    "chunk_kind": "answer",
    "chunkRole": "answer",
    "chunk_role": "answer",
    "chunkIndex": 1,
    "chunk_index": 1,
    "chunkTotal": 1,
    "chunk_total": 1,
    "section_title": "Overview"
  }
}
```

## Implementation Scope

The implementation should update these areas:

1. Parent projection
   - Copy `intent`, `subject`, `device`, and `domain` from enriched metadata to top-level parent fields.
   - Keep the same values in `metadata`.

2. Chunk projection
   - Inherit `intent`, `subject`, `device`, `domain`, `scope_terms`, `scope_text`, `question_aliases`, `source_parent_questions`, and `is_exact_faq` from parent.
   - Keep compatible values in `metadata`.

3. Scoped matrix extraction
   - Keep the existing default-only rule: only generate default when all scoped answer columns are empty.
   - Trim `variantLabel`, `answerColumn`, `answerSource`, and `sheetLayout`.

4. Scope normalization
   - Normalize `scope_terms` centrally.
   - Do not write top-level `product_model`.

5. Embedding text generation
   - Build the string from complete semantic lines.
   - Include `Scope: ...` only when `scope_terms` is non-empty.

6. Risk review recovery
   - When a risk review decision restores content into parent/chunk artifacts, use the same projection rules.
   - The restored JSONL must not regress to metadata-only fields.

7. Validation
   - Add checks for unique IDs, `parent_id` integrity, trimmed enum values, normalized `scope_terms`, and default-only duplication.

## Acceptance Criteria

1. A scoped answer row generates one parent/chunk per non-empty scoped answer column.
2. A default-only row generates exactly one parent/chunk pair.
3. No default-only answer is copied once per product model.
4. Parent and chunk top-level fields include the retrieval contract fields.
5. `product_model` does not appear as a top-level field.
6. Scoped chunk `embedding_text` includes `Scope: product_model:65m550ku` on one line.
7. Default-only chunk `embedding_text` does not include `Scope:`.
8. `answerSource`, `sheetLayout`, `variantLabel`, `answerColumn`, and `chunk_type` have no leading or trailing whitespace.
9. `chunk.parent_id` equals the parent `doc_id`.
10. `scope_terms` values are normalized consistently.
