import test from "node:test";
import assert from "node:assert/strict";
import { AgentSupervisor } from "../agent/supervisor.js";

test("supervisor isolates subsystem failures and continues the tick", async () => {
  const calls = [];
  const supervisor = new AgentSupervisor({
    reminders: async () => { calls.push("reminders"); },
    tasks: async () => { calls.push("tasks"); throw new Error("task failure"); },
    automations: async () => { calls.push("automations"); },
    logger: { error() {} },
  });
  await supervisor.tick();
  assert.deepEqual(calls, ["reminders", "tasks", "automations"]);
  assert.match(supervisor.status().last_error, /task failure/);
  assert.equal(supervisor.status().ticks, 1);
});

test("supervisor skips overlapping ticks", async () => {
  let release;
  const supervisor = new AgentSupervisor({ reminders: () => new Promise(resolve => { release = resolve; }) });
  const first = supervisor.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await supervisor.tick(), false);
  release(); await first;
});
