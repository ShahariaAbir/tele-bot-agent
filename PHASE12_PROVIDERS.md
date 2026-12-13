# Phase 12 — SenseNova + switchable primary AI provider

## Telegram

| Command | What it does |
|---|---|
| `/provider` | Shows the primary provider, which keys are set, models, and what is known about tool support |
| `/provider gemini` · `openrouter` · `sensenova` | Makes that provider answer first (saved in the database; refuses if its API key is missing) |
| `/provider test [name]` | Sends a real "reply OK" request **and** a tool-calling request to that provider and reports each result with timing |

## How requests are routed

1. The primary provider is tried first. On a temporary failure (429, 5xx, timeout, or a reasoning model that used its whole token budget) the request moves to the next configured provider: primary → the others in the order Gemini, OpenRouter, SenseNova. The rest of that request stays on the provider that answered, so multi-step tool turns stay consistent.
2. **Tool calls:** reminders, RAG, InstaBox, search and the other agent tools need function calling. SenseNova's public docs do not list tool support, so the bot **learns it at runtime**: if SenseNova rejects tool definitions, tool requests automatically use the next provider, while plain chat keeps using SenseNova. Run `/provider test sensenova` to see the result right away.
3. **Always Gemini:** reading URLs, code execution, and PDF/image reading use Gemini-only features. These are never sent to other providers, and if Gemini is down they fail with an error rather than falling back to an answer that never read the page. Embeddings for RAG also use Gemini.
4. JSON-mode requests: if SenseNova rejects `response_format`, the call is retried once without it.
5. SenseNova's `max_tokens` includes hidden reasoning, so the bot raises small limits (minimum 2048, up to 3×, max 16000) and strips any `<think>` text.

## Your curl, as configured

```
POST https://token.sensenova.ai/v1/chat/completions
Authorization: Bearer $SENSENOVA_API_KEY
{"model": "sensenova-6.8-flash-lite", "messages": [...]}
```
Env: `SENSENOVA_API_KEY`, `SENSENOVA_BASE_URL` (default `https://token.sensenova.ai/v1`; the mainland-China endpoint is `https://token.sensenova.cn/v1`), `SENSENOVA_MODEL`, `SENSENOVA_TIMEOUT_MS`, and `AI_PRIMARY_PROVIDER` (starting default only).

## Install
1. Run `migrations/016_agent_settings.sql` in the Supabase SQL editor.
2. Add `SENSENOVA_API_KEY=...` to the bot's environment (never paste it in Telegram) and redeploy the main bot.
3. In Telegram: `/provider test sensenova`, then `/provider sensenova`.
