# SenseNova Telegram Bot — Supabase + Render

This repository is the Supabase-converted version of the uploaded SenseNova Provider project.

**Deployment:** follow [`SUPABASE_RENDER_DEPLOY.md`](SUPABASE_RENDER_DEPLOY.md).

- Render Blueprint: [`render.yaml`](render.yaml)
- Complete Supabase SQL installer: [`supabase/002_full_feature_schema.sql`](supabase/002_full_feature_schema.sql)
- Environment variable reference: [`.env.example`](.env.example)

The bot uses one persistent Render Background Worker for Telegram polling and scheduling. Python and Playwright automation run in separate authenticated Render web services. Keep exactly one bot worker instance per Telegram bot token.

The archive contained application source and SQL feature migrations, but no InsForge database export. The SQL installer creates the schema; it does not transfer existing InsForge records. Export/import existing records separately before switching production traffic.
