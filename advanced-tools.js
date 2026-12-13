// advanced-tools.js — drop-in "complex function" pack for the Gemini Telegram companion.
// Usage: see integration notes at the bottom of this file.

import { tavily } from "@tavily/core";

const tavilyClient = tavily({ apiKey: process.env.TAVILY_API_KEY });

const str = (v, max = 500) => String(v ?? "").trim().slice(0, max);

// ---------- recurrence helpers ----------
// rule: { type: "daily"|"weekly"|"interval", time: "HH:MM", days: [0-6] (0=Sun), every_minutes: n }
function nextOccurrence(rule, ctx, from = new Date()) {
  const { localParts, localDateTimeToUtc } = ctx;
  if (rule.type === "interval") {
    return new Date(from.getTime() + Math.max(5, Number(rule.every_minutes) || 60) * 60_000);
  }
  const [hh, mm] = (rule.time || "09:00").split(":").map(Number);
  const p = localParts(from);
  for (let offset = 0; offset < 8; offset += 1) {
    const base = new Date(Date.UTC(+p.year, +p.month - 1, +p.day + offset));
    const key = `${base.getUTCFullYear()}-${String(base.getUTCMonth() + 1).padStart(2, "0")}-${String(base.getUTCDate()).padStart(2, "0")}`;
    if (rule.type === "weekly" && !(rule.days || []).includes(base.getUTCDay())) continue;
    const candidate = localDateTimeToUtc(key, hh, mm);
    if (candidate > from) return candidate;
  }
  return null;
}

function validateRule(rule) {
  if (!rule || !["daily", "weekly", "interval"].includes(rule.type)) throw new Error("Repeat type must be daily, weekly or interval.");
  if (rule.type !== "interval" && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(rule.time || "")) throw new Error("Repeat time must be HH:MM (24-hour).");
  if (rule.type === "weekly" && (!Array.isArray(rule.days) || !rule.days.length || rule.days.some((d) => !(d >= 0 && d <= 6)))) {
    throw new Error("Weekly repeats need days as numbers 0-6 (0 = Sunday).");
  }
  if (rule.type === "interval" && !(rule.every_minutes >= 5)) throw new Error("Interval must be at least 5 minutes.");
}

// ---------- tool declarations (append to AGENT_TOOLS[0].functionDeclarations) ----------
export const ADVANCED_DECLARATIONS = [
  {
    name: "web_search",
    description: "Search the live web for current information: news, prices, scores, facts, recent events. Returns an answer plus sources.",
    parametersJsonSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "read_url",
    description: "Open a web page URL and summarize it or answer a question about it.",
    parametersJsonSchema: {
      type: "object",
      properties: { url: { type: "string" }, focus: { type: "string", description: "What to extract or answer. Optional." } },
      required: ["url"],
    },
  },
  {
    name: "run_code",
    description: "Solve math, statistics, unit/currency-free conversions or data-processing tasks by actually executing Python. Use for anything needing exact calculation.",
    parametersJsonSchema: { type: "object", properties: { task: { type: "string", description: "Full description of what to compute, with all numbers." } }, required: ["task"] },
  },
  {
    name: "get_weather",
    description: "Get current weather and a 3-day forecast for a city.",
    parametersJsonSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  },
  {
    name: "schedule_recurring",
    description: "Create a repeating reminder (daily, on certain weekdays, or every N minutes).",
    parametersJsonSchema: {
      type: "object",
      properties: {
        message: { type: "string" },
        repeat_type: { type: "string", enum: ["daily", "weekly", "interval"] },
        time: { type: "string", description: "HH:MM 24-hour local time (daily/weekly)." },
        days: { type: "array", items: { type: "integer" }, description: "Weekdays 0-6, 0 = Sunday (weekly only)." },
        every_minutes: { type: "integer", description: "Minutes between repeats (interval only, min 5)." },
      },
      required: ["message", "repeat_type"],
    },
  },
  {
    name: "schedule_plan",
    description: "Schedule several messages at once, e.g. a study plan, exam countdown, or good-luck + follow-up pair. Max 15 items.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { due_at: { type: "string", description: "Future ISO-8601 with timezone offset." }, message: { type: "string" } },
            required: ["due_at", "message"],
          },
        },
      },
      required: ["items"],
    },
  },
  {
    name: "update_task",
    description: "Change the time or text of one pending task by id (use list_pending_tasks first to get ids).",
    parametersJsonSchema: {
      type: "object",
      properties: { task_id: { type: "string" }, due_at: { type: "string" }, message: { type: "string" } },
      required: ["task_id"],
    },
  },
  {
    name: "cancel_task",
    description: "Cancel one pending task by id.",
    parametersJsonSchema: { type: "object", properties: { task_id: { type: "string" } }, required: ["task_id"] },
  },
  {
    name: "delete_memory",
    description: "Delete one saved memory by id (use list_memories first).",
    parametersJsonSchema: { type: "object", properties: { memory_id: { type: "string" } }, required: ["memory_id"] },
  },
  {
    name: "add_todo",
    description: "Add an item to the user's to-do list.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        due_at: { type: "string", description: "Optional ISO-8601 deadline with offset." },
        priority: { type: "string", enum: ["low", "normal", "high"] },
      },
      required: ["title"],
    },
  },
  {
    name: "list_todos",
    description: "List the user's open to-do items (or completed ones).",
    parametersJsonSchema: { type: "object", properties: { include_done: { type: "boolean" } } },
  },
  {
    name: "complete_todo",
    description: "Mark a to-do item as done by id.",
    parametersJsonSchema: { type: "object", properties: { todo_id: { type: "string" } }, required: ["todo_id"] },
  },
  {
    name: "log_expense",
    description: "Record money the user spent.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        amount: { type: "number" },
        category: { type: "string", description: "food, transport, bills, shopping, health, fun, other..." },
        note: { type: "string" },
      },
      required: ["amount", "category"],
    },
  },
  {
    name: "expense_summary",
    description: "Summarize spending for today, the last 7 days, or this month, grouped by category.",
    parametersJsonSchema: { type: "object", properties: { period: { type: "string", enum: ["today", "week", "month"] } }, required: ["period"] },
  },
  {
    name: "log_habit",
    description: "Check in a habit for today (e.g. drank water, exercised). Creates the habit if new.",
    parametersJsonSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "habit_status",
    description: "Show every habit with current streak and check-ins in the last 7 days.",
    parametersJsonSchema: { type: "object", properties: {} },
  },
  {
    name: "watch_for",
    description: "Monitor something in the background and message the user ONLY when it happens (a price crossing a level, news about a topic, a score, a release). Checks the live web on a schedule, then stops automatically.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        condition: { type: "string", description: "What to watch for, specific enough to check, e.g. 'USD to BDT exchange rate is above 125'." },
        check_every_minutes: { type: "integer", description: "How often to check, 15 to 1440. Default 60." },
        days: { type: "integer", description: "Stop watching after this many days, 1 to 30. Default 7." },
      },
      required: ["condition"],
    },
  },
];

// ---------- executor ----------
// ctx = { db, gemini, generate, MODEL, checked, TIME_ZONE, addTask, formatLocalDateTime, localParts, localDateTimeToUtc, localDateKey }
export async function executeAdvancedTool(name, args, chatId, ctx) {
  const { db, gemini, MODEL, checked, formatLocalDateTime, localDateKey } = ctx;
  // Prefer the bot's retrying Gemini wrapper when it is provided.
  const generate = ctx.generate || ((params) => gemini.models.generateContent(params));

  const parseFuture = (raw) => {
    const s = String(raw || "");
    const d = new Date(s);
    if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d <= new Date()) {
      throw new Error("Time must be a valid future ISO-8601 date-time with timezone offset. Ask the user to clarify.");
    }
    if (d.getTime() > Date.now() + 365 * 86_400_000) throw new Error("Cannot schedule more than a year ahead.");
    return d;
  };

  switch (name) {
    case "web_search": {
      const query = str(args.query, 300);
      if (!query) throw new Error("Empty query.");
      if (!process.env.TAVILY_API_KEY) {
        throw new Error("TAVILY_API_KEY is missing. Add it to your .env file and restart the bot.");
      }

      const r = await tavilyClient.search(query, {
        searchDepth: "advanced",
        maxResults: 6,
        includeAnswer: "advanced",
      });

      const sources = (r.results || []).slice(0, 6).map((item) => ({
        title: str(item.title, 300),
        url: str(item.url, 1000),
        content: str(item.content, 1200),
        score: item.score,
      })).filter((item) => item.url);

      return {
        success: true,
        answer: str(r.answer, 4000) || "Search results retrieved. See the sources below.",
        sources,
        response_time: r.responseTime,
      };
    }

    case "read_url": {
      const url = str(args.url, 500);
      if (!/^https?:\/\//i.test(url)) throw new Error("URL must start with http:// or https://");
      const r = await generate({
        model: MODEL,
        contents: `${args.focus ? str(args.focus, 300) : "Summarize the key points"} — from this page: ${url}`,
        config: { tools: [{ urlContext: {} }], maxOutputTokens: 2500, temperature: 0.2 },
      });
      return { success: true, summary: (r.text || "").slice(0, 3000) };
    }

    case "run_code": {
      const task = str(args.task, 1500);
      if (!task) throw new Error("Empty task.");
      const r = await generate({
        model: MODEL,
        contents: `Use Python to compute this exactly, then state the result clearly:\n${task}`,
        config: { tools: [{ codeExecution: {} }], maxOutputTokens: 2500, temperature: 0 },
      });
      return { success: true, result: (r.text || "").slice(0, 2500) };
    }

    case "get_weather": {
      const city = str(args.city, 80);
      const geo = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`)).json();
      const place = geo.results?.[0];
      if (!place) throw new Error(`Could not find a place called "${city}".`);
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
        `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
        `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3`;
      const w = await (await fetch(url)).json();
      return {
        success: true,
        place: `${place.name}, ${place.country}`,
        now: w.current,
        daily: w.daily,
        note: "weather_code is a WMO code (0 clear, 1-3 cloudy, 45-48 fog, 51-67 rain, 71-77 snow, 80-99 showers/storms).",
      };
    }

    case "schedule_recurring": {
      const rule = { type: args.repeat_type, time: args.time, days: args.days, every_minutes: args.every_minutes };
      validateRule(rule);
      const message = str(args.message, 1500);
      if (!message) throw new Error("Message cannot be empty.");
      const dueAt = nextOccurrence(rule, ctx);
      if (!dueAt) throw new Error("Could not compute the next occurrence.");
      const rows = checked(
        await db.database.from("bot_scheduled_tasks")
          .insert([{ chat_id: chatId, message, due_at: dueAt.toISOString(), status: "pending", repeat_rule: JSON.stringify(rule) }])
          .select("id"),
        "Create recurring task"
      );
      return { success: true, task_id: rows?.[0]?.id, first_run: formatLocalDateTime(dueAt), repeat: rule };
    }

    case "schedule_plan": {
      const items = Array.isArray(args.items) ? args.items.slice(0, 15) : [];
      if (!items.length) throw new Error("No plan items provided.");
      const created = [];
      for (const item of items) {
        const dueAt = parseFuture(item.due_at);
        const message = str(item.message, 1500);
        if (!message) continue;
        const task = await ctx.addTask(chatId, message, dueAt);
        created.push({ task_id: task.id, local_time: formatLocalDateTime(dueAt), message });
      }
      return { success: true, scheduled: created };
    }

    case "update_task": {
      const patch = {};
      if (args.due_at) patch.due_at = parseFuture(args.due_at).toISOString();
      if (args.message) patch.message = str(args.message, 1500);
      if (!Object.keys(patch).length) throw new Error("Nothing to update.");
      const rows = checked(
        await db.database.from("bot_scheduled_tasks").update(patch)
          .eq("id", args.task_id).eq("chat_id", chatId).eq("status", "pending").select("id, due_at"),
        "Update task"
      ) || [];
      if (!rows.length) throw new Error("No pending task with that id.");
      return { success: true, new_time: formatLocalDateTime(new Date(rows[0].due_at)) };
    }

    case "cancel_task": {
      const rows = checked(
        await db.database.from("bot_scheduled_tasks").update({ status: "cancelled" })
          .eq("id", args.task_id).eq("chat_id", chatId).eq("status", "pending").select("id"),
        "Cancel task"
      ) || [];
      if (!rows.length) throw new Error("No pending task with that id.");
      return { success: true };
    }

    case "delete_memory": {
      const rows = checked(
        await db.database.from("bot_memories").delete().eq("id", args.memory_id).eq("chat_id", chatId).select("id"),
        "Delete memory"
      ) || [];
      if (!rows.length) throw new Error("No memory with that id.");
      return { success: true };
    }

    case "add_todo": {
      const title = str(args.title, 200);
      if (!title) throw new Error("Title cannot be empty.");
      const row = { chat_id: chatId, title, priority: args.priority || "normal", done: false };
      if (args.due_at) row.due_at = parseFuture(args.due_at).toISOString();
      const rows = checked(await db.database.from("bot_todos").insert([row]).select("id"), "Add todo");
      return { success: true, todo_id: rows?.[0]?.id, title };
    }

    case "list_todos": {
      let q = db.database.from("bot_todos").select("id, title, priority, due_at, done").eq("chat_id", chatId);
      if (!args.include_done) q = q.eq("done", false);
      const rows = checked(await q.order("created_at", { ascending: true }).limit(40), "List todos") || [];
      return {
        success: true,
        todos: rows.map((t) => ({ id: t.id, title: t.title, priority: t.priority, done: t.done, due: t.due_at ? formatLocalDateTime(new Date(t.due_at)) : null })),
      };
    }

    case "complete_todo": {
      const rows = checked(
        await db.database.from("bot_todos").update({ done: true }).eq("id", args.todo_id).eq("chat_id", chatId).select("id, title"),
        "Complete todo"
      ) || [];
      if (!rows.length) throw new Error("No to-do with that id.");
      return { success: true, completed: rows[0].title };
    }

    case "log_expense": {
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) throw new Error("Amount must be a positive number.");
      checked(
        await db.database.from("bot_expenses").insert([{
          chat_id: chatId, amount, category: str(args.category, 40).toLowerCase() || "other", note: str(args.note, 200),
        }]),
        "Log expense"
      );
      return { success: true, amount, category: args.category };
    }

    case "expense_summary": {
      const now = new Date();
      let since;
      if (args.period === "today") since = ctx.localDateTimeToUtc(localDateKey(now), 0, 0);
      else if (args.period === "month") since = ctx.localDateTimeToUtc(`${localDateKey(now).slice(0, 8)}01`, 0, 0);
      else since = new Date(now.getTime() - 7 * 86_400_000);
      const rows = checked(
        await db.database.from("bot_expenses").select("amount, category").eq("chat_id", chatId).gte("created_at", since.toISOString()),
        "Load expenses"
      ) || [];
      const byCategory = {};
      let total = 0;
      for (const r of rows) {
        const a = Number(r.amount);
        total += a;
        byCategory[r.category] = (byCategory[r.category] || 0) + a;
      }
      return { success: true, period: args.period, total, count: rows.length, by_category: byCategory };
    }

    case "log_habit": {
      const habitName = str(args.name, 60).toLowerCase();
      if (!habitName) throw new Error("Habit name cannot be empty.");
      let habits = checked(await db.database.from("bot_habits").select("id").eq("chat_id", chatId).eq("name", habitName).limit(1), "Find habit") || [];
      if (!habits.length) {
        habits = checked(await db.database.from("bot_habits").insert([{ chat_id: chatId, name: habitName }]).select("id"), "Create habit") || [];
      }
      const habitId = habits[0].id;
      const today = localDateKey();
      const already = checked(
        await db.database.from("bot_habit_logs").select("id").eq("habit_id", habitId).eq("log_date", today).limit(1),
        "Check habit log"
      ) || [];
      if (!already.length) {
        checked(await db.database.from("bot_habit_logs").insert([{ habit_id: habitId, chat_id: chatId, log_date: today }]), "Log habit");
      }
      return { success: true, habit: habitName, already_logged_today: already.length > 0 };
    }

    case "habit_status": {
      const habits = checked(await db.database.from("bot_habits").select("id, name").eq("chat_id", chatId), "Load habits") || [];
      const logs = checked(
        await db.database.from("bot_habit_logs").select("habit_id, log_date").eq("chat_id", chatId).order("log_date", { ascending: false }).limit(400),
        "Load habit logs"
      ) || [];
      const dayKey = (offset) => localDateKey(new Date(Date.now() - offset * 86_400_000));
      const out = habits.map((h) => {
        const days = new Set(logs.filter((l) => l.habit_id === h.id).map((l) => l.log_date));
        let streak = 0;
        let i = days.has(dayKey(0)) ? 0 : 1; // streak is still alive if yesterday was logged
        while (days.has(dayKey(i))) { streak += 1; i += 1; }
        const last7 = Array.from({ length: 7 }, (_, k) => dayKey(k)).filter((d) => days.has(d)).length;
        return { habit: h.name, streak_days: streak, done_last_7_days: last7, done_today: days.has(dayKey(0)) };
      });
      return { success: true, habits: out };
    }

    case "watch_for": {
      const condition = str(args.condition, 300);
      if (!condition) throw new Error("Describe what to watch for.");
      const every = Math.max(15, Math.min(1440, Math.round(Number(args.check_every_minutes) || 60)));
      const days = Math.max(1, Math.min(30, Math.round(Number(args.days) || 7)));

      const active = checked(
        await db.database.from("bot_scheduled_tasks").select("id")
          .eq("chat_id", chatId).eq("status", "pending").like("message", "__WATCH__%"),
        "Count watchers"
      ) || [];
      if (active.length >= 5) throw new Error("You already have 5 active watchers. Cancel one first.");

      const spec = { condition, until: new Date(Date.now() + days * 86_400_000).toISOString() };
      const rule = { type: "interval", every_minutes: every };
      const firstCheck = new Date(Date.now() + 2 * 60_000);
      const rows = checked(
        await db.database.from("bot_scheduled_tasks")
          .insert([{
            chat_id: chatId,
            message: `__WATCH__${JSON.stringify(spec)}`,
            due_at: firstCheck.toISOString(),
            status: "pending",
            repeat_rule: JSON.stringify(rule),
          }])
          .select("id"),
        "Create watcher"
      );
      return {
        success: true,
        task_id: rows?.[0]?.id,
        condition,
        checks_every_minutes: every,
        watching_until: formatLocalDateTime(new Date(spec.until)),
      };
    }

    default:
      return undefined; // not an advanced tool
  }
}

export { nextOccurrence };