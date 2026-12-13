const TERMINAL = new Set(["completed", "cancelled", "failed"]);

export class ScriptEngine {
  constructor({ db, checked }) { this.db = db; this.checked = checked; }

  async create({ chatId, name, description = "", kind, source = null, inputData = null,
    url = null, actions = null, scheduleType, intervalMinutes = null, startAt = null,
    untilText = null, maxRuns = null, notifyOnMatch = true }) {
    if (!["python", "browser"].includes(kind)) throw new Error("Unsupported automation type.");
    if (!["manual", "once", "interval"].includes(scheduleType)) throw new Error("Unsupported schedule type.");
    const next = scheduleType === "manual" ? null : (startAt || new Date().toISOString());
    const row = {
      chat_id: chatId, name: String(name).trim().slice(0, 80),
      description: String(description).slice(0, 500), kind,
      source, input_data: inputData, target_url: url, browser_actions: actions,
      schedule_type: scheduleType, interval_minutes: intervalMinutes,
      next_run_at: next, until_text: untilText, max_runs: maxRuns,
      run_count: 0, status: "active", notify_on_match: Boolean(notifyOnMatch),
    };
    const rows = this.checked(await this.db.database.from("agent_scripts").insert([row]).select("*"), "Create automation") || [];
    if (!rows[0]?.id) throw new Error("Automation was saved without an ID.");
    return rows[0];
  }

  async list(chatId) {
    return this.checked(await this.db.database.from("agent_scripts")
      .select("id, name, description, kind, schedule_type, interval_minutes, next_run_at, until_text, run_count, max_runs, status, last_run_at, last_result, last_error")
      .eq("chat_id", chatId).order("created_at", { ascending: false }).limit(30), "List automations") || [];
  }

  async get(id, chatId) {
    const rows = this.checked(await this.db.database.from("agent_scripts").select("*")
      .eq("id", id).eq("chat_id", chatId).limit(1), "Get automation") || [];
    return rows[0] || null;
  }

  async updateStatus(id, chatId, status) {
    if (!["active", "paused", "cancelled"].includes(status)) throw new Error("Unsupported automation status.");
    const current = await this.get(id, chatId);
    if (!current) return null;
    if (TERMINAL.has(current.status)) return current;
    const patch = { status, lease_until: null, updated_at: new Date().toISOString() };
    if (status === "active" && current.schedule_type !== "manual") patch.next_run_at = new Date().toISOString();
    const rows = this.checked(await this.db.database.from("agent_scripts").update(patch)
      .eq("id", id).eq("chat_id", chatId).select("*"), "Update automation") || [];
    return rows[0] || null;
  }

  async claimDue() {
    const now = new Date().toISOString();
    const expired = this.checked(await this.db.database.from("agent_scripts").select("id")
      .eq("status", "running").lt("lease_until", now).limit(10), "Find expired automation leases") || [];
    for (const item of expired) {
      await this.db.database.from("agent_scripts").update({ status: "active", next_run_at: now, lease_until: null,
        last_error: "Recovered after a worker restart; this scheduled read-only run will be retried.", updated_at: now })
        .eq("id", item.id).eq("status", "running");
    }
    const candidates = this.checked(await this.db.database.from("agent_scripts").select("*")
      .eq("status", "active").not("next_run_at", "is", null).lte("next_run_at", now)
      .order("next_run_at", { ascending: true }).limit(5), "Find due automations") || [];
    for (const candidate of candidates) {
      const claimed = this.checked(await this.db.database.from("agent_scripts").update({
        status: "running", lease_until: new Date(Date.now() + 5 * 60_000).toISOString(), updated_at: now,
      }).eq("id", candidate.id).eq("status", "active").select("*"), "Claim automation") || [];
      if (claimed[0]) return claimed[0];
    }
    return null;
  }

  async addRun(scriptId, values) {
    const rows = this.checked(await this.db.database.from("agent_script_runs").insert([{
      script_id: scriptId, ...values,
    }]).select("id"), "Record automation run") || [];
    return rows[0] || null;
  }

  async finish(script, { status, output = "", error = null, matched = false, state, keepSchedule = false, retryAfterMinutes = null }) {
    const count = Number(script.run_count || 0) + 1;
    const reachedLimit = script.max_runs != null && count >= Number(script.max_runs);
    const isOnce = script.schedule_type === "once";
    const isManual = script.schedule_type === "manual";
    const retrying = status === "failed" && retryAfterMinutes != null && !reachedLimit && Number(script.failure_count || 0) < 2;
    const isDone = !keepSchedule && (matched || reachedLimit || isOnce || isManual || (status === "failed" && !retrying));
    const nextStatus = keepSchedule ? script.status : (retrying ? "active" : (isDone ? (status === "failed" ? "failed" : "completed") : "active"));
    const nextRun = keepSchedule ? script.next_run_at : (nextStatus === "active"
      ? new Date(Date.now() + (retrying ? Math.max(1, retryAfterMinutes) : Math.max(1, Number(script.interval_minutes || 60))) * 60_000).toISOString()
      : null);
    const patch = {
      status: nextStatus, run_count: count, next_run_at: nextRun, lease_until: null,
      last_run_at: new Date().toISOString(), last_result: String(output).slice(0, 12000),
      last_error: error ? String(error).slice(0, 1500) : null, updated_at: new Date().toISOString(),
      failure_count: retrying ? Number(script.failure_count || 0) + 1 : (status === "success" ? 0 : Number(script.failure_count || 0)),
      ...(state !== undefined ? { input_data: state } : {}),
    };
    this.checked(await this.db.database.from("agent_scripts").update(patch).eq("id", script.id), "Finish automation run");
    return { ...script, ...patch, matched };
  }
}

export function validateBrowserActions(actions, { readOnly = false } = {}) {
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > 20) throw new Error("Provide 1–20 browser actions.");
  const allowed = new Set(["click", "fill", "press", "wait_for_selector", "extract_text", "extract_attribute"]);
  return actions.map((action, i) => {
    if (!action || typeof action !== "object" || !allowed.has(action.type)) throw new Error(`Browser action ${i + 1} has an unsupported type.`);
    if (readOnly && ["click", "fill", "press"].includes(action.type)) throw new Error("Scheduled browser monitors are read-only; click, fill, and press actions are not allowed.");
    const clean = { type: action.type };
    if (action.selector != null) clean.selector = String(action.selector).slice(0, 500);
    if (["click", "fill", "press", "wait_for_selector", "extract_text", "extract_attribute"].includes(action.type) && !clean.selector) throw new Error(`Browser action ${i + 1} requires a selector.`);
    if (action.value != null) clean.value = String(action.value).slice(0, 2000);
    if (action.attribute != null) clean.attribute = String(action.attribute).slice(0, 80);
    return clean;
  });
}
