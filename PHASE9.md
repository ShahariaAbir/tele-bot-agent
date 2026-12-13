# Phase 9 — Intelligence, Token & API Efficiency

## Included
- Process-wide FIFO request governor shared by Gemini/OpenRouter calls.
- Bounded queue, priority for interactive chat, concurrency cap, minimum request spacing, bounded retries with exponential backoff and jitter.
- Existing Gemini-primary/OpenRouter-fallback behavior is retained. Provider fallback is only attempted for retryable provider failures.
- Conversation-history compaction and saved-knowledge character budgets.
- `/aistatus` Telegram diagnostic for active/queued/completed/retried/failed/rejected request counts.
- Regression tests for queue bounds, concurrency, retries and context compaction.

## Important design boundary: coding agents vs model traffic
Codex/OpenCode are used for substantial engineering and repository operations on InstaBox. They do not replace Gemini/OpenRouter for ordinary Telegram conversation, tool selection, task planning or natural-language interpretation. Sending every incoming Telegram message to a coding CLI would usually increase latency, consume agent/model quota, and make routine tasks less reliable.

The existing multi-agent tools remain the route for repository work. The CLI agents may edit and test the bot's source in a controlled workspace. Deployment to InsForge must remain a separate, explicit deployment action using the approved InsForge CLI/API path. Do not copy `INSFORGE_API_KEY`, `BOT_TOKEN`, Gemini keys, OpenRouter keys, or root credentials into agent prompts, shell command arguments, source files, or logs. If an agent needs to change InsForge resources, implement a narrow allowlisted deployment adapter and approval gate; never give it the bot's unrestricted admin credential.

## API governor behavior
- Defaults: 2 concurrent provider requests, 500ms minimum spacing, queue limit 30, 2 retries.
- Queue priorities: interactive chat (0), task steps (2), other/background (5); lower number means higher priority.
- Retries are limited to common transient network/provider errors and HTTP 408/425/429/500/502/503/504.
- Queue full returns `AI_QUEUE_FULL`; callers should report temporary overload rather than silently spawning more requests.
- The gate is process-local. Multiple InsForge replicas require a shared distributed limiter (for example, PostgreSQL advisory/lease rows or Redis) before scaling horizontally.

## Context optimization
- Keeps recent conversation turns only, bounded by turn count and approximate character budget.
- Trims retrieved knowledge to a configurable character budget.
- This is deliberately conservative: it does not rewrite/delete the permanent memory database or system policy. Actual token counts from provider usage metadata remain authoritative.

## Configuration
See `.env.example` for `AI_*` and `AGENT_*` variables. No database migration is required.

## Deploy
1. Back up the current Phase 8 Root Commander source and `.env` files.
2. Overlay the `phase5/` directory from this ZIP, preserving existing secrets and deployment-specific environment files.
3. Run `npm ci` and `npm test`.
4. Add the Phase 9 variables to the existing `.env` (or keep defaults).
5. Deploy the existing `telegram-test-bot` service using the same InsForge command and settings from your previous setup guide.
6. In Telegram run `/aistatus`; send normal chat and a multi-step engineering request to verify queue priorities and delegation behavior.

No worker redeployment or SQL migration is required for this Phase 9 package.

## Limitations / follow-up work
- This governor is per Node process, not cross-replica distributed coordination.
- Prompt/token savings are bounded and must be measured against actual provider usage; no fixed percentage reduction is guaranteed.
- Tool-schema pruning by task category and a durable cross-replica rate limiter are suitable next improvements after collecting Phase 9 metrics.
- This package does not add an unrestricted mechanism for Codex/OpenCode to control InsForge compute. It preserves secure delegation and requires a narrow, auditable deployment adapter for compute control.
