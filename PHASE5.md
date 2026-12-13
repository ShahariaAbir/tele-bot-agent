# Phase 5 — Browser automation and persistent Python automations

This phase extends the working Phase 4 package. It adds an isolated Playwright browser service and a persistent automation scheduler backed by InsForge PostgreSQL.

## Capabilities

### Browser automation
- `browser_automate` opens a public URL in a fresh, isolated Chromium context.
- Browser worker is tuned for 512 MB: one Chromium process at a time, FIFO in-memory wait queue (4 waiting jobs), blocked image/media/font downloads, shorter execution budgets, and explicit error logs. Queue entries are lost if the worker restarts.
- Supported actions: `click`, `fill`, `press`, `wait_for_selector`, `extract_text`, and `extract_attribute`.
- Maximum 20 actions per run; output and request sizes are bounded.
- Browser contexts are temporary; cookies and sessions are not persisted.
- The browser worker blocks non-public/local destinations and only accepts HTTP/HTTPS.
- It does not accept arbitrary JavaScript or shell commands.

### Saved Python scripts
- `save_python_script` stores the source and JSON input in `agent_scripts`.
- Scripts can be manual, one-time scheduled, or recurring.
- Python supports a curated import allowlist: standard-library modules (`math`, `statistics`, `datetime`, `re`, `json`, `collections`, `itertools`, `functools`, `decimal`, `fractions`, `csv`, `base64`, `hashlib`, `hmac`, `uuid`, `html`, `textwrap`, `unicodedata`, `time`, `random`, `urllib.parse`, `xml.etree.ElementTree`) plus `numpy`, `pandas`, and `bs4`.
- `requests` supports `get`, `post`, `put`, `patch`, `delete`, `head`, `options`, and `request`, including query `params`, JSON bodies, form `data`, custom headers (including Bearer/API-key headers), timeouts, redirects, and response `.status_code`, `.ok`, `.text`, `.json()`, `.headers`, and `.raise_for_status()`.
- HTTP requests are limited to public HTTP/HTTPS destinations. DNS results are validated and connections are pinned to validated public IPs; redirects are revalidated and credentials are stripped when redirecting to another origin. Request bodies are capped at 64 KB, text responses at 128 KB, and request timeouts at 20 seconds. Binary downloads, cookies/sessions, private/local networks, shell, filesystem, and arbitrary imports remain disabled.
- `fetch_url(url)` remains available for existing read-only website monitors.
- A script may set `result = {"matched": True, "message": "..."}` to signal a match. Return `state` in that result to persist JSON state between runs (for example, the last observed price or content hash).

### Saved browser monitors
- `save_browser_monitor` stores a URL and a bounded list of browser actions.
- The scheduler can repeat it at a configured interval until `until_text` appears, `max_runs` is reached, or the user pauses/cancels it.

### Scheduling and persistence
- Schedule types: on-demand (`manual`), one-time (`once`), and recurring (`interval`).
- Start time is stored as an ISO-8601 timestamp with timezone offset.
- `agent_scripts` stores code/actions, schedule, next run, state, counters, and last result.
- `agent_script_runs` stores each execution result and error.
- Schedules survive Node bot restarts and redeployments.
- The main bot scheduler dispatches due work; scheduled script/browser runs do not call Gemini. Gemini is only used when the user asks the AI to create or manage an automation, or asks it to interpret results.

## Gemini tools
- `browser_automate`: one-off browser session.
- `save_python_script`: persist restricted Python source.
- `save_browser_monitor`: persist a browser workflow.
- `list_automations`: list saved jobs and next run.
- `get_automation_history`: inspect the last 20 execution records.
- `run_automation`: execute a saved job immediately without changing its schedule.
- `control_automation`: pause, resume, or cancel by ID.

The AI can choose these tools based on the user's natural-language request; users do not need to memorize command syntax.

## Database migration
Run `migrations/004_persistent_automations.sql` in the InsForge SQL editor before deploying the new main bot.

## Deployment
Keep all secrets local. Do not paste tokens into Telegram or chat.

### 1. Generate a browser worker token (PowerShell)

```powershell
$token = ([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))
"BROWSER_WORKER_TOKEN=$token" | Set-Content .env.browser
```

### 2. Deploy the browser worker

```powershell
npx @insforge/cli compute deploy .\browser-worker --name telegram-browser-worker --region sin --cpu shared-1x --memory 512 --env-file .env.browser --always-on
```

Copy the browser worker URL from the CLI output. Add both settings to the main `.env`:

```env
BROWSER_WORKER_URL=https://YOUR-BROWSER-WORKER-ENDPOINT.fly.dev
BROWSER_WORKER_TOKEN=THE_SAME_TOKEN_FROM_.env.browser
```

### 3. Redeploy the updated Python worker

Redeploy the Python worker whenever its runner source or requirements change so the live service receives the latest HTTP client implementation.

```powershell
npx @insforge/cli compute deploy .\python-worker --name telegram-python-worker --region sin --cpu shared-1x --memory 512 --env-file .env.python --always-on
```

Keep the existing `PYTHON_WORKER_URL` and matching `PYTHON_WORKER_TOKEN` in the main `.env`.

### 4. Install/test and redeploy the main bot

```powershell
npm ci
npm test
npx @insforge/cli compute deploy . --name telegram-test-bot --region sin --cpu shared-1x --memory 512 --env-file .env --always-on
```

Set `AGENT_SCRIPT_POLL_MS=60000` in `.env` if desired (default 60 seconds).

## Example requests to Telegram

### One-off browser research

"Open https://example.com, extract the main heading and the text in the main content area."

### Python website monitor

"Create a Python monitor for https://example.com that checks every 15 minutes for the text 'Registration open'. Stop when it appears and notify me."

The AI should save a script using `fetch_url`, parse the returned `text`, and set `result = {"matched": True, ...}` when the condition is detected. It can store the condition in `until_text` too.

### Recurring data job

"Save a Python script that checks this public JSON endpoint every hour and reports when the value changes. Keep it running until I stop it."

### Manage saved jobs

"List my automations." / "Pause automation <id>." / "Run automation <id> now." / "Cancel automation <id>."

## Safety boundaries
- Use public websites only. Do not bypass CAPTCHAs, access controls, paywalls, or robots/terms restrictions.
- No browser login or persistent cookies in this version. Do not enter passwords, payment details, or private credentials.
- Browser actions are limited to a fixed action schema; no arbitrary page JavaScript.
- Do not use automation for purchases, financial transactions, account/security changes, destructive operations, or sending third-party messages without explicit user confirmation.
- Scheduled Python scripts use a restricted AST interpreter with an approved module allowlist. `requests` can make standard HTTP API calls (including POST/PUT/PATCH/DELETE) to validated public destinations; private/local destinations, shell, filesystem, arbitrary imports, and binary downloads remain blocked. Only save API credentials in scripts when you understand that saved script source is persisted in your database.
- A continuous monitor consumes website requests and worker compute, but not Gemini calls while it is scheduled and running deterministically. Choose a reasonable interval and respect the target website's rate limits.
- Browser worker is single-job-at-a-time. The scheduler claims one due automation per polling cycle.

## Notes
- The existing Phase 1–4 bot features and task engine remain included.
- Browser worker is a separate InsForge compute service; Python worker remains separate.
- For authenticated or highly interactive websites, a future phase should add an explicit per-domain approval and secret/session vault rather than storing credentials in script source.

## Phase 5.1 — 512 MB worker optimization and Python imports

This update keeps the browser worker at 512 MB. It adds a bounded FIFO in-memory queue (one active Chromium job and up to four waiting jobs), low-memory Chromium flags, and blocking of images/media/fonts. The queue is not durable across worker restarts.

The Python interpreter supports approved imports: `math`, `statistics`, `datetime`, `re`, `json`, `collections`, `itertools`, `functools`, `decimal`, `fractions`, `csv`, `base64`, `hashlib`, `hmac`, `uuid`, `html`, `textwrap`, `unicodedata`, `time`, `random`, `urllib.parse`, `xml.etree.ElementTree`, `numpy`, `pandas`, and `bs4`. The `requests` compatibility client supports GET, POST, PUT, PATCH, DELETE, HEAD, and OPTIONS, JSON/form bodies, query parameters, headers, and bounded responses/timeouts. Requests are restricted to validated public HTTP/HTTPS destinations. Arbitrary imports, filesystem, shell, private/local network access, and unrestricted package installation are intentionally not enabled.

Redeploy browser worker with `--memory 512` and the Python worker with the updated Dockerfile and same existing `.env.python`. Then redeploy the main bot with the existing `.env`. No database migration or token rotation is required.

### Phase 5.2 — Python HTTP API methods

The isolated Python runner now supports standard `requests` methods against public HTTP/HTTPS APIs:

```python
import requests

# GET with query parameters
get_response = requests.get(
    "https://httpbin.org/get",
    params={"q": "telegram bot"},
    headers={"Accept": "application/json"},
    timeout=10,
)

# POST JSON with an API key or Bearer token
post_response = requests.post(
    "https://httpbin.org/post",
    json={"message": "hello", "enabled": True},
    headers={"Authorization": "Bearer YOUR_API_TOKEN"},
    timeout=10,
)

result = {
    "get_status": get_response.status_code,
    "post_status": post_response.status_code,
    "posted": post_response.json().get("json"),
}
```

Supported methods: `get`, `post`, `put`, `patch`, `delete`, `head`, `options`, and `request`. Supported options include `params`, `json`, form `data`, `headers`, `timeout`, and `allow_redirects`. Responses expose `status_code`, `ok`, `reason`, `url`, `headers`, `text`, `content`, `json()`, and `raise_for_status()`.

Limits: public destinations only; DNS validation and IP pinning; redirect validation; cross-origin redirects strip authorization/cookie headers; 64 KB request body; 128 KB text response; 20-second maximum request timeout. Binary downloads, cookies/sessions, private/local network access, shell, and filesystem remain disabled. Saved script source is persisted in InsForge, so do not paste long-lived API secrets into reusable scripts unless you accept that storage risk.


## Optional OpenRouter fallback (Gemini remains primary)

Add these variables to the main bot service environment (the same `.env` file used for the Telegram bot):

```env
OPENROUTER_API_KEY=your_openrouter_api_key
OPENROUTER_FALLBACK_MODEL=openrouter/free
OPENROUTER_TIMEOUT_MS=60000
```

The bot continues to use `GEMINI_MODEL` first. If Gemini returns a retryable availability/rate-limit/network error (HTTP 408, 425, 429, 500, 502, 503, 504, or recognized transient connection failures), the current conversation request switches to `openrouter/free`. Tool declarations and prior tool results are translated to OpenAI-compatible chat-completions format. Once switched, subsequent model turns for that same request remain on OpenRouter so a multi-step tool call does not jump between providers. The next Telegram request starts again with Gemini.

OpenRouter free routing selects a currently available free model that supports the request's needed features where possible. The actual selected model may vary. Free model availability, rate limits, and tool-call quality are not guaranteed. If OpenRouter also fails, the normal Telegram error handler reports a temporary failure; no tool is re-executed merely because the model provider changed.

This integration also covers independent model requests used for task-plan generation, proactive message generation, and memory extraction. Each separate generation starts with Gemini again.

No database migration, browser-worker deployment, Python-worker deployment, or token rotation is required. Redeploy only the main Telegram bot after copying the updated project files.
