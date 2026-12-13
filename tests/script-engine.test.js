import test from "node:test";
import assert from "node:assert/strict";
import { validateBrowserActions } from "../agent/script-engine.js";

test("browser actions accept supported selector operations", () => {
  const actions = validateBrowserActions([
    { type: "wait_for_selector", selector: "main" },
    { type: "extract_text", selector: "main" },
  ]);
  assert.equal(actions.length, 2);
});

test("browser actions reject unsupported arbitrary execution", () => {
  assert.throws(() => validateBrowserActions([{ type: "evaluate", value: "alert(1)" }]), /unsupported type/i);
});

test("browser actions reject unbounded action lists", () => {
  assert.throws(() => validateBrowserActions(Array.from({ length: 21 }, () => ({ type: "click", selector: "button" }))), /1–20/);
});

test("scheduled browser monitors reject mutating actions", async () => {
  const { validateBrowserActions: validate } = await import("../agent/script-engine.js");
  assert.throws(() => validate([{ type: "click", selector: "button" }], { readOnly: true }), /read-only/i);
});

test("automation finish schedules bounded transient retries", async () => {
  const writes = [];
  const db = { database: { from() { return {
    update(values) { writes.push(values); return this; },
    eq() { return this; },
    then(resolve) { resolve({ data: [], error: null }); },
  }; } } };
  const { ScriptEngine } = await import("../agent/script-engine.js");
  const engine = new ScriptEngine({ db, checked: r => { if (r.error) throw Error(r.error.message); return r.data; } });
  const script = { id: "s1", run_count: 0, failure_count: 0, schedule_type: "interval", interval_minutes: 60, status: "running", max_runs: null };
  const result = await engine.finish(script, { status: "failed", error: "HTTP 503", retryAfterMinutes: 5 });
  assert.equal(result.status, "active");
  assert.equal(writes[0].failure_count, 1);
  assert.ok(writes[0].next_run_at);
});
