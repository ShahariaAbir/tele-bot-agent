# Phase 8 — Autonomous Multi-Agent Delegation

Phase 8 extends the existing Phase 7 InstaBox integration. It keeps the Supabase Telegram bot as the coordinator and runs OpenCode and OpenAI Codex CLI on the user's existing InstaBox VM.

## User-selected configuration

- Codex authentication: ChatGPT account login (Codex CLI OAuth session already installed by the user).
- Agent collaboration: smart routing.
- InstaBox workspace: `/workspace`.
- OpenCode is preferred for exploration and ordinary medium implementation.
- Codex is preferred for high-complexity implementation.
- Independent review routes to the other agent when the previous delegation ID is supplied.
- Maximum active delegations defaults to 2, but overlapping workspace paths are locked so two agents do not edit the same tree concurrently.

## What is added

- `agent/multi-agent.js`: smart routing, persistent delegation records, session continuation, status inspection, cancellation, workspace guard and runner installation.
- `agent/instabox_agent_runner.py`: detached runner for Codex CLI and OpenCode CLI. It captures session IDs, output, exit status and errors in files on InstaBox. The runner uses `setsid` so the tracked process group can be cancelled together with its child CLI.
- Four Gemini tools: `delegate_agent_work`, `get_agent_run`, `continue_agent_run`, `cancel_agent_run`.
- Telegram commands: `/agents`, `/agentjobs`, `/agentjob <id>`, `/agentresume <id>`, `/agentcancel <id>`.
- Persistent `agent_delegations`, `agent_execution_events`, and `agent_checkpoints` tables.
- Task-engine integration: a delegated task step remains `waiting_agent`; the coordinator polls the durable status, then advances or pauses for explicit continuation if InstaBox is paused.
- Direct delegated jobs notify Telegram when they finish or fail.
- Review/exploration mode is read-only: Codex uses its read-only sandbox; OpenCode uses its plan agent.
- Coding work is routed to InstaBox, not the separate internal Python/browser workers.

## Smart routing

| Request | Default route |
|---|---|
| Repository exploration | OpenCode |
| Medium implementation | OpenCode |
| High-complexity implementation | Codex |
| Independent review of a Codex run | OpenCode |
| Independent review of an OpenCode run | Codex |

For an independent review, the coordinator passes `review_of_delegation_id` so the other CLI is selected. It should not launch two writers in the same workspace simultaneously.

## Important lifecycle behavior

- Codex sessions are resumed using the stored Codex thread ID.
- OpenCode sessions are continued using the stored OpenCode session ID.
- Runner files, prompts, logs and status files live under `/workspace/.agent-bridge/`.
- Full logs remain on InstaBox. Supabase stores concise summaries, hashes, session IDs, status and checkpoint metadata; it does not store the full prompt.
- A delegated task step is not marked complete while the CLI process is running.
- If InstaBox is paused, the task is paused in Supabase and the user is told how to resume it. Use `/agentresume <delegation-id>` to make a genuine continuation request that wakes the VM. No synthetic keep-alive pings are used.
- The coordinator still needs a verification stage in the task plan. A zero exit code means the CLI process completed, not that every product requirement is automatically proven.

## Security and permissions

- Only the linked Telegram owner can use the configured InstaBox machine.
- Agent working directories must be inside `/workspace`.
- Codex implementation runs use `--approve-for-me`, which uses Codex's on-request approval behavior with its workspace-write sandbox. Review and exploration use the read-only sandbox. Codex runs use `--skip-git-repo-check` so an initially empty project directory can be used.
- OpenCode implementation uses its `build` agent and CLI auto mode; review/exploration uses its `plan` agent. Do not use this for untrusted repositories without reviewing the repo's instructions and OpenCode permissions.
- Package installation and background jobs remain allowed for genuine tasks.
- Production deployment, destructive operations, protected secrets, purchases and external account/security changes remain approval-gated by the coordinator's instructions.
- Codex/OpenCode authentication files stay in the InstaBox user's home/config directories. Never copy them into `/workspace`, Git, logs, Telegram or Supabase.
- Run both CLIs as the same InstaBox Linux user that authenticated them. Do not authenticate with `sudo`.

## Database migration

Run `migrations/008_multi_agent_execution.sql` after the already-applied Phase 7 migration `007_instabox_agent_jobs.sql`. Do not rerun migrations 002–007 and do not drop existing tables.

## Runtime configuration

```env
AGENT_WORKSPACE=/workspace
AGENT_MAX_CONCURRENT=2
```

No new Supabase compute service or Python/browser worker redeployment is required. Only the main Telegram bot is updated.
