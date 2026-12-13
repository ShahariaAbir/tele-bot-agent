import { executeToolBatch } from "../tools/executor.js";

const envInt = (name, fallback, min, max) => {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

/**
 * Bounded Gemini function-calling loop.
 * It preserves the existing Gemini content protocol and delegates actual execution
 * to the existing executeAgentTool switch through the injected executeTool callback.
 */
export async function runFunctionCallingLoop({
  gemini,
  model,
  contents,
  generationConfig,
  registry,
  executeTool,
  onToolCall,
  onToolEvent,
  generateContent,
}) {
  const maxRounds = envInt("AGENT_MAX_TOOL_ROUNDS", 6, 1, 20);
  const maxCalls = envInt("AGENT_MAX_TOOL_CALLS", 16, 1, 100);
  const timeoutMs = envInt("AGENT_TOOL_TIMEOUT_MS", 30_000, 1_000, 180_000);
  const parallelism = envInt("AGENT_TOOL_PARALLELISM", 2, 1, 4);

  let response;
  let totalCalls = 0;

  for (let round = 0; round < maxRounds; round += 1) {
    const generate = generateContent || ((params) => gemini.models.generateContent(params));
    response = await generate({
      model,
      contents,
      config: generationConfig,
    });

    const calls = response.functionCalls || [];
    if (!calls.length) break;

    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) contents.push(modelContent);

    const permittedCalls = [];
    const budgetResponses = [];

    for (const call of calls) {
      onToolCall?.(call);
      if (totalCalls >= maxCalls) {
        budgetResponses.push({
          functionResponse: {
            name: call.name,
            ...(call.id ? { id: call.id } : {}),
            response: {
              output: {
                success: false,
                error: `Task tool-call budget exhausted (${maxCalls}).`,
              },
            },
          },
        });
      } else {
        permittedCalls.push(call);
        totalCalls += 1;
      }
    }

    const outputs = await executeToolBatch(permittedCalls, {
      registry,
      executeTool,
      timeoutMs,
      parallelism,
      onToolEvent: (event) => {
        if (process.env.AGENT_TOOL_LOGS === "true") {
          // Deliberately omit arguments and outputs to avoid logging personal data/secrets.
          console.log(JSON.stringify({ component: "agent-tool", ...event }));
        }
        onToolEvent?.(event);
      },
    });

    const functionResponses = permittedCalls.map((call, index) => ({
      functionResponse: {
        name: call.name,
        ...(call.id ? { id: call.id } : {}),
        response: { output: outputs[index] },
      },
    }));

    contents.push({
      role: "user",
      parts: [...functionResponses, ...budgetResponses],
    });
  }

  return { response, contents, totalCalls };
}
