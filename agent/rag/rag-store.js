import { toVectorLiteral } from "./embedder.js";
import { lexicalRank } from "./text-utils.js";

const MISSING_FUNCTION = /(could not find the function|function .* does not exist|PGRST202|42883|schema cache)/i;
const MISSING_TABLE = /(relation .* does not exist|42P01|could not find the table)/i;

export class RagStore {
  constructor({ db, checked, logger = console }) {
    this.db = db; this.checked = checked; this.logger = logger;
    this.vectorCache = { at: 0, value: false };
    this.hybridAvailable = true; this.ftsAvailable = true;
  }

  get t() { return this.db.database; }

  /** True when the pgvector column exists (migration 012 applied). Cached for 5 minutes. */
  async vectorSupport() {
    if (Date.now() - this.vectorCache.at < 300_000) return this.vectorCache.value;
    let value = false;
    try { this.checked(await this.t.from("rag_chunks").select("embedding").limit(1), "Probe pgvector column"); value = true; }
    catch (error) { this.logger.warn?.("RAG: pgvector column not available; using keyword search only.", String(error.message || error).slice(0, 160)); }
    this.vectorCache = { at: Date.now(), value };
    return value;
  }

  async assertInstalled() {
    try { this.checked(await this.t.from("rag_sources").select("id").limit(1), "Probe RAG tables"); }
    catch (error) {
      if (MISSING_TABLE.test(String(error.message))) throw new Error("RAG tables are missing. Run migrations 010–015 in the Supabase SQL editor (see PHASE11_AGENTIC_RAG.md).");
      throw error;
    }
  }

  async countSources(chatId) {
    const rows = this.checked(await this.t.from("rag_sources").select("id").eq("chat_id", chatId).limit(2000), "Count RAG sources") || [];
    return rows.length;
  }

  async findByHash(chatId, hash) {
    const rows = this.checked(await this.t.from("rag_sources").select("id, title, status, chunk_count, created_at").eq("chat_id", chatId).eq("content_hash", hash).limit(1), "Find duplicate RAG source") || [];
    return rows[0] || null;
  }

  async createSource({ chatId, title, uri = null, kind = "text", hash, charCount, tags = [], metadata = {} }) {
    const rows = this.checked(await this.t.from("rag_sources").insert([{
      chat_id: chatId, title: String(title).slice(0, 200), uri: uri ? String(uri).slice(0, 1000) : null, kind,
      content_hash: hash, char_count: charCount, status: "processing", tags, metadata,
    }]).select("id, title, kind, status, created_at"), "Create RAG source") || [];
    return rows[0];
  }

  async insertChunks(sourceId, chatId, chunks, embeddings = null, batchSize = 40) {
    for (let at = 0; at < chunks.length; at += batchSize) {
      const payload = chunks.slice(at, at + batchSize).map((chunk, j) => ({
        source_id: sourceId, chat_id: chatId, chunk_index: chunk.index, heading: chunk.heading,
        content: chunk.content, token_estimate: chunk.tokenEstimate,
        ...(embeddings?.[at + j] ? { embedding: toVectorLiteral(embeddings[at + j]) } : {}),
      }));
      this.checked(await this.t.from("rag_chunks").insert(payload), "Insert RAG chunks");
    }
  }

  async finishSource(id, { chunkCount = 0, status = "ready", error = null, metadata = null } = {}) {
    const patch = { chunk_count: chunkCount, status, last_error: error ? String(error).slice(0, 500) : null, updated_at: new Date().toISOString() };
    if (metadata) patch.metadata = metadata;
    this.checked(await this.t.from("rag_sources").update(patch).eq("id", id), "Finish RAG source");
  }

  async listSources(chatId, limit = 30) {
    return this.checked(await this.t.from("rag_sources").select("id, title, uri, kind, status, chunk_count, char_count, tags, last_error, created_at")
      .eq("chat_id", chatId).order("created_at", { ascending: false }).limit(Math.max(1, Math.min(200, limit))), "List RAG sources") || [];
  }

  /** Accepts a full UUID or the first 6+ characters shown in /ragsources. */
  async resolveSource(chatId, idOrPrefix) {
    const needle = String(idOrPrefix || "").trim().toLowerCase();
    if (needle.length < 6) throw new Error("Give at least the first 6 characters of the source ID.");
    const rows = await this.listSources(chatId, 200);
    const matches = rows.filter((row) => row.id.toLowerCase().startsWith(needle));
    if (!matches.length) throw new Error("No source with that ID in your knowledge base.");
    if (matches.length > 1) throw new Error("That ID prefix matches several sources; use more characters.");
    return matches[0];
  }

  async deleteSource(chatId, idOrPrefix) {
    const source = await this.resolveSource(chatId, idOrPrefix);
    this.checked(await this.t.from("rag_sources").delete().eq("id", source.id).eq("chat_id", chatId), "Delete RAG source");
    return source;
  }

  async #lexicalFallback(chatId, query, limit, sourceIds) {
    let request = this.t.from("rag_chunks").select("id, source_id, chunk_index, heading, content").eq("chat_id", chatId).order("created_at", { ascending: false }).limit(600);
    if (sourceIds?.length) request = request.in("source_id", sourceIds);
    const rows = this.checked(await request, "Lexical RAG fallback") || [];
    const titles = new Map();
    for (const s of await this.listSources(chatId, 200)) titles.set(s.id, s);
    return lexicalRank(rows.filter((r) => titles.get(r.source_id)?.status === "ready"), query, limit)
      .map((r) => ({ ...r, source_title: titles.get(r.source_id)?.title, source_uri: titles.get(r.source_id)?.uri }));
  }

  /**
   * Hybrid search → keyword search → in-process lexical ranking, in that order of preference.
   * Returns { rows, mode }.
   */
  async search({ chatId, query, embedding = null, limit = 10, sourceIds = null, minSimilarity = 0 }) {
    const base = { p_chat_id: chatId, p_query: String(query || "").slice(0, 1000), p_limit: limit, ...(sourceIds?.length ? { p_source_ids: sourceIds } : {}) };
    if (this.hybridAvailable && (await this.vectorSupport())) {
      try {
        const rows = this.checked(await this.t.rpc("rag_hybrid_search", { ...base, ...(embedding ? { p_embedding: toVectorLiteral(embedding) } : {}), p_min_similarity: minSimilarity }), "RAG hybrid search") || [];
        return { rows, mode: embedding ? "hybrid" : "keyword" };
      } catch (error) {
        if (!MISSING_FUNCTION.test(String(error.message))) throw error;
        this.hybridAvailable = false;
        this.logger.warn?.("RAG: rag_hybrid_search is not installed (migration 012); falling back to keyword search.");
      }
    }
    if (this.ftsAvailable) {
      try {
        const rows = this.checked(await this.t.rpc("rag_search_fts", base), "RAG keyword search") || [];
        return { rows, mode: "keyword" };
      } catch (error) {
        if (!MISSING_FUNCTION.test(String(error.message))) throw error;
        this.ftsAvailable = false;
        this.logger.warn?.("RAG: rag_search_fts is not installed (migration 011); using in-process ranking.");
      }
    }
    return { rows: await this.#lexicalFallback(chatId, query, limit, sourceIds), mode: "lexical" };
  }

  async neighbors(chatId, chunkIds, windowSize = 1) {
    if (!chunkIds.length) return [];
    try { return this.checked(await this.t.rpc("rag_neighbors", { p_chat_id: chatId, p_chunk_ids: chunkIds, p_window: windowSize }), "RAG neighbours") || []; }
    catch (error) { this.logger.warn?.("RAG neighbour expansion skipped:", String(error.message || error).slice(0, 160)); return []; }
  }

  async stats(chatId) {
    try {
      const rows = this.checked(await this.t.rpc("rag_stats", { p_chat_id: chatId }), "RAG stats") || [];
      const r = Array.isArray(rows) ? rows[0] : rows;
      return { sources: Number(r?.sources || 0), ready_sources: Number(r?.ready_sources || 0), chunks: Number(r?.chunks || 0), embedded_chunks: Number(r?.embedded_chunks || 0), total_chars: Number(r?.total_chars || 0) };
    } catch {
      const sources = await this.listSources(chatId, 200);
      return { sources: sources.length, ready_sources: sources.filter((s) => s.status === "ready").length, chunks: sources.reduce((n, s) => n + (s.chunk_count || 0), 0), embedded_chunks: null, total_chars: sources.reduce((n, s) => n + (s.char_count || 0), 0) };
    }
  }

  async listUnembedded(chatId, limit = 100) {
    if (!(await this.vectorSupport())) return [];
    return this.checked(await this.t.from("rag_chunks").select("id, heading, content").eq("chat_id", chatId).is("embedding", null).limit(limit), "List un-embedded chunks") || [];
  }

  async setEmbedding(id, vector) {
    this.checked(await this.t.from("rag_chunks").update({ embedding: toVectorLiteral(vector) }).eq("id", id), "Save chunk embedding");
  }

  async logQuery(entry) {
    try {
      const rows = this.checked(await this.t.from("rag_queries").insert([{
        chat_id: entry.chatId, question: String(entry.question).slice(0, 2000), answer: entry.answer ? String(entry.answer).slice(0, 6000) : null,
        depth: entry.depth, iterations: entry.iterations, llm_calls: entry.llmCalls, retrieved_count: entry.retrieved,
        used_chunk_ids: entry.usedChunkIds || [], used_web: Boolean(entry.usedWeb), grounded: entry.grounded ?? null,
        confidence: entry.confidence ?? null, latency_ms: entry.latencyMs, trace: entry.trace || [], error: entry.error ? String(entry.error).slice(0, 500) : null,
      }]).select("id"), "Log RAG query") || [];
      return rows[0]?.id || null;
    } catch (error) { this.logger.warn?.("RAG query log skipped:", String(error.message || error).slice(0, 160)); return null; }
  }

  async setFeedback(chatId, queryId, rating, note = null) {
    const rows = this.checked(await this.t.from("rag_queries").select("id").eq("id", queryId).eq("chat_id", chatId).limit(1), "Verify RAG query owner") || [];
    if (!rows[0]) throw new Error("Unknown query.");
    this.checked(await this.t.from("rag_feedback").upsert([{ query_id: queryId, chat_id: chatId, rating, note }], { onConflict: "query_id" }), "Save RAG feedback");
  }

  async getQuery(chatId, id = null) {
    let request = this.t.from("rag_queries").select("id, question, depth, iterations, llm_calls, retrieved_count, used_web, grounded, confidence, latency_ms, trace, created_at, error").eq("chat_id", chatId);
    request = id ? request.eq("id", id) : request.order("created_at", { ascending: false });
    const rows = this.checked(await request.limit(1), "Load RAG query") || [];
    return rows[0] || null;
  }
}
