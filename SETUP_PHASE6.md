# Full Phase 6 setup guide (Windows PowerShell + InsForge)

This update is designed for the existing Phase 5.3 deployment:
- Main service: `telegram-test-bot`
- Region: `sin`
- CPU: `shared-1x`
- Memory: `512` MB (Free-plan limit)
- Always-on: enabled
- Existing Python and browser worker services remain unchanged

**Do not share your `.env` files, API keys, bot token, or worker tokens with anyone.** Keep your current secrets private.

## 0. Before starting

1. Stop editing/deploying the project while making the backup.
2. Make a full copy of your current project folder, including `.env`, `.env.python`, and `.env.browser`.
3. If possible, export/backup your InsForge database before applying migrations.
4. Confirm you have the latest Phase 5.3 source folder that you deployed successfully.

Example backup command (adjust the paths):

```powershell
Copy-Item -Path "C:\Projects\telegram-test-bot" -Destination "C:\Projects\telegram-test-bot-backup-before-phase6" -Recurse
```

## 1. Download and extract the Phase 6 ZIP

Download `autonomous-agent-phase6.zip` from this conversation and place it beside your project folder.

```powershell
Expand-Archive -Path ".\autonomous-agent-phase6.zip" -DestinationPath ".\phase6-update" -Force
```

The ZIP contains a `phase5` folder. Copy its contents over your existing Phase 5.3 project folder. This command preserves your live environment files:

```powershell
robocopy ".\phase6-update\phase5" ".\telegram-test-bot" /E /XF .env .env.python .env.browser
```

Replace `.	elegram-test-bot` with the actual path to your current project folder. Robocopy exit codes 0–7 normally indicate a successful copy; 8 or higher indicates a copy error.

Do not replace your `.env`, `.env.python`, or `.env.browser`. The ZIP does not contain your live secrets, but the exclusion is an extra safeguard.

## 2. Apply the two new database migrations

1. Open your InsForge project dashboard.
2. Open the SQL editor for the same database used by the bot.
3. Open `migrations/005_agent_knowledge.sql` from the updated project, copy its complete contents, and run it.
4. Then open `migrations/006_agent_usage.sql`, copy its complete contents, and run it.
5. Confirm both statements complete without errors.

Only run migrations 005 and 006 in this phase. Your earlier Phase 2/4/5 migrations (002, 003, 004) should already be installed. Do not drop or recreate any tables.

The new tables are:
- `agent_knowledge`: chat-scoped workflow/project knowledge.
- `agent_usage_events`: provider and token-count telemetry.

Migration 006 also adds retry counters to existing task-step and automation tables.

## 3. Check your existing environment variables

Open the existing `.env` in your main project folder. Keep all existing values, especially:
- `BOT_TOKEN`
- `GEMINI_API_KEY`
- `INSFORGE_API_KEY` and `INSFORGE_URL`
- `OPENROUTER_API_KEY` and `OPENROUTER_FALLBACK_MODEL`
- `PYTHON_WORKER_URL` and `PYTHON_WORKER_TOKEN`
- `BROWSER_WORKER_URL` and `BROWSER_WORKER_TOKEN`
- `BOT_TIME_ZONE`

Add these two optional Phase 6 settings if they are not already present:

```env
AGENT_SUPERVISOR_POLL_MS=30000
AGENT_DAILY_AI_REQUEST_LIMIT=300
```

Keep the existing task-spacing values at 30 and 40 minutes unless you deliberately want different spacing:

```env
AGENT_STEP_GAP_MINUTES_MIN=30
AGENT_STEP_GAP_MINUTES_MAX=40
```

The daily limit counts AI model calls per Telegram chat on the current UTC day, not only user messages. The default is 300. When the limit is reached, AI task steps wait until the next UTC day; scheduled Python/browser automations continue because they do not call Gemini. You can lower or raise the limit by changing the value in `.env` and redeploying.

Do not put these settings in `.env.python` or `.env.browser`; they belong in the main bot `.env`.

## 4. Install and run tests

In PowerShell, change to the updated main project folder:

```powershell
cd .\telegram-test-bot
npm ci
npm test
```

Expected Phase 6 Node test result: all tests pass. If a test fails, do not deploy yet; send the error output (remove any secrets first).

No local Docker installation is needed. InsForge's remote builder handles the Docker build during deployment.

## 5. Deploy only the main Telegram bot

Run from the main project folder:

```powershell
npx @insforge/cli compute deploy . --name telegram-test-bot --region sin --cpu shared-1x --memory 512 --env-file .env --always-on
```

This redeploys the main bot only. Do not redeploy `telegram-python-worker` or `telegram-browser-worker` for Phase 6; their endpoints and authentication protocol have not changed.

Wait for InsForge to report that the service is running. If deployment fails, keep the previous service version and inspect the build log before retrying.

## 6. Verify from Telegram

Send these tests to your bot in a private chat:

1. `/agentstatus`
   - Supervisor should show online after its first tick.
   - Daily AI model calls and token totals should appear (token values can be zero if the provider did not return usage data).

2. `Research and compare three options for a personal knowledge base, then prepare a recommendation with pros, cons, and a step-by-step setup plan.`
   - This is a multi-stage request and should be saved as a background agent task.
   - Use `/tasks` to see progress.
   - The next step should be spaced by the configured 30–40 minutes.

3. `Save this workflow note: when deploying my bot, use InsForge region sin, shared-1x CPU, and 512 MB memory.`
   - The agent may save a non-sensitive workflow/project note in agent knowledge.
   - Then ask: `What deployment workflow notes do you have?`

4. Save a reusable Python script or browser monitor, then ask the bot to find an existing automation with a related keyword. It should search before creating a duplicate.

5. `/agentstatus` again after running a few requests to confirm the counters update.

## 7. New and existing Telegram commands

- `/agentstatus` — supervisor, active task/automation counts, daily AI model calls, recorded tokens, last supervisor issue.
- `/tasks` — list background tasks.
- `/taskpause <id>` — pause a task.
- `/taskresume <id>` — resume a task or explicitly retry a task marked for review.
- `/taskcancel <id>` — cancel a task.

The AI can also use these tools when appropriate:
- `save_agent_knowledge`, `search_agent_knowledge`, `list_agent_knowledge`, `delete_agent_knowledge`
- `find_reusable_automation`
- `get_agent_usage`

## 8. Important behavior and safety notes

- Simple questions and one-step actions should still get a direct answer; not every message becomes a background task.
- Multi-stage research/build/analysis requests can become persistent tasks automatically.
- Task steps are separated by 30–40 minutes by default to spread model usage.
- If a process crashes while a task step is running, that step can be moved to `needs_review`. This is deliberate: automatically replaying a step could duplicate an external side effect. Review it before `/taskresume`.
- Temporary model/quota/network errors receive bounded retries. They do not retry forever.
- Scheduled Python and browser jobs run without Gemini calls. Browser monitors remain read-only and public-site-only; no CAPTCHA/access-control bypass, purchases, sensitive submissions, or account/security changes.
- Workflow knowledge is separate from personal memories. Never store secrets or sensitive personal data in agent knowledge.
- Usage telemetry stores provider/model/token counts and purpose only, not prompts, tool arguments, or generated content.
- A 512 MB service can still hit memory limits under heavy load. Keep one main bot instance and the existing isolated worker sizing; avoid increasing browser concurrency on the Free plan.

## 9. Rollback

If Phase 6 causes a problem:
1. Redeploy your backed-up Phase 5.3 project using the same InsForge deploy command.
2. Keep the new additive database tables/migration columns in place; the Phase 5.3 code simply will not use them.
3. Do not drop `agent_knowledge`, `agent_usage_events`, or the added counter columns while the bot is running.

Because migrations are additive, rolling the application code back does not require deleting existing data.
