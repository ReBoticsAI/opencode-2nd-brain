import { createHash } from "node:crypto";

const SECRET_PATTERNS: Array<{ pattern: RegExp; replace: string }> = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replace: "[REDACTED]" },
  { pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: "[REDACTED]" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: "[REDACTED]" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: "[REDACTED]" },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: "[REDACTED]" },
  { pattern: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi, replace: "$1 [REDACTED]" },
  {
    pattern: /\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)\b(\s*[:=]\s*)("[^"]{4,}"|'[^']{4,}'|[^\s,;]{4,})/gi,
    replace: "$1$2[REDACTED]",
  },
];

export function redactSecrets(input: string): string {
  let output = input;
  for (const { pattern, replace } of SECRET_PATTERNS) {
    output = output.replace(pattern, replace);
  }
  return output;
}

export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

export function excerpt(input: string, maxChars = 240): string {
  const flat = collapseWhitespace(input);
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function normalizeAliases(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const raw of input) {
    const value = redactSecrets(String(raw ?? "").trim().replace(/\s+/g, " ")).slice(0, 120);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(value);
    if (aliases.length >= 20) break;
  }
  return aliases;
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "untitled";
}

export function summarizeText(input: string, maxChars = 280): string {
  return excerpt(input, maxChars);
}

/**
 * Split Markdown-ish text into paragraph/sentence chunks under maxChars.
 */
export function chunkText(input: string, maxChars = 1200): string[] {
  const normalized = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const paragraphs = normalized.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  const flush = () => {
    const value = current.trim();
    if (value) chunks.push(value);
    current = "";
  };

  const pushLong = (text: string) => {
    // Split long paragraphs by sentences, then hard-split anything still too long.
    const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
    for (const sentence of sentences) {
      if (sentence.length > maxChars) {
        for (let i = 0; i < sentence.length; i += maxChars) {
          const piece = sentence.slice(i, i + maxChars).trim();
          if (!piece) continue;
          if (current.length + piece.length + 1 > maxChars) flush();
          current += (current ? " " : "") + piece;
          if (current.length >= maxChars) flush();
        }
        continue;
      }
      if (current.length + sentence.length + 1 > maxChars) flush();
      current += (current ? " " : "") + sentence;
    }
    flush();
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      flush();
      pushLong(paragraph);
      continue;
    }
    if (current.length + paragraph.length + 2 > maxChars) flush();
    current += (current ? "\n\n" : "") + paragraph;
  }
  flush();
  return chunks.length > 0 ? chunks : [normalized.slice(0, maxChars)];
}

export function isoNow(): string {
  return new Date().toISOString();
}
