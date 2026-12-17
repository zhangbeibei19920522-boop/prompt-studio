# Cleaning Chunking and Manifest Stability

## Background

Knowledge cleaning currently keeps the complete answer on the parent and creates chunks by splitting the answer on blank lines. This is safe for short FAQ answers, but weak for long answers without blank lines: the whole answer becomes one large chunk, which hurts retrieval precision.

Large cleaning tasks also write a very large `manifest.json` because every intermediate stage stores full records repeatedly. For large matrix files this can exceed Node's maximum string size during `JSON.stringify`, leaving `parents.jsonl` and `chunks.jsonl` on disk without a registered knowledge version.

## Goals

- Keep parent records as the complete answer source.
- Make chunks smaller and retrieval-focused without changing parent count.
- Preserve context for split chunks so each chunk is meaningful when retrieved alone.
- Keep `manifest.json` lightweight and stable for large cleaning tasks.
- Preserve full review content for high-risk and conflict confirmation.

## Chunking Rules

### Parent

The parent keeps the complete answer:

- `answer`
- `answer_raw`
- `answer_clean`

Parent output is not shortened for chunking.

### Chunk

Chunks are generated from the parent answer and are used for retrieval.

Rules:

1. If the cleaned answer is `<= 500` characters, generate one chunk.
2. For longer answers, first split on blank-line paragraphs.
3. If a paragraph is still too long, split on clear bullet lines:
   - `* item`
   - `- item`
   - `• item`
4. If a segment is still too long, split only on explicit step markers such as `Step 1:` or `Step 2:`.
5. Do not use ordinary numbered patterns such as `1.` or `2.` as strong split markers. They can conflict with product terms such as `HDMI 1.4`, `HDMI 2.1`, `2.4 GHz`, or `7.1 surround sound`.
6. Do not use ordinary sentence punctuation as a strong split marker. Dirty FAQ data contains abbreviations, URLs, versions, and model names that make sentence splitting unreliable.
7. If a segment is still too long, use length fallback:
   - target chunk size: `250-400` characters
   - hard limit: `800` characters
   - prefer safe delimiters near the target, such as newline, semicolon, comma, or whitespace
8. Very small fragments should be merged with neighboring fragments where possible.

### Context Preservation

When a parent is split into multiple chunks, each chunk must preserve local context.

- `chunk_text` contains only the current chunk text.
- `context_text` contains a compact neighboring context excerpt.
- `embedding_text` includes the context line when present:

```text
Question: ...
Aliases: ...
Scope: ...
Context: ...
Answer: ...
```

Context rules:

- Single-chunk answers can leave `context_text` empty.
- Multi-chunk answers should include up to about 120 characters from the previous and/or next chunk.
- Bullet chunks should keep the shared lead-in when it exists, for example `HDMI 1.4:`.
- Context is for retrieval only; it should not replace `chunk_text`.

## Manifest Rules

`manifest.json` must not embed full copies of every intermediate record.

Keep in manifest:

- source summary
- stage summary
- coverage audit
- diagnostics
- high-risk records needed for review
- blocked conflict records needed for review
- pending records needed for review
- lightweight stage artifact samples and counts

Do not keep in manifest:

- full raw/cleaned/routed/structured/promoted/gated records
- full parent records
- full chunk records
- repeated long answers across multiple stages

Review records may keep full answer text because the risk/conflict UI and "restore to current round" flow need it.

## Failure Handling

The build should not fail because manifest serialization is too large. If a build does fail, the task should be marked failed with an error message rather than surfacing an unhandled rejection.

Large intermediate artifacts should be written as JSONL files in the future if full stage inspection is required.
