import test from "node:test";
import assert from "node:assert/strict";
import { KnowledgeEngine } from "../agent/knowledge-engine.js";

test("knowledge engine filters and ranks notes per chat", async () => {
  const rows = [
    { id: "1", chat_id: 10, category: "workflow", title: "Deploy bot", content: "Use InsForge deploy", tags: ["deploy"] },
    { id: "2", chat_id: 10, category: "failure", title: "Browser issue", content: "Chromium memory", tags: [] },
  ];
  const db = { database: { from() {
    let category = null;
    const q = {
      select() { return q; }, eq(key, value) { if (key === "chat_id") q.owner = value; if (key === "category") category = value; return q; },
      order() { return q; }, limit() { return q; }, then(resolve) { resolve({ data: rows.filter(r => r.chat_id === q.owner && (!category || r.category === category)), error: null }); },
    }; return q;
  } } };
  const engine = new KnowledgeEngine({ db, checked: r => { if (r.error) throw Error(r.error.message); return r.data; } });
  const found = await engine.search(10, "InsForge deploy");
  assert.equal(found[0].id, "1");
});

test("knowledge engine rejects unsupported categories", async () => {
  const engine = new KnowledgeEngine({ db: {}, checked: x => x });
  await assert.rejects(() => engine.save({ chatId: 1, category: "secret", title: "x", content: "y" }), /Unsupported/);
});
