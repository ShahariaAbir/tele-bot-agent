import test from "node:test";
import assert from "node:assert/strict";
import { createToolRegistry, validateToolArguments } from "../tools/registry.js";
import { executeToolBatch } from "../tools/executor.js";

test("registry rejects duplicate tool names", () => {
  const group = { functionDeclarations: [
    { name: "same", parametersJsonSchema: { type: "object", properties: {} } },
    { name: "same", parametersJsonSchema: { type: "object", properties: {} } },
  ] };
  assert.throws(() => createToolRegistry([group]), /Duplicate tool declaration/);
});

test("validates required and typed tool arguments", () => {
  const schema = {
    type: "object",
    properties: { query: { type: "string" }, count: { type: "integer", minimum: 1 } },
    required: ["query"],
  };
  assert.equal(validateToolArguments(schema, { query: "hello", count: 2 }), true);
  assert.throws(() => validateToolArguments(schema, {}), /query is required/);
  assert.throws(() => validateToolArguments(schema, { query: 2 }), /query must be string/);
  assert.throws(() => validateToolArguments(schema, { query: "x", count: 0 }), /at least 1/);
});

test("read-only calls can execute concurrently and results retain call order", async () => {
  const registry = createToolRegistry([{ functionDeclarations: [
    { name: "web_search", parametersJsonSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } },
    { name: "get_weather", parametersJsonSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } },
  ] }]);
  let active = 0;
  let peak = 0;
  const results = await executeToolBatch([
    { name: "web_search", args: { q: "a" } },
    { name: "get_weather", args: { city: "b" } },
  ], {
    registry,
    timeoutMs: 1000,
    parallelism: 2,
    executeTool: async (name) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 30));
      active -= 1;
      return { success: true, name };
    },
  });
  assert.equal(peak, 2);
  assert.deepEqual(results.map(x => x.name), ["web_search", "get_weather"]);
});

test("mutating calls remain sequential", async () => {
  const registry = createToolRegistry([{ functionDeclarations: [
    { name: "add_todo", parametersJsonSchema: { type: "object", properties: {} } },
  ] }]);
  const order = [];
  await executeToolBatch([
    { name: "add_todo", args: {} },
    { name: "add_todo", args: {} },
  ], {
    registry,
    timeoutMs: 1000,
    parallelism: 3,
    executeTool: async () => {
      order.push("start");
      await new Promise(resolve => setTimeout(resolve, 10));
      order.push("end");
      return { success: true };
    },
  });
  assert.deepEqual(order, ["start", "end", "start", "end"]);
});


test("orchestrator completes a Gemini tool-call round trip", async () => {
  const { runFunctionCallingLoop } = await import("../agent/orchestrator.js");
  const registry = createToolRegistry([{ functionDeclarations: [
    { name: "get_weather", parametersJsonSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } },
  ] }]);
  let generation = 0;
  const gemini = { models: { generateContent: async () => {
    generation += 1;
    if (generation === 1) {
      return {
        functionCalls: [{ name: "get_weather", id: "call-1", args: { city: "Dhaka" } }],
        candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "get_weather" } }] } }],
      };
    }
    return { text: "Weather checked." };
  } } };
  const contents = [{ role: "user", parts: [{ text: "Weather in Dhaka?" }] }];
  const result = await runFunctionCallingLoop({
    gemini,
    model: "test-model",
    contents,
    generationConfig: {},
    registry,
    executeTool: async (_name, args) => ({ success: true, city: args.city }),
  });
  assert.equal(result.response.text, "Weather checked.");
  assert.equal(result.totalCalls, 1);
  assert.equal(contents.length, 3);
  assert.equal(contents[2].parts[0].functionResponse.response.output.city, "Dhaka");
});
