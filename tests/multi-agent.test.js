import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWorkspacePath, selectAgent } from "../agent/multi-agent.js";

test("smart routing prefers OpenCode for medium implementation", () => {
  assert.equal(selectAgent({ provider: "auto", mode: "implementation", complexity: "medium" }), "opencode");
});

test("smart routing prefers Codex for high-complexity implementation", () => {
  assert.equal(selectAgent({ provider: "auto", mode: "implementation", complexity: "high" }), "codex");
});

test("review routing selects the other agent", () => {
  assert.equal(selectAgent({ provider: "auto", mode: "review", previousProvider: "codex" }), "opencode");
  assert.equal(selectAgent({ provider: "auto", mode: "review", previousProvider: "opencode" }), "codex");
});

test("exploration routes to OpenCode and explicit provider is respected", () => {
  assert.equal(selectAgent({ provider: "auto", mode: "exploration" }), "opencode");
  assert.equal(selectAgent({ provider: "codex", mode: "exploration" }), "codex");
});

test("workspace paths stay within the writable InstaBox home workspace", () => {
  assert.equal(normalizeWorkspacePath("/data/home/workspace/project-a"), "/data/home/workspace/project-a");
  assert.equal(normalizeWorkspacePath("project-a"), "/data/home/workspace/project-a");
  assert.throws(() => normalizeWorkspacePath("../../etc"), /inside \/data\/home\/workspace/);
  assert.throws(() => normalizeWorkspacePath("/tmp"), /inside \/data\/home\/workspace/);
});

class FakeQuery {
  constructor(table) { this.table = table; this.operation = "select"; this.rows = []; this.values = null; }
  select() { return this; }
  insert(rows) { this.operation = "insert"; this.rows = rows; return this; }
  update(values) { this.operation = "update"; this.values = values; return this; }
  eq() { return this; }
  order() { return this; }
  limit() { return this; }
  then(resolve, reject) {
    const data = this.table === "agent_delegations" && this.operation === "insert"
      ? this.rows.map((row) => ({ ...row, status: row.status || "queued" }))
      : [];
    return Promise.resolve({ data, error: null }).then(resolve, reject);
  }
}

import { MultiAgentManager } from "../agent/multi-agent.js";

test("manager stages a persistent delegated run on InstaBox", async () => {
  const calls = { commands: [], starts: [] };
  const db = { database: { from: (table) => new FakeQuery(table) } };
  const instabox = {
    assertAccess: async () => {},
    runCommand: async ({ command }) => { calls.commands.push(command); return { success: true, stdout: "ok", stderr: "" }; },
    startBackground: async (args) => { calls.starts.push(args); return { job_id: "job-1", pid: 1234 }; },
  };
  const manager = new MultiAgentManager({ db, checked: (result) => result.data, instabox, workspace: "/workspace", logger: { warn() {} } });
  const result = await manager.start({ chatId: 123, objective: "Implement a small feature", provider: "auto", complexity: "medium", workingDirectory: "/workspace/project" });
  assert.equal(result.success, true);
  assert.equal(result.provider, "opencode");
  assert.equal(result.status, "running");
  assert.equal(result.job_id, "job-1");
  assert.equal(calls.starts.length, 1);
  assert.ok(calls.commands.length >= 2);
  assert.match(calls.starts[0].command, /runner\.py/);
  assert.match(calls.starts[0].command, /setsid/);
});

test("manager refuses overlapping workspaces", async () => {
  const db = { database: { from: () => ({
    select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return Promise.resolve({ data: [{ id: "active", status: "running", working_directory: "/workspace/repo" }], error: null }); },
  }) } };
  const instabox = { assertAccess: async () => {} };
  const manager = new MultiAgentManager({ db, checked: (result) => result.data, instabox, workspace: "/workspace" });
  await assert.rejects(() => manager.start({ chatId: 1, objective: "Another change", workingDirectory: "/workspace/repo/subdir" }), /overlapping workspace/);
});
