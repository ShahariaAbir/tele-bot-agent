import test from "node:test";
import assert from "node:assert/strict";
import { chooseResponseEngine, MultiEngineRouter } from "../agent/multi-engine-router.js";

test("auto routes short chat and actions to coordinator cloud path", () => {
  assert.equal(chooseResponseEngine("hi").engine, "cloud");
  assert.equal(chooseResponseEngine("Remind me tomorrow to call mom").engine, "cloud");
});
test("auto routes complex engineering to Codex and analysis to OpenCode", () => {
  assert.equal(chooseResponseEngine("Build and debug a Python application").engine, "codex");
  assert.equal(chooseResponseEngine("Analyze this complicated strategy in depth").engine, "opencode");
});
test("router returns cloud path when no VM delegation is selected", async () => {
  const router = new MultiEngineRouter({ manager: {}, workspace: "/tmp/work", mode: "cloud" });
  const result = await router.generate({ chatId: 1, userText: "hello" });
  assert.equal(result.handled, false);
});
test("CLI response prompt cannot perform tools or external actions", async () => {
  let captured;
  const manager = {
    async start(args) { captured = args; return { delegation_id: "test-id" }; },
    async refresh() { return { status: "completed", output: "A useful answer." }; },
  };
  const router = new MultiEngineRouter({ manager, workspace: "/workspace", mode: "vm", pollMs: 1, timeoutMs: 100 });
  const result = await router.generate({ chatId: 1, userText: "Explain a complex topic" });
  assert.equal(result.handled, true);
  assert.match(captured.objective, /do not edit files, run commands, install packages/);
  assert.equal(captured.mode, "exploration");
});
