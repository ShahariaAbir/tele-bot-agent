const ACTIVE_STATUSES = new Set(["pending", "running", "paused", "needs_review"]);

export class TaskEngine {
  constructor({ db, checked, leaseMs = 30 * 60_000 }) {
    this.db = db;
    this.checked = checked;
    this.leaseMs = leaseMs;
  }

  async create({ chatId, title, objective, steps }) {
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 8) {
      throw new Error("A task must contain between 1 and 8 steps.");
    }
    const taskRows = this.checked(await this.db.database.from("agent_tasks").insert([{
      chat_id: chatId,
      title: String(title).slice(0, 120),
      objective: String(objective).slice(0, 2000),
      status: "pending",
      current_step: 0,
      total_steps: steps.length,
      next_run_at: new Date().toISOString(),
    }]).select("*"), "Create agent task") || [];
    const task = taskRows[0];
    if (!task?.id) throw new Error("The task was created without a returned ID.");
    try {
      const rows = steps.map((step, index) => ({
        task_id: task.id,
        step_order: index + 1,
        instruction: String(step).trim().slice(0, 2000),
        status: "pending",
      }));
      this.checked(await this.db.database.from("agent_task_steps").insert(rows), "Create task steps");
    } catch (error) {
      await this.db.database.from("agent_tasks").update({ status: "failed", last_error: "Task-step creation failed." }).eq("id", task.id);
      throw error;
    }
    return task;
  }

  async get(taskId, chatId) {
    const rows = this.checked(await this.db.database.from("agent_tasks").select("*")
      .eq("id", taskId).eq("chat_id", chatId).limit(1), "Load agent task") || [];
    if (!rows[0]) return null;
    const steps = this.checked(await this.db.database.from("agent_task_steps").select("*")
      .eq("task_id", taskId).order("step_order", { ascending: true }), "Load task steps") || [];
    return { ...rows[0], steps };
  }

  async list(chatId, limit = 10) {
    return this.checked(await this.db.database.from("agent_tasks").select("id, title, status, current_step, total_steps, created_at, updated_at")
      .eq("chat_id", chatId).order("created_at", { ascending: false }).limit(limit), "List agent tasks") || [];
  }

  async setStatus(taskId, chatId, status) {
    if (!["paused", "pending", "cancelled"].includes(status)) throw new Error("Unsupported task status.");
    const current = await this.get(taskId, chatId);
    if (!current) return null;
    if (["completed", "failed", "cancelled"].includes(current.status)) return current;
    if (status === "pending" && current.status === "needs_review") {
      // Explicit /taskresume is the user's decision to retry the interrupted step.
      await this.db.database.from("agent_task_steps").update({ status: "pending", last_error: null, updated_at: new Date().toISOString() })
        .eq("task_id", taskId).eq("status", "needs_review");
    }
    const rows = this.checked(await this.db.database.from("agent_tasks").update({
      status,
      last_error: status === "pending" ? null : current.last_error,
      lease_until: null,
      ...(status === "pending" ? { next_run_at: new Date().toISOString() } : {}),
      updated_at: new Date().toISOString(),
    }).eq("id", taskId).eq("chat_id", chatId).select("id, status"), "Update agent task") || [];
    if (!rows.length) return null;
    return this.get(taskId, chatId);
  }

  async recoverExpired() {
    const now = new Date().toISOString();
    const expired = this.checked(await this.db.database.from("agent_tasks").select("id")
      .eq("status", "running").lt("lease_until", now).limit(20), "Find expired agent tasks") || [];
    for (const task of expired) {
      // Never replay a step that may have performed a side effect before a process crash.
      await this.db.database.from("agent_task_steps").update({ status: "needs_review", updated_at: now })
        .eq("task_id", task.id).eq("status", "running");
      await this.db.database.from("agent_tasks").update({
        status: "needs_review",
        lease_until: null,
        last_error: "Worker lease expired during execution. Review the interrupted step before resuming.",
        updated_at: now,
      }).eq("id", task.id).eq("status", "running");
    }
    return expired.length;
  }

  async claimNext() {
    const nowIso = new Date().toISOString();
    const rows = this.checked(await this.db.database.from("agent_tasks").select("*")
      .eq("status", "pending").lte("next_run_at", nowIso)
      .order("next_run_at", { ascending: true }).limit(1), "Find due agent task") || [];
    const candidate = rows[0];
    if (!candidate) return null;
    const now = new Date();
    const claimed = this.checked(await this.db.database.from("agent_tasks").update({
      status: "running",
      started_at: candidate.started_at || now.toISOString(),
      lease_until: new Date(now.getTime() + this.leaseMs).toISOString(),
      updated_at: now.toISOString(),
    }).eq("id", candidate.id).eq("status", "pending").select("*"), "Claim agent task") || [];
    return claimed[0] ? { ...claimed[0], first_start: !candidate.started_at } : null;
  }

  async getNextStep(taskId) {
    const rows = this.checked(await this.db.database.from("agent_task_steps").select("*")
      .eq("task_id", taskId).eq("status", "pending")
      .order("step_order", { ascending: true }).limit(1), "Load next task step") || [];
    return rows[0] || null;
  }

  async markStep(stepId, values) {
    this.checked(await this.db.database.from("agent_task_steps").update({
      ...values,
      updated_at: new Date().toISOString(),
    }).eq("id", stepId), "Update task step");
  }

  async checkpoint(taskId, values) {
    this.checked(await this.db.database.from("agent_tasks").update({
      ...values,
      ...(Object.prototype.hasOwnProperty.call(values, "lease_until") ? {} : { lease_until: new Date(Date.now() + this.leaseMs).toISOString() }),
      updated_at: new Date().toISOString(),
    }).eq("id", taskId).eq("status", "running"), "Checkpoint agent task");
  }
}

export function formatTaskStatus(task) {
  const progress = `${task.current_step || 0}/${task.total_steps || 0}`;
  return `#${String(task.id).slice(0, 8)} · ${task.title} · ${task.status} · ${progress}`;
}

export function randomStepDelayMinutes(min = 30, max = 40, random = Math.random) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) {
    throw new Error("Step delay bounds must be positive whole minutes with max >= min.");
  }
  return min + Math.floor(random() * (max - min + 1));
}
