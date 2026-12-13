# Phase 2 — Persistent Agent Task Engine

Phase 2 adds a database-backed task queue and ordered step checkpoints while preserving the existing Telegram bot, Gemini function-calling tools, reminders, memory, proactive messages, and scheduler.

## New capabilities

- `/task <goal>` asks Gemini to decompose a goal into a bounded plan (up to 6 steps) and persists it.
- `/tasks` lists recent tasks and their progress.
- `/taskpause <task-id>`, `/taskresume <task-id>`, and `/taskcancel <task-id>` control tasks.
- A lightweight background worker processes one task at a time and reports progress in Telegram.
- Task and step state is stored in InsForge PostgreSQL, not process memory.
- Each completed step is checkpointed. A failed step stops the task.
- Expired worker leases are moved to `needs_review`, rather than silently replayed.

## Required database migration

Before deploying the Phase 2 code, open the InsForge SQL editor and run the complete file:

`migrations/002_agent_task_engine.sql`

It creates `agent_tasks` and `agent_task_steps`, with indexes, constraints, and row-level security enabled. The bot uses its server-side InsForge admin key. Never expose that key to Telegram users or a client application.

## Deploy

1. Back up the currently deployed Phase 1 folder and environment configuration.
2. Copy the Phase 2 package over the Phase 1 project, preserving `.env` and deployment secrets.
3. Run `npm ci` and `npm test` locally.
4. Run the SQL migration in InsForge.
5. Deploy with the same remote builder command and service name you used for Phase 1:

```powershell
npx @insforge/cli compute deploy . --name telegram-test-bot --region sin --cpu shared-1x --memory 512 --env-file .env --always-on
```

6. Test `/task`, `/tasks`, `/taskpause`, `/taskresume`, and `/taskcancel` in your private Telegram chat.

## Important execution and recovery semantics

- The worker executes steps sequentially and checks task state between steps. Pause/cancel cannot forcibly interrupt a tool call already in progress.
- If the process disappears while a step is marked `running`, the lease recovery moves the task to `needs_review`. This avoids automatically repeating a step that might have completed a side effect just before a crash.
- `/taskresume` on a `needs_review` task explicitly retries its interrupted step. Review the step first: a tool action might have happened before the crash, so retrying can duplicate that action.
- Step outputs and task objectives are stored in the database. Do not put passwords, API keys, payment details, or other secrets into tasks.
- This phase intentionally does not add Python, Chromium/Playwright, multi-process workers, arbitrary shell execution, or a generalized approval UI. Keep the 512 MB instance small; increase memory after observing real usage.
- Task planning is constrained against destructive or consequential actions, but it is not a formal per-tool approval system. Do not use this release for unattended purchases, financial transactions, account/security changes, or third-party messaging.

## Operational checks

- Check the service logs after deploying; confirm database migration errors are absent.
- Create a harmless task such as `/task Research three ways to improve my study routine and summarize them`.
- Confirm `/tasks` shows progress and that a completed task remains visible after a machine restart.
- Confirm a paused task stays paused and a cancelled task does not continue after the current step returns.
