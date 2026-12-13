const CATEGORIES = new Set(["user", "project", "workflow", "script", "failure", "knowledge"]);

export class KnowledgeEngine {
  constructor({ db, checked }) { this.db = db; this.checked = checked; }

  async save({ chatId, category, title, content, tags = [] }) {
    if (!CATEGORIES.has(category)) throw new Error("Unsupported knowledge category.");
    const cleanTitle = String(title || "").trim().slice(0, 120);
    const cleanContent = String(content || "").trim().slice(0, 4000);
    if (!cleanTitle || !cleanContent) throw new Error("A title and content are required.");
    const cleanTags = [...new Set((Array.isArray(tags) ? tags : []).map(x => String(x).trim().toLowerCase()).filter(Boolean))].slice(0, 12);
    const rows = this.checked(await this.db.database.from("agent_knowledge").insert([{
      chat_id: chatId, category, title: cleanTitle, content: cleanContent, tags: cleanTags,
    }]).select("id, category, title, content, tags, created_at"), "Save agent knowledge") || [];
    return rows[0] || null;
  }

  async search(chatId, query, category = null, limit = 8) {
    const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    let request = this.db.database.from("agent_knowledge")
      .select("id, category, title, content, tags, updated_at")
      .eq("chat_id", chatId).order("updated_at", { ascending: false }).limit(100);
    if (category && CATEGORIES.has(category)) request = request.eq("category", category);
    const rows = this.checked(await request, "Search agent knowledge") || [];
    const scored = rows.map(row => {
      const haystack = `${row.title} ${row.content} ${(row.tags || []).join(" ")}`.toLowerCase();
      const score = terms.reduce((n, term) => n + (haystack.includes(term) ? 1 : 0), 0);
      return { ...row, _score: score };
    }).filter(row => !terms.length || row._score > 0)
      .sort((a, b) => b._score - a._score || String(b.updated_at).localeCompare(String(a.updated_at)))
      .slice(0, Math.max(1, Math.min(20, limit)));
    return scored.map(({ _score, ...row }) => row);
  }

  async list(chatId, category = null, limit = 20) {
    let request = this.db.database.from("agent_knowledge")
      .select("id, category, title, content, tags, updated_at")
      .eq("chat_id", chatId).order("updated_at", { ascending: false }).limit(Math.max(1, Math.min(30, limit)));
    if (category && CATEGORIES.has(category)) request = request.eq("category", category);
    return this.checked(await request, "List agent knowledge") || [];
  }

  async remove(chatId, id) {
    this.checked(await this.db.database.from("agent_knowledge").delete().eq("id", id).eq("chat_id", chatId), "Delete agent knowledge");
  }
}

export const KNOWLEDGE_CATEGORIES = [...CATEGORIES];
