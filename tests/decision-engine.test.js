import test from "node:test";
import assert from "node:assert/strict";
import { classifyRequestMode } from "../agent/decision-engine.js";

test("routes casual chat directly", () => {
  assert.equal(classifyRequestMode("hey!").mode, "direct");
});

test("flags persistent multi-stage project requests", () => {
  const result = classifyRequestMode("Research and compare several platforms, then prepare a detailed implementation plan and keep monitoring changes every week.");
  assert.equal(result.mode, "background_candidate");
});

test("does not force a background task for a one-step action", () => {
  assert.notEqual(classifyRequestMode("Create a reminder for tomorrow at 9 AM").mode, "background_candidate");
});
