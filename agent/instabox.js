import { randomUUID } from "node:crypto";

const API_BASE = (process.env.INSTABOX_API_BASE || "https://api.instabox.sh").replace(/\/$/, "");
const API_KEY = process.env.INSTABOX_API_KEY || "";
const MACHINE_ID = process.env.INSTABOX_MACHINE_ID || "";
const JOB_DIR = "/data/agent-jobs";
const MAX_COMMAND_CHARS = 12_000;
const MAX_OUTPUT_CHARS = 14_000;
const MAX_SYNC_TIMEOUT_MS = 110_000;

export const INSTABOX_DECLARATIONS = [
  {
    name: "instabox_machine_status",
    description: "Check the configured InstaBox VM state and resource details. A status read does not intentionally keep the machine awake.",
    parametersJsonSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "instabox_wake_machine",
    description: "Start/resume the owner's InstaBox VM when it is paused, suspended or stopped, and wait until it is running and ready. Use this when the owner asks to turn on, start, wake or resume the machine. It does nothing if the VM is already running. Commands and background jobs also wake the VM automatically, so call this only for an explicit wake request.",
    parametersJsonSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "instabox_shutdown_machine",
    description: "Shut down the owner's InstaBox VM on explicit request only. mode=pause (default) suspends it: memory, running programs and files are kept and a later start resumes where it left off. mode=stop is a full shutdown: running programs and bot background jobs end, files are kept, and the next start boots fresh. Never call this on your own initiative or to save resources; only when the owner clearly asks to pause/shut down/stop the machine. Prefer pause unless the owner says stop or shut down fully.",
    parametersJsonSchema: { type: "object", properties: { mode: { type: "string", enum: ["pause", "stop"] } }, additionalProperties: false },
  },
  {
    name: "instabox_run_command",
    description: "Run a shell command on the user's own InstaBox Linux VM. Use this for system packages, apt/pip/npm installs, Git, builds, tests, files, scripts and OS-level work. The VM may wake because this is a real job. Privileged system operations must use the structured instabox_admin_action broker; arbitrary sudo shell execution is disabled. Keep commands focused, never expose secrets, and do not perform destructive disk/account/security actions. Long-running servers, watchers and daemons MUST use instabox_start_background instead. Working directory defaults to /data/home. Max command 12,000 chars; execution budget 110 seconds.",
    parametersJsonSchema: {
      type: "object", additionalProperties: false,
      properties: {
        command: { type: "string", minLength: 1, maxLength: MAX_COMMAND_CHARS },
        working_directory: { type: "string", maxLength: 500 },
      }, required: ["command"],
    },
  },
  {
    name: "instabox_start_background",
    description: "Start a persistent background process on the user's own InstaBox VM, such as a server, worker, monitor, watcher or long-running script. It is detached from the API request, logs and PID are saved on /data, and a persistent job record is stored. Packages may be installed first with instabox_run_command. Do not use this to generate artificial activity or keep the VM awake; the VM may naturally auto-pause when idle.",
    parametersJsonSchema: {
      type: "object", additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: 80 },
        command: { type: "string", minLength: 1, maxLength: MAX_COMMAND_CHARS },
        working_directory: { type: "string", maxLength: 500 },
      }, required: ["name", "command"],
    },
  },
  {
    name: "instabox_list_background_jobs",
    description: "List background processes started and tracked by this bot on the configured InstaBox machine.",
    parametersJsonSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20 } }, additionalProperties: false },
  },
  {
    name: "instabox_background_job_status",
    description: "Check whether one bot-managed InstaBox background job is running and return its recent log output.",
    parametersJsonSchema: { type: "object", properties: { job_id: { type: "string", minLength: 1, maxLength: 80 } }, required: ["job_id"], additionalProperties: false },
  },
  {
    name: "instabox_stop_background_job",
    description: "Stop only a background process previously created and recorded by this bot. It cannot stop arbitrary machine processes.",
    parametersJsonSchema: { type: "object", properties: { job_id: { type: "string", minLength: 1, maxLength: 80 } }, required: ["job_id"], additionalProperties: false },
  },
];

const WAKE_TIMEOUT_MS = Math.max(15_000, Number(process.env.INSTABOX_WAKE_TIMEOUT_MS) || 120_000);
const RUNNING_CACHE_MS = 20_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Normalise the many shapes a machine payload can take into { state, ready }. */
export function machineState(payload) {
  const m = payload?.machine || payload || {};
  const state = String(m.state || m.status || m.power_state || "").toLowerCase();
  const ready = m.runtime?.ready;
  return { state, ready: ready === undefined ? undefined : Boolean(ready) };
}
const NEEDS_START = /(paus|suspend|stop|sleep|hibernat|halt|off|exited)/;
const IS_RUNNING = /^(running|active|started|ready|online)$/;

const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const cleanText = (value, max = MAX_OUTPUT_CHARS) => String(value ?? "").slice(0, max);
const redact = (value) => String(value || "")
  .replace(/(\bBearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, "$1[REDACTED]")
  .replace(/(\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|secret|client_secret)\b\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");

function rootWrap(command, runAsRoot) {
  if (!runAsRoot) return `bash -lc ${shellQuote(command)}`;
  return `if [ "$(id -u)" -eq 0 ]; then bash -lc ${shellQuote(command)}; else sudo -n bash -lc ${shellQuote(command)}; fi`;
}

function normalizeExecResult(payload, rawText, status) {
  if (payload && typeof payload === "object") {
    const stdout = payload.stdout ?? payload.output ?? payload.result?.stdout ?? "";
    const stderr = payload.stderr ?? payload.result?.stderr ?? "";
    const exitCode = payload.exitCode ?? payload.exit_code ?? payload.code ?? payload.result?.exitCode ?? 0;
    return { stdout: cleanText(stdout), stderr: cleanText(stderr), exit_code: Number(exitCode), truncated: Boolean(payload.truncated), oom_killed: Boolean(payload.oomKilled) };
  }
  return { stdout: cleanText(rawText), stderr: "", exit_code: status >= 400 ? status : 0, truncated: false };
}

export class InstaBoxAgent {
  constructor({ db, checked, isOwner, logger = console }) {
    this.db = db; this.checked = checked; this.isOwner = isOwner; this.logger = logger;
    this.runningUntil = 0; this.wakeInFlight = null;
  }

  configured() {
    return Boolean(API_KEY && MACHINE_ID);
  }

  async assertAccess(chatId) {
    if (!this.configured()) throw new Error("InstaBox is not configured. Add INSTABOX_API_KEY and INSTABOX_MACHINE_ID to the main bot .env, then redeploy.");
    if (!(await this.isOwner(chatId))) throw new Error("InstaBox execution is restricted to the linked Telegram owner.");
  }

  async request(path, { method = "GET", body, idempotency = false, timeoutMs = 25_000 } = {}) {
    const headers = { Authorization: `Bearer ${API_KEY}`, Accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotency) headers["Idempotency-Key"] = randomUUID();
    let response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`InstaBox API connection failed: ${String(error?.message || error).slice(0, 240)}`);
    }
    const raw = await response.text();
    let data;
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = null; }
    if (!response.ok) {
      const detail = data?.error?.message || data?.message || data?.error || raw || `HTTP ${response.status}`;
      throw new Error(`InstaBox API ${response.status}: ${String(detail).slice(0, 500)}`);
    }
    return { data, raw, status: response.status };
  }

  async readMachine() {
    const { data } = await this.request(`/v1/machines/${encodeURIComponent(MACHINE_ID)}`, { idempotency: true });
    return data?.machine || data || {};
  }

  /**
   * Turn the VM on if it is paused/suspended/stopped and wait until it is running.
   * Uses POST /v1/machines/{id}/start, which resumes a paused VM or boots a stopped one.
   * Safe to call repeatedly: concurrent callers share one wake attempt.
   */
  async wakeMachine(chatId, { timeoutMs = WAKE_TIMEOUT_MS } = {}) {
    await this.assertAccess(chatId);
    return this.#wakeShared(timeoutMs);
  }

  #wakeShared(timeoutMs = WAKE_TIMEOUT_MS) {
    if (!this.wakeInFlight) this.wakeInFlight = this.#wake(timeoutMs).finally(() => { this.wakeInFlight = null; });
    return this.wakeInFlight;
  }

  async #wake(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    const started = Date.now();
    let info = machineState(await this.readMachine());
    const isUp = (i) => IS_RUNNING.test(i.state) && i.ready !== false;
    if (isUp(info)) { this.runningUntil = Date.now() + RUNNING_CACHE_MS; return { success: true, was: info.state, state: info.state, started: false, waited_ms: 0 }; }
    const was = info.state || "unknown";
    let operationId = null;
    if (NEEDS_START.test(info.state) || !info.state) {
      const { data } = await this.request(`/v1/machines/${encodeURIComponent(MACHINE_ID)}/start`, { method: "POST", idempotency: true, timeoutMs: 30_000 });
      operationId = data?.id || data?.operation?.id || data?.operationId || null;
    } // otherwise it is already queued/starting: just wait for it
    if (operationId) await this.#waitOperation(operationId, deadline);
    while (Date.now() < deadline) {
      info = machineState(await this.readMachine());
      if (isUp(info)) { this.runningUntil = Date.now() + RUNNING_CACHE_MS; return { success: true, was, state: info.state, started: true, waited_ms: Date.now() - started }; }
      await sleep(3000);
    }
    throw new Error(`InstaBox machine is still "${info.state || "unknown"}" after ${Math.round(timeoutMs / 1000)}s. It may need more time; try /instaboxstart again in a minute.`);
  }

  async #waitOperation(operationId, deadline) {
    while (Date.now() < deadline) {
      const left = Math.max(1, Math.min(25, Math.floor((deadline - Date.now()) / 1000)));
      let op;
      try { op = (await this.request(`/v1/operations/${encodeURIComponent(operationId)}?wait=${left}s`, { timeoutMs: (left + 10) * 1000 })).data; }
      catch (error) { this.logger.warn?.("InstaBox operation poll failed:", error.message); return; }
      const opState = String(op?.state || op?.status || "").toLowerCase();
      if (/(fail|error|cancel)/.test(opState)) throw new Error(`InstaBox operation failed: ${String(op?.error?.message || op?.error || opState).slice(0, 300)}`);
      if (/(succeed|complete|done)/.test(opState)) return;
    }
  }

  /**
   * Explicit shutdown. mode "pause" → POST /suspend (keeps memory/programs).
   * mode "stop" → POST /stop (full shutdown; a paused VM is stopped with discardMemory).
   */
  async shutdownMachine(chatId, { mode = "pause", timeoutMs = 90_000 } = {}) {
    await this.assertAccess(chatId);
    if (!["pause", "stop"].includes(mode)) throw new Error('mode must be "pause" or "stop".');
    const deadline = Date.now() + timeoutMs;
    const id = encodeURIComponent(MACHINE_ID);
    const wantState = mode === "pause" ? /paus|suspend/ : /stop/;
    let info = machineState(await this.readMachine());
    const was = info.state || "unknown";
    if (wantState.test(info.state) || (mode === "pause" && /stop/.test(info.state))) {
      this.runningUntil = 0;
      return { success: true, was, state: info.state, changed: false };
    }
    let stoppedJobs = 0;
    if (mode === "stop") {
      // Full stop ends every process, including this bot's detached jobs.
      try {
        const rows = this.checked(await this.db.database.from("instabox_agent_jobs").select("id").eq("chat_id", String(chatId)).eq("status", "running"), "List running InstaBox jobs") || [];
        stoppedJobs = rows.length;
      } catch { /* informational only */ }
    }
    const path = `/v1/machines/${id}/${mode === "pause" ? "suspend" : "stop"}`;
    const body = mode === "stop" && /paus|suspend/.test(info.state) ? { discardMemory: true } : undefined;
    let operationId = null;
    for (let attempt = 0; ; attempt++) {
      try {
        const { data } = await this.request(path, { method: "POST", idempotency: true, timeoutMs: 30_000, ...(body ? { body } : {}) });
        operationId = data?.id || data?.operation?.id || data?.operationId || null;
        break;
      } catch (error) {
        // A just-paused VM is still saving its state; the API answers 409 and asks for a retry.
        if (/ 409:/.test(error.message) && attempt < 4 && Date.now() + 20_000 < deadline) { await sleep(15_000); continue; }
        throw error;
      }
    }
    this.runningUntil = 0;
    if (operationId) await this.#waitOperation(operationId, deadline);
    while (Date.now() < deadline) {
      info = machineState(await this.readMachine());
      if (wantState.test(info.state) || (mode === "pause" && /stop/.test(info.state))) {
        if (mode === "stop" && stoppedJobs) {
          await this.db.database.from("instabox_agent_jobs").update({ status: "stopped", last_error: "InstaBox VM was stopped.", finished_at: new Date().toISOString() }).eq("chat_id", String(chatId)).eq("status", "running");
        }
        return { success: true, was, state: info.state, changed: true, mode, ended_background_jobs: stoppedJobs };
      }
      await sleep(3000);
    }
    throw new Error(`InstaBox is still "${info.state || "unknown"}" after ${Math.round(timeoutMs / 1000)}s. Check /instaboxstatus in a minute.`);
  }

  /** Called before real work. Wakes the VM if needed; never blocks work if the state read itself fails. */
  async ensureRunning() {
    if (process.env.INSTABOX_AUTO_WAKE === "false") return;
    if (Date.now() < this.runningUntil) return;
    let info;
    try { info = machineState(await this.readMachine()); }
    catch (error) { this.logger.warn?.("InstaBox state check failed; trying the command anyway:", error.message); return; }
    if (IS_RUNNING.test(info.state) && info.ready !== false) { this.runningUntil = Date.now() + RUNNING_CACHE_MS; return; }
    await this.#wakeShared();
  }

  async exec(command, { timeoutMs = MAX_SYNC_TIMEOUT_MS, wake = true } = {}) {
    if (wake) await this.ensureRunning();
    const result = await this.request(`/v1/machines/${encodeURIComponent(MACHINE_ID)}/exec`, {
      method: "POST", body: { cmd: command }, timeoutMs,
    });
    return normalizeExecResult(result.data, result.raw, result.status);
  }

  async runCommand(args, chatId) {
    await this.assertAccess(chatId);
    const command = String(args.command || "").trim();
    if (!command || command.length > MAX_COMMAND_CHARS) throw new Error(`Command must be 1–${MAX_COMMAND_CHARS} characters.`);
    const cwd = String(args.working_directory || "/data/home").trim();
    if (!cwd.startsWith("/")) throw new Error("working_directory must be an absolute path inside the machine.");
    if (/\0|\n/.test(cwd)) throw new Error("Invalid working directory.");
    if (/(\brm\s+-rf\b|\bmkfs(?:\.\w+)?\b|\bdd\s+if=|\bshutdown\b|\bpoweroff\b|\breboot\b|\buserdel\b|\bgroupdel\b|\bpasswd\b|\bvisudo\b)/i.test(command)) {
      throw new Error("Blocked high-impact destructive or account/security command. Ask the owner for a safer, narrowly scoped operation.");
    }
    const script = `mkdir -p ${shellQuote(cwd)} && cd ${shellQuote(cwd)} && ${command}`;
    if (args.run_as_root) throw new Error("Direct root shell execution is disabled. Use the structured administrator action broker.");
    const wrapped = rootWrap(script, false);
    const result = await this.exec(wrapped);
    return { success: result.exit_code === 0, ...result, command_preview: redact(command).slice(0, 180), working_directory: cwd };
  }

  async createJobRow({ id, chatId, name, cwd, runAsRoot }) {
    const rows = this.checked(await this.db.database.from("instabox_agent_jobs").insert([{
      id, chat_id: String(chatId), name: name.slice(0, 80), status: "starting",
      working_directory: cwd, run_as_root: runAsRoot, log_path: `${JOB_DIR}/${id}.log`,
    }]).select("id, name, status"), "Create InstaBox background job record") || [];
    return rows[0];
  }

  async startBackground(args, chatId) {
    await this.assertAccess(chatId);
    const name = String(args.name || "").trim();
    const command = String(args.command || "").trim();
    const cwd = String(args.working_directory || "/data/home").trim();
    if (!name || name.length > 80 || !command || command.length > MAX_COMMAND_CHARS) throw new Error("Provide a short job name and a command up to 12,000 characters.");
    if (!cwd.startsWith("/") || /\0|\n/.test(cwd)) throw new Error("working_directory must be an absolute path.");
    const id = randomUUID();
    const logPath = `${JOB_DIR}/${id}.log`;
    const pidPath = `${JOB_DIR}/${id}.pid`;
    if (args.run_as_root) throw new Error("Root background shells are disabled. Use the structured administrator action broker.");
    const runAsRoot = false;
    await this.createJobRow({ id, chatId, name, cwd, runAsRoot });
    const jobScript = `mkdir -p ${shellQuote(JOB_DIR)} ${shellQuote(cwd)} && cd ${shellQuote(cwd)} && nohup bash -lc ${shellQuote(command)} >> ${shellQuote(logPath)} 2>&1 < /dev/null & pid=$!; echo "$pid" > ${shellQuote(pidPath)}; printf '%s\\n' "$pid"`;
    try {
      const started = await this.exec(rootWrap(jobScript, runAsRoot));
      if (started.exit_code !== 0) throw new Error(started.stderr || started.stdout || `start command exited ${started.exit_code}`);
      const pid = Number(started.stdout.trim().split(/\s+/).filter(Boolean).at(-1));
      if (!Number.isInteger(pid) || pid <= 1) throw new Error("InstaBox did not return a valid background PID.");
      this.checked(await this.db.database.from("instabox_agent_jobs").update({ pid, status: "running", started_at: new Date().toISOString() }).eq("id", id).eq("chat_id", String(chatId)), "Update InstaBox background job");
      return { success: true, job_id: id, name, pid, status: "running", log_path: logPath, message: "Started detached on the InstaBox VM. It may naturally pause after inactivity; a later real command wakes it." };
    } catch (error) {
      await this.db.database.from("instabox_agent_jobs").update({ status: "failed", last_error: redact(error.message).slice(0, 500), finished_at: new Date().toISOString() }).eq("id", id).eq("chat_id", String(chatId));
      throw error;
    }
  }

  async getJob(jobId, chatId) {
    const rows = this.checked(await this.db.database.from("instabox_agent_jobs").select("*").eq("id", jobId).eq("chat_id", String(chatId)).limit(1), "Load InstaBox job") || [];
    if (!rows[0]) throw new Error("Background job not found. Only jobs created by this bot can be managed.");
    return rows[0];
  }

  async jobStatus(args, chatId) {
    await this.assertAccess(chatId);
    const job = await this.getJob(String(args.job_id || ""), chatId);
    if (!job.pid) return { success: true, job_id: job.id, name: job.name, status: job.status, last_error: job.last_error || null };
    const checkCmd = `if kill -0 ${Number(job.pid)} 2>/dev/null; then echo RUNNING; else echo STOPPED; fi; tail -n 35 ${shellQuote(job.log_path) } 2>/dev/null || true`;
    const result = await this.exec(rootWrap(checkCmd, Boolean(job.run_as_root)));
    const lines = result.stdout.split("\n");
    const alive = lines.shift()?.trim() === "RUNNING";
    const status = alive ? "running" : (job.status === "stopped" ? "stopped" : "completed_or_exited");
    if (!alive && job.status === "running") await this.db.database.from("instabox_agent_jobs").update({ status, finished_at: new Date().toISOString() }).eq("id", job.id).eq("chat_id", String(chatId));
    return { success: true, job_id: job.id, name: job.name, pid: job.pid, status, recent_log: cleanText(lines.join("\n"), 7000) };
  }

  async listJobs(args, chatId) {
    await this.assertAccess(chatId);
    const limit = Math.max(1, Math.min(20, Number(args.limit) || 10));
    const rows = this.checked(await this.db.database.from("instabox_agent_jobs").select("id, name, status, pid, working_directory, created_at, started_at, finished_at, last_error")
      .eq("chat_id", String(chatId)).order("created_at", { ascending: false }).limit(limit), "List InstaBox jobs") || [];
    return { success: true, jobs: rows };
  }

  async stopJob(args, chatId) {
    await this.assertAccess(chatId);
    const job = await this.getJob(String(args.job_id || ""), chatId);
    if (!job.pid) throw new Error("This job has no recorded PID and cannot be stopped safely.");
    const stopCmd = `if kill -0 ${Number(job.pid)} 2>/dev/null; then kill -TERM -- -${Number(job.pid)} 2>/dev/null || kill -TERM ${Number(job.pid)}; echo STOP_SIGNAL_SENT; else echo ALREADY_EXITED; fi`;
    const result = await this.exec(rootWrap(stopCmd, Boolean(job.run_as_root)));
    if (result.exit_code !== 0) throw new Error(result.stderr || "Could not signal the tracked process.");
    await this.db.database.from("instabox_agent_jobs").update({ status: "stopped", finished_at: new Date().toISOString() }).eq("id", job.id).eq("chat_id", String(chatId));
    return { success: true, job_id: job.id, name: job.name, result: result.stdout.trim() || "Stop signal sent", status: "stopped" };
  }

  async machineStatus(chatId) {
    await this.assertAccess(chatId);
    const { data } = await this.request(`/v1/machines/${encodeURIComponent(MACHINE_ID)}`, { idempotency: true });
    return { success: true, machine: data?.machine || data, note: "This status read does not send an artificial keep-alive request." };
  }

  async execute(name, args, chatId) {
    switch (name) {
      case "instabox_machine_status": return this.machineStatus(chatId);
      case "instabox_wake_machine": return this.wakeMachine(chatId);
      case "instabox_shutdown_machine": return this.shutdownMachine(chatId, { mode: args?.mode === "stop" ? "stop" : "pause" });
      case "instabox_run_command": return this.runCommand(args, chatId);
      case "instabox_start_background": return this.startBackground(args, chatId);
      case "instabox_list_background_jobs": return this.listJobs(args, chatId);
      case "instabox_background_job_status": return this.jobStatus(args, chatId);
      case "instabox_stop_background_job": return this.stopJob(args, chatId);
      default: return undefined;
    }
  }
}
