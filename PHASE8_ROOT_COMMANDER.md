# Phase 8 Root Commander implementation notes

## Coordinator and workers

InsForge remains the durable coordinator. InstaBox is the execution VM. Codex and OpenCode continue to run as the ordinary InstaBox user and are supervised by the existing Phase 8 detached runner, persistent delegation records, checkpoints and task-step recovery.

## Privileged operations

`agent/root-control.js` exposes `instabox_admin_action` and the Telegram commands `/rootinstall`, `/rootstatus`, `/approvals`, `/approve <id>`, and `/reject <id>`.

`agent/root-broker/root_broker.py` is installed root-owned at `/usr/local/libexec/insforge-agent-root-broker.py`. It accepts JSON actions only:

- `status`
- `install_packages` (1–20 validated apt package names)
- `service_status`
- `service_restart`
- `disk_usage`

No arbitrary shell command is accepted. Protected service restarts require a one-time, 15-minute approval stored in `agent_root_approvals`. Operations are recorded in `agent_root_audit`.

Direct `run_as_root=true` is disabled for ordinary shell and background-job tools. This prevents an agent from bypassing the approval workflow with a generated sudo command. The broker requires InstaBox to provide root or passwordless sudo; it cannot elevate beyond the VM provider's permissions.

## Database

Apply migration `migrations/009_root_control.sql` after 002–008. It creates approval and audit tables. Existing Phase 8 tables and data are preserved.

## Default workspace

The default workspace is `/data/home/workspace` because the account's home directory was reported as `/data/home` and `/workspace` was not writable. Override with `AGENT_WORKSPACE` if the actual VM path differs.

## Validation performed

- Node test suite: 38/38 passed.
- Node syntax checks: passed for the coordinator, InstaBox client, multi-agent manager and root controller.
- Python syntax compilation: passed for the runner and root broker.
- Broker smoke test: structured `status` action returned UID 0 in the build environment; an unsupported arbitrary-shell action was rejected.

These are package-level tests, not a live test against the user's InstaBox account. Run `/rootinstall`, `/rootstatus`, and the CLI smoke tests after deployment.
