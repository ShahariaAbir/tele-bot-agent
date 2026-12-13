export class UsageManager {
  constructor({ db, checked, dailyLimit = 300, logger = console }) {
    this.db = db; this.checked = checked; this.dailyLimit = Math.max(1, dailyLimit); this.logger = logger;
  }

  async canStart(chatId) {
    const start = new Date(); start.setUTCHours(0, 0, 0, 0);
    const rows = this.checked(await this.db.database.from("agent_usage_events").select("id")
      .eq("chat_id", String(chatId)).gte("created_at", start.toISOString()).limit(this.dailyLimit + 1), "Check daily AI usage") || [];
    const count = rows.length;
    if (count >= this.dailyLimit) return { allowed: false, used: count, limit: this.dailyLimit };
    return { allowed: true, used: count, limit: this.dailyLimit };
  }

  async record({ chatId = null, provider = "unknown", model = "unknown", promptTokens = 0, completionTokens = 0, totalTokens = 0, purpose = "chat" }) {
    try {
      this.checked(await this.db.database.from("agent_usage_events").insert([{
        chat_id: chatId == null ? null : String(chatId), provider: String(provider).slice(0, 40),
        model: String(model).slice(0, 120), prompt_tokens: Number(promptTokens) || 0,
        completion_tokens: Number(completionTokens) || 0, total_tokens: Number(totalTokens) || 0,
        purpose: String(purpose).slice(0, 40),
      }]), "Record AI usage event");
    } catch (error) { this.logger.warn?.("Usage event could not be recorded:", error?.message || error); }
  }

  async summary(chatId, days = 7) {
    const since = new Date(Date.now() - Math.max(1, Math.min(30, days)) * 86400000).toISOString();
    const rows = this.checked(await this.db.database.from("agent_usage_events")
      .select("provider, model, prompt_tokens, completion_tokens, total_tokens, purpose, created_at")
      .eq("chat_id", String(chatId)).gte("created_at", since).order("created_at", { ascending: false }).limit(500), "Load AI usage summary") || [];
    return rows.reduce((acc, row) => {
      acc.requests += 1; acc.prompt_tokens += Number(row.prompt_tokens || 0);
      acc.completion_tokens += Number(row.completion_tokens || 0); acc.total_tokens += Number(row.total_tokens || 0);
      acc.providers[row.provider] = (acc.providers[row.provider] || 0) + 1;
      return acc;
    }, { requests: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, providers: {} });
  }
}
