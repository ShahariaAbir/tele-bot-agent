# OpenRouter fallback for the Telegram bot

## Provider order

1. Gemini (`GEMINI_MODEL`) is always tried first.
2. If Gemini has a temporary availability, rate-limit, server, or connection failure, the current generation switches to OpenRouter.
3. OpenRouter uses `openrouter/free` by default. The actual free model selected can change between requests.
4. Once a request switches providers, all remaining turns in that request stay on OpenRouter. A new Telegram request starts with Gemini again.

## Main bot environment variables

Add to the existing main bot `.env` file. Do not replace or remove existing environment variables.

```env
OPENROUTER_API_KEY=YOUR_OPENROUTER_API_KEY
OPENROUTER_FALLBACK_MODEL=openrouter/free
OPENROUTER_TIMEOUT_MS=60000
```

Create the key from the OpenRouter dashboard. Never paste it into Telegram or a chat. Keep it only in the private `.env` file / InsForge service secrets.

## Deploy

After copying the contents of this `phase5` folder over the existing project folder, run:

```powershell
npm ci
npm test
npx @insforge/cli compute deploy . --name telegram-test-bot --region sin --cpu shared-1x --memory 512 --env-file .env --always-on
```

No database migration, Python worker redeployment, browser worker redeployment, or worker token rotation is required for this update.

## Test

1. Send a normal Telegram message. It should use Gemini.
2. Check the main bot logs. If Gemini is temporarily unavailable and the fallback is used, the logs show: `Primary model temporarily unavailable; switching this request to OpenRouter fallback.`
3. Try a request that uses a safe read-only tool such as a web search. The fallback path converts the existing tool declarations and tool results to OpenAI-compatible chat-completions format.

This package has automated offline tests for provider switching, sticky fallback during tool turns, tool-schema translation, and response normalization. It has not been live-tested with the user's OpenRouter API key.

## Free-tier note

OpenRouter's free router selects from available free models and filters for request features such as tool calling where possible. Availability and latency vary. Free variants are rate-limited; check the current OpenRouter account limits before relying on it as a high-volume backup.
