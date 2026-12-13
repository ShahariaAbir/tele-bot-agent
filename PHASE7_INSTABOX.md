# Phase 7 — InstaBox execution bridge

See `../SETUP_PHASE7_INSTABOX.md` for the complete Windows PowerShell + InsForge setup.

## Added files
- `agent/instabox.js` — owner-restricted InstaBox API client, shell execution, root wrapper, detached background jobs, logs and job control.
- `migrations/007_instabox_agent_jobs.sql` — persistent job registry.
- `agent/instabox.test.js` — API/auth/safety tests.

## Required main-service environment
- `INSTABOX_API_KEY`
- `INSTABOX_MACHINE_ID`
- Optional `INSTABOX_API_BASE` (defaults to `https://api.instabox.sh`)

The integration does not install a keep-alive loop. A real command may wake the machine; Free-plan idle pause is allowed to happen.

## Waking a paused / stopped machine
- Telegram: `/instaboxstart` turns the VM on (resumes a paused one, boots a stopped one) and waits until it is running and ready. `/instaboxstatus` shows the current state.
- Automatic: every real command, background job and root-broker call checks the VM first and starts it if needed (`POST /v1/machines/{id}/start`, then waits on the operation). Plain status reads never wake it.
- AI agent tool: `instabox_wake_machine`, used when you ask the bot in chat to turn the machine on.
- Settings: `INSTABOX_AUTO_WAKE=false` disables the automatic wake (explicit `/instaboxstart` still works); `INSTABOX_WAKE_TIMEOUT_MS` (default 120000) caps how long a wake waits.
- The API key needs the `machines:write` scope.

## Shutting the machine down
- `/instaboxpause` — suspends the VM (`POST /v1/machines/{id}/suspend`). Memory, running programs and files are kept; `/instaboxstart` resumes where it left off.
- `/instaboxshutdown` — full stop (`POST /v1/machines/{id}/stop`). Running programs and bot background jobs end, files are kept, the next start boots fresh. A paused VM is stopped with `discardMemory`.
- AI tool `instabox_shutdown_machine` (mode pause|stop) is for explicit owner requests only.
- Note: after a shutdown, the next real command auto-wakes the VM (unless `INSTABOX_AUTO_WAKE=false`).
