# Agent project guidance

- Preserve all Phase 1–4 Telegram, Gemini, InsForge, memory, reminder, task, and Python worker behavior.
- Node bot owns credentials and authorization; never send InsForge or Gemini keys to workers.
- Python scripts run through the restricted AST interpreter. Do not add arbitrary imports, filesystem, shell, or unrestricted network.
- The requests compatibility client supports common HTTP methods, but all destinations must remain public-only, DNS-validated and IP-pinned; preserve request/response size, timeout, and redirect limits.
- Browser automation runs in a separate Playwright service, uses a fixed action schema, and rejects non-public destinations.
- Never persist browser cookies or credentials in this phase.
- Scheduled work must be stored in PostgreSQL and must not invoke Gemini during deterministic polling/execution.
- Do not automatically retry uncertain side effects. Browser actions should be read-oriented unless the user explicitly approves a consequential action.
- Run Node and Python tests before deployment.

## Phase 6 autonomy rules
- For substantial multi-stage work, create a persistent agent task even when the user does not type `/task`; do not taskify simple chat or one-step actions.
- Search saved agent knowledge and reusable automations before rebuilding a known workflow.
- Save only non-sensitive project/workflow knowledge. Never save credentials, API keys, passwords, private tokens, or sensitive personal information.
- Use the supervisor's bounded retries; never blindly replay an interrupted task step marked `needs_review`.
- Prefer existing saved Python/browser automations for repeatable work. Scheduled browser monitors are read-only.
- Respect the per-chat AI model-call limit and existing 30–40 minute task-step spacing.

## Phase 8 multi-agent execution rules
- Delegate substantial repository coding, debugging, implementation and review to OpenCode or Codex CLI on the owner's InstaBox VM; the InsForge process remains the coordinator.
- Use smart routing: OpenCode for exploration/medium implementation, Codex for high-complexity engineering, and the other agent for independent read-only review when useful.
- Never run two write-capable agents in overlapping workspace directories. Keep the `/workspace` boundary and respect the delegation concurrency lock.
- Persist delegation IDs, CLI session IDs, runner status and checkpoints in InsForge. Resume existing sessions when possible; inspect the workspace before retrying.
- A CLI process exit is not proof that a feature is correct. Use tests, builds and an independent review stage where appropriate.
- Do not copy Codex/OpenCode authentication files or provider credentials into project workspaces, logs, Git, Telegram or InsForge.
- If InstaBox is paused, pause the task and wait for an explicit real continuation request; never send artificial keep-alive traffic.
