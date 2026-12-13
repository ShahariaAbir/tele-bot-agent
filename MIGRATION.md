# Phase 3 migration

Phase 3 builds on the working Phase 2 project and adds an independently deployed,
restricted Python worker. It does not alter existing Phase 2 task tables or reminders.

## Files added/changed

- `index.js`: adds the `run_python` tool and authenticated worker client.
- `python-worker/`: standalone Python service, Dockerfile and tests.
- `.env.example`: documents `PYTHON_WORKER_URL` and `PYTHON_WORKER_TOKEN`.
- `PHASE3.md`: full deployment and test instructions.

## Apply safely

1. Back up the working Phase 2 project and deployment configuration.
2. Copy the Phase 3 package over the matching project files, preserving `.env`.
3. Run `npm ci` and `npm test` in the project root.
4. Run `python -m unittest -v` from `python-worker` if Python is installed locally.
5. Deploy `python-worker` as its own compute service using the instructions in `PHASE3.md`.
6. Configure the worker URL and shared token on the existing Node bot service.
7. Redeploy the existing `telegram-test-bot` service.
8. Test ordinary chat, Phase 2 `/task` commands, and a simple `run_python` calculation.

No InsForge database migration is required for Phase 3.

## Resource notes

The main bot remains on its existing 512 MB allocation. The Python worker is a second
service configured for 512 MB. This separation prevents Python from increasing the main
bot's runtime footprint, but total configured service memory is now 1 GB. Monitor usage
before increasing concurrency or adding packages.


## Phase 4 — automatic task selection and spaced execution

Before deploying Phase 4, run `migrations/003_agent_task_spacing.sql` in the InsForge SQL editor. It adds the persisted `next_run_at` schedule used by the task queue. Then run `npm ci` and `npm test`, and deploy the main bot as usual. The Python worker does not need to be redeployed. See `PHASE4.md` for behavior, defaults, and verification.

## Phase 7 — InstaBox VM integration

Run `migrations/007_instabox_agent_jobs.sql` once in the same InsForge database. It adds a chat-scoped registry for background processes launched on the configured InstaBox VM. Add `INSTABOX_API_KEY`, `INSTABOX_MACHINE_ID`, and optionally `INSTABOX_API_BASE` to the main bot `.env`, then redeploy only the main Telegram bot. See `../SETUP_PHASE7_INSTABOX.md` for the complete setup, security notes, and verification commands. No Python or browser worker redeployment is needed.

## Phase 8 — OpenCode + Codex CLI delegation

Run `migrations/008_multi_agent_execution.sql` once after Phase 7 migration 007. It creates persistent agent delegation, execution event and checkpoint tables, and adds the `waiting_agent` state to task steps. Add `AGENT_WORKSPACE=/workspace` and `AGENT_MAX_CONCURRENT=2` to the main bot `.env`, then redeploy only the main `telegram-test-bot` service. Confirm Codex ChatGPT authentication and OpenCode provider configuration on InstaBox under the same Linux user that runs delegated jobs. See `PHASE8_MULTI_AGENT.md` and the top-level `SETUP_PHASE8.md` for the complete procedure. No Python or browser worker redeployment is needed.

## Phase 11 — Agentic RAG

Run `migrations/optional/RAG_ALL_IN_ONE.sql` once in the InsForge SQL editor (or the six files `010`–`015` in order). Safe to re-run. Add the optional `RAG_*` settings from `.env.example`, then redeploy only the main bot. See `PHASE11_AGENTIC_RAG.md` and `../SETUP_PHASE11_RAG.md`. `migrations/optional/rag_health_check.sql` verifies the install; `rag_uninstall.sql` removes it.

## Phase 12 — SenseNova provider + `/provider` switch

Run `migrations/016_agent_settings.sql` once (optional but needed for the choice to survive restarts). Add `SENSENOVA_API_KEY` (and optionally `SENSENOVA_BASE_URL`, `SENSENOVA_MODEL`) to the main bot `.env`, redeploy the main bot, then use `/provider` in Telegram. See `PHASE12_PROVIDERS.md`.
