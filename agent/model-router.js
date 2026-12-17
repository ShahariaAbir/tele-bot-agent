import { sharedRequestGovernor } from "./request-governor.js";
const DEFAULT_OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const PROVIDERS = ["gemini", "openrouter", "sensenova", "inferway"];
// Built-in Gemini tools / file parts cannot be expressed in the OpenAI format, so those requests must stay on Gemini.
const GEMINI_ONLY_TOOLS = ["urlContext", "codeExecution", "googleSearch", "googleSearchRetrieval", "googleMaps", "fileSearch"];

export function requiresGemini(params) {
  for (const group of params?.config?.tools || []) for (const key of GEMINI_ONLY_TOOLS) if (group && group[key] !== undefined) return true;
  if (Array.isArray(params?.contents)) {
    for (const item of params.contents) for (const part of item?.parts || []) if (part?.inlineData || part?.fileData) return true;
  }
  return false;
}

// Learned at runtime and shared by every request: does this provider accept tool definitions?
const capabilities = new Map();
export const providerCapabilities = () => Object.fromEntries([...capabilities.entries()]);
export const resetProviderCapabilities = () => capabilities.clear();

/** Which providers are configured, and with which model. Reads the environment. */
export function providerInfo(env = process.env) {
  return {
    gemini: { configured: Boolean(env.GEMINI_API_KEY), model: env.GEMINI_MODEL || "gemini-flash-latest" },
    openrouter: { configured: Boolean(env.OPENROUTER_API_KEY), model: env.OPENROUTER_FALLBACK_MODEL || "openrouter/free" },
    sensenova: { configured: Boolean(env.SENSENOVA_API_KEY), model: env.SENSENOVA_MODEL || "sensenova-6.8-flash-lite", baseUrl: (env.SENSENOVA_BASE_URL || "https://token.sensenova.ai/v1").replace(/\/$/, "") },
    inferway: { configured: Boolean(env.INFERWAY_API_KEY), model: env.INFERWAY_MODEL || "qwen/qwen4-35b-a3b-uncensored", baseUrl: (env.INFERWAY_BASE_URL || "https://api.inferway.ai/v1").replace(/\/$/, "") },
  };
}

function isRetryableProviderError(error) {
  const status = Number(error?.status || error?.statusCode || error?.cause?.status || 0);
  if ([408, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  const code = String(error?.code || error?.cause?.code || "").toUpperCase();
  if (["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT"].includes(code)) return true;
  const message = String(error?.message || "").toLowerCase();
  return /temporar|overload|high demand|unavailable|timed? ?out|socket hang up|fetch failed/.test(message);
}

function systemText(systemInstruction) {
  if (typeof systemInstruction === "string") return systemInstruction;
  if (Array.isArray(systemInstruction?.parts)) {
    return systemInstruction.parts.map((part) => part?.text || "").filter(Boolean).join("\n\n");
  }
  return "";
}

function parseToolArguments(raw) {
  if (raw && typeof raw === "object") return raw;
  try { return JSON.parse(raw || "{}"); }
  catch { return {}; }
}

/** Gemini accepts a bare string or a single content object; the OpenAI format needs a message list. */
function normalizeContents(contents) {
  if (typeof contents === "string") return [{ role: "user", parts: [{ text: contents }] }];
  if (Array.isArray(contents)) return contents.map((item) => (typeof item === "string" ? { role: "user", parts: [{ text: item }] } : item));
  if (contents && typeof contents === "object") return [contents];
  return [];
}

export function geminiContentsToOpenAI(rawContents) {
  const contents = normalizeContents(rawContents);
  const messages = [];
  const callIdsByName = new Map();
  let sequence = 0;

  for (const item of contents || []) {
    const role = item?.role === "model" ? "assistant" : "user";
    const textParts = [];
    const toolCalls = [];
    const toolResponses = [];

    for (const part of item?.parts || []) {
      if (typeof part?.text === "string" && part.text) textParts.push(part.text);
      if (part?.functionCall?.name) {
        const call = part.functionCall;
        const id = call.id || `call_${++sequence}`;
        callIdsByName.set(call.name, id);
        toolCalls.push({
          id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
        });
      }
      if (part?.functionResponse?.name) {
        const response = part.functionResponse;
        const id = response.id || callIdsByName.get(response.name) || `call_${++sequence}`;
        toolResponses.push({
          role: "tool",
          tool_call_id: id,
          content: JSON.stringify(response.response?.output ?? response.response ?? {}),
        });
      }
    }

    if (toolResponses.length) messages.push(...toolResponses);
    if (textParts.length || toolCalls.length) {
      messages.push({
        role,
        ...(textParts.length ? { content: textParts.join("\n") } : { content: null }),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
    }
  }
  return messages;
}

function declarationsFromConfig(config) {
  const declarations = [];
  for (const group of config?.tools || []) {
    for (const declaration of group?.functionDeclarations || []) {
      if (!declaration?.name) continue;
      declarations.push({
        type: "function",
        function: {
          name: declaration.name,
          description: declaration.description || "",
          parameters: declaration.parametersJsonSchema || { type: "object", properties: {} },
        },
      });
    }
  }
  return declarations;
}

function stripThinking(text) {
  return String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function normalizeOpenAIResponse(data, provider, fallbackModel) {
  const choice = data?.choices?.[0] || {};
  const message = choice.message || {};
  const content = typeof message.content === "string" ? stripThinking(message.content) : "";
  const parts = [];
  if (content) parts.push({ text: content });
  const functionCalls = (message.tool_calls || []).map((toolCall) => {
    const call = { id: toolCall.id, name: toolCall.function?.name, args: parseToolArguments(toolCall.function?.arguments) };
    parts.push({ functionCall: call });
    return call;
  }).filter((call) => call.name);

  if (!content && !functionCalls.length && choice.finish_reason === "length") {
    // A reasoning model spent the whole token budget thinking. Treat as a failed attempt so another provider can answer.
    const error = new Error(`${provider} returned no answer (token budget used up by reasoning).`);
    error.provider = provider; error.failover = true;
    throw error;
  }
  return {
    text: content,
    functionCalls,
    candidates: [{ content: { role: "model", parts }, finishReason: choice.finish_reason }],
    usageMetadata: data?.usage ? {
      promptTokenCount: data.usage.prompt_tokens,
      candidatesTokenCount: data.usage.completion_tokens,
      totalTokenCount: data.usage.total_tokens,
    } : undefined,
    providerMetadata: { provider, model: data?.model || fallbackModel },
  };
}

/** One OpenAI-compatible chat-completions call (used for OpenRouter and SenseNova). */
async function callOpenAICompatible({ name, spec, params, fetchImpl }) {
  const config = params.config || {};
  const messages = [];
  const instruction = systemText(config.systemInstruction);
  if (instruction) messages.push({ role: "system", content: instruction });
  messages.push(...geminiContentsToOpenAI(params.contents));

  const body = { model: spec.model, messages, temperature: config.temperature };
  if (config.maxOutputTokens) {
    // max_tokens includes hidden reasoning on some models, so give those extra headroom.
    body.max_tokens = spec.reasoningHeadroom ? Math.min(16_000, Math.max(2048, config.maxOutputTokens * 3)) : config.maxOutputTokens;
  }
  const tools = declarationsFromConfig(config);
  if (tools.length) { body.tools = tools; body.tool_choice = "auto"; }
  if (config.responseMimeType === "application/json") body.response_format = { type: "json_object" };

  const send = async (payload) => {
    const response = await fetchImpl(spec.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${spec.apiKey}`, "Content-Type": "application/json", ...spec.headers },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(spec.timeoutMs),
    });
    const json = await response.json().catch(() => ({}));
    return { response, json };
  };

  let { response, json } = await send(body);
  if (response.status === 400 && body.response_format && /response_format|json_object|json mode/i.test(JSON.stringify(json))) {
    // Provider has no JSON mode: ask again without it (the prompt already asks for JSON).
    const { response_format, ...withoutFormat } = body;
    ({ response, json } = await send(withoutFormat));
  }
  if (!response.ok) {
    const error = new Error(json?.error?.message || json?.message || `${name} returned HTTP ${response.status}.`);
    error.status = response.status; error.provider = name;
    if (tools.length && response.status === 400 && /tool|function/i.test(String(json?.error?.message || json?.message || ""))) {
      error.toolsUnsupported = true; error.failover = true;
    }
    throw error;
  }
  const result = normalizeOpenAIResponse(json, name, spec.model);
  if (tools.length) capabilities.set(name, { ...(capabilities.get(name) || {}), tools: capabilities.get(name)?.tools ?? true });
  return result;
}

/**
 * Request-scoped provider router.
 * - `getPrimaryProvider()` (gemini | openrouter | sensenova | inferway) picks the first provider to try; the owner can change it from Telegram.
 * - After a temporary failure the rest of this request moves down the chain (the other configured providers) so tool turns stay consistent.
 * - Requests that need Gemini-only features (URL reading, code execution, PDFs/images) always stay on Gemini.
 * - Requests with tool definitions skip providers that have been found not to support tools.
 * - `params.provider` forces one provider with no fallback (used by /provider test).
 */
export function createModelRouter({
  gemini, primaryModel,
  openRouterApiKey = process.env.OPENROUTER_API_KEY,
  fallbackModel = process.env.OPENROUTER_FALLBACK_MODEL || "openrouter/free",
  senseNovaApiKey = process.env.SENSENOVA_API_KEY,
  senseNovaModel = process.env.SENSENOVA_MODEL || "sensenova-6.8-flash-lite",
  senseNovaBaseUrl = process.env.SENSENOVA_BASE_URL || "https://token.sensenova.ai/v1",
  inferwayApiKey = process.env.INFERWAY_API_KEY,
  inferwayModel = process.env.INFERWAY_MODEL || "qwen/qwen4-35b-a3b-uncensored",
  inferwayBaseUrl = process.env.INFERWAY_BASE_URL || "https://api.inferway.ai/v1",
  getPrimaryProvider = () => process.env.AI_PRIMARY_PROVIDER || "gemini",
  fetchImpl = fetch, logger = console, onUsage = null, governor = sharedRequestGovernor,
}) {
  const specs = {
    openrouter: {
      apiKey: openRouterApiKey, model: fallbackModel, url: DEFAULT_OPENROUTER_URL,
      headers: { "HTTP-Referer": process.env.OPENROUTER_HTTP_REFERER || "https://telegram-agent.local", "X-OpenRouter-Title": process.env.OPENROUTER_APP_TITLE || "Telegram AI Agent" },
      timeoutMs: Math.max(10_000, Number(process.env.OPENROUTER_TIMEOUT_MS) || 60_000), reasoningHeadroom: false,
    },
    sensenova: {
      apiKey: senseNovaApiKey, model: senseNovaModel, url: `${String(senseNovaBaseUrl).replace(/\/$/, "")}/chat/completions`, headers: {},
      timeoutMs: Math.max(10_000, Number(process.env.SENSENOVA_TIMEOUT_MS) || 90_000), reasoningHeadroom: true,
    },
    // Inferway: OpenAI-compatible. POST {base}/chat/completions with "Authorization: Bearer $INFERWAY_API_KEY".
    // The bot needs the whole reply at once, so requests are sent without "stream": true.
    inferway: {
      apiKey: inferwayApiKey, model: inferwayModel, url: `${String(inferwayBaseUrl).replace(/\/$/, "")}/chat/completions`, headers: {},
      timeoutMs: Math.max(10_000, Number(process.env.INFERWAY_TIMEOUT_MS) || 90_000), reasoningHeadroom: true,
    },
  };
  const available = (name) => (name === "gemini" ? Boolean(gemini?.models?.generateContent) : Boolean(specs[name]?.apiKey));
  const buildChain = () => {
    const wanted = String(getPrimaryProvider?.() || "gemini").toLowerCase();
    const primary = PROVIDERS.includes(wanted) && available(wanted) ? wanted : "gemini";
    return [primary, ...PROVIDERS.filter((name) => name !== primary && available(name))];
  };
  let activeProvider = null;

  return {
    get activeProvider() { return activeProvider || buildChain()[0]; },
    async generateContent(params) {
      return governor.run(async () => {
        const { purpose = "agent", provider: forced, ...requestParams } = params;
        const hasTools = declarationsFromConfig(requestParams.config).length > 0;
        let chain;
        if (forced) {
          if (!PROVIDERS.includes(forced) || !available(forced)) throw new Error(`Provider "${forced}" is not configured.`);
          chain = [forced];
        } else if (requiresGemini(requestParams)) {
          chain = ["gemini"];
        } else {
          chain = buildChain();
          if (hasTools) { const capable = chain.filter((name) => capabilities.get(name)?.tools !== false); chain = capable.length ? capable : ["gemini"]; }
        }
        let index = Math.max(0, chain.indexOf(activeProvider));
        let lastError;
        for (; index < chain.length; index += 1) {
          const name = chain[index];
          try {
            let result; let model;
            if (name === "gemini") {
              model = requestParams.model || primaryModel;
              result = await gemini.models.generateContent({ ...requestParams, model });
            } else {
              model = specs[name].model;
              result = await callOpenAICompatible({ name, spec: specs[name], params: requestParams, fetchImpl });
              model = result.providerMetadata?.model || model;
            }
            activeProvider = name;
            onUsage?.({ provider: name, model, usage: result.usageMetadata, purpose });
            return result;
          } catch (error) {
            lastError = error;
            if (error.toolsUnsupported) { capabilities.set(name, { ...(capabilities.get(name) || {}), tools: false }); logger.warn?.(`${name} rejected tool definitions; tool requests will use another provider.`); }
            const last = index === chain.length - 1;
            if (forced || last || !(isRetryableProviderError(error) || error.failover)) throw error;
            logger.warn?.(`${name} failed (${error?.status || error?.message || "error"}); switching this request to ${chain[index + 1]}.`, { status: error?.status || null });
          }
        }
        throw lastError;
      }, { priority: params.purpose === "chat" ? 0 : params.purpose === "task_step" ? 2 : 5, label: params.purpose || "agent" });
    },
  };
}

export { isRetryableProviderError };
