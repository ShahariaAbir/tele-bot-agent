const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|log|xml|html?|js|mjs|ts|py|java|go|rs|c|cpp|h|sql|sh|css|rst|tex)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|javascript|x-sh|sql))/i;

export const MAX_FILE_BYTES = Number(process.env.RAG_MAX_FILE_BYTES) || 10 * 1024 * 1024;

function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n, t) => `\n\n${"#".repeat(Number(n))} ${t.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<(br|\/p|\/div|\/li|\/tr)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n[ \t]+/g, "\n");
}

/**
 * Turn an uploaded file into text. Plain-text formats are decoded locally.
 * PDFs and images are read by Gemini (no extra dependency).
 */
export async function extractFileText({ buffer, name = "file", mime = "", generate }) {
  if (!buffer?.length) throw new Error("The file is empty.");
  if (buffer.length > MAX_FILE_BYTES) throw new Error(`File is larger than ${Math.round(MAX_FILE_BYTES / 1048576)} MB.`);
  const lower = String(name).toLowerCase();
  if (TEXT_EXT.test(lower) || TEXT_MIME.test(mime)) {
    const text = buffer.toString("utf8");
    if (/\.html?$/.test(lower) || /html/.test(mime)) return htmlToText(text);
    if (/\.json$/.test(lower)) { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } }
    return text;
  }
  if (/pdf/.test(mime) || /\.pdf$/.test(lower) || /^image\/(png|jpe?g|webp)$/.test(mime)) {
    if (!generate) throw new Error("File reading model is not available.");
    const mimeType = /pdf/.test(mime) || /\.pdf$/.test(lower) ? "application/pdf" : mime;
    const response = await generate({
      purpose: "rag",
      contents: [{ role: "user", parts: [
        { inlineData: { mimeType, data: buffer.toString("base64") } },
        { text: "Extract ALL text from this document verbatim as clean markdown. Keep headings (#), lists and tables (as markdown tables). Do not summarize, translate or add commentary. For images with no text, describe the content in 2-3 sentences." },
      ] }],
      config: { maxOutputTokens: 16000, temperature: 0 },
    });
    const text = String(response?.text || "").trim();
    if (!text) throw new Error("No text could be read from that file.");
    return text;
  }
  throw new Error("Unsupported file type. Send text, markdown, CSV, JSON, HTML, code, PDF or an image.");
}
