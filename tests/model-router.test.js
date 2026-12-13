import test from "node:test";
import assert from "node:assert/strict";
import { createModelRouter, geminiContentsToOpenAI, isRetryableProviderError } from "../agent/model-router.js";

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

test("translates Gemini history and function responses to OpenAI chat format", () => {
  const messages = geminiContentsToOpenAI([
    { role: "user", parts: [{ text: "Find something" }] },
    { role: "model", parts: [{ functionCall: { id: "call_1", name: "web_search", args: { query: "test" } } }] },
    { role: "user", parts: [{ functionResponse: { id: "call_1", name: "web_search", response: { output: { success: true } } } }] },
  ]);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[1].tool_calls[0].function.name, "web_search");
  assert.equal(messages[2].role, "tool");
  assert.equal(messages[2].tool_call_id, "call_1");
});

test("switches to OpenRouter on Gemini 503 and stays there for later turns", async () => {
  let geminiCalls = 0;
  let openRouterCalls = 0;
  const gemini = { models: { generateContent: async () => {
    geminiCalls += 1;
    const error = new Error("model unavailable");
    error.status = 503;
    throw error;
  } } };
  const router = createModelRouter({
    gemini,
    primaryModel: "gemini-3.5-flash-lite",
    openRouterApiKey: "test-key",
    logger: { warn() {} },
    fetchImpl: async (_url, options) => {
      openRouterCalls += 1;
      const request = JSON.parse(options.body);
      assert.equal(request.model, "openrouter/free");
      return jsonResponse({
        model: "provider/model:free",
        choices: [{ message: { content: "Fallback reply", tool_calls: [] }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      });
    },
  });

  const params = { model: "gemini-3.5-flash-lite", contents: [{ role: "user", parts: [{ text: "Hello" }] }], config: { systemInstruction: "Be helpful" } };
  const first = await router.generateContent(params);
  const second = await router.generateContent(params);
  assert.equal(first.text, "Fallback reply");
  assert.equal(second.text, "Fallback reply");
  assert.equal(router.activeProvider, "openrouter");
  assert.equal(geminiCalls, 1);
  assert.equal(openRouterCalls, 2);
});

test("does not fall back for non-retryable Gemini errors", async () => {
  const gemini = { models: { generateContent: async () => {
    const error = new Error("invalid API key");
    error.status = 401;
    throw error;
  } } };
  let openRouterCalls = 0;
  const router = createModelRouter({
    gemini,
    primaryModel: "gemini-3.5-flash-lite",
    openRouterApiKey: "test-key",
    logger: { warn() {} },
    fetchImpl: async () => { openRouterCalls += 1; return jsonResponse({}); },
  });
  await assert.rejects(() => router.generateContent({ contents: [], config: {} }), /invalid API key/);
  assert.equal(openRouterCalls, 0);
});

test("classifies temporary provider failures", () => {
  assert.equal(isRetryableProviderError({ status: 503 }), true);
  assert.equal(isRetryableProviderError({ status: 401 }), false);
  assert.equal(isRetryableProviderError({ code: "ETIMEDOUT" }), true);
});

test("normalizes OpenRouter tool calls back into Gemini-compatible function calls", async () => {
  let requestBody;
  const router = createModelRouter({
    gemini: { models: { generateContent: async () => { const e = new Error("busy"); e.status = 503; throw e; } } },
    primaryModel: "gemini-3.5-flash-lite",
    openRouterApiKey: "test-key",
    logger: { warn() {} },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonResponse({ choices: [{ message: {
        content: null,
        tool_calls: [{ id: "call_abc", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "weather" }) } }],
      }, finish_reason: "tool_calls" }] });
    },
  });
  const response = await router.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: [{ role: "user", parts: [{ text: "Search for weather" }] }],
    config: {
      tools: [{ functionDeclarations: [{ name: "web_search", description: "Search web", parametersJsonSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }] }],
    },
  });
  assert.equal(requestBody.tools[0].function.name, "web_search");
  assert.equal(response.functionCalls[0].id, "call_abc");
  assert.equal(response.functionCalls[0].args.query, "weather");
  assert.equal(response.candidates[0].content.parts[0].functionCall.name, "web_search");
});
