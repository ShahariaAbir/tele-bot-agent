# Phase 6 — Autonomous Agent Intelligence (6.1–6.6)

This package extends the existing Phase 5.3 application. It keeps the Telegram bot, Gemini primary + OpenRouter fallback, InsForge/PostgreSQL persistence, isolated Python worker, isolated Playwright browser worker, task engine, reminders, and saved automations.

## Included capabilities

### 6.1 Intelligent task detection and execution routing
- Classifies incoming requests as direct, tool/direct, or likely background candidates.
- The model is instructed to use persistent agent tasks for genuinely multi-stage work, even without `/task`.
- Keeps simple chat, reminders, quick calculations, and one-step actions out of the background queue.
- Chooses among existing web, Python, browser, saved automation, and task tools based on the work.

### 6.2 Autonomous supervisor and recovery
- A single heartbeat supervises reminders, multi-step tasks, and scheduled automations.
- Each subsystem is isolated so one failed tick does not prevent the others from running.
- Task steps retry up to three times for recognized transient provider/quota/network errors with backoff. Daily AI limit waits until the next UTC day.
- Automation network/provider failures retry up to two times with backoff.
- Existing lease recovery and `needs_review` behavior remains: an interrupted task step is not blindly replayed after a process crash because it may have performed a side effect.
- Use `/agentstatus` to inspect the supervisor, active tasks/automations, and usage.

### 6.3 Reusable script and automation library
- Adds `find_reusable_automation` so the agent can look for existing Python/browser workflows before creating another.
- Search results return IDs that can be reused with `run_automation` or controlled with `control_automation`.
- Prompt policy instructs the agent to avoid duplicate automations.
- Scheduled browser monitors are validated as read-only again at execution time.

### 6.4 Workflow and project memory
- Adds chat-scoped `agent_knowledge` for project, workflow, script, failure, and general technical notes.
- Relevant notes are retrieved before each AI response and supplied as context; the agent can also search/list/save/delete notes through tools.
- Successful multi-step tasks automatically save a concise workflow summary. Final task failures save a lesson/failure note.
- This is separate from `bot_memories`; explicit personal-memory behavior is unchanged.
- Credentials, API keys, passwords, tokens, and sensitive personal data must never be saved.

### 6.5 Background monitoring and notifications
- Preserves Phase 5 persistent Python jobs and browser monitors.
- The supervisor dispatches due work without Gemini calls; Python/browser execution is done by their isolated workers.
- Existing match conditions, run limits, schedule pause/resume/cancel, and Telegram notifications remain.
- Transient worker failures use bounded retry/backoff.

### 6.6 Resource and usage controls
- Records provider, model, purpose, prompt/completion/total token counts when supplied by the provider. It does not store prompts or tool payloads.
- Default per-chat daily AI model-call limit is 300 (`AGENT_DAILY_AI_REQUEST_LIMIT`). Scheduled Python/browser jobs continue because they do not need Gemini.
- `/agentstatus` shows daily calls and recorded tokens; `get_agent_usage` provides a 1–30 day summary.
- Existing tool-call limits, tool timeouts, bounded parallelism, browser queue, Python sandbox, and 30–40 minute task-step spacing remain.

## Database migrations

Run these two new migrations in the InsForge SQL editor, in order:
1. `migrations/005_agent_knowledge.sql`
2. `migrations/006_agent_usage.sql`

Do not rerun migrations 002–004 if they were already applied in earlier phases. These migrations are additive and preserve existing task, script, reminder, and memory data.

## Deployment scope

Only the main Node.js Telegram bot needs redeployment. The Phase 6 changes do not change the Python or browser worker APIs, so do not redeploy those workers for this phase. Keep the existing worker URLs and tokens in `.env`.

Use the full Windows PowerShell procedure in `SETUP_PHASE6.md`.
