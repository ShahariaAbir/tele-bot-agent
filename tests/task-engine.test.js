import test from "node:test";
import assert from "node:assert/strict";
import { TaskEngine, formatTaskStatus } from "../agent/task-engine.js";

const checked = (result) => result;

test("task creation rejects empty or oversized plans before database writes", async () => {
  const engine = new TaskEngine({ db: {}, checked });
  await assert.rejects(() => engine.create({ chatId: 1, title: "x", objective: "y", steps: [] }), /between 1 and 8/);
  await assert.rejects(() => engine.create({ chatId: 1, title: "x", objective: "y", steps: Array(9).fill("step") }), /between 1 and 8/);
});

test("task status formatter includes stable short ID and progress", () => {
  const line = formatTaskStatus({ id: "12345678-aaaa-bbbb", title: "Research", status: "running", current_step: 2, total_steps: 4 });
  assert.equal(line, "#12345678 · Research · running · 2/4");
});

test("random step spacing stays inside the configured inclusive range", async () => {
  const { randomStepDelayMinutes } = await import("../agent/task-engine.js");
  assert.equal(randomStepDelayMinutes(30, 40, () => 0), 30);
  assert.equal(randomStepDelayMinutes(30, 40, () => 0.999999), 40);
  assert.equal(randomStepDelayMinutes(30, 40, () => 0.5), 35);
  assert.throws(() => randomStepDelayMinutes(40, 30), /bounds/);
});
