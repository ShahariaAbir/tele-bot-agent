import test from "node:test";
import assert from "node:assert/strict";
import { RequestGovernor } from "../agent/request-governor.js";
import { compactHistory, capContextText, estimateTextTokens } from "../agent/prompt-optimizer.js";

test("request governor enforces concurrency and resolves queued work", async () => {
  const gate = new RequestGovernor({ concurrency: 1, minIntervalMs: 0, maxQueue: 5, maxRetries: 0 });
  let active = 0, peak = 0;
  const work = () => gate.run(async () => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 8)); active--; return true; });
  const values = await Promise.all([work(), work(), work()]);
  assert.deepEqual(values, [true, true, true]);
  assert.equal(peak, 1);
  assert.equal(gate.snapshot().completed, 3);
});

test("request governor rejects excess queue", async () => {
  const gate = new RequestGovernor({ concurrency: 1, minIntervalMs: 0, maxQueue: 1, maxRetries: 0 });
  let release;
  const first = gate.run(() => new Promise(resolve => { release = resolve; }));
  await new Promise(r => setImmediate(r));
  const second = gate.run(async () => 2);
  await assert.rejects(gate.run(async () => 3), { code: "AI_QUEUE_FULL" });
  release(1);
  assert.equal(await first, 1); assert.equal(await second, 2);
});

test("transient provider errors retry with bounded attempts", async () => {
  const gate = new RequestGovernor({ concurrency: 1, minIntervalMs: 0, maxRetries: 2, baseBackoffMs: 50, jitter: () => 0 });
  let calls = 0;
  const result = await gate.run(async () => { calls++; if (calls < 3) { const e = new Error("overloaded"); e.status = 503; throw e; } return "ok"; });
  assert.equal(result, "ok"); assert.equal(calls, 3); assert.equal(gate.snapshot().retried, 2);
});

test("prompt history keeps newest bounded turns", () => {
  const history = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "model" : "user", parts: [{ text: `turn-${i}` }] }));
  const compacted = compactHistory(history, { maxTurns: 3, maxChars: 100 });
  assert.equal(compacted.length, 6);
  assert.equal(compacted.at(-1).parts[0].text, "turn-11");
});

test("context cap and token estimate are conservative helpers", () => {
  assert.match(capContextText("x".repeat(100), 40), /context truncated/);
  assert.equal(estimateTextTokens("12345678"), 2);
});
