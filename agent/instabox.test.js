import test from "node:test";
import assert from "node:assert/strict";

process.env.INSTABOX_API_KEY = "ibk_test_key";
process.env.INSTABOX_MACHINE_ID = "machine-test";
const { InstaBoxAgent } = await import("./instabox.js");

const makeAgent = () => new InstaBoxAgent({
  db: {}, checked: (x) => x?.data,
  isOwner: async () => true,
  logger: { warn() {}, error() {} },
});

test("machine status uses documented machine endpoint and idempotency header", async () => {
  const oldFetch = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, options) => {
    seen = { url, options };
    return new Response(JSON.stringify({ machine: { id: "machine-test", status: "paused" } }), { status: 200 });
  };
  try {
    const result = await makeAgent().machineStatus(123);
    assert.equal(result.machine.status, "paused");
    assert.equal(seen.url, "https://api.instabox.sh/v1/machines/machine-test");
    assert.ok(seen.options.headers["Idempotency-Key"]);
    assert.equal(seen.options.headers.Authorization, "Bearer ibk_test_key");
  } finally { globalThis.fetch = oldFetch; }
});

test("direct root shell execution is rejected in favor of the structured broker", async () => {
  await assert.rejects(
    () => makeAgent().runCommand({ command: "echo ok", working_directory: "/data/home", run_as_root: true }, 123),
    /Direct root shell execution is disabled/,
  );
});

test("high-impact destructive commands are blocked", async () => {
  await assert.rejects(
    () => makeAgent().runCommand({ command: "rm -rf /" }, 123),
    /Blocked high-impact destructive/,
  );
});

test("InstaBox execution is owner-only", async () => {
  const agent = new InstaBoxAgent({ db: {}, checked: (x) => x?.data, isOwner: async () => false });
  await assert.rejects(() => agent.machineStatus(456), /linked Telegram owner/);
});

// ---- wake / start tests -------------------------------------------------
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function mockApi(states, { startStatus = 202, opState = "succeeded" } = {}) {
  const calls = [];
  let started = false; // machine only becomes "running" after /start, like the real API
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const path = url.replace("https://api.instabox.sh", "");
    calls.push(`${method} ${path}`);
    if (path === "/v1/machines/machine-test" && method === "GET") {
      const state = started ? "running" : states[0];
      return json({ machine: { id: "machine-test", state, runtime: { ready: state === "running" } } });
    }
    if (path === "/v1/machines/machine-test/start") {
      assert.ok(options.headers["Idempotency-Key"], "start must send Idempotency-Key");
      started = true;
      return startStatus === 202 ? json({ id: "op1", type: "start", state: "queued" }, 202) : json({ error: { message: "nope" } }, startStatus);
    }
    if (path.startsWith("/v1/operations/op1")) return json({ id: "op1", state: opState });
    if (path === "/v1/machines/machine-test/exec") return json({ stdout: "ok\n", stderr: "", exitCode: 0 });
    throw new Error(`unexpected ${method} ${path}`);
  };
  return calls;
}

test("wakeMachine starts a paused machine and waits until it is running", async () => {
  const oldFetch = globalThis.fetch;
  const calls = mockApi(["paused"]);
  try {
    const result = await makeAgent().wakeMachine(123);
    assert.equal(result.success, true);
    assert.equal(result.started, true);
    assert.equal(result.was, "paused");
    assert.ok(calls.includes("POST /v1/machines/machine-test/start"));
  } finally { globalThis.fetch = oldFetch; }
});

test("wakeMachine does not call start when already running", async () => {
  const oldFetch = globalThis.fetch;
  const calls = mockApi(["running"]);
  try {
    const result = await makeAgent().wakeMachine(123);
    assert.equal(result.started, false);
    assert.ok(!calls.some((c) => c.includes("/start")));
  } finally { globalThis.fetch = oldFetch; }
});

test("wakeMachine surfaces a failed start operation", async () => {
  const oldFetch = globalThis.fetch;
  mockApi(["stopped"], { opState: "failed" });
  try {
    await assert.rejects(() => makeAgent().wakeMachine(123), /operation failed/i);
  } finally { globalThis.fetch = oldFetch; }
});

test("wakeMachine is owner-only", async () => {
  const agent = new InstaBoxAgent({ db: {}, checked: (x) => x?.data, isOwner: async () => false });
  await assert.rejects(() => agent.wakeMachine(456), /linked Telegram owner/);
});

test("running a command auto-wakes a paused machine first", async () => {
  const oldFetch = globalThis.fetch;
  const calls = mockApi(["suspended"]);
  try {
    const result = await makeAgent().runCommand({ command: "echo ok" }, 123);
    assert.equal(result.success, true);
    const startAt = calls.findIndex((c) => c.includes("/start"));
    const execAt = calls.findIndex((c) => c.includes("/exec"));
    assert.ok(startAt >= 0 && execAt > startAt, `start must precede exec: ${calls.join(" | ")}`);
  } finally { globalThis.fetch = oldFetch; }
});

test("machineState normalises state and readiness", async () => {
  const { machineState } = await import("./instabox.js");
  assert.deepEqual(machineState({ machine: { state: "Paused" } }), { state: "paused", ready: undefined });
  assert.deepEqual(machineState({ state: "running", runtime: { ready: true } }), { state: "running", ready: true });
});

function mockLifecycle(initial) {
  let state = initial; const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || "GET"; const path = url.replace("https://api.instabox.sh", "");
    calls.push(`${method} ${path}${options.body ? " " + options.body : ""}`);
    if (path === "/v1/machines/machine-test") return json({ machine: { state } });
    if (path.endsWith("/suspend")) { state = "paused"; return json({ id: "op2", state: "queued" }, 202); }
    if (path.endsWith("/stop")) { state = "stopped"; return json({ id: "op2", state: "queued" }, 202); }
    if (path.startsWith("/v1/operations/op2")) return json({ id: "op2", state: "succeeded" });
    throw new Error(`unexpected ${method} ${path}`);
  };
  return calls;
}

test("shutdownMachine pause calls suspend", async () => {
  const old = globalThis.fetch; const calls = mockLifecycle("running");
  try {
    const r = await makeAgent().shutdownMachine(123, { mode: "pause" });
    assert.equal(r.changed, true); assert.equal(r.state, "paused");
    assert.ok(calls.some((c) => c.startsWith("POST /v1/machines/machine-test/suspend")));
  } finally { globalThis.fetch = old; }
});

test("shutdownMachine stop calls stop, and discards memory when the VM is paused", async () => {
  const old = globalThis.fetch; let calls = mockLifecycle("running");
  try {
    let r = await makeAgent().shutdownMachine(123, { mode: "stop" });
    assert.equal(r.state, "stopped");
    assert.ok(calls.some((c) => c === "POST /v1/machines/machine-test/stop"));
    calls = mockLifecycle("paused");
    r = await makeAgent().shutdownMachine(123, { mode: "stop" });
    assert.ok(calls.some((c) => c.includes("/stop") && c.includes("discardMemory")));
  } finally { globalThis.fetch = old; }
});

test("shutdownMachine is a no-op when already down, and owner-only", async () => {
  const old = globalThis.fetch; const calls = mockLifecycle("paused");
  try {
    const r = await makeAgent().shutdownMachine(123, { mode: "pause" });
    assert.equal(r.changed, false);
    assert.ok(!calls.some((c) => c.startsWith("POST")));
    const agent = new InstaBoxAgent({ db: {}, checked: (x) => x?.data, isOwner: async () => false });
    await assert.rejects(() => agent.shutdownMachine(9), /linked Telegram owner/);
  } finally { globalThis.fetch = old; }
});
