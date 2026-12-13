# Phase 10 — Multi-Engine AI Router

## What changes

Supabase remains the Telegram coordinator and source of truth for memory, permissions, tools, tasks and response delivery. In `auto` mode, short conversational requests and action/tool requests continue through the existing Gemini/OpenRouter function-calling path. Suitable complex, response-only requests can be answered directly by Codex or OpenCode running on InstaBox.

The CLI response adapter uses the existing persistent `MultiAgentManager`, so runs have delegation IDs, session IDs, logs, status records and workspace isolation. It requests read-only exploration mode and explicitly prohibits file edits, shell commands, package installs, deployments and external actions. If the VM/CLI is unavailable or times out, the coordinator falls back to its cloud function-calling route.

## Routing modes

- `auto` (default): short chat and tool/action requests use cloud; complex analysis/reasoning routes to Codex or OpenCode.
- `cloud`: Gemini/OpenRouter only.
- `vm`: eligible response-only requests prefer OpenCode.
- `hybrid`: eligible response-only requests prefer Codex; coordinator still owns tools/actions.

Set in `.env`:

```env
AI_ROUTING_MODE=auto
AI_CLI_RESPONSE_TIMEOUT_MS=75000
AI_CLI_RESPONSE_POLL_MS=2500
```

## Deployment

1. Back up the currently deployed Phase 9 source and `.env`.
2. Overlay the ZIP's `phase5/` directory onto the existing project. Preserve `.env`, `.env.python`, `.env.browser` and other deployment secrets.
3. Keep `AGENT_WORKSPACE=/data/home/workspace` or your actual writable workspace.
4. Ensure InstaBox is running and Codex is authenticated. OpenCode must have a functioning provider/model configuration even if `opencode auth list` shows no stored credentials.
5. Run `npm ci` and `npm test`.
6. Deploy the main Supabase service using the existing deployment command. No database migration is required by Phase 10.

## Telegram smoke tests

1. `Hi` — should use cloud path in auto mode.
2. `Remind me tomorrow to test` — stays with Supabase tool orchestration; do not schedule a real reminder during a smoke test unless desired.
3. `Explain in depth how event loops work in Node.js` — should route to a CLI response engine in auto mode.
4. `Build and debug a Python application` — response-only route selection favors Codex; actual multi-stage implementation should still use the persistent task/delegation workflow.
5. Temporarily set `AI_ROUTING_MODE=cloud` and redeploy to verify cloud-only behavior.

Check `/agentjobs` or the agent job listing to inspect CLI response delegation records. If a CLI response run fails, the primary bot uses the cloud route. A CLI response may take up to the configured timeout.

## Important boundaries

- This phase does not make Codex/OpenCode drop-in Gemini function-calling providers. CLI response agents generate text; Supabase retains all tool execution and permission decisions.
- CLI response prompts are read-only and must not perform actions. Action requests are intentionally routed to the coordinator.
- The router is heuristic, not a semantic classifier. Change routing rules only with tests.
- No live InstaBox CLI, OAuth, OpenCode provider or Supabase deployment was exercised during package tests. Verify those on the actual VM.
- The existing delegation manager enforces its concurrency and workspace rules. Concurrent response requests may be rejected by the existing concurrency guard and will then fall back to cloud.
