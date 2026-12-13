import { createHash } from "node:crypto";

export const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

const STOPWORDS = new Set(("the and for are was were with that this these those from have has had you your his her its our their who whom what when where why how which " +
  "can could would should will shall may might must not but any all about into than then them they does did doing been being also just there here tell give show please").split(" "));

/** Lowercased content words, no punctuation, no stopwords. Works for any script. */
export function keywords(text, max = 12) {
  const out = [];
  for (const w of String(text || "").toLowerCase().replace(/[^\p{L}\p{N}_\s]/gu, " ").split(/\s+/)) {
    if (w.length > 2 && !STOPWORDS.has(w) && !out.includes(w)) out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

export const estimateTokens = (text) => Math.ceil(String(text || "").length / 4);

export function cleanText(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n").replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Whole match is replaced.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bibk_[A-Za-z0-9_-]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];
// Group 1 (the label, e.g. "password: ") is kept; only the value is replaced.
const LABELLED_SECRET_PATTERNS = [
  /(\bBearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /(\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|secret|client[_ -]?secret|password|passwd)\b\s*[:=]\s*)["']?[^\s"',;]{6,}["']?/gi,
];

/** Remove credentials before text is stored or sent to a model. Returns the cleaned text and how many were removed. */
export function redactSecrets(text) {
  let count = 0;
  let out = String(text ?? "");
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, () => { count += 1; return "[REDACTED]"; });
  for (const pattern of LABELLED_SECRET_PATTERNS) out = out.replace(pattern, (_m, label) => { count += 1; return `${label}[REDACTED]`; });
  return { text: out, count };
}

function splitLong(block, max) {
  if (block.length <= max) return [block];
  const pieces = [];
  let current = "";
  const push = () => { if (current.trim()) pieces.push(current.trim()); current = ""; };
  const sentences = block.split(/(?<=[.!?।。])\s+|\n/).filter(Boolean);
  for (const sentence of sentences) {
    if (sentence.length > max) {
      push();
      let rest = sentence;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(" ", max);
        if (cut < max * 0.5) cut = max;
        pieces.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      current = rest;
      continue;
    }
    if (current && current.length + sentence.length + 1 > max) push();
    current = current ? `${current} ${sentence}` : sentence;
  }
  push();
  return pieces;
}

function tailOf(text, size) {
  if (!size || text.length <= size) return "";
  const tail = text.slice(-size);
  const boundary = tail.search(/\s/);
  return (boundary >= 0 ? tail.slice(boundary) : tail).trim();
}

/**
 * Structure-aware chunking: keeps markdown headings as context, packs paragraphs up to maxChars,
 * splits oversize paragraphs by sentence, and overlaps neighbouring chunks inside one section.
 */
export function chunkText(input, { maxChars = 1100, overlap = 150, minChars = 120 } = {}) {
  maxChars = Math.max(300, Math.min(3000, maxChars));
  const text = cleanText(input);
  if (!text) return [];
  const units = [];
  let heading = "";
  for (const raw of text.split(/\n{2,}/)) {
    let block = raw.trim();
    if (!block) continue;
    const first = block.match(/^#{1,6}\s+([^\n]+)\n?/);
    if (first) { heading = first[1].trim().slice(0, 120); block = block.slice(first[0].length).trim(); }
    if (!block) continue;
    // Leave room for the overlap carried in from the previous chunk so chunks never exceed maxChars.
    for (const piece of splitLong(block, Math.max(200, maxChars - overlap - 2))) units.push({ heading, text: piece });
  }
  const chunks = [];
  let current = "";
  let currentHeading = "";
  const flush = () => { if (current.trim()) chunks.push({ heading: currentHeading, content: current.trim() }); };
  for (const unit of units) {
    if (current && (unit.heading !== currentHeading || current.length + unit.text.length + 2 > maxChars)) {
      const carry = unit.heading === currentHeading ? tailOf(current, overlap) : "";
      flush();
      current = carry ? `${carry}\n\n${unit.text}` : unit.text;
    } else {
      current = current ? `${current}\n\n${unit.text}` : unit.text;
    }
    currentHeading = unit.heading;
  }
  flush();
  // Fold a tiny trailing chunk into its predecessor.
  for (let i = chunks.length - 1; i > 0; i -= 1) {
    if (chunks[i].content.length < minChars && chunks[i].heading === chunks[i - 1].heading && chunks[i - 1].content.length + chunks[i].content.length + 2 <= maxChars * 1.3) {
      chunks[i - 1].content += `\n\n${chunks[i].content}`;
      chunks.splice(i, 1);
    }
  }
  return chunks.map((chunk, index) => ({ index, heading: chunk.heading || null, content: chunk.content.slice(0, 5900), tokenEstimate: estimateTokens(chunk.content) }));
}

/** Reciprocal Rank Fusion over several ranked lists of {id, ...}. Items keep the first row seen. */
export function rrfMerge(lists, { k = 60, limit = 20 } = {}) {
  const merged = new Map();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const entry = merged.get(item.id) || { ...item, rrf: 0, hits: 0 };
      entry.rrf += 1 / (k + rank + 1);
      entry.hits += 1;
      if ((item.similarity ?? -1) > (entry.similarity ?? -1)) entry.similarity = item.similarity;
      merged.set(item.id, entry);
    });
  }
  return [...merged.values()].sort((a, b) => b.rrf - a.rrf || b.hits - a.hits).slice(0, limit);
}

/** Pull a JSON object/array out of model output that may be wrapped in code fences or prose. */
export function parseJsonLoose(text) {
  if (text == null) return null;
  let value = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try { return JSON.parse(value); } catch { /* fall through */ }
  const start = value.search(/[\[{]/);
  if (start < 0) return null;
  const open = value[start];
  const close = open === "{" ? "}" : "]";
  const end = value.lastIndexOf(close);
  if (end <= start) return null;
  try { return JSON.parse(value.slice(start, end + 1)); } catch { return null; }
}

/** Last-resort ranking used only when the database search functions are not installed. */
export function lexicalRank(rows, query, limit = 10) {
  const terms = keywords(query, 10);
  if (!terms.length) return [];
  return rows.map((row) => {
    const hay = `${row.heading || ""} ${row.content}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      let from = 0; let tf = 0;
      while (tf < 6) { const at = hay.indexOf(term, from); if (at < 0) break; tf += 1; from = at + term.length; }
      if (tf) score += 1 + Math.log(1 + tf);
    }
    return { row, score: score / Math.sqrt(Math.max(200, hay.length) / 200) };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)
    .map((x, i) => ({ ...x.row, score: x.score, lex_rank: i + 1, sem_rank: null, similarity: null }));
}
