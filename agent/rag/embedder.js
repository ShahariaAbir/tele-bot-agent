const DEFAULT_MODEL = process.env.RAG_EMBED_MODEL || "gemini-embedding-001";

export const toVectorLiteral = (vec) => `[${vec.map((x) => Number(Number(x).toFixed(6))).join(",")}]`;

function normalize(vec) {
  let sum = 0;
  for (const x of vec) sum += x * x;
  const norm = Math.sqrt(sum) || 1;
  return vec.map((x) => x / norm);
}

/** Gemini embeddings with batching, rate-limit governance and a small query cache. */
export class Embedder {
  constructor({ gemini, governor, model = DEFAULT_MODEL, dim = Number(process.env.RAG_EMBED_DIM) || 768, batchSize = 40, cacheSize = 200, logger = console } = {}) {
    this.gemini = gemini; this.governor = governor; this.model = model; this.dim = dim;
    this.batchSize = Math.max(1, Math.min(100, batchSize)); this.cacheSize = cacheSize; this.logger = logger;
    this.cache = new Map();
  }

  enabled() { return Boolean(this.gemini?.models?.embedContent) && process.env.RAG_EMBEDDINGS !== "false"; }

  async #batch(texts, taskType) {
    const call = () => this.gemini.models.embedContent({ model: this.model, contents: texts, config: { taskType, outputDimensionality: this.dim } });
    const response = this.governor ? await this.governor.run(call, { label: "rag-embed", priority: 6 }) : await call();
    const vectors = (response?.embeddings || []).map((e) => e.values);
    if (vectors.length !== texts.length) throw new Error(`Embedding API returned ${vectors.length} vectors for ${texts.length} inputs.`);
    return vectors.map((vec) => {
      if (!Array.isArray(vec) || vec.length !== this.dim) throw new Error(`Embedding has ${vec?.length} dimensions, expected ${this.dim}. Check RAG_EMBED_DIM matches the database vector(${this.dim}) column.`);
      return this.dim < 3072 ? normalize(vec) : vec;
    });
  }

  /** taskType: RETRIEVAL_DOCUMENT for stored chunks, RETRIEVAL_QUERY for questions. */
  async embed(texts, taskType = "RETRIEVAL_DOCUMENT") {
    if (!this.enabled()) throw new Error("Embeddings are disabled.");
    const clean = texts.map((t) => String(t || "").slice(0, 8000) || " ");
    const out = new Array(clean.length);
    const todo = [];
    clean.forEach((text, i) => {
      const hit = taskType === "RETRIEVAL_QUERY" ? this.cache.get(text) : undefined;
      if (hit) out[i] = hit; else todo.push(i);
    });
    for (let at = 0; at < todo.length; at += this.batchSize) {
      const idx = todo.slice(at, at + this.batchSize);
      const vectors = await this.#batch(idx.map((i) => clean[i]), taskType);
      idx.forEach((i, j) => {
        out[i] = vectors[j];
        if (taskType === "RETRIEVAL_QUERY") {
          this.cache.set(clean[i], vectors[j]);
          if (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value);
        }
      });
    }
    return out;
  }
}
