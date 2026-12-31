import { stripVTControlCharacters } from "node:util";
import { truncateCodePoints } from "../../core/sanitize";
import { getServiceKey } from "../shared/auth";
import { errorMessage, isAbortError } from "../shared/errors";
import {
  CONTEXT7_API_BASE,
  CONTEXT7_ERROR_BODY_CAP,
  CONTEXT7_LIBRARY_ID_PATTERN,
  CONTEXT7_MAX_REQUESTS,
  CONTEXT7_ORIGIN,
  CONTEXT7_RAW_CAP,
  CONTEXT7_REQUEST_TIMEOUT_MS,
  CONTEXT7_RETRY_WAIT_CAP_MS,
  CONTEXT7_RETRY_AFTER_METADATA_CAP_SECONDS,
  type Context7ContextResult,
  type Context7SearchResult,
} from "../types";

// === Auth ===

export function resolveContext7ApiKey(): string | null {
  return getServiceKey("context7", "CONTEXT7_API_KEY");
}

// === Bounded response readers ===

const RAW_CAP_ERROR = `Context7 raw response exceeded ${CONTEXT7_RAW_CAP} byte cap`;

const textDecoder = new TextDecoder();

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function mergeChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readBoundedText(
  response: Response,
  cap: number,
  signal: AbortSignal | undefined,
  truncate: boolean,
): Promise<string> {
  if (signal?.aborted) throw abortError();
  const reader = response.body?.getReader();
  if (!reader) return "";

  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    for (;;) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (signal?.aborted) throw abortError();
      if (done) break;
      const remaining = cap - total;
      if (value.byteLength > remaining) {
        if (!truncate) {
          await reader.cancel().catch(() => undefined);
          throw new Error(RAW_CAP_ERROR);
        }
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => undefined);
        return textDecoder.decode(mergeChunks(chunks, total)) + "…";
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }

  if (signal?.aborted) throw abortError();
  return textDecoder.decode(mergeChunks(chunks, total));
}

async function readBoundedJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  return JSON.parse(await readBoundedText(response, CONTEXT7_RAW_CAP, signal, false));
}

function stripControls(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
}

function parseProviderError(status: number, body: string): string {
  const safeBody = stripControls(body);
  try {
    const parsed = JSON.parse(safeBody) as Record<string, unknown>;
    const parts: string[] = [`Context7 ${status}`];
    if (typeof parsed.error === "string" && parsed.error) parts.push(parsed.error);
    if (typeof parsed.message === "string" && parsed.message) parts.push(parsed.message);
    return stripControls(parts.join(": "));
  } catch {
    return safeBody ? `Context7 ${status}: ${safeBody}` : `Context7 ${status}`;
  }
}

const PENDING_REASON_MAX_LENGTH = 500;

function pendingReason(body: string): string | undefined {
  if (!body) return undefined;
  const singleLine = stripVTControlCharacters(parseProviderError(202, body))
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return singleLine ? truncateCodePoints(singleLine, PENDING_REASON_MAX_LENGTH) : undefined;
}

const RATE_LIMIT_HINT = "Set CONTEXT7_API_KEY (create a free key at https://context7.com/dashboard) for higher rate limits.";

function providerError(status: number, body: string, apiKey: string | null): string {
  const base = parseProviderError(status, body);
  if (status === 429 && !apiKey) {
    return `${base.replace(/[.\s]+$/, "")}. ${RATE_LIMIT_HINT}`;
  }
  return base;
}

function parseErrorData(body: string): Record<string, unknown> | undefined {
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

async function readErrorBody(response: Response, signal?: AbortSignal): Promise<string> {
  try {
    return await readBoundedText(response, CONTEXT7_ERROR_BODY_CAP, signal, true);
  } catch (error) {
    if (isAbortError(error)) throw error;
    return "";
  }
}

async function discardBody(response: Response, signal?: AbortSignal): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {}
  if (signal?.aborted) throw abortError();
}

// === Retry-After parsing ===

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 0;

  // Try integer seconds
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0 && /^\d/.test(header.trim())) {
    return Math.min(seconds * 1000, CONTEXT7_RETRY_WAIT_CAP_MS);
  }

  // Try HTTP date
  const date = new Date(header);
  if (!isNaN(date.getTime())) {
    const delta = date.getTime() - Date.now();
    if (delta <= 0) return 0;
    return Math.min(delta, CONTEXT7_RETRY_WAIT_CAP_MS);
  }

  return 0;
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;

  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0 && /^\d/.test(header.trim())) {
    return Math.min(Math.ceil(seconds), CONTEXT7_RETRY_AFTER_METADATA_CAP_SECONDS);
  }

  const date = new Date(header);
  if (!isNaN(date.getTime())) {
    const delta = Math.ceil((date.getTime() - Date.now()) / 1000);
    return Math.min(Math.max(delta, 0), CONTEXT7_RETRY_AFTER_METADATA_CAP_SECONDS);
  }

  return undefined;
}

async function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) throw abortError();
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// === Request helpers ===

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const LIBRARY_ID_RE = new RegExp(CONTEXT7_LIBRARY_ID_PATTERN);

export interface Context7RequestOptions {
  /** Per-request timeout budget in milliseconds; defaults to CONTEXT7_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
}

interface RequestAttempt {
  external: AbortSignal | undefined;
  timeout: AbortSignal;
  signal: AbortSignal;
  timeoutMs: number;
}

function startAttempt(external: AbortSignal | undefined, timeoutMs: number): RequestAttempt {
  const timeout = AbortSignal.timeout(timeoutMs);
  return { external, timeout, signal: external ? AbortSignal.any([external, timeout]) : timeout, timeoutMs };
}

function timeoutError(attempt: RequestAttempt): string {
  return `Context7: request timed out after ${attempt.timeoutMs} ms`;
}

function abortKind(attempt: RequestAttempt, error: unknown): "caller" | "timeout" | null {
  if (attempt.external?.aborted) return "caller";
  if (attempt.timeout.aborted) return "timeout";
  return isAbortError(error) ? "caller" : null;
}

function buildHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function buildSearchUrl(libraryName: string, query: string, fast: boolean): string {
  const params = new URLSearchParams({
    libraryName,
    query,
    fast: String(fast),
  });
  return `${CONTEXT7_API_BASE}/libs/search?${params}`;
}

function buildContextUrl(
  libraryId: string,
  query: string,
  fast: boolean,
  version?: string,
  language?: string,
): string {
  const params = new URLSearchParams({
    libraryId,
    query,
    type: "json",
    fast: String(fast),
  });
  if (version) params.set("version", version);
  if (language) params.set("language", language);
  return `${CONTEXT7_API_BASE}/context?${params}`;
}

// === Search ===

export async function searchContext7Libraries(
  params: { libraryName: string; query: string; fast: boolean },
  apiKey: string | null,
  signal?: AbortSignal,
  options?: Context7RequestOptions,
): Promise<Context7SearchResult> {
  const url = buildSearchUrl(params.libraryName, params.query, params.fast);
  const headers = buildHeaders(apiKey);
  const timeoutMs = options?.timeoutMs ?? CONTEXT7_REQUEST_TIMEOUT_MS;

  let requestsUsed = 0;
  let retried = false;

  for (;;) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (requestsUsed >= CONTEXT7_MAX_REQUESTS) {
      return { status: "error", data: null, error: "Context7 request budget exhausted" };
    }
    requestsUsed++;

    const attempt = startAttempt(signal, timeoutMs);
    let response: Response;
    try {
      response = await fetch(url, { headers, signal: attempt.signal, redirect: "manual" });
    } catch (error) {
      const kind = abortKind(attempt, error);
      if (kind === "caller") throw abortError();
      if (kind === "timeout") return { status: "error", data: null, error: timeoutError(attempt) };
      return { status: "error", data: null, error: `Context7: ${stripControls(errorMessage(error))}` };
    }
    if (attempt.external?.aborted || attempt.timeout.aborted) {
      try {
        await discardBody(response, attempt.signal);
      } catch {}
      if (attempt.external?.aborted) throw abortError();
      return { status: "error", data: null, error: timeoutError(attempt) };
    }

    if (response.status === 200) {
      try {
        const data = await readBoundedJson(response, attempt.signal);
        return { status: "ready", data };
      } catch (error) {
        const kind = abortKind(attempt, error);
        if (kind === "caller") throw abortError();
        if (kind === "timeout") return { status: "error", data: null, error: timeoutError(attempt) };
        return { status: "error", data: null, error: stripControls(errorMessage(error)) };
      }
    }

    if (response.status === 202) {
      const retryAfter = parseRetryAfterSeconds(response.headers.get("Retry-After"));
      let body = "";
      try {
        body = await readErrorBody(response, attempt.signal);
      } catch (error) {
        const kind = abortKind(attempt, error);
        if (kind === "caller") throw abortError();
        if (kind === "timeout") return { status: "error", data: null, error: timeoutError(attempt) };
      }
      const message = pendingReason(body);
      return { status: "pending", data: null, retryAfter, ...(message ? { message } : {}) };
    }

    if (RETRY_STATUSES.has(response.status) && !retried) {
      retried = true;
      const waitMs = parseRetryAfterMs(response.headers.get("Retry-After"));
      await discardBody(response, attempt.external);
      try {
        await delay(waitMs, attempt.external);
      } catch (error) {
        if (isAbortError(error)) throw error;
      }
      continue;
    }

    // Non-retryable error
    let body = "";
    try {
      body = await readErrorBody(response, attempt.signal);
    } catch (error) {
      const kind = abortKind(attempt, error);
      if (kind === "caller") throw abortError();
      if (kind === "timeout") return { status: "error", data: null, error: timeoutError(attempt) };
    }
    return { status: "error", data: null, error: providerError(response.status, body, apiKey) };
  }
}

// === Context ===

interface RedirectInfo {
  canonicalId: string;
}

function resolveRedirectUrl(raw: string): URL | null {
  const candidate = raw.trim();
  if (!candidate) return null;

  let urlStr = candidate;
  if (candidate.startsWith("/")) {
    urlStr = CONTEXT7_ORIGIN + candidate;
  }

  try {
    const url = new URL(urlStr);
    if (url.origin !== CONTEXT7_ORIGIN) return null;
    return url;
  } catch {
    return null;
  }
}

async function tryParseRedirect(response: Response, signal?: AbortSignal): Promise<RedirectInfo | null> {
  const body = await readErrorBody(response, signal);

  let redirectTarget: string | undefined;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (typeof parsed.redirectUrl === "string") redirectTarget = parsed.redirectUrl;
  } catch {}

  if (!redirectTarget) {
    const location = response.headers.get("Location");
    if (location) redirectTarget = location;
  }
  if (!redirectTarget) return null;

  const url = resolveRedirectUrl(redirectTarget);
  if (!url) return null;

  const candidate = url.pathname === "/api/v2/context"
    ? url.searchParams.get("libraryId")
    : url.pathname;
  if (!candidate || candidate.length > 500 || !LIBRARY_ID_RE.test(candidate)) return null;
  return { canonicalId: candidate };
}

export async function fetchContext7Context(
  params: { libraryId: string; query: string; fast: boolean; version?: string; language?: string },
  apiKey: string | null,
  signal?: AbortSignal,
  options?: Context7RequestOptions,
): Promise<Context7ContextResult> {
  let currentLibraryId = params.libraryId;
  const headers = buildHeaders(apiKey);
  const query = params.query;
  const fast = params.fast;
  const version = params.version;
  const language = params.language;
  const timeoutMs = options?.timeoutMs ?? CONTEXT7_REQUEST_TIMEOUT_MS;

  let requestsUsed = 0;
  let retried = false;
  let redirected = false;
  let redirectUsed = false;
  let lastError: string | null = null;

  for (;;) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (requestsUsed >= CONTEXT7_MAX_REQUESTS) {
      return {
        status: "error",
        data: null,
        redirected,
        finalLibraryId: currentLibraryId,
        error: lastError ?? "Context7 request budget exhausted",
      };
    }
    requestsUsed++;

    const attempt = startAttempt(signal, timeoutMs);
    const url = buildContextUrl(currentLibraryId, query, fast, version, language);

    let response: Response;
    try {
      response = await fetch(url, { headers, signal: attempt.signal, redirect: "manual" });
    } catch (error) {
      const kind = abortKind(attempt, error);
      if (kind === "caller") throw abortError();
      if (kind === "timeout") {
        return {
          status: "error",
          data: null,
          redirected,
          finalLibraryId: currentLibraryId,
          error: timeoutError(attempt),
        };
      }
      return {
        status: "error",
        data: null,
        redirected,
        finalLibraryId: currentLibraryId,
        error: `Context7: ${stripControls(errorMessage(error))}`,
      };
    }
    if (attempt.external?.aborted || attempt.timeout.aborted) {
      try {
        await discardBody(response, attempt.signal);
      } catch {}
      if (attempt.external?.aborted) throw abortError();
      return {
        status: "error",
        data: null,
        redirected,
        finalLibraryId: currentLibraryId,
        error: timeoutError(attempt),
      };
    }

    if (response.status === 200) {
      try {
        const data = await readBoundedJson(response, attempt.signal);
        return {
          status: "ready",
          data,
          redirected,
          finalLibraryId: currentLibraryId,
        };
      } catch (error) {
        const kind = abortKind(attempt, error);
        if (kind === "caller") throw abortError();
        if (kind === "timeout") {
          return {
            status: "error",
            data: null,
            redirected,
            finalLibraryId: currentLibraryId,
            error: timeoutError(attempt),
          };
        }
        return {
          status: "error",
          data: null,
          redirected,
          finalLibraryId: currentLibraryId,
          error: stripControls(errorMessage(error)),
        };
      }
    }

    if (response.status === 202) {
      const retryAfter = parseRetryAfterSeconds(response.headers.get("Retry-After"));
      let body = "";
      try {
        body = await readErrorBody(response, attempt.signal);
      } catch (error) {
        const kind = abortKind(attempt, error);
        if (kind === "caller") throw abortError();
        if (kind === "timeout") {
          return {
            status: "error",
            data: null,
            redirected,
            finalLibraryId: currentLibraryId,
            error: timeoutError(attempt),
          };
        }
      }
      const message = pendingReason(body);
      return {
        status: "pending",
        data: null,
        redirected,
        finalLibraryId: currentLibraryId,
        retryAfter,
        ...(message ? { message } : {}),
      };
    }

    if (response.status === 301 && !redirectUsed) {
      let redirect: RedirectInfo | null;
      try {
        redirect = await tryParseRedirect(response, attempt.signal);
      } catch (error) {
        const kind = abortKind(attempt, error);
        if (kind === "caller") throw abortError();
        if (kind === "timeout") {
          return {
            status: "error",
            data: null,
            redirected,
            finalLibraryId: currentLibraryId,
            error: timeoutError(attempt),
          };
        }
        throw error;
      }
      if (!redirect) {
        return {
          status: "error",
          data: null,
          redirected,
          finalLibraryId: currentLibraryId,
          error: "Context7 301: missing or unsafe redirect target",
        };
      }
      redirectUsed = true;
      redirected = true;
      currentLibraryId = redirect.canonicalId;
      continue;
    }

    if (response.status === 301 && redirectUsed) {
      await discardBody(response, attempt.external);
      return {
        status: "error",
        data: null,
        redirected,
        finalLibraryId: currentLibraryId,
        error: "Context7 301: second redirect is not allowed",
      };
    }

    if (RETRY_STATUSES.has(response.status) && !retried) {
      retried = true;
      const waitMs = parseRetryAfterMs(response.headers.get("Retry-After"));
      await discardBody(response, attempt.external);
      try {
        await delay(waitMs, attempt.external);
      } catch (error) {
        if (isAbortError(error)) throw error;
      }
      continue;
    }

    // Non-retryable error
    let body = "";
    try {
      body = await readErrorBody(response, attempt.signal);
    } catch (error) {
      const kind = abortKind(attempt, error);
      if (kind === "caller") throw abortError();
      if (kind === "timeout") {
        return {
          status: "error",
          data: null,
          redirected,
          finalLibraryId: currentLibraryId,
          error: timeoutError(attempt),
        };
      }
    }
    lastError = providerError(response.status, body, apiKey);
    const errorData = parseErrorData(body);
    return {
      status: "error",
      data: null,
      redirected,
      finalLibraryId: currentLibraryId,
      error: lastError,
      ...(errorData ? { errorData } : {}),
    };
  }
}
