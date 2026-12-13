# Phase 11 — Agentic RAG

Your bot can now index your own documents and answer questions from them with citations, using an agent loop instead of a single vector lookup.

## What "agentic" means here

```
question
  │
  ▼  PLAN      split into ≤3 focused search queries + a short hypothetical answer passage
  ▼  RETRIEVE  each query: semantic (pgvector) + keyword (full-text), fused with Reciprocal Rank Fusion
  ▼  GRADE     a model scores every passage 0–3 and decides: is this enough?
  │              ├─ enough ─────────────────────────────────────────┐
  │              └─ not enough → REWRITE queries → RETRIEVE again    │  (max 3 rounds)
  ▼  (optional) WEB FALLBACK when your documents don't cover it and you allowed it
  ▼  EXPAND    pull the neighbouring passages around the best hits
  ▼  ANSWER    cite every claim as [1], [2] …; say what is missing instead of guessing
  ▼  VERIFY    a fact-checker pass; unsupported claims are removed by one regeneration
```

Safeguards: a hard cap on model calls per question (`RAG_MAX_LLM_CALLS`, default 7); no answer is generated when nothing relevant is found; retrieved text is fenced as untrusted data (prompt-injection defence); credentials in documents and questions are redacted before storage or model use; everything is scoped by `chat_id`; embedding or search-function failures degrade to keyword search instead of failing.

## Telegram commands

| Command | Purpose |
|---|---|
| `/ragadd <text>` | Save text (also: reply to a message with `/ragadd`) |
| send a file with caption `/ragadd tag1 tag2` | Save a file: txt, md, csv, json, html, code, **PDF**, images (PDF/images are read by Gemini) |
| `/ragurl <link>` | Save a public web page |
| `/ragask <question>` | Deep answer: plan → retrieve → grade → rewrite → answer → verify. Has 👍/👎 buttons |
| `/ragfast <question>` | Light answer: retrieve → answer (one model call) |
| `/ragfind <query>` | Show matching passages, no answer |
| `/ragsources` · `/ragdelete <id>` | List / delete documents (use the 8-character id) |
| `/ragstats` | Counts and vector coverage |
| `/ragsync` | Copy the bot's saved agent notes into the index |
| `/ragreembed` | Add vectors to passages saved while embeddings were unavailable |
| `/ragtrace [id]` | Show the steps the agent took for the last (or a given) question |

In normal chat the AI also has six tools — `rag_answer`, `rag_search`, `rag_add_text`, `rag_add_url`, `rag_list_sources`, `rag_delete_source` — and is instructed to use `rag_answer` whenever a question may depend on your documents.

## Install

1. Run `migrations/optional/RAG_ALL_IN_ONE.sql` in the InsForge SQL editor.
   - It needs the `vector` extension for semantic search. If that single step errors, run only `010`, `011`, `013`, `014`, `015`: the bot still works with keyword search and reports this honestly. Add `012` later and run `/ragreembed`.
2. Copy the new `.env.example` lines you want into your `.env` (every setting has a default; none is required).
3. Redeploy the main bot. No worker redeploy.
4. Check: `/ragadd` some text → `/ragstats` → `/ragask` a question.

## Database objects

| Migration | Creates |
|---|---|
| `010_rag_core.sql` | `rag_sources`, `rag_chunks` (+ generated `fts` column, GIN index) |
| `011_rag_keyword_search.sql` | `rag_or_tsquery`, `rag_search_fts`, `rag_neighbors`, `rag_stats` |
| `012_rag_vector_search.sql` | pgvector, `embedding vector(768)`, HNSW index, `rag_hybrid_search` (RRF) |
| `013_rag_observability.sql` | `rag_queries`, `rag_feedback`, views `rag_quality_daily`, `rag_suspect_chunks` |
| `014_rag_security.sql` | revokes direct access for `anon`/`authenticated` |
| `015_rag_maintenance.sql` | `rag_prune_queries`, `rag_recount_chunks`, `rag_fail_stuck_sources` |
| `optional/rag_health_check.sql` | read-only install check + quality report |
| `optional/rag_uninstall.sql` | removes everything above |

Useful queries: `select * from rag_quality_daily order by day desc;` · `select * from rag_suspect_chunks;` (passages that keep appearing in 👎 answers) · `select rag_prune_queries(90);`

## Cost and limits

A deep question is about 4–6 model calls (plan, grade ×1–3, answer, verify) plus one embedding call; `/ragfast` is one model call plus one embedding. Every model call counts toward `AGENT_DAILY_AI_REQUEST_LIMIT` and goes through the shared request governor. Indexing costs embedding calls only (40 passages per call). Defaults: 200 sources, 300k characters per source, 10 MB per file.

## Notes and limits

- Embedding dimension is fixed at 768 in SQL. Changing `RAG_EMBED_DIM` requires dropping the `embedding` column and re-indexing.
- The index uses the `simple` text-search configuration, so keyword search works for English, Bengali and mixed text but does no stemming; semantic search covers the gap.
- URL pages are read by Gemini's URL tool, not fetched by the bot server. Private/local addresses are refused.
- `RAG_AUTO_CONTEXT=true` adds up to three keyword-matched passages to ordinary chat context at no model cost; leave it off if you want RAG only on request.
