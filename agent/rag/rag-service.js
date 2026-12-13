import { AgenticRag } from "./agentic-rag.js";
import { Embedder } from "./embedder.js";
import { RagStore } from "./rag-store.js";
import { chunkText, cleanText, keywords, redactSecrets, sha256 } from "./text-utils.js";

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

/**
 * Everything the bot needs from the RAG system in one object:
 * ingestion (text / URL / file / saved notes), retrieval, the agentic answer pipeline and feedback.
 */
export class RagService {
  constructor({ db, checked, gemini, generate, governor, webSearch = null, fetchPageText = null, logger = console, options = {}, store = null, embedder = null }) {
    this.logger = logger;
    this.store = store || new RagStore({ db, checked, logger });
    this.embedder = embedder || new Embedder({ gemini, governor, logger });
    this.agent = new AgenticRag({ store: this.store, embedder: this.embedder, generate, webSearch, logger, options });
    this.generate = generate; this.fetchPageText = fetchPageText;
    this.limits = {
      maxSources: num(options.maxSources ?? process.env.RAG_MAX_SOURCES, 200),
      maxSourceChars: num(options.maxSourceChars ?? process.env.RAG_MAX_SOURCE_CHARS, 300_000),
      maxChunks: num(options.maxChunks ?? process.env.RAG_MAX_CHUNKS_PER_SOURCE, 500),
      chunkChars: num(options.chunkChars ?? process.env.RAG_CHUNK_CHARS, 1100),
    };
  }

  async #embedChunks(chunks) {
    if (!this.embedder.enabled() || !(await this.store.vectorSupport())) return { vectors: null, warning: this.embedder.enabled() ? "pgvector is not installed (migration 012), so only keyword search is active." : "Embeddings are turned off, so only keyword search is active." };
    try {
      const vectors = await this.embedder.embed(chunks.map((c) => (c.heading ? `${c.heading}\n${c.content}` : c.content)), "RETRIEVAL_DOCUMENT");
      return { vectors, warning: null };
    } catch (error) {
      this.logger.warn?.("RAG embedding failed; saving text for keyword search:", String(error.message || error).slice(0, 200));
      return { vectors: null, warning: `Semantic indexing failed (${String(error.message || error).slice(0, 120)}). Saved for keyword search; run /ragreembed later.` };
    }
  }

  /**
   * Add text to the knowledge base. With background=true the call returns as soon as the source exists
   * and indexing continues; use it from tools that have a short timeout.
   */
  async ingestText({ chatId, title, text, uri = null, kind = "text", tags = [], background = false, metadata = {} }) {
    await this.store.assertInstalled();
    const cleaned = cleanText(text);
    if (cleaned.length < 20) throw new Error("There is not enough text to index (minimum 20 characters).");
    const truncated = cleaned.length > this.limits.maxSourceChars;
    const { text: safe, count: redacted } = redactSecrets(truncated ? cleaned.slice(0, this.limits.maxSourceChars) : cleaned);
    const hash = sha256(safe);
    const existing = await this.store.findByHash(chatId, hash);
    if (existing) return { duplicate: true, source: existing };
    if ((await this.store.countSources(chatId)) >= this.limits.maxSources) throw new Error(`You reached the limit of ${this.limits.maxSources} sources. Delete some with /ragdelete first.`);
    const chunks = chunkText(safe, { maxChars: this.limits.chunkChars });
    if (!chunks.length) throw new Error("Nothing indexable was found in that text.");
    if (chunks.length > this.limits.maxChunks) throw new Error(`That is too large (${chunks.length} chunks, limit ${this.limits.maxChunks}). Split it into smaller documents.`);

    const label = String(title || safe.split("\n")[0] || "Untitled").replace(/^#+\s*/, "").trim().slice(0, 120) || "Untitled";
    const source = await this.store.createSource({
      chatId, title: label, uri, kind, hash, charCount: safe.length,
      tags: [...new Set((tags || []).map((t) => String(t).toLowerCase().trim()).filter(Boolean))].slice(0, 12),
      metadata: { ...metadata, redacted_secrets: redacted, truncated },
    });
    const notes = { chunks: chunks.length, redacted_secrets: redacted, truncated };

    const work = async () => {
      try {
        const { vectors, warning } = await this.#embedChunks(chunks);
        await this.store.insertChunks(source.id, chatId, chunks, vectors);
        await this.store.finishSource(source.id, { chunkCount: chunks.length, status: "ready", metadata: { ...metadata, ...notes, semantic: Boolean(vectors) } });
        return { ...notes, semantic: Boolean(vectors), warning };
      } catch (error) {
        await this.store.finishSource(source.id, { status: "failed", error: error.message }).catch(() => {});
        throw error;
      }
    };
    if (background) {
      work().catch((error) => this.logger.error?.("RAG background indexing failed:", String(error.message || error).slice(0, 300)));
      return { duplicate: false, indexing: true, source: { id: source.id, title: source.title }, ...notes };
    }
    const done = await work();
    return { duplicate: false, indexing: false, source: { id: source.id, title: source.title }, ...done };
  }

  async ingestUrl({ chatId, url, title = null, background = false }) {
    if (!this.fetchPageText) throw new Error("URL import is not available.");
    const clean = String(url || "").trim();
    let parsed;
    try { parsed = new URL(clean); } catch { throw new Error("That is not a valid URL."); }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("Only http and https links can be added.");
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1)/i.test(parsed.hostname) || /\.(local|internal|lan)$/i.test(parsed.hostname)) throw new Error("Private or local addresses cannot be added.");
    const page = await this.fetchPageText(parsed.toString());
    return this.ingestText({ chatId, title: title || page.title || parsed.hostname, text: page.text, uri: parsed.toString(), kind: "url", background });
  }

  async ingestFile({ chatId, buffer, name, mime, tags = [], background = false }) {
    const { extractFileText } = await import("./file-extract.js");
    const text = await extractFileText({ buffer, name, mime, generate: this.generate });
    return this.ingestText({ chatId, title: String(name || "file").replace(/\.[^.]+$/, ""), text, uri: name, kind: "file", tags, background });
  }

  /** Copy the bot's saved agent_knowledge notes into the RAG index (one source, re-run safely). */
  async syncKnowledge({ chatId, knowledgeEngine }) {
    const notes = await knowledgeEngine.list(chatId, null, 30);
    if (!notes.length) return { synced: 0 };
    const text = notes.map((n) => `## [${n.category}] ${n.title}\n\n${n.content}\n\nTags: ${(n.tags || []).join(", ") || "none"}`).join("\n\n");
    const result = await this.ingestText({ chatId, title: "Saved agent notes", text, kind: "knowledge" });
    return result.duplicate ? { synced: 0, unchanged: true } : { synced: notes.length, chunks: result.chunks };
  }

  /** Embed chunks that were saved without vectors (for example after a quota error). */
  async reembed(chatId, limit = 100) {
    if (!this.embedder.enabled() || !(await this.store.vectorSupport())) throw new Error("Semantic search is not available (embeddings off or migration 012 missing).");
    const rows = await this.store.listUnembedded(chatId, limit);
    if (!rows.length) return { embedded: 0, remaining: 0 };
    const vectors = await this.embedder.embed(rows.map((r) => (r.heading ? `${r.heading}\n${r.content}` : r.content)), "RETRIEVAL_DOCUMENT");
    for (let i = 0; i < rows.length; i += 1) await this.store.setEmbedding(rows[i].id, vectors[i]);
    return { embedded: rows.length, remaining: Math.max(0, (await this.store.listUnembedded(chatId, 1)).length) };
  }

  /** Plain retrieval (no answer generation): used by the rag_search tool and /ragfind. */
  async search({ chatId, query, limit = 6, sourceIds = null }) {
    await this.store.assertInstalled();
    let embedding = null;
    if (this.embedder.enabled() && (await this.store.vectorSupport())) {
      try { [embedding] = await this.embedder.embed([query], "RETRIEVAL_QUERY"); } catch (error) { this.logger.warn?.("RAG search embedding failed:", String(error.message || error).slice(0, 160)); }
    }
    const { rows, mode } = await this.store.search({ chatId, query, embedding, limit, sourceIds });
    return { mode, results: rows.map((r) => ({ chunk_id: r.id, source_id: r.source_id, title: r.source_title, heading: r.heading, text: r.content.slice(0, 700) })) };
  }

  /** Cheap, no-model context for normal chat: keyword search only, tight character budget. */
  async autoContext(chatId, userText, charBudget = 1500) {
    if (process.env.RAG_AUTO_CONTEXT !== "true") return "";
    const terms = keywords(userText, 8);
    if (terms.length < 2) return "";
    try {
      const { rows } = await this.store.search({ chatId, query: userText, embedding: null, limit: 3 });
      let used = 0; const out = [];
      for (const r of rows) {
        const line = `- ${r.source_title}${r.heading ? ` › ${r.heading}` : ""}: ${r.content.replace(/\s+/g, " ").slice(0, 450)}`;
        if (used + line.length > charBudget) break;
        used += line.length; out.push(line);
      }
      return out.join("\n");
    } catch { return ""; }
  }

  answer(args) { return this.store.assertInstalled().then(() => this.agent.answer(args)); }
  listSources(chatId, limit) { return this.store.listSources(chatId, limit); }
  deleteSource(chatId, id) { return this.store.deleteSource(chatId, id); }
  stats(chatId) { return this.store.stats(chatId); }
  feedback(chatId, queryId, rating) { return this.store.setFeedback(chatId, queryId, rating); }
  lastQuery(chatId, id) { return this.store.getQuery(chatId, id); }
}
