import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { sanitizeDisplayLine, truncateCodePoints } from "../../core/sanitize";
import { fetchContext7Context, resolveContext7ApiKey } from "../clients/context7";
import { isAbortError } from "../shared/errors";
import {
  CONTEXT7_KINDS,
  CONTEXT7_LANGUAGE_MAX_LENGTH,
  CONTEXT7_LIBRARY_DOCS_MARKDOWN_CAP,
  CONTEXT7_LIBRARY_DOCS_DETAILS_CAP,
  CONTEXT7_LIBRARY_ID_PATTERN,
  CONTEXT7_MODES,
  CONTEXT7_VERSION_MAX_LENGTH,
  DEFAULT_LIBRARY_DOCS_MAX_TOKENS,
  MAX_LIBRARY_DOCS_MAX_TOKENS,
  MIN_LIBRARY_DOCS_MAX_TOKENS,
  type Context7Kind,
  type Context7Mode,
  type Context7Status,
  type Context7VersionDetail,
  type LibraryDocsCodeItemDetail,
  type LibraryDocsCodeSnippetDetail,
  type LibraryDocsDetails,
  type LibraryDocsInfoSnippetDetail,
  type LibraryDocsKindCounts,
} from "../types";

// === Helpers ===

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function validUpstreamTokens(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? value : null;
}

function validRank(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function cleanContent(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/\r\n?/g, "\n");
}

function inlineText(text: string): string {
  return cleanContent(text).replace(/[\n\t]+/g, " ").trim();
}

function safeLanguage(value: unknown): string | undefined {
  if (!isString(value)) return undefined;
  const language = inlineText(value);
  return /^[A-Za-z0-9_+.-]{1,40}$/.test(language) ? language : undefined;
}

function safeSource(value: unknown): string | undefined {
  if (!isString(value)) return undefined;
  try {
    const url = new URL(inlineText(value));
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

function codeFence(code: string): string {
  let longest = 0;
  for (const match of code.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

const LIBRARY_ID_RE = new RegExp(CONTEXT7_LIBRARY_ID_PATTERN);
const BASE_LIBRARY_ID_RE = /^\/[^/]+\/[^/@]+/;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const VERSION_REJECT_RE = /[\s\u0000-\u001f\u007f-\u009f]/;
const LIBRARY_ID_MAX_LENGTH = 500;
const VERSION_FIELD_MAX_LENGTH = 120;
const HEADER_BODY_RESERVE_CHARS = 260;
const FALLBACK_DOCS_TEXT = "No documentation found for this query.";

function baseLibraryId(libraryId: string): string {
  const trimmed = libraryId.trim();
  const match = BASE_LIBRARY_ID_RE.exec(trimmed);
  return match ? match[0] : trimmed;
}

function validLibraryId(value: unknown): string | null {
  if (!isString(value)) return null;
  const candidate = value.trim();
  if (!candidate || candidate.length > LIBRARY_ID_MAX_LENGTH || VERSION_REJECT_RE.test(candidate)) return null;
  return LIBRARY_ID_RE.test(candidate) ? candidate : null;
}

function singleLineText(text: string): string {
  return cleanContent(text).replace(/\s+/g, " ").trim();
}

function boundedVersionField(value: unknown): string | null {
  if (!isString(value)) return null;
  const singleLine = singleLineText(value);
  if (!singleLine) return null;
  return truncateCodePoints(singleLine, VERSION_FIELD_MAX_LENGTH);
}

function truncateToLength(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 0) return "";
  if (maxLength === 1) return "…";
  let result = "";
  for (const character of text) {
    if (result.length + character.length > maxLength - 1) break;
    result += character;
  }
  return `${result}…`;
}

function normalizeContextVersion(raw: unknown): Context7VersionDetail | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const detail: Context7VersionDetail = {};

  if (isString(value.libraryId)) {
    const libraryId = validLibraryId(value.libraryId);
    if (libraryId) detail.libraryId = libraryId;
  }
  if (isString(value.requested)) {
    const requested = boundedVersionField(value.requested);
    if (requested) detail.requested = requested;
  }
  if (value.served === null) {
    detail.served = null;
  } else if (isString(value.served)) {
    detail.served = boundedVersionField(value.served);
  }
  if (value.status === "verified" || value.status === "unverified") {
    detail.status = value.status;
  }
  if (isString(value.currentVersion)) {
    const currentVersion = boundedVersionField(value.currentVersion);
    if (currentVersion) detail.currentVersion = currentVersion;
  }
  if (isString(value.noMatchIn)) {
    const noMatchIn = boundedVersionField(value.noMatchIn);
    if (noMatchIn) detail.noMatchIn = noMatchIn;
  }

  return Object.keys(detail).length > 0 ? detail : null;
}

function versionNote(version: Context7VersionDetail): string | null {
  const requested = version.requested;
  const status = version.status;
  const served = version.served ? version.served : null;

  if (version.noMatchIn) {
    const contextParts: string[] = [];
    if (requested) contextParts.push(`requested ${requested}`);
    if (status) contextParts.push(status);
    const prefix = contextParts.length ? `${contextParts.join(", ")}; ` : "";
    return sanitizeDisplayLine(
      `Version note: no match in ${version.noMatchIn}; serving ${served ?? "default docs"} (${prefix}may include APIs not in ${version.noMatchIn}).`,
    );
  }
  if (status === "unverified" || (requested !== undefined && version.served === null)) {
    const prefix = requested ? `requested ${requested} not indexed; ` : "";
    const suffixParts: string[] = [];
    if (status) suffixParts.push(status);
    if (version.currentVersion) suffixParts.push(`current ${version.currentVersion}`);
    const suffix = suffixParts.length ? ` (${suffixParts.join(", ")})` : "";
    return sanitizeDisplayLine(
      `Version note: ${prefix}falling back to ${served ?? "default docs"}${suffix}.`,
    );
  }
  if (status === "verified" && served) {
    const requestedPart = requested ? `requested ${requested}, ` : "";
    return sanitizeDisplayLine(`Version: ${served} (${requestedPart}verified).`);
  }
  return null;
}

function normalizeCodeSnippet(raw: unknown): LibraryDocsCodeSnippetDetail | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (!isString(value.codeTitle)) return null;
  const title = inlineText(value.codeTitle);
  if (!title || !Array.isArray(value.codeList)) return null;

  const primaryLanguage = safeLanguage(value.codeLanguage);
  const codeList: LibraryDocsCodeItemDetail[] = [];
  for (const rawItem of value.codeList) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    if (!isString(item.code)) continue;
    const code = cleanContent(item.code);
    if (!code.trim()) continue;
    const language = safeLanguage(item.language) ?? primaryLanguage;
    codeList.push({ ...(language ? { language } : {}), code });
  }
  if (codeList.length === 0) return null;

  const detail: LibraryDocsCodeSnippetDetail = { title, tokens: 0, codeList };
  if (isString(value.codeDescription)) detail.description = cleanContent(value.codeDescription).trim();
  if (primaryLanguage) detail.language = primaryLanguage;
  const source = safeSource(value.codeId);
  if (source) detail.source = source;
  if (isString(value.pageTitle)) detail.pageTitle = inlineText(value.pageTitle);
  const rank = validRank(value.rank);
  if (rank !== undefined) detail.rank = rank;
  return detail;
}

function normalizeInfoSnippet(raw: unknown): LibraryDocsInfoSnippetDetail | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (!isString(value.content)) return null;
  const content = cleanContent(value.content).trim();
  if (!content) return null;

  const detail: LibraryDocsInfoSnippetDetail = { tokens: 0, content };
  const source = safeSource(value.pageId);
  if (source) detail.source = source;
  if (isString(value.breadcrumb)) detail.breadcrumb = inlineText(value.breadcrumb);
  const rank = validRank(value.rank);
  if (rank !== undefined) detail.rank = rank;
  return detail;
}

function serializeCodeSnippet(detail: LibraryDocsCodeSnippetDetail): string {
  const lines: string[] = [`### ${inlineText(detail.title)}`];
  if (detail.description) lines.push("", cleanContent(detail.description));
  for (const item of detail.codeList) {
    const fence = codeFence(item.code);
    lines.push("", `${fence}${item.language ?? ""}`, item.code, fence);
  }
  if (detail.source) lines.push("", `Source: ${detail.source}`);
  return lines.join("\n");
}

function serializeInfoSnippet(detail: LibraryDocsInfoSnippetDetail): string {
  const lines = [`### ${detail.breadcrumb ? inlineText(detail.breadcrumb) : "Documentation"}`, "", cleanContent(detail.content)];
  if (detail.source) lines.push("", `Source: ${detail.source}`);
  return lines.join("\n");
}

function serializeRules(rules: Record<string, unknown>): string {
  const json = JSON.stringify(rules, null, 2);
  const fence = codeFence(json);
  return [`## Context7 teamspace rules`, "", fence + "json", json, fence].join("\n");
}

interface SelectionUnit {
  kind: "rules" | "code" | "info";
  markdown: string;
  tokens: number;
  rank?: number;
  detail?: LibraryDocsCodeSnippetDetail | LibraryDocsInfoSnippetDetail;
}

interface SelectionSource {
  kind: "code" | "info";
  raw: unknown;
  detail: LibraryDocsCodeSnippetDetail | LibraryDocsInfoSnippetDetail;
  rank?: number;
  order: number;
}

// === Tool definition factory ===

export function createLibraryDocsToolDefinition() {
  return {
    name: "library_docs" as const,
    label: "Library docs",
    description:
      "Retrieve documentation for a specific library via Context7 using an exact library ID (e.g. /facebook/react, /vercel/next.js/v15 or /vercel/next.js@15). Provide a query focused on a single concept that contains no secrets or credentials. Optional version overrides a version suffix in libraryId; language is a soft ranking preference. Returns code snippets and documentation text filtered by kind and bounded by a token budget.",
    promptSnippet: "Use library_docs to fetch library documentation by exact Context7 ID after library_search. Pass version for a specific library version and language for a soft preference.",
    parameters: Type.Object({
      libraryId: Type.String({
        description: "Exact Context7 library ID (e.g. /facebook/react, /vercel/next.js/v15.1.8, /vercel/next.js@v15.1.8)",
        minLength: 1,
        maxLength: 500,
        pattern: CONTEXT7_LIBRARY_ID_PATTERN,
      }),
      query: Type.String({ description: "What you want to find in the docs, focused on a single concept and containing no secrets (e.g. 'how to use useState')", minLength: 1, maxLength: 500 }),
      mode: Type.Optional(
        StringEnum(CONTEXT7_MODES, {
          description: "quality (default) uses LLM reranking; fast returns vector-search results with lower latency",
        }),
      ),
      kind: Type.Optional(
        StringEnum(CONTEXT7_KINDS, {
          description: "all (default), code, or info — controls which snippet kinds are returned",
        }),
      ),
      version: Type.Optional(
        Type.String({
          description: "Library version to use (e.g. '15', '15.4.3', '^15.4.3', 'v14.3.0'); omit for the latest; overrides a version suffix in libraryId",
          maxLength: CONTEXT7_VERSION_MAX_LENGTH,
        }),
      ),
      language: Type.Optional(
        Type.String({
          description: "Programming language soft preference for example ordering (e.g. 'TypeScript', 'Python'); does not filter language-neutral docs",
          maxLength: CONTEXT7_LANGUAGE_MAX_LENGTH,
        }),
      ),
      max_tokens: Type.Optional(
        Type.Integer({
          minimum: MIN_LIBRARY_DOCS_MAX_TOKENS,
          maximum: MAX_LIBRARY_DOCS_MAX_TOKENS,
          default: DEFAULT_LIBRARY_DOCS_MAX_TOKENS,
          description: `Local content budget in tokens (default: ${DEFAULT_LIBRARY_DOCS_MAX_TOKENS}, range ${MIN_LIBRARY_DOCS_MAX_TOKENS}-${MAX_LIBRARY_DOCS_MAX_TOKENS}). Not sent upstream.`,
        }),
      ),
    }, { additionalProperties: false }),
    async execute(_toolCallId: string, params: any, signal?: AbortSignal, onUpdate?: (update: any) => void) {
      const libraryId = String(params.libraryId ?? "").trim();
      const query = String(params.query ?? "").trim();
      const mode: Context7Mode = params.mode === "fast" ? "fast" : "quality";
      const kind: Context7Kind = params.kind === "code" || params.kind === "info" ? params.kind : "all";
      const maxTokens = clampInteger(params.max_tokens, DEFAULT_LIBRARY_DOCS_MAX_TOKENS, MIN_LIBRARY_DOCS_MAX_TOKENS, MAX_LIBRARY_DOCS_MAX_TOKENS);
      const rawVersion = params.version === undefined || params.version === null ? null : String(params.version).trim();
      const rawLanguage = params.language === undefined || params.language === null ? null : String(params.language).trim();
      const requestedVersion = rawVersion ?? "";
      const language = rawLanguage ?? "";
      const emptyCounts = (): LibraryDocsKindCounts => ({ received: 0, invalid: 0, eligible: 0, returned: 0, oversized: 0, omitted: 0 });
      const details = (status: Context7Status, extra: Partial<LibraryDocsDetails> = {}): LibraryDocsDetails => ({
        libraryId, finalLibraryId: libraryId, query, status, redirected: false, kind, mode, maxTokens,
        ...(requestedVersion ? { requestedVersion } : {}),
        ...(language ? { language } : {}),
        rules: null, rulesOmitted: false, codeSnippets: [], infoSnippets: [],
        codeCounts: emptyCounts(), infoCounts: emptyCounts(), estimatedTokens: 0, phase: "done",
        ...extra,
      });
      const errorResult = (message: string, display = message, extra: Partial<LibraryDocsDetails> = {}) => ({
        content: [{ type: "text" as const, text: `Error: ${display}` }],
        details: details("error", { error: message, ...extra }),
      });

      if (!libraryId || libraryId.length > LIBRARY_ID_MAX_LENGTH || VERSION_REJECT_RE.test(libraryId) || !LIBRARY_ID_RE.test(libraryId)) {
        return errorResult("Invalid libraryId", "libraryId must match the Context7 ID pattern (^/[^/]+/[^/]+([/@][^/]+)?$).");
      }
      if (!query || query.length > 500) return errorResult("Invalid query", "query must be a non-empty string of 1-500 characters.");
      if (rawVersion !== null && (!rawVersion || rawVersion.length > CONTEXT7_VERSION_MAX_LENGTH || VERSION_REJECT_RE.test(rawVersion))) {
        return errorResult("Invalid version", `version must be a non-empty string of 1-${CONTEXT7_VERSION_MAX_LENGTH} characters without whitespace or control characters.`);
      }
      if (rawLanguage !== null && (!rawLanguage || rawLanguage.length > CONTEXT7_LANGUAGE_MAX_LENGTH || CONTROL_RE.test(rawLanguage))) {
        return errorResult("Invalid language", `language must be a non-empty string of 1-${CONTEXT7_LANGUAGE_MAX_LENGTH} characters without control characters.`);
      }

      const apiKey = resolveContext7ApiKey();

      onUpdate?.({
        content: [{ type: "text" as const, text: "Fetching documentation..." }],
        details: details("pending", { phase: "fetching" }),
      });

      let result;
      try {
        result = await fetchContext7Context({
          libraryId,
          query,
          fast: mode === "fast",
          ...(requestedVersion ? { version: requestedVersion } : {}),
          ...(language ? { language } : {}),
        }, apiKey, signal);
      } catch (error) {
        if (isAbortError(error)) throw error;
        return errorResult(inlineText(String(error)));
      }

      const clientIdentity = { finalLibraryId: result.finalLibraryId, redirected: result.redirected };
      if (result.status === "error") {
        const errorVersion = result.errorData ? normalizeContextVersion(result.errorData.version) : null;
        return errorResult(result.error ?? "Context7 docs request failed", result.error, {
          ...clientIdentity,
          ...(errorVersion ? { version: errorVersion } : {}),
        });
      }
      if (result.status === "pending") {
        const pendingMessage = result.message ? ` ${result.message}` : "";
        return {
          content: [{ type: "text" as const, text: `Documentation pending (library not finalized). Retry in ${result.retryAfter ?? 30}s.${pendingMessage}` }],
          details: details("pending", { ...clientIdentity, retryAfter: result.retryAfter }),
        };
      }

      if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
        return errorResult("Invalid Context7 context response: expected an object", undefined, clientIdentity);
      }
      const data = result.data as Record<string, unknown>;

      const versionDetail = normalizeContextVersion(data.version);
      const requestLibraryId = result.finalLibraryId;
      let finalLibraryId = requestLibraryId;
      let redirected = result.redirected;
      let moved = false;
      const returnedLibraryId = validLibraryId(data.libraryId);
      if (returnedLibraryId) {
        const requestBase = baseLibraryId(requestLibraryId);
        const responseBase = baseLibraryId(returnedLibraryId);
        if (responseBase !== requestBase) {
          moved = true;
          redirected = true;
          finalLibraryId = requestedVersion && returnedLibraryId === `${responseBase}@${requestedVersion}`
            ? responseBase
            : returnedLibraryId;
        }
      }
      const resultIdentity = { finalLibraryId, redirected };
      const detailExtras: Partial<LibraryDocsDetails> = {
        ...resultIdentity,
        ...(versionDetail ? { version: versionDetail } : {}),
      };

      const migrationLine = moved
        ? sanitizeDisplayLine(`Context7 moved: ${requestLibraryId} -> ${finalLibraryId}. Use ${finalLibraryId} in later requests.`)
        : null;
      const versionLine = versionDetail ? versionNote(versionDetail) : null;
      const rawHeaderText = [migrationLine, versionLine].filter((line): line is string => Boolean(line)).join("\n");
      const headerCharBudget = Math.max(
        0,
        Math.min(CONTEXT7_LIBRARY_DOCS_MARKDOWN_CAP, maxTokens * 4) - HEADER_BODY_RESERVE_CHARS,
      );
      const headerText = truncateToLength(rawHeaderText, headerCharBudget);
      const headerReserveChars = headerText ? headerText.length + 2 : 0;

      if (!Array.isArray(data.codeSnippets)) return errorResult("Invalid Context7 context response: codeSnippets must be an array", undefined, detailExtras);
      if (!Array.isArray(data.infoSnippets)) return errorResult("Invalid Context7 context response: infoSnippets must be an array", undefined, detailExtras);

      const includeCode = kind === "all" || kind === "code";
      const includeInfo = kind === "all" || kind === "info";
      const codeCounts = emptyCounts();
      const infoCounts = emptyCounts();
      codeCounts.received = data.codeSnippets.length;
      infoCounts.received = data.infoSnippets.length;

      const sources: SelectionSource[] = [];
      if (includeCode) {
        for (const raw of data.codeSnippets as unknown[]) {
          const detail = normalizeCodeSnippet(raw);
          if (!detail) {
            codeCounts.invalid++;
          } else {
            codeCounts.eligible++;
            sources.push({ kind: "code", raw, detail, rank: detail.rank, order: sources.length });
          }
        }
      }
      if (includeInfo) {
        for (const raw of data.infoSnippets as unknown[]) {
          const detail = normalizeInfoSnippet(raw);
          if (!detail) {
            infoCounts.invalid++;
          } else {
            infoCounts.eligible++;
            sources.push({ kind: "info", raw, detail, rank: detail.rank, order: sources.length });
          }
        }
      }
      const orderedSources = sources.sort((left, right) => {
        if (left.rank !== undefined && right.rank !== undefined) {
          return left.rank === right.rank ? left.order - right.order : left.rank - right.rank;
        }
        if (left.rank !== undefined) return -1;
        if (right.rank !== undefined) return 1;
        return left.order - right.order;
      });

      const rawRules = data.rules;
      const rules = rawRules && typeof rawRules === "object" && !Array.isArray(rawRules) && Object.keys(rawRules).length > 0
        ? rawRules as Record<string, unknown>
        : null;
      const maxCounts = (received: number): LibraryDocsKindCounts => ({
        received, invalid: received, eligible: received, returned: received,
        oversized: received, omitted: received,
      });
      const detailsBaseLength = JSON.stringify(details("ready", {
        ...detailExtras,
        codeCounts: maxCounts(codeCounts.received),
        infoCounts: maxCounts(infoCounts.received),
        estimatedTokens: maxTokens,
      })).length;
      const rulesJsonLength = rules ? JSON.stringify(rules).length : 0;

      const toSelectionUnit = (source: SelectionSource): SelectionUnit => {
        if (source.kind === "code") {
          const detail = source.detail as LibraryDocsCodeSnippetDetail;
          const markdown = serializeCodeSnippet(detail);
          const upstream = validUpstreamTokens((source.raw as Record<string, unknown>).codeTokens);
          detail.tokens = Math.max(upstream ?? 0, estimateTokens(markdown));
          return { kind: "code", markdown, tokens: detail.tokens, rank: detail.rank, detail };
        }
        const detail = source.detail as LibraryDocsInfoSnippetDetail;
        const markdown = serializeInfoSnippet(detail);
        const upstream = validUpstreamTokens((source.raw as Record<string, unknown>).contentTokens);
        detail.tokens = Math.max(upstream ?? 0, estimateTokens(markdown));
        return { kind: "info", markdown, tokens: detail.tokens, rank: detail.rank, detail };
      };

      const runSelection = (summaryReserveChars: number) => {
        const runCodeCounts: LibraryDocsKindCounts = { ...codeCounts, returned: 0, oversized: 0, omitted: 0 };
        const runInfoCounts: LibraryDocsKindCounts = { ...infoCounts, returned: 0, oversized: 0, omitted: 0 };
        const selected: SelectionUnit[] = [];
        let rulesOmitted = false;
        let selectedChars = 0;
        let selectedTokens = 0;
        let detailsDelta = 0;
        let codeSelected = 0;
        let infoSelected = 0;
        const reserveChars = headerReserveChars + (summaryReserveChars ? summaryReserveChars + 2 : 0);
        const reserveTokens = Math.ceil((headerReserveChars + summaryReserveChars) / 4);

        const markOversized = (unit: SelectionUnit) => {
          if (unit.kind === "rules") rulesOmitted = true;
          else if (unit.kind === "code") runCodeCounts.oversized++;
          else runInfoCounts.oversized++;
        };
        const markOmitted = (unit: SelectionUnit) => {
          if (unit.kind === "rules") rulesOmitted = true;
          else if (unit.kind === "code") runCodeCounts.omitted++;
          else runInfoCounts.omitted++;
        };
        const consider = (unit: SelectionUnit) => {
          const detailLength = unit.kind === "rules"
            ? rulesJsonLength - 4
            : JSON.stringify(unit.detail).length;
          const aggregateDetailDelta = detailLength + (
            unit.kind === "code" && codeSelected > 0
              || unit.kind === "info" && infoSelected > 0
              ? 1
              : 0
          );
          const individuallyOversized = unit.tokens > maxTokens
            || unit.markdown.length > CONTEXT7_LIBRARY_DOCS_MARKDOWN_CAP
            || detailsBaseLength + detailLength > CONTEXT7_LIBRARY_DOCS_DETAILS_CAP;
          if (individuallyOversized) {
            markOversized(unit);
            return;
          }

          const proposedChars = selectedChars + (selected.length ? 2 : 0) + unit.markdown.length;
          const charsWithSummary = proposedChars + reserveChars;
          const tokensWithSummary = Math.max(
            selectedTokens + unit.tokens + reserveTokens,
            Math.ceil(charsWithSummary / 4),
          );
          if (tokensWithSummary > maxTokens
            || charsWithSummary > CONTEXT7_LIBRARY_DOCS_MARKDOWN_CAP
            || detailsBaseLength + detailsDelta + aggregateDetailDelta > CONTEXT7_LIBRARY_DOCS_DETAILS_CAP) {
            markOmitted(unit);
            return;
          }

          selected.push(unit);
          selectedChars = proposedChars;
          selectedTokens += unit.tokens;
          detailsDelta += aggregateDetailDelta;
          if (unit.kind === "code") codeSelected++;
          else if (unit.kind === "info") infoSelected++;
        };

        if (rules) {
          const markdown = serializeRules(rules);
          consider({ kind: "rules", markdown, tokens: estimateTokens(markdown) });
        }
        for (const source of orderedSources) {
          consider(toSelectionUnit(source));
        }

        runCodeCounts.returned = codeSelected;
        runInfoCounts.returned = infoSelected;
        return { selected, codeCounts: runCodeCounts, infoCounts: runInfoCounts, rulesOmitted, selectedTokens };
      };

      const omissionSummary = (selection: ReturnType<typeof runSelection>) => {
        const parts: string[] = [];
        const invalid = selection.codeCounts.invalid + selection.infoCounts.invalid;
        const oversized = selection.codeCounts.oversized + selection.infoCounts.oversized;
        const omitted = selection.codeCounts.omitted + selection.infoCounts.omitted;
        if (omitted) parts.push(`${omitted} snippet${omitted === 1 ? "" : "s"} omitted`);
        if (oversized) parts.push(`${oversized} oversized`);
        if (invalid) parts.push(`${invalid} invalid`);
        if (selection.rulesOmitted) parts.push("rules omitted");
        return parts.length ? `> Context7 omissions: ${parts.join(" · ")}` : "";
      };
      const buildText = (selection: ReturnType<typeof runSelection>) => {
        const sections = selection.selected.map((unit) => unit.markdown);
        const summary = omissionSummary(selection);
        if (summary) sections.push(summary);
        const body = sections.join("\n\n").trimEnd() || FALLBACK_DOCS_TEXT;
        return headerText ? `${headerText}\n\n${body}` : body;
      };
      const finalEstimate = (selection: ReturnType<typeof runSelection>) => Math.max(
        selection.selectedTokens + estimateTokens(omissionSummary(selection)),
        estimateTokens(buildText(selection)),
      );
      const readyDetails = (selection: ReturnType<typeof runSelection>) => details("ready", {
        ...detailExtras,
        rules: selection.selected.some((unit) => unit.kind === "rules") ? rules : null,
        rulesOmitted: selection.rulesOmitted,
        codeSnippets: selection.selected
          .filter((unit) => unit.kind === "code")
          .map((unit) => unit.detail as LibraryDocsCodeSnippetDetail),
        infoSnippets: selection.selected
          .filter((unit) => unit.kind === "info")
          .map((unit) => unit.detail as LibraryDocsInfoSnippetDetail),
        codeCounts: selection.codeCounts,
        infoCounts: selection.infoCounts,
        estimatedTokens: finalEstimate(selection),
      });
      const fitsFinalBounds = (selection: ReturnType<typeof runSelection>) => {
        const text = buildText(selection);
        return text.length <= CONTEXT7_LIBRARY_DOCS_MARKDOWN_CAP
          && finalEstimate(selection) <= maxTokens
          && JSON.stringify(readyDetails(selection)).length <= CONTEXT7_LIBRARY_DOCS_DETAILS_CAP;
      };

      let selection = runSelection(0);
      if (!fitsFinalBounds(selection)) {
        const maxSnippets = codeCounts.eligible + infoCounts.eligible;
        const maxInvalid = codeCounts.invalid + infoCounts.invalid;
        const maxSummary = `> Context7 omissions: ${maxSnippets} snippets omitted · ${maxSnippets} oversized · ${maxInvalid} invalid · rules omitted`;
        selection = runSelection(maxSummary.length);
      }

      return {
        content: [{ type: "text" as const, text: buildText(selection) }],
        details: readyDetails(selection),
      };

    },
  };
}

export function registerLibraryDocsTool(pi: ExtensionAPI): void {
  pi.registerTool(createLibraryDocsToolDefinition());
}
