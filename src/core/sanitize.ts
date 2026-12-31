import { stripVTControlCharacters } from "node:util";

const AUTH_HEADER_PATTERN = /(authorization\s*:\s*)[^,;\r\n]+/gi;
const SECRET_ASSIGNMENT_PATTERN = /((?:"?(?:authorization|api[_-]?key|token|access[_-]?token|refresh[_-]?token|password|passphrase|client[_-]?secret|private[_-]?key|secret)"?)\s*[=:]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi;
const BEARER_PATTERN = /(bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const GITHUB_TOKEN_PATTERN = /\b(?:github_pat_|ghp_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9_]+\b/g;
const SECRET_FLAG_PATTERN = /(^|\s)(-{1,2}(?:api[_-]?key|token|access[_-]?token|refresh[_-]?token|password|passphrase|secret))(\s+[^\s,;]+)/gi;
const USERINFO_FLAG_PATTERN = /(^|\s)(-u|--user(?:name)?|--password)(\s+\S+:\S+)/g;

export interface SanitizeDisplayOptions {
  readonly multiline?: boolean;
  readonly exactSecrets?: readonly string[];
  readonly tabs?: "escape" | "spaces";
}

function escapeControl(codePoint: number): string {
  return codePoint <= 0xff
    ? `\\x${codePoint.toString(16).padStart(2, "0")}`
    : `\\u${codePoint.toString(16).padStart(4, "0")}`;
}

function redactSecrets(value: string, exactSecrets: readonly string[] = []): string {
  let output = value
    .replace(AUTH_HEADER_PATTERN, "$1[REDACTED]")
    .replace(SECRET_ASSIGNMENT_PATTERN, "$1[REDACTED]")
    .replace(SECRET_FLAG_PATTERN, "$1$2 [REDACTED]")
    .replace(USERINFO_FLAG_PATTERN, "$1$2 [REDACTED]")
    .replace(BEARER_PATTERN, "$1[REDACTED]")
    .replace(GITHUB_TOKEN_PATTERN, "[REDACTED]");
  const secrets = [...new Set(exactSecrets.filter((secret) => secret.length > 0))]
    .sort((left, right) => right.length - left.length);
  for (const secret of secrets) output = output.split(secret).join("[REDACTED]");
  return output;
}

export function sanitizeDisplayText(value: unknown, options: SanitizeDisplayOptions = {}): string {
  const multiline = options.multiline !== false;
  const tabs = options.tabs ?? "spaces";
  const stripped = stripVTControlCharacters(String(value ?? "")).replace(/\r\n?/g, "\n");
  let output = "";
  for (const character of stripped) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint === 0x0a) output += multiline ? "\n" : "\\n";
    else if (codePoint === 0x09) output += tabs === "spaces" ? "   " : "\\t";
    else if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) {
      output += escapeControl(codePoint);
    } else output += character;
  }
  return redactSecrets(output, options.exactSecrets);
}

export function sanitizeDisplayLine(value: unknown, exactSecrets: readonly string[] = []): string {
  return sanitizeDisplayText(value, { multiline: false, exactSecrets, tabs: "escape" });
}

export function truncateCodePoints(value: string, maximum: number, suffix = "\u2026"): string {
  const points = Array.from(value);
  if (points.length <= maximum) return value;
  const suffixPoints = Array.from(suffix);
  if (maximum <= suffixPoints.length) return suffixPoints.slice(0, Math.max(0, maximum)).join("");
  return points.slice(0, maximum - suffixPoints.length).join("") + suffix;
}
