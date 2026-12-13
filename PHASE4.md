# Phase 4 — Automatic background tasks and Gemini call spacing

This update makes the persistent task engine available automatically through Gemini function calling.

## Automatic task selection

- Gemini may call `create_agent_task` when a user request genuinely needs at least two substantial stages, extended research, project work, or work that should continue independently.
- The user does not need to say "task" or use `/task`.
- Simple questions, ordinary chat, quick calculations, reminders, and one-step actions stay on the normal fast path.
- The existing `/task` command and `/tasks`, `/taskpause`, `/taskresume`, `/taskcancel` controls remain available.

## Step spacing and API usage

- The first step starts as soon as the task is queued.
- After each successful step, the next step is scheduled for a random **30–40 minute** delay (inclusive).
- The task's `next_run_at` timestamp is stored in PostgreSQL, so the delay survives restarts and redeployments.
- While waiting, the worker only checks the database queue; it does **not** call Gemini.
- Each worker pass executes at most one task step. This spreads model usage over time instead of running the entire plan in one burst.
- `/taskresume` makes the task eligible immediately.

Optional environment settings:

```env
AGENT_STEP_GAP_MINUTES_MIN=30
AGENT_STEP_GAP_MINUTES_MAX=40
AGENT_TASK_POLL_MS=60000
```

## Database migration

Run `migrations/003_agent_task_spacing.sql` in the InsForge SQL editor before deploying this update. It adds `next_run_at` and an index for due tasks. Existing tasks become eligible immediately.

## Deploy

Deploy the updated main bot with the same environment file and service settings as before:

```powershell
npx @insforge/cli compute deploy . --name telegram-test-bot --region sin --cpu shared-1x --memory 512 --env-file .env --always-on
```

The Python worker does not need redeployment for this phase.

## Safety and behavior

Automatic task creation is a planning decision, not permission to perform consequential actions. Purchases, financial transactions, destructive operations, account/security changes, and contacting third parties remain blocked pending explicit user confirmation. Task steps remain sequential and checkpointed.
