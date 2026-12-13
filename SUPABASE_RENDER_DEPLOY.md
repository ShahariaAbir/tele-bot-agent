# Supabase + Render deployment

## What changed
- Replaced `@insforge/sdk` with `@supabase/supabase-js` while retaining the existing query interface used by all feature modules.
- Added Supabase baseline tables for the core bot features missing from the supplied migration directory.
- Added a complete ordered SQL installer (`supabase/002_full_feature_schema.sql`) and kept the original phase migrations.
- Added a Render Blueprint for the persistent Telegram background worker and isolated Python/browser web workers.
- Added Supabase startup connectivity/schema validation.

## 1. Supabase setup
1. Create a Supabase project.
2. Open SQL Editor and run `supabase/002_full_feature_schema.sql` from this repository. This installer creates the base tables and applies migrations 002-016 in order.
3. If the vector extension is unavailable in your project, the migration may stop at the pgvector section (012). Enable the `vector` extension in Supabase Database → Extensions and rerun the vector SQL, or skip that section; RAG retains keyword search fallback.
4. Copy Project URL and the service-role/secret key from Project Settings → API. Never expose this key in client-side code or Git.

## 2. Render setup
1. Push this repository to a private GitHub repository.
2. In Render choose New → Blueprint and select the repository. Render reads `render.yaml`.
3. Enter the secret values prompted for the main bot and workers. Set `PYTHON_WORKER_TOKEN` and `BROWSER_WORKER_TOKEN` to strong random values; use the same values on the corresponding worker and main bot services.
4. Set optional provider credentials (`SENSENOVA_API_KEY`, `OPENROUTER_API_KEY`, `TAVILY_API_KEY`) as needed.
5. Keep the Telegram bot as a paid Background Worker (Starter or higher); do not use a free web service for a 24/7 polling bot.
6. Deploy all services. Confirm the bot worker logs show `Database connected` and `running with Supabase`.

## 3. First-run checks
- Send `/start`, then `/provider` and `/provider test gemini`.
- Test `/provider test sensenova` after adding its API key.
- Test reminders, recurring reminders, `/task`, `/agent`, `/rag` and document ingestion.
- Test Python and browser automations after worker URLs/tokens are configured.

## Important operational notes
- Render workers restart during deploys and infrastructure maintenance. The bot's reminders, tasks, settings and RAG content are persisted in Supabase; the in-memory chat history is intentionally ephemeral.
- Run only one active Telegram polling instance per bot token. Scaling the bot worker horizontally will cause Telegram polling conflicts and duplicate scheduler execution. Keep instance count at one.
- The main bot requires a paid always-on Render worker. The two isolated worker services also consume separate Render resources; deploy only if those features are required.
- The uploaded archive did not include a historical InsForge schema export or production database dump. The baseline schema is reconstructed from the code's table/column usage; if you have existing user data, export/import it separately before switching. This deployment does not migrate existing InsForge records automatically.
