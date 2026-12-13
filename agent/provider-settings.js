import { PROVIDERS } from "./model-router.js";

const KEY = "ai_primary_provider";
const MISSING_TABLE = /(relation .* does not exist|42P01|could not find the table|schema cache)/i;

/**
 * The owner-selected primary AI provider. Cached in memory so the model router can read it synchronously;
 * persisted in public.agent_settings so it survives restarts. Without the table it still works until the next restart.
 */
export class ProviderSettings {
  constructor({ db, checked, defaultProvider = process.env.AI_PRIMARY_PROVIDER || "gemini", ttlMs = 60_000, logger = console }) {
    this.db = db; this.checked = checked; this.logger = logger; this.ttlMs = ttlMs;
    this.value = PROVIDERS.includes(defaultProvider) ? defaultProvider : "gemini";
    this.loadedAt = 0; this.refreshing = false; this.persistent = true;
  }

  /** Synchronous read for the router. Quietly refreshes from the database when stale (so other instances stay in sync). */
  current() {
    if (!this.refreshing && Date.now() - this.loadedAt > this.ttlMs) { this.refreshing = true; this.load().finally(() => { this.refreshing = false; }); }
    return this.value;
  }

  async load() {
    try {
      const rows = this.checked(await this.db.database.from("agent_settings").select("value").eq("key", KEY).limit(1), "Load AI provider setting") || [];
      if (rows[0] && PROVIDERS.includes(rows[0].value)) this.value = rows[0].value;
      this.persistent = true;
    } catch (error) {
      if (MISSING_TABLE.test(String(error.message))) this.persistent = false;
      else this.logger.warn?.("AI provider setting could not be loaded:", String(error.message || error).slice(0, 160));
    }
    this.loadedAt = Date.now();
    return this.value;
  }

  async set(provider) {
    if (!PROVIDERS.includes(provider)) throw new Error(`Choose one of: ${PROVIDERS.join(", ")}.`);
    this.value = provider; this.loadedAt = Date.now();
    try {
      this.checked(await this.db.database.from("agent_settings").upsert([{ key: KEY, value: provider, updated_at: new Date().toISOString() }], { onConflict: "key" }), "Save AI provider setting");
      this.persistent = true;
    } catch (error) {
      if (!MISSING_TABLE.test(String(error.message))) throw error;
      this.persistent = false;
    }
    return { provider, persisted: this.persistent };
  }
}
