import { validateToolArguments } from "./registry.js";

const DEFAULT_PARALLEL_SAFE = new Set([
  "web_search",
  "read_url",
  "get_weather",
  "list_memories",
  "list_pending_tasks",
  "get_settings",
  "list_todos",
  "expense_summary",
  "habit_status",
]);

function errorResult(error, name) {
  return {
    success: false,
    error: error?.message || "Tool execution failed.",
    tool: name,
  };
}

function withTimeout(promise, timeoutMs, name) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Tool "${name}" exceeded ${timeoutMs}ms.`)),
        timeoutMs
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

async function executeOne(call, {
  registry,
  executeTool,
  timeoutMs,
  onToolEvent,
}) {
  const startedAt = Date.now();
  const name = call?.name || "unknown";

  try {
    const definition = registry.get(name);
    if (!definition) throw new Error(`Unknown agent tool: ${name}`);

    const args = call.args ?? {};
    validateToolArguments(definition.schema, args);

    onToolEvent?.({ event: "started", name, startedAt });
    const output = await withTimeout(
      Promise.resolve().then(() => executeTool(name, args)),
      timeoutMs,
      name
    );

    const result = output === undefined
      ? { success: false, error: "Tool returned no result.", tool: name }
      : output;

    onToolEvent?.({
      event: "finished",
      name,
      durationMs: Date.now() - startedAt,
      success: result?.success !== false,
    });
    return result;
  } catch (error) {
    onToolEvent?.({
      event: "failed",
      name,
      durationMs: Date.now() - startedAt,
      error: error?.message || "Unknown error",
    });
    return errorResult(error, name);
  }
}

/**
 * Runs contiguous read-only calls concurrently; all other calls remain ordered.
 * No automatic retries are performed: many existing tools mutate state, and retrying
 * a timed-out mutation could duplicate its side effect.
 */
export async function executeToolBatch(calls, options) {
  const {
    registry,
    parallelism = 3,
    parallelSafe = DEFAULT_PARALLEL_SAFE,
  } = options;

  const results = new Array(calls.length);
  let index = 0;

  while (index < calls.length) {
    const call = calls[index];
    if (parallelSafe.has(call?.name)) {
      const group = [];
      while (index < calls.length && parallelSafe.has(calls[index]?.name)) {
        group.push({ call: calls[index], index });
        index += 1;
      }

      for (let offset = 0; offset < group.length; offset += parallelism) {
        const slice = group.slice(offset, offset + parallelism);
        const values = await Promise.all(
          slice.map(({ call: item }) => executeOne(item, options))
        );
        slice.forEach((entry, i) => { results[entry.index] = values[i]; });
      }
    } else {
      results[index] = await executeOne(call, options);
      index += 1;
    }
  }

  return results;
}
