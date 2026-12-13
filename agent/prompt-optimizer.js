/** Conservative context compaction: preserve the newest complete turns. */
export function compactHistory(history = [], { maxTurns = 4, maxChars = 14_000 } = {}) {
  const safeTurns = Math.max(1, Number(maxTurns) || 4);
  const source = Array.isArray(history) ? history.slice(-safeTurns * 2) : [];
  const kept = [];
  let chars = 0;
  for (let i = source.length - 1; i >= 0; i -= 1) {
    const item = source[i];
    const size = (item?.parts || []).reduce((n, part) => n + String(part?.text || "").length, 0);
    if (kept.length && chars + size > maxChars) break;
    kept.unshift(item); chars += size;
  }
  return kept;
}

export function capContextText(value, maxChars, fallback = "") {
  const text = String(value || "").trim();
  if (!text) return fallback;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 24))}\n[context truncated]`;
}

export function estimateTextTokens(value) {
  // Rough planning estimate only; provider usage metadata remains authoritative.
  return Math.ceil(String(value || "").length / 4);
}
