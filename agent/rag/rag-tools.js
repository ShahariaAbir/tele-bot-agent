export const RAG_DECLARATIONS = [
  {
    name: "rag_answer",
    description: "Answer a question from the owner's private knowledge base (documents, notes and web pages they added). Runs the full agentic RAG pipeline: plans sub-queries, searches by meaning and keywords, grades the evidence, retries with rewritten queries if needed, and returns a cited, fact-checked answer. Use it whenever the question may depend on the owner's own documents, notes, project docs or saved pages. Use depth=fast for simple lookups. Only set allow_web=true if the owner wants outside information when their documents do not cover it.",
    parametersJsonSchema: { type: "object", additionalProperties: false, properties: {
      question: { type: "string", minLength: 2, maxLength: 1000 },
      depth: { type: "string", enum: ["deep", "fast"] },
      source_ids: { type: "array", maxItems: 10, items: { type: "string" }, description: "Optional: restrict to these full source UUIDs." },
      allow_web: { type: "boolean" },
    }, required: ["question"] },
  },
  {
    name: "rag_search",
    description: "Raw retrieval from the owner's knowledge base: returns the best matching passages without writing an answer. Use to check what the knowledge base contains or to quote exact text.",
    parametersJsonSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string", minLength: 2, maxLength: 300 }, limit: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"] },
  },
  {
    name: "rag_add_text",
    description: "Add text to the owner's knowledge base so it can be searched later (documentation, meeting notes, specs, articles pasted by the owner). Secrets are removed automatically. Do not add anything the owner did not ask to save.",
    parametersJsonSchema: { type: "object", additionalProperties: false, properties: { title: { type: "string", minLength: 1, maxLength: 120 }, text: { type: "string", minLength: 20, maxLength: 60000 }, tags: { type: "array", maxItems: 8, items: { type: "string", maxLength: 30 } } }, required: ["title", "text"] },
  },
  {
    name: "rag_add_url",
    description: "Fetch a public web page and add its full text to the owner's knowledge base. Only use when the owner asks to save or index a link.",
    parametersJsonSchema: { type: "object", additionalProperties: false, properties: { url: { type: "string", maxLength: 500 }, title: { type: "string", maxLength: 120 } }, required: ["url"] },
  },
  {
    name: "rag_list_sources",
    description: "List the documents in the owner's knowledge base with their IDs and indexing status.",
    parametersJsonSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "rag_delete_source",
    description: "Delete one document from the knowledge base by ID (full UUID or the first 6+ characters). Only when the owner asks.",
    parametersJsonSchema: { type: "object", additionalProperties: false, properties: { source_id: { type: "string", minLength: 6, maxLength: 40 } }, required: ["source_id"] },
  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LARGE_TEXT = 15_000;

/** Executes a rag_* tool. Returns undefined for names that are not RAG tools. */
export async function executeRagTool(name, args, chatId, rag, { quota = null } = {}) {
  switch (name) {
    case "rag_answer": {
      if (quota) { const q = await quota(chatId); if (!q.allowed) throw new Error(`Daily AI request limit reached (${q.used}/${q.limit}).`); }
      const sourceIds = (args.source_ids || []).filter((id) => UUID.test(String(id)));
      const r = await rag.answer({ chatId, question: args.question, depth: args.depth === "fast" ? "fast" : "deep", sourceIds: sourceIds.length ? sourceIds : null, allowWeb: args.allow_web === true });
      if (!r.found) return { success: true, found: false, message: r.message };
      return { success: true, found: true, answer: r.answer, sources: r.citations.map((c) => ({ n: c.n, title: c.title, uri: c.uri })), confidence: r.confidence, grounded: r.grounded, used_web: r.used_web, gap: r.missing || undefined };
    }
    case "rag_search": return { success: true, ...(await rag.search({ chatId, query: args.query, limit: Math.min(10, Math.max(1, Number(args.limit) || 5)) })) };
    case "rag_add_text": {
      const r = await rag.ingestText({ chatId, title: args.title, text: args.text, tags: args.tags || [], kind: "note", background: String(args.text).length > LARGE_TEXT });
      return r.duplicate ? { success: true, duplicate: true, message: "That exact text is already in the knowledge base.", source_id: r.source.id } : { success: true, source_id: r.source.id, chunks: r.chunks, indexing_in_background: r.indexing, secrets_removed: r.redacted_secrets, warning: r.warning || undefined };
    }
    case "rag_add_url": {
      const r = await rag.ingestUrl({ chatId, url: args.url, title: args.title || null, background: true });
      return r.duplicate ? { success: true, duplicate: true, message: "That page is already in the knowledge base.", source_id: r.source.id } : { success: true, source_id: r.source.id, title: r.source.title, chunks: r.chunks, indexing_in_background: true };
    }
    case "rag_list_sources": {
      const sources = await rag.listSources(chatId, 30);
      return { success: true, count: sources.length, sources: sources.map((s) => ({ id: s.id, title: s.title, kind: s.kind, status: s.status, chunks: s.chunk_count, uri: s.uri || undefined, error: s.last_error || undefined })) };
    }
    case "rag_delete_source": { const s = await rag.deleteSource(chatId, args.source_id); return { success: true, deleted: s.title }; }
    default: return undefined;
  }
}
