# Phase 3 — Isolated restricted Python worker

Phase 3 adds a separate Python compute service and a `run_python` Gemini tool. The Node
Telegram bot remains Node-only. The Python worker is deployed separately so it can have
its own memory/CPU allocation and can be disabled without taking down the bot.

## What it can do

- Arithmetic, statistics and bounded calculations.
- Transform JSON objects/lists supplied in `data_json`.
- Lists, dictionaries, strings, loops (up to 1,000 items), conditionals and safe functions.
- Return values by assigning `result = ...` or print output.

## Deliberate restrictions

This is a restricted AST interpreter, not a general Python runtime. It does not use
`eval()` or `exec()`, and does not permit imports, file access, network access, shell
commands, package installation, classes, function definitions, attribute access, or
unbounded `while` loops. It caps code/input at 6,000 characters, execution at 5,000
interpreter steps, each loop at 1,000 items, and output at 12,000 characters. It is
intended for calculations and data transformations, not arbitrary Python applications.

## Deploy the worker as its own service

1. Generate a long random shared secret in PowerShell:

   ```powershell
   $token = ([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))
   $token
   ```

2. Create a file named `.env.python` in the project root containing:

   ```text
   PYTHON_WORKER_TOKEN=PASTE_THE_GENERATED_TOKEN_HERE
   ```

   Do not commit or share this file. It is excluded from the main Docker build context.

3. From the project root, deploy the Python worker directory as a separate always-on service:

   ```powershell
   npx @insforge/cli compute deploy .\python-worker --name telegram-python-worker --region sin --cpu shared-1x --memory 512 --env-file .env.python --always-on
   ```

4. Copy the worker HTTPS endpoint printed by the CLI. Its health endpoint should return
   JSON when opened at `/health`.

5. Add these two variables to the main `telegram-test-bot` service's environment/secrets:

   ```text
   PYTHON_WORKER_URL=https://YOUR-WORKER-ENDPOINT
   PYTHON_WORKER_TOKEN=THE_SAME_GENERATED_TOKEN
   ```

   Also put the same values in your local root `.env` if you deploy the main service with
   `--env-file .env`.

6. Redeploy the existing Node bot service:

   ```powershell
   npx @insforge/cli compute deploy . --name telegram-test-bot --region sin --cpu shared-1x --memory 512 --env-file .env --always-on
   ```

The main bot and Python worker are two independent services. Budget for both services;
this deployment uses up to 512 MB configured memory for each, subject to actual provider
billing and runtime behavior. Keep the worker at one execution at a time initially.

## Test

Local worker tests (Python 3.10+):

```powershell
cd python-worker
python -m unittest -v
cd ..
```

Main bot tests:

```powershell
npm ci
npm test
```

After both services are deployed, message the Telegram bot:

- `Calculate the mean, median and standard deviation of 4, 8, 10, 14, 19.`
- `Use Python to total these expenses: 120, 85, 300, 45.`
- `Use Python to analyze this JSON data: ...` (the model should pass the data in `data_json`).

## Security and operational notes

- The worker requires a bearer token of at least 32 characters. Keep it secret and rotate
  it if exposed.
- Only `/execute` is authenticated; `/health` reveals no secrets.
- The interpreter is intentionally narrow. Unsupported Python syntax should fail closed.
- The worker has no third-party packages and no persistent filesystem storage.
- The bot call has a 20-second timeout. No automatic retry is performed.
- This worker is not suitable for arbitrary user-supplied Python or untrusted package code.
- Do not add `eval`, `exec`, imports, attribute access, subprocess, filesystem or network
  functions to the allowlist without a separate security review and stronger isolation.
