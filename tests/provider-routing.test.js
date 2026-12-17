import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createModelRouter, geminiContentsToOpenAI, requiresGemini, resetProviderCapabilities, providerCapabilities, providerInfo } from "../agent/model-router.js";
import { ProviderSettings } from "../agent/provider-settings.js";

beforeEach(() => resetProviderCapabilities());
const quiet = { warn() {}, error() {}, log() {} };
const direct = { run: (fn) => fn() };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (content, extra = {}) => json({ model: "sn-model", choices: [{ message: { content, ...extra }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
const TOOLS = { tools: [{ functionDeclarations: [{ name: "ping", description: "d", parametersJsonSchema: { type: "object", properties: {} } }] }] };

function setup({ primary = "sensenova", geminiImpl, fetchImpl, keys = {} } = {}) {
  const calls = { gemini: 0, urls: [], bodies: [], usage: [] };
  const gemini = { models: { generateContent: async (p) => { calls.gemini += 1; return geminiImpl ? geminiImpl(p) : { text: "from gemini", functionCalls: [] }; } } };
  const router = createModelRouter({
    gemini, primaryModel: "gemini-x", governor: direct, logger: quiet,
    openRouterApiKey: keys.openrouter, senseNovaApiKey: "keys" in arguments[0] ? keys.sensenova : "sn-key",
    senseNovaBaseUrl: "https://token.sensenova.ai/v1", senseNovaModel: "sensenova-6.8-flash-lite",
    getPrimaryProvider: () => primary, onUsage: (e) => calls.usage.push(e),
    fetchImpl: async (url, options) => { calls.urls.push(url); calls.bodies.push(JSON.parse(options.body)); calls.headers = options.headers; return fetchImpl(url, options, calls); },
  });
  return { router, calls };
}

test("string and single-object contents are converted (RAG sends plain strings)", () => {
  assert.deepEqual(geminiContentsToOpenAI("hello"), [{ role: "user", content: "hello" }]);
  assert.equal(geminiContentsToOpenAI({ role: "user", parts: [{ text: "x" }] })[0].content, "x");
  assert.deepEqual(geminiContentsToOpenAI(undefined), []);
});

test("SenseNova as primary: exact URL, bearer key, model, and Gemini is not called", async () => {
  const { router, calls } = setup({ fetchImpl: async () => ok("Hi from SenseNova") });
  const r = await router.generateContent({ contents: "Hello!", config: { systemInstruction: "Be brief", maxOutputTokens: 300, temperature: 0.2 }, purpose: "chat" });
  assert.equal(r.text, "Hi from SenseNova");
  assert.equal(calls.urls[0], "https://token.sensenova.ai/v1/chat/completions");
  assert.equal(calls.headers.Authorization, "Bearer sn-key");
  assert.equal(calls.bodies[0].model, "sensenova-6.8-flash-lite");
  assert.deepEqual(calls.bodies[0].messages.map((m) => m.role), ["system", "user"]);
  assert.ok(calls.bodies[0].max_tokens >= 2048, "reasoning headroom: small limits are raised");
  assert.equal(calls.gemini, 0);
  assert.deepEqual([calls.usage[0].provider, calls.usage[0].model, calls.usage[0].usage.totalTokenCount, calls.usage[0].purpose], ["sensenova", "sn-model", 5, "chat"]);
  assert.equal(router.activeProvider, "sensenova");
});

test("SenseNova outage falls back to Gemini; non-retryable errors do not", async () => {
  let { router, calls } = setup({ fetchImpl: async () => json({ error: { message: "busy" } }, 503) });
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "from gemini");
  assert.equal(router.activeProvider, "gemini");
  ({ router, calls } = setup({ fetchImpl: async () => json({ error: { message: "bad key", type: "authentication_error" } }, 401) }));
  await assert.rejects(() => router.generateContent({ contents: "x", config: {} }), /bad key/);
  assert.equal(calls.gemini, 0);
});

test("primary Gemini with no SenseNova key never calls SenseNova; unconfigured primary falls back to Gemini", async () => {
  let { router, calls } = setup({ primary: "gemini", fetchImpl: async () => ok("no") });
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "from gemini");
  assert.equal(calls.urls.length, 0);
  ({ router, calls } = setup({ primary: "sensenova", keys: { sensenova: "" }, fetchImpl: async () => ok("no") }));
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "from gemini");
  assert.equal(calls.urls.length, 0);
});

test("a provider that rejects tools is learned: tool requests go to Gemini, plain requests stay on SenseNova", async () => {
  const { router, calls } = setup({ fetchImpl: async (_u, _o, c) => (c.bodies.at(-1).tools ? json({ error: { message: "tools is not supported by this model" } }, 400) : ok("plain answer")) });
  const first = await router.generateContent({ contents: "do it", config: TOOLS });
  assert.equal(first.text, "from gemini");
  assert.equal(providerCapabilities().sensenova.tools, false);
  const sentBefore = calls.urls.length;
  await router.generateContent({ contents: "again", config: TOOLS });
  assert.equal(calls.urls.length, sentBefore, "no further attempt with tools on SenseNova");
  const plain = createModelRouter({ gemini: { models: { generateContent: async () => ({ text: "g" }) } }, primaryModel: "g", governor: direct, logger: quiet, senseNovaApiKey: "k", getPrimaryProvider: () => "sensenova", fetchImpl: async () => ok("plain answer") });
  assert.equal((await plain.generateContent({ contents: "hi", config: {} })).text, "plain answer");
});

test("tool calls from SenseNova are returned in Gemini format and mark tools as supported", async () => {
  const { router } = setup({ fetchImpl: async () => json({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "ping", arguments: '{"message":"hello"}' } }] }, finish_reason: "tool_calls" }] }) });
  const r = await router.generateContent({ contents: "ping", config: TOOLS });
  assert.deepEqual(r.functionCalls, [{ id: "c1", name: "ping", args: { message: "hello" } }]);
  assert.equal(providerCapabilities().sensenova.tools, true);
});

test("JSON mode rejection is retried once without response_format", async () => {
  const { router, calls } = setup({ fetchImpl: async (_u, _o, c) => (c.bodies.at(-1).response_format ? json({ error: { message: "response_format is not supported" } }, 400) : ok('{"a":1}')) });
  const r = await router.generateContent({ contents: "json please", config: { responseMimeType: "application/json" } });
  assert.equal(r.text, '{"a":1}');
  assert.equal(calls.bodies.length, 2);
  assert.equal(calls.bodies[1].response_format, undefined);
});

test("reasoning that eats the whole budget fails over instead of returning an empty answer; <think> blocks are stripped", async () => {
  let { router } = setup({ fetchImpl: async () => json({ choices: [{ message: { content: "", reasoning: "thinking…" }, finish_reason: "length" }] }) });
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "from gemini");
  ({ router } = setup({ fetchImpl: async () => ok("<think>secret chain of thought</think>Final answer.") }));
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "Final answer.");
});

test("Gemini-only requests (URL context, code execution, PDFs/images) are pinned to Gemini and never fall back", async () => {
  assert.equal(requiresGemini({ config: { tools: [{ urlContext: {} }] } }), true);
  assert.equal(requiresGemini({ config: { tools: [{ codeExecution: {} }] } }), true);
  assert.equal(requiresGemini({ contents: [{ parts: [{ inlineData: { mimeType: "application/pdf", data: "x" } }] }] }), true);
  assert.equal(requiresGemini({ contents: "plain", config: TOOLS }), false);
  let { router, calls } = setup({ fetchImpl: async () => ok("should not be used") });
  const r = await router.generateContent({ contents: "read this page", config: { tools: [{ urlContext: {} }] } });
  assert.equal(r.text, "from gemini"); assert.equal(calls.urls.length, 0);
  ({ router, calls } = setup({ geminiImpl: () => { const e = new Error("unavailable"); e.status = 503; throw e; }, fetchImpl: async () => ok("hallucinated page summary") }));
  await assert.rejects(() => router.generateContent({ contents: "read this page", config: { tools: [{ urlContext: {} }] } }), /unavailable/);
  assert.equal(calls.urls.length, 0, "no silent fallback that would invent page contents");
});

test("forced provider is tried alone; an unconfigured one is rejected", async () => {
  let { router, calls } = setup({ primary: "gemini", fetchImpl: async () => ok("sn direct") });
  assert.equal((await router.generateContent({ provider: "sensenova", contents: "x", config: {} })).text, "sn direct");
  assert.equal(calls.gemini, 0);
  ({ router } = setup({ fetchImpl: async () => json({ error: { message: "busy" } }, 503) }));
  await assert.rejects(() => router.generateContent({ provider: "sensenova", contents: "x", config: {} }), /busy/);
  await assert.rejects(() => router.generateContent({ provider: "openrouter", contents: "x", config: {} }), /not configured/);
});

test("Inferway as primary: exact URL, bearer key, model, no stream flag, Gemini untouched", async () => {
  const calls = { urls: [], bodies: [], headers: null, gemini: 0 };
  const router = createModelRouter({
    gemini: { models: { generateContent: async () => { calls.gemini += 1; return { text: "from gemini", functionCalls: [] }; } } },
    primaryModel: "gemini-x", governor: direct, logger: quiet,
    inferwayApiKey: "iw-key", getPrimaryProvider: () => "inferway",
    fetchImpl: async (url, options) => { calls.urls.push(url); calls.bodies.push(JSON.parse(options.body)); calls.headers = options.headers; return ok("Hi from Inferway"); },
  });
  const r = await router.generateContent({ contents: "Hello!", config: { maxOutputTokens: 300 }, purpose: "chat" });
  assert.equal(r.text, "Hi from Inferway");
  assert.equal(calls.urls[0], "https://api.inferway.ai/v1/chat/completions");
  assert.equal(calls.headers.Authorization, "Bearer iw-key");
  assert.equal(calls.bodies[0].model, "qwen/qwen4-35b-a3b-uncensored");
  assert.equal(calls.bodies[0].stream, undefined);
  assert.equal(calls.gemini, 0);
  assert.equal(router.activeProvider, "inferway");
});

test("Inferway outage falls back to Gemini; Gemini stays the default when Inferway has no key", async () => {
  const gemini = { models: { generateContent: async () => ({ text: "from gemini", functionCalls: [] }) } };
  let router = createModelRouter({ gemini, primaryModel: "g", governor: direct, logger: quiet, inferwayApiKey: "k", getPrimaryProvider: () => "inferway", fetchImpl: async () => json({ error: { message: "busy" } }, 503) });
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "from gemini");
  let hits = 0;
  router = createModelRouter({ gemini, primaryModel: "g", governor: direct, logger: quiet, inferwayApiKey: "", getPrimaryProvider: () => "inferway", fetchImpl: async () => { hits += 1; return ok("no"); } });
  assert.equal((await router.generateContent({ contents: "x", config: {} })).text, "from gemini");
  assert.equal(hits, 0);
});

test("provider info reflects the environment", () => {
  const info = providerInfo({ GEMINI_API_KEY: "g", SENSENOVA_API_KEY: "s", SENSENOVA_BASE_URL: "https://token.sensenova.cn/v1/" });
  assert.equal(info.gemini.configured, true); assert.equal(info.openrouter.configured, false);
  assert.equal(info.sensenova.baseUrl, "https://token.sensenova.cn/v1");
  assert.equal(info.sensenova.model, "sensenova-6.8-flash-lite");
  const iw = providerInfo({ INFERWAY_API_KEY: "i" }).inferway;
  assert.deepEqual([iw.configured, iw.model, iw.baseUrl], [true, "qwen/qwen4-35b-a3b-uncensored", "https://api.inferway.ai/v1"]);
});

// ---- ProviderSettings ----
function settingsDb({ stored = null, missingTable = false } = {}) {
  const state = { value: stored, upserts: [] };
  const err = { message: 'relation "public.agent_settings" does not exist' };
  const q = { select() { return q; }, eq() { return q; }, limit() { return q; }, then(res) { res(missingTable ? { data: null, error: err } : { data: state.value ? [{ value: state.value }] : [], error: null }); },
    upsert(rows) { state.upserts.push(rows[0]); return { then(res) { res(missingTable ? { data: null, error: err } : { data: null, error: null }); } }; } };
  return { state, db: { database: { from: () => q } } };
}
const checked = (r, op) => { if (r?.error) throw new Error(`${op}: ${r.error.message}`); return r?.data; };

test("provider setting loads, saves and validates", async () => {
  const { db, state } = settingsDb({ stored: "sensenova" });
  const s = new ProviderSettings({ db, checked, defaultProvider: "gemini", logger: quiet });
  assert.equal(s.current(), "gemini");
  await s.load();
  assert.equal(s.current(), "sensenova");
  assert.deepEqual(await s.set("openrouter"), { provider: "openrouter", persisted: true });
  assert.equal(s.current(), "openrouter");
  assert.equal(state.upserts[0].key, "ai_primary_provider");
  await assert.rejects(() => s.set("gpt"), /Choose one of/);
  assert.equal(new ProviderSettings({ db, checked, defaultProvider: "nonsense", logger: quiet }).current(), "gemini");
});

test("without the settings table the choice still works in memory and says it is not persisted", async () => {
  const { db } = settingsDb({ missingTable: true });
  const s = new ProviderSettings({ db, checked, logger: quiet });
  await s.load();
  assert.equal(s.persistent, false);
  assert.deepEqual(await s.set("sensenova"), { provider: "sensenova", persisted: false });
  assert.equal(s.current(), "sensenova");
});
