import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

const ACTIVE = new Set(["queued", "starting", "running"]);
const TERMINAL = new Set(["completed", "failed", "cancelled", "needs_review"]);
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const safeText = (value, max = 9000) => String(value ?? "").slice(0, max);

export function selectAgent({ provider = "auto", mode = "implementation", complexity = "medium", previousProvider = "" } = {}) {
  if (["codex", "opencode"].includes(provider)) return provider;
  if (mode === "review") return previousProvider === "codex" ? "opencode" : "codex";
  if (mode === "exploration") return "opencode";
  return complexity === "high" ? "codex" : "opencode";
}

export function normalizeWorkspacePath(value, workspace = "/data/home/workspace") {
  const root = path.posix.resolve(workspace);
  const target = path.posix.resolve(root, String(value || root));
  if (target !== root && !target.startsWith(`${root}/`)) {
    throw new Error(`Agent working directory must be inside ${root}.`);
  }
  return target;
}

export class MultiAgentManager {
  constructor({ db, checked, instabox, workspace = process.env.AGENT_WORKSPACE || "/data/home/workspace", maxConcurrent = Number(process.env.AGENT_MAX_CONCURRENT) || 2, logger = console }) {
    this.db = db;
    this.checked = checked;
    this.instabox = instabox;
    this.workspace = path.posix.resolve(workspace);
    this.maxConcurrent = Math.max(1, Math.min(4, maxConcurrent));
    this.logger = logger;
    this.runnerInstalled = false;
    this.installing = null;
  }

  async assertOwner(chatId) {
    await this.instabox.assertAccess(chatId);
  }

  async installRunner(chatId) {
    if (this.runnerInstalled) return;
    if (this.installing) return this.installing;
    this.installing = (async () => {
      const source = await readFile(new URL("./instabox_agent_runner.py", import.meta.url), "utf8");
      const encoded = Buffer.from(source, "utf8").toString("base64");
      const target = `${this.workspace}/.agent-bridge/runner.py`;
      const chunks = encoded.match(/.{1,5000}/g) || [];
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        const writeExpr = index === 0
          ? `p.write_bytes(base64.b64decode('${chunk}'))`
          : `p.open('ab').write(base64.b64decode('${chunk}'))`;
        const py = `import base64,pathlib; p=pathlib.Path(${JSON.stringify(target)}); p.parent.mkdir(parents=True,exist_ok=True); p.parent.chmod(0o700); ${writeExpr}; p.chmod(0o700); print('runner-chunk-written')`;
        const result = await this.instabox.runCommand({ command: `python3 -c ${shellQuote(py)}`, working_directory: this.workspace }, chatId);
        if (!result.success) throw new Error(result.stderr || result.stdout || "Could not install the InstaBox agent runner.");
      }
      this.runnerInstalled = true;
    })();
    try { await this.installing; } finally { this.installing = null; }
  }

  async activeRows(chatId) {
    return this.checked(await this.db.database.from("agent_delegations")
      .select("id,status,provider,working_directory").eq("chat_id", String(chatId)).order("created_at", { ascending: false }).limit(30), "Load active agent delegations") || [];
  }

  async event(delegationId, chatId, eventType, detail = {}) {
    const safeDetail = { ...detail };
    delete safeDetail.prompt;
    delete safeDetail.api_key;
    this.checked(await this.db.database.from("agent_execution_events").insert([{
      delegation_id: delegationId, chat_id: String(chatId), event_type: eventType,
      detail: safeDetail,
    }]), "Record agent execution event");
  }

  async start({ chatId, objective, provider = "auto", mode = "implementation", complexity = "medium", workingDirectory, taskId = null, stepId = null, sessionId = null, parentDelegationId = null, previousProvider = "" } = {}) {
    await this.assertOwner(chatId);
    let prompt = String(objective || "").trim();
    if (!prompt || prompt.length > 7000) throw new Error("Agent instructions must contain 1–7,000 characters.");
    if (!new Set(["implementation", "review", "exploration"]).has(mode)) throw new Error("Unsupported agent mode.");
    if (!new Set(["low", "medium", "high"]).has(complexity)) throw new Error("Unsupported task complexity.");
    const cwd = normalizeWorkspacePath(workingDirectory || this.workspace, this.workspace);
    const selectedProvider = selectAgent({ provider, mode, complexity, previousProvider: previousProvider || (provider === "auto" ? "" : provider) });
    if (mode === "review") prompt = `INDEPENDENT READ-ONLY REVIEW. Do not edit, write, patch, commit, or otherwise modify any files. Inspect the existing workspace changes, compare them with the task requirements, run safe read-only checks where useful, and report concrete findings with file paths and line references. If you cannot verify something, say so.\n\n${prompt}`;
    if (mode === "exploration") prompt = `READ-ONLY REPOSITORY EXPLORATION. Do not modify files. Inspect the repository and report evidence-based findings.\n\n${prompt}`;
    if (prompt.length > 7000) throw new Error("The expanded agent prompt exceeds 7,000 characters.");
    const activeRows = (await this.activeRows(chatId)).filter((row) => ACTIVE.has(row.status));
    if (activeRows.length >= this.maxConcurrent) throw new Error(`Agent concurrency limit reached (${activeRows.length}/${this.maxConcurrent}). Wait for an active agent or increase AGENT_MAX_CONCURRENT.`);
    if (activeRows.some((row) => {
      const existing = path.posix.resolve(row.working_directory || this.workspace);
      return existing === cwd || existing.startsWith(`${cwd}/`) || cwd.startsWith(`${existing}/`);
    })) {
      throw new Error(`Another agent is already working in or below ${cwd}. Wait for it to finish before starting an overlapping workspace run.`);
    }

    await this.installRunner(chatId);
    const id = randomUUID();
    const runDir = `${this.workspace}/.agent-bridge/runs/${id}`;
    const promptPath = `${runDir}/prompt.txt`;
    const statusPath = `${runDir}/status.json`;
    const logPath = `${runDir}/agent.log`;
    const encodedPrompt = Buffer.from(prompt, "utf8").toString("base64");
    const py = `import base64,pathlib; p=pathlib.Path(${JSON.stringify(promptPath)}); p.parent.mkdir(parents=True,exist_ok=True); p.parent.chmod(0o700); p.write_bytes(base64.b64decode('${encodedPrompt}')); p.chmod(0o600); print('prompt-saved')`;
    const saved = await this.instabox.runCommand({ command: `python3 -c ${shellQuote(py)}`, working_directory: cwd }, chatId);
    if (!saved.success) throw new Error(saved.stderr || saved.stdout || "Could not stage the agent prompt on InstaBox.");

    const rows = this.checked(await this.db.database.from("agent_delegations").insert([{
      id, chat_id: String(chatId), task_id: taskId, step_id: stepId, parent_delegation_id: parentDelegationId,
      provider: selectedProvider, mode, complexity, status: "queued", working_directory: cwd,
      prompt_sha256: createHash("sha256").update(prompt).digest("hex"),
      status_path: statusPath, log_path: logPath, session_id: sessionId,
      attempt_count: sessionId ? 1 : 0,
    }]).select("id,status,provider"), "Create agent delegation") || [];
    if (!rows[0]) throw new Error("Agent delegation record was not created.");

    const runnerCommand = [
      "setsid", "python3", `${this.workspace}/.agent-bridge/runner.py`,
      "--provider", selectedProvider,
      "--run-id", id,
      "--cwd", cwd,
      "--workspace", this.workspace,
      "--prompt-file", promptPath,
      "--status-file", statusPath,
      "--log-file", logPath,
      "--mode", mode,
      "--timeout-seconds", String(Number(process.env.AGENT_RUN_TIMEOUT_SECONDS) || 21600),
      ...(sessionId ? ["--session-id", sessionId] : []),
    ].map(shellQuote).join(" ");

    let startedJob = null;
    try {
      startedJob = await this.instabox.startBackground({
        name: `agent-${selectedProvider}-${id.slice(0, 8)}`,
        command: runnerCommand,
        working_directory: cwd,
        run_as_root: false,
      }, chatId);
      const job = startedJob;
      this.checked(await this.db.database.from("agent_delegations").update({
        status: "running", instabox_job_id: job.job_id, pid: job.pid,
        started_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq("id", id).eq("chat_id", String(chatId)), "Start delegated agent");
      if (taskId && stepId) {
        this.checked(await this.db.database.from("agent_task_steps").update({
          status: "waiting_agent", delegation_id: id, last_error: null, updated_at: new Date().toISOString(),
        }).eq("id", stepId).eq("task_id", taskId), "Link task step to delegated agent");
      }
      await this.event(id, chatId, "delegation.started", { provider: selectedProvider, mode, task_id: taskId, step_id: stepId, job_id: job.job_id });
      if (taskId) {
        await this.db.database.from("agent_checkpoints").insert([{
          task_id: taskId, delegation_id: id, chat_id: String(chatId), checkpoint_type: "agent_started",
          summary: `Started ${selectedProvider} ${mode} run in ${cwd}.`,
          metadata: { provider: selectedProvider, mode, step_id: stepId, job_id: job.job_id },
        }]);
      }
      return { success: true, delegation_id: id, provider: selectedProvider, mode, status: "running", job_id: job.job_id, pid: job.pid, task_id: taskId, step_id: stepId, working_directory: cwd, message: `Started ${selectedProvider} on InstaBox. The coordinator will monitor this execution and continue the task after verified completion.` };
    } catch (error) {
      if (startedJob?.job_id) await this.instabox.stopJob({ job_id: startedJob.job_id }, chatId).catch(() => {});
      await this.db.database.from("agent_delegations").update({ status: "failed", last_error: safeText(error.message, 1500), finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id);
      await this.event(id, chatId, "delegation.start_failed", { error: safeText(error.message, 500) }).catch(() => {});
      throw error;
    }
  }

  async get(id, chatId) {
    const rows = this.checked(await this.db.database.from("agent_delegations").select("*")
      .eq("id", id).eq("chat_id", String(chatId)).limit(1), "Load agent delegation") || [];
    if (!rows[0]) throw new Error("Agent delegation not found or not owned by this Telegram account.");
    return rows[0];
  }

  async refresh({ id, chatId }) {
    await this.assertOwner(chatId);
    const row = await this.get(id, chatId);
    if (TERMINAL.has(row.status)) return this.present(row);

    // A machine-state read does not wake a paused VM. Only inspect runner files when it is active.
    const machine = await this.instabox.machineStatus(chatId);
    const machineInfo = machine.machine || {};
    const machineState = String(machineInfo.state || machineInfo.status || machineInfo.power_state || "").toLowerCase();
    if (/(paused|suspend|stopped|sleep)/.test(machineState)) {
      return { ...this.present(row), status: "waiting_for_vm", machine_state: machineState, message: "InstaBox is paused. The delegation remains saved; /agentresume or /instaboxstart will wake the VM." };
    }

    const py = `import json,pathlib; p=pathlib.Path(${JSON.stringify(row.status_path)}); print(json.dumps(json.loads(p.read_text()) if p.exists() else {'status':'starting'}))`;
    const result = await this.instabox.runCommand({ command: `python3 -c ${shellQuote(py)}`, working_directory: row.working_directory }, chatId);
    if (!result.success) throw new Error(result.stderr || result.stdout || "Could not read agent runner status.");
    let remote = {};
    try { remote = JSON.parse(result.stdout.trim().split("\n").at(-1)); } catch { remote = { status: "running" }; }
    let status = new Set(["starting", "running", "completed", "failed", "cancelled"]).has(remote.status) ? remote.status : "running";
    if (["starting", "running"].includes(status) && row.instabox_job_id) {
      const processState = await this.instabox.jobStatus({ job_id: row.instabox_job_id }, chatId).catch(() => null);
      if (processState && processState.status !== "running") {
        status = "failed";
        remote.error = remote.error || "The detached InstaBox runner exited before writing a terminal status.";
      }
    }
    const update = {
      status, session_id: remote.session_id || row.session_id || null,
      pid: remote.child_pid || row.pid || null,
      output_summary: safeText(remote.summary, 9000),
      last_error: remote.error ? safeText(remote.error, 2000) : null,
      exit_code: Number.isInteger(remote.exit_code) ? remote.exit_code : null,
      updated_at: new Date().toISOString(),
      ...(TERMINAL.has(status) ? { finished_at: new Date().toISOString() } : {}),
    };
    this.checked(await this.db.database.from("agent_delegations").update(update).eq("id", id).eq("chat_id", String(chatId)), "Update agent delegation status");
    if (TERMINAL.has(status) && status !== row.status) {
      await this.event(id, chatId, `delegation.${status}`, { exit_code: update.exit_code, session_id: update.session_id });
      if (row.task_id) {
        await this.db.database.from("agent_checkpoints").insert([{
          task_id: row.task_id, delegation_id: id, chat_id: String(chatId), checkpoint_type: `agent_${status}`,
          summary: safeText(update.output_summary || update.last_error || `Agent run ${status}.`, 4000),
          metadata: { provider: row.provider, exit_code: update.exit_code, session_id: update.session_id },
        }]);
      }
    }
    return this.present({ ...row, ...update });
  }

  present(row) {
    return {
      success: true, delegation_id: row.id, provider: row.provider, mode: row.mode,
      status: row.status, session_id: row.session_id || null, job_id: row.instabox_job_id || null,
      pid: row.pid || null, exit_code: row.exit_code ?? null,
      working_directory: row.working_directory,
      output: safeText(row.output_summary, 9000), error: row.last_error || null,
      task_id: row.task_id || null, step_id: row.step_id || null,
      created_at: row.created_at, updated_at: row.updated_at,
    };
  }

  async continueRun({ id, chatId, instruction }) {
    const previous = await this.get(id, chatId);
    const text = String(instruction || "Continue the existing task from the current workspace state. Inspect your prior work and remaining requirements before making changes.").trim();
    // Explicit resume replaces a stale or paused runner so two CLI processes never edit the same tree.
    if (previous.instabox_job_id && !["completed", "failed", "cancelled"].includes(previous.status)) {
      await this.instabox.stopJob({ job_id: previous.instabox_job_id }, chatId).catch((error) => {
        this.logger.warn?.("Could not stop prior agent process before resume:", error.message);
      });
      await this.db.database.from("agent_delegations").update({ status: "needs_review", last_error: "Superseded by an explicit continuation run.", finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", previous.id).eq("chat_id", String(chatId));
    }
    return this.start({
      chatId, objective: text, provider: previous.provider, mode: previous.mode,
      complexity: previous.complexity, workingDirectory: previous.working_directory,
      taskId: previous.task_id, stepId: previous.step_id,
      sessionId: previous.session_id || null, parentDelegationId: previous.id,
    });
  }

  async cancel({ id, chatId }) {
    await this.assertOwner(chatId);
    const row = await this.get(id, chatId);
    if (row.instabox_job_id && !["completed", "failed", "cancelled"].includes(row.status)) {
      await this.instabox.stopJob({ job_id: row.instabox_job_id }, chatId);
    }
    this.checked(await this.db.database.from("agent_delegations").update({ status: "cancelled", finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id).eq("chat_id", String(chatId)), "Cancel agent delegation");
    if (row.task_id && row.step_id) {
      await this.db.database.from("agent_task_steps").update({ status: "needs_review", last_error: "Delegated agent run was cancelled by the owner.", updated_at: new Date().toISOString() }).eq("id", row.step_id).eq("task_id", row.task_id);
      await this.db.database.from("agent_tasks").update({ status: "needs_review", lease_until: null, last_error: "Delegated agent run was cancelled by the owner.", updated_at: new Date().toISOString() }).eq("id", row.task_id);
    }
    await this.event(id, chatId, "delegation.cancelled");
    return { success: true, delegation_id: id, status: "cancelled" };
  }

  async list(chatId, limit = 10) {
    await this.assertOwner(chatId);
    const rows = this.checked(await this.db.database.from("agent_delegations").select("id,provider,mode,status,task_id,working_directory,instabox_job_id,session_id,created_at,updated_at,exit_code")
      .eq("chat_id", String(chatId)).order("created_at", { ascending: false }).limit(Math.max(1, Math.min(20, Number(limit) || 10))), "List agent delegations") || [];
    return rows;
  }

  async diagnostics(chatId) {
    await this.assertOwner(chatId);
    const result = await this.instabox.runCommand({
      command: `printf 'USER='; whoami; printf 'HOME=%s\n' \"$HOME\"; printf 'WORKSPACE='; test -d ${shellQuote(this.workspace)} && echo present || echo missing; printf 'CODEX='; command -v codex || true; printf 'CODEX_AUTH='; codex login status >/dev/null 2>&1 && echo authenticated || echo unavailable; printf 'OPENCODE='; command -v opencode || true; printf 'OPENCODE_MODELS='; opencode models 2>&1 | head -n 8 || true; printf 'SETSID='; command -v setsid || true; printf 'GIT='; git --version 2>/dev/null || true`,
      working_directory: this.workspace,
    }, chatId);
    return { success: result.success, output: safeText(result.stdout + (result.stderr ? `\n${result.stderr}` : ""), 4000), note: "CLI checks run as the same InstaBox user that executes delegated jobs. No credentials are displayed." };
  }
}
