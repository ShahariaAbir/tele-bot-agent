/** Single-process supervisor: serializes ticks, catches failures, and exposes a compact heartbeat. */
export class AgentSupervisor {
  constructor({ tasks, automations, reminders, delegations, intervalMs = 30_000, logger = console }) {
    this.tasks = tasks; this.automations = automations; this.reminders = reminders; this.delegations = delegations;
    this.intervalMs = Math.max(10_000, intervalMs); this.logger = logger;
    this.busy = false; this.timer = null; this.lastTickAt = null; this.lastError = null; this.ticks = 0;
  }
  async tick() {
    if (this.busy) return false;
    this.busy = true;
    try {
      // Run subsystems concurrently; each owns its own single-flight lock.
      // A long AI task must not delay reminders or due browser/Python jobs.
      await Promise.all([["reminders", this.reminders], ["tasks", this.tasks], ["automations", this.automations], ["delegations", this.delegations]].map(async ([name, fn]) => {
        try { await fn?.(); }
        catch (error) { this.lastError = `${name}: ${String(error?.message || error).slice(0, 300)}`; this.logger.error?.(`Supervisor ${name} tick failed:`, error); }
      }));
      this.lastTickAt = new Date().toISOString(); this.ticks += 1; return true;
    } finally { this.busy = false; }
  }
  start() { if (this.timer) return; void this.tick(); this.timer = setInterval(() => void this.tick(), this.intervalMs); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  status() { return { running: Boolean(this.timer), busy: this.busy, interval_ms: this.intervalMs, ticks: this.ticks, last_tick_at: this.lastTickAt, last_error: this.lastError }; }
}
