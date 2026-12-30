import { errorMessage, isAbortError, HttpError } from "../shared/errors";
import { fetchJson } from "../shared/http";
import { parseInlineImageBuffer } from "../shared/image-download";
import {
  MAX_PROVIDER_DATE_CODE_POINTS,
  MAX_PROVIDER_SOURCE_CODE_POINTS,
  MAX_PROVIDER_WARNING_CODE_POINTS,
  normalizeProviderMetadata,
} from "../shared/render";
import {
  JINA_READER_URL,
  JINA_SVIP_URL,
  JINA_URL,
  WEB_FETCH_QUESTION_TIMEOUT,
  WEB_FETCH_SCREENSHOT_TIMEOUT,
  WEB_IMAGE_SEARCH_LEGACY_TIMEOUT,
  WEB_IMAGE_SEARCH_TIMEOUT,
  WEB_SEARCH_RECENCY_TBS,
  WEB_SEARCH_SVIP_TIMEOUT,
  type WebFetchContentMode,
  type WebFetchRetainLinks,
  type WebFetchScreenshotMode,
  type WebSearchKind,
  type WebSearchRecency,
} from "../types";

// === Search ===

export interface JinaSearchEntry {
  title: string;
  url: string;
  description: string;
  date?: string;
  source?: string;
}

export interface SearchJinaParams {
  query: string;
  apiKey: string;
  count: number;
  sites?: string[];
  language?: string;
  country?: string;
  noCache?: boolean;
  kind?: WebSearchKind;
  signal?: AbortSignal;
}

export function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Sends a POST search request to Jina and normalizes the `data` array into
 * entries with title, url, description, and optional publication date and
 * source. Discards entries without a valid HTTP(S) URL, coerces absent
 * title/description to empty strings, and never retains a `content` field.
 */
export async function searchJina(params: SearchJinaParams): Promise<JinaSearchEntry[]> {
  const { query, apiKey, count, sites = [], language, country, noCache, kind, signal } = params;

  const url = new URL(JINA_URL);
  for (const site of sites) {
    url.searchParams.append("site", site);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Respond-With": "no-content",
  };
  if (noCache) {
    headers["X-No-Cache"] = "true";
  }

  const body: Record<string, unknown> = { q: query, num: count };
  if (language) body.hl = language;
  if (country) body.gl = country;
  if (kind === "news") body.type = "news";

  const data = await fetchJson<any>(url.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });

  const entries = Array.isArray(data?.data) ? data.data : [];
  return entries
    .filter((entry: any) => isValidHttpUrl(entry?.url))
    .map((entry: any) => {
      const date = normalizeProviderMetadata(entry.date, MAX_PROVIDER_DATE_CODE_POINTS)
        ?? normalizeProviderMetadata(entry.publishedTime, MAX_PROVIDER_DATE_CODE_POINTS);
      const source = normalizeProviderMetadata(entry.source, MAX_PROVIDER_SOURCE_CODE_POINTS);
      const normalized: JinaSearchEntry = {
        title: typeof entry.title === "string" ? entry.title : "",
        url: entry.url,
        description: typeof entry.description === "string" ? entry.description : "",
      };
      if (date) normalized.date = date;
      if (source) normalized.source = source;
      return normalized;
    });
}

// === Reader ===

export interface JinaTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface JinaLinkSummary {
  text: string;
  url: string;
}

export interface JinaImageSummary {
  alt: string;
  url: string;
}

export interface JinaPageContent {
  title: string;
  finalUrl: string;
  description: string;
  content: string;
  tokenUsage?: JinaTokenUsage;
  links?: JinaLinkSummary[];
  images?: JinaImageSummary[];
  warning?: string;
  publishedTime?: string;
}

export interface FetchJinaOptions {
  mode: WebFetchContentMode;
  maxTokens: number;
  noCache?: boolean;
  includeLinks?: boolean;
  describeImages?: boolean;
  targetSelector?: string;
  removeSelector?: string;
  waitForSelector?: string;
  retainLinks?: WebFetchRetainLinks;
  stripImages?: boolean;
  /** Retry-only: forces browser engine, no-cache, timeout, and timing. */
  browser?: boolean;
  timeout?: number;
  respondTiming?: string;
}

function normalizeTokenUsage(usage: unknown): JinaTokenUsage | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as Record<string, unknown>;
  const result: JinaTokenUsage = {};
  const promptTokens = u.prompt_tokens ?? u.promptTokens;
  const completionTokens = u.completion_tokens ?? u.completionTokens;
  const totalTokens = u.tokens ?? u.total_tokens ?? u.totalTokens;
  if (typeof promptTokens === "number") result.promptTokens = promptTokens;
  if (typeof completionTokens === "number") result.completionTokens = completionTokens;
  if (typeof totalTokens === "number") result.totalTokens = totalTokens;
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeLinks(value: unknown): JinaLinkSummary[] | undefined {
  const links: JinaLinkSummary[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string" && isValidHttpUrl(item)) {
        links.push({ text: "", url: item });
      } else if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>;
        const url = typeof entry.url === "string" ? entry.url : typeof entry.href === "string" ? entry.href : "";
        const text = typeof entry.text === "string" ? entry.text : typeof entry.title === "string" ? entry.title : "";
        if (isValidHttpUrl(url)) links.push({ text, url });
      }
    }
  } else if (value && typeof value === "object") {
    for (const [text, url] of Object.entries(value as Record<string, unknown>)) {
      if (isValidHttpUrl(url)) links.push({ text, url });
    }
  }
  return links.length > 0 ? links : undefined;
}

function normalizeImages(value: unknown): JinaImageSummary[] | undefined {
  const images: JinaImageSummary[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string" && isValidHttpUrl(item)) {
        images.push({ alt: "", url: item });
      } else if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>;
        const url = typeof entry.url === "string" ? entry.url : typeof entry.src === "string" ? entry.src : "";
        const alt = typeof entry.alt === "string" ? entry.alt : typeof entry.title === "string" ? entry.title : "";
        if (isValidHttpUrl(url)) images.push({ alt, url });
      }
    }
  } else if (value && typeof value === "object") {
    for (const [alt, url] of Object.entries(value as Record<string, unknown>)) {
      if (isValidHttpUrl(url)) images.push({ alt, url });
    }
  }
  return images.length > 0 ? images : undefined;
}

/**
 * Requests a single page from Jina Reader by POSTing `{ url }` to the reader
 * endpoint so URL fragments stay intact, and normalizes the JSON envelope into
 * title, final URL, description, content, token usage, links, images, and
 * optional warning/publication metadata. Non-2xx responses throw `HttpError`
 * with the opaque body text.
 */
export async function fetchJinaPage(
  url: string,
  apiKey: string,
  options: FetchJinaOptions,
  signal?: AbortSignal,
): Promise<JinaPageContent> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Respond-With": options.mode === "readable" ? "content" : "markdown",
    "X-Max-Tokens": String(options.maxTokens),
  };

  const noCache = options.browser || options.noCache;
  if (noCache) headers["X-No-Cache"] = "true";
  if (options.includeLinks) headers["X-With-Links-Summary"] = "true";
  if (options.describeImages) {
    headers["X-With-Generated-Alt"] = "true";
    headers["X-With-Images-Summary"] = "true";
  }
  if (options.targetSelector) headers["X-Target-Selector"] = options.targetSelector;
  if (options.removeSelector) headers["X-Remove-Selector"] = options.removeSelector;
  if (options.waitForSelector) headers["X-Wait-For-Selector"] = options.waitForSelector;
  if (options.retainLinks !== undefined) headers["X-Retain-Links"] = options.retainLinks;
  if (options.stripImages) headers["X-Retain-Images"] = "none";
  if (options.browser) {
    headers["X-Engine"] = "browser";
    headers["X-Timeout"] = String(options.timeout ?? 30);
    if (options.respondTiming) {
      headers["X-Respond-Timing"] = options.respondTiming;
    }
  }

  const data = await fetchJson<any>(JINA_READER_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ url }),
    signal,
  });
  const payload = data?.data ?? data ?? {};

  const warning = normalizeProviderMetadata(payload.warning, MAX_PROVIDER_WARNING_CODE_POINTS);
  const publishedTime = normalizeProviderMetadata(payload.publishedTime, MAX_PROVIDER_DATE_CODE_POINTS);

  const page: JinaPageContent = {
    title: typeof payload.title === "string" ? payload.title : "",
    finalUrl: typeof payload.url === "string" ? payload.url : url,
    description: typeof payload.description === "string" ? payload.description : "",
    content: typeof payload.content === "string" ? payload.content : "",
    tokenUsage: normalizeTokenUsage(payload.usage),
    links: normalizeLinks(payload.links),
    images: normalizeImages(payload.images),
  };
  if (warning) page.warning = warning;
  if (publishedTime) page.publishedTime = publishedTime;
  return page;
}


// === SVIP and visual endpoints ===

/** Provider failure that permits falling back to the standard endpoint. */
export class JinaSvipFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JinaSvipFallbackError";
  }
}

/** Question extraction returned without a usable reranked excerpt. */
export class JinaQuestionIncompleteError extends JinaSvipFallbackError {
  readonly unrankedReason?: string;

  constructor(message: string, unrankedReason?: string) {
    super(message);
    this.name = "JinaQuestionIncompleteError";
    this.unrankedReason = unrankedReason;
  }
}

function makeAbortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

function isFallbackHttpStatus(status: number): boolean {
  return status === 404 || status === 405 || (status >= 500 && status <= 599);
}

interface PostJinaJsonOptions {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
  timeoutSeconds: number;
  signal?: AbortSignal;
  /** Wraps fallback-eligible failures in `JinaSvipFallbackError`. */
  classifyFallback: boolean;
}

/**
 * POSTs one JSON request with a client-side timeout merged with the caller
 * signal. Timeouts reject independently of whether the transport honours
 * cancellation, so provider fallback never hangs on a stalled socket.
 */
async function postJinaJson(options: PostJinaJsonOptions): Promise<any> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.apiKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(options.headers ?? {}),
  };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutSeconds * 1000);
  const onAbort = () => controller.abort();
  const caller = options.signal;
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener("abort", onAbort, { once: true });
  }

  const abortPromise = new Promise<never>((_, reject) => {
    const rejectAborted = () => reject(makeAbortError());
    if (controller.signal.aborted) rejectAborted();
    else controller.signal.addEventListener("abort", rejectAborted, { once: true });
  });
  abortPromise.catch(() => {});

  const attempt = (async () => {
    const response = await fetch(options.url, {
      method: "POST",
      headers,
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new HttpError(response.status, body);
    }
    return await response.json();
  })();
  attempt.catch(() => {});

  try {
    return await Promise.race([attempt, abortPromise]);
  } catch (error) {
    if (caller?.aborted) {
      if (isAbortError(error)) throw error;
      throw makeAbortError();
    }
    if (timedOut) {
      const message = `Request timed out after ${options.timeoutSeconds}s`;
      if (options.classifyFallback) throw new JinaSvipFallbackError(message);
      throw new Error(message);
    }
    if (error instanceof JinaSvipFallbackError) throw error;
    if (error instanceof HttpError) {
      if (options.classifyFallback && isFallbackHttpStatus(error.status)) {
        throw new JinaSvipFallbackError(error.message);
      }
      throw error;
    }
    if (error instanceof SyntaxError) {
      if (options.classifyFallback) throw new JinaSvipFallbackError("Response was not valid JSON");
      throw error;
    }
    if (options.classifyFallback) {
      throw new JinaSvipFallbackError(errorMessage(error));
    }
    throw error;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", onAbort);
  }
}

function applySiteOperators(query: string, sites: string[]): string {
  if (sites.length === 0) return query;
  const terms = sites.map((site) => `site:${site}`);
  return `(${query}) (${terms.join(" OR ")})`;
}

function normalizeSvipSearchEntries(entries: unknown[]): JinaSearchEntry[] {
  return entries
    .filter((entry: any) => isValidHttpUrl(entry?.url))
    .map((entry: any) => {
      const date = normalizeProviderMetadata(entry.date, MAX_PROVIDER_DATE_CODE_POINTS)
        ?? normalizeProviderMetadata(entry.publishedTime, MAX_PROVIDER_DATE_CODE_POINTS);
      const source = normalizeProviderMetadata(entry.engine, MAX_PROVIDER_SOURCE_CODE_POINTS)
        ?? normalizeProviderMetadata(entry.source, MAX_PROVIDER_SOURCE_CODE_POINTS);
      const description = typeof entry.snippet === "string"
        ? entry.snippet
        : (typeof entry.description === "string" ? entry.description : "");
      const normalized: JinaSearchEntry = {
        title: typeof entry.title === "string" ? entry.title : "",
        url: entry.url,
        description,
      };
      if (date) normalized.date = date;
      if (source) normalized.source = source;
      return normalized;
    });
}

export interface SearchJinaRecencyParams {
  query: string;
  apiKey: string;
  count: number;
  sites?: string[];
  language?: string;
  country?: string;
  noCache?: boolean;
  recency: WebSearchRecency;
  signal?: AbortSignal;
}

export interface JinaSearchOutcome {
  entries: JinaSearchEntry[];
  endpoint: "svip.jina.ai" | "s.jina.ai";
  recencyFallback: boolean;
}

/**
 * Searches `svip.jina.ai` with a Jina `tbs` recency operator. Fallback-eligible
 * failures (404/405/5xx, timeout, network error, non-JSON, or a missing
 * `results` array) fall back to `s.jina.ai`, which applies no recency filter.
 * 401/403/429 and caller cancellation propagate without fallback.
 */
export async function searchJinaWithRecency(params: SearchJinaRecencyParams): Promise<JinaSearchOutcome> {
  const tbs = WEB_SEARCH_RECENCY_TBS[params.recency];
  const queries = applySiteOperators(params.query, params.sites ?? []);
  const body: Record<string, unknown> = { q: queries, num: params.count, tbs };
  if (params.country) body.gl = params.country;
  if (params.language) body.hl = params.language;
  const headers: Record<string, string> = { "X-Respond-With": "no-content" };
  if (params.noCache) headers["X-No-Cache"] = "true";
  try {
    const data = await postJinaJson({
      url: JINA_SVIP_URL,
      apiKey: params.apiKey,
      body,
      headers,
      timeoutSeconds: WEB_SEARCH_SVIP_TIMEOUT,
      signal: params.signal,
      classifyFallback: true,
    });
    if (!Array.isArray(data?.results)) {
      throw new JinaSvipFallbackError("Search response had no results array");
    }
    return {
      entries: normalizeSvipSearchEntries(data.results),
      endpoint: "svip.jina.ai",
      recencyFallback: false,
    };
  } catch (error) {
    if (params.signal?.aborted || !(error instanceof JinaSvipFallbackError)) throw error;
    const entries = await searchJina({
      query: params.query,
      apiKey: params.apiKey,
      count: params.count,
      sites: params.sites,
      language: params.language,
      country: params.country,
      noCache: params.noCache,
      kind: "web",
      signal: params.signal,
    });
    return { entries, endpoint: "s.jina.ai", recencyFallback: true };
  }
}

export interface JinaImageResult {
  title: string;
  imageUrl: string;
  pageUrl: string;
  width?: number;
  height?: number;
  source?: string;
  engine?: string;
}

export interface JinaImageSheet {
  mimeType?: string;
  data?: string;
  width?: number;
  height?: number;
  /** One-based result numbers covered by this sheet. */
  resultNumbers: number[];
}

export interface SearchJinaImagesParams {
  query: string;
  apiKey: string;
  count: number;
  sheets?: boolean;
  recency?: WebSearchRecency;
  language?: string;
  country?: string;
  signal?: AbortSignal;
}

export interface JinaImageSheetException {
  /** One-based result number whose sheet tile had a problem. */
  result?: number;
  drawn?: boolean;
  reason?: string;
}

export interface JinaImageSearchOutcome {
  results: JinaImageResult[];
  sheets: JinaImageSheet[];
  /** Optional provider-reported per-tile sheet exceptions. */
  sheetExceptions: JinaImageSheetException[];
  endpoint: "svip.jina.ai" | "s.jina.ai";
  /** The fallback endpoint applied no recency filter. */
  recencyDropped: boolean;
  /** Sheets were requested from the fallback endpoint and are unavailable. */
  sheetsUnavailable: boolean;
}

function numericDimension(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function normalizeSvipImageResults(entries: unknown[]): JinaImageResult[] {
  const results: JinaImageResult[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (!isValidHttpUrl(entry.imageUrl)) continue;
    const result: JinaImageResult = {
      title: typeof entry.title === "string" ? entry.title : "",
      imageUrl: entry.imageUrl,
      pageUrl: isValidHttpUrl(entry.url) ? entry.url : "",
    };
    const width = numericDimension(entry.width);
    const height = numericDimension(entry.height);
    if (width !== undefined) result.width = width;
    if (height !== undefined) result.height = height;
    const engine = normalizeProviderMetadata(entry.engine, MAX_PROVIDER_SOURCE_CODE_POINTS);
    if (engine) result.engine = engine;
    const source = normalizeProviderMetadata(entry.source, MAX_PROVIDER_SOURCE_CODE_POINTS);
    if (source) result.source = source;
    results.push(result);
  }
  return results;
}

function normalizeLegacyImageResults(entries: unknown[]): JinaImageResult[] {
  const results: JinaImageResult[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (!isValidHttpUrl(entry.imageUrl)) continue;
    const result: JinaImageResult = {
      title: typeof entry.title === "string" ? entry.title : "",
      imageUrl: entry.imageUrl,
      pageUrl: isValidHttpUrl(entry.url) ? entry.url : "",
    };
    const width = numericDimension(entry.imageWidth);
    const height = numericDimension(entry.imageHeight);
    if (width !== undefined) result.width = width;
    if (height !== undefined) result.height = height;
    const source = normalizeProviderMetadata(entry.source, MAX_PROVIDER_SOURCE_CODE_POINTS);
    if (source) result.source = source;
    results.push(result);
  }
  return results;
}

function normalizeImageSheets(value: unknown): JinaImageSheet[] {
  if (!Array.isArray(value)) return [];
  const sheets: JinaImageSheet[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const sheet: JinaImageSheet = { resultNumbers: [] };
    if (typeof entry.mime_type === "string") sheet.mimeType = entry.mime_type;
    if (typeof entry.data === "string") sheet.data = entry.data;
    const width = numericDimension(entry.width);
    const height = numericDimension(entry.height);
    if (width !== undefined) sheet.width = width;
    if (height !== undefined) sheet.height = height;
    if (Array.isArray(entry.results)) {
      sheet.resultNumbers = entry.results
        .filter((item): item is number => typeof item === "number" && Number.isInteger(item) && item >= 1);
    }
    sheets.push(sheet);
  }
  return sheets;
}

function normalizeSheetExceptions(value: unknown): JinaImageSheetException[] {
  if (!Array.isArray(value)) return [];
  const exceptions: JinaImageSheetException[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.result !== "number" || !Number.isInteger(entry.result) || entry.result < 1) continue;
    const exception: JinaImageSheetException = { result: entry.result };
    if (typeof entry.drawn === "boolean") exception.drawn = entry.drawn;
    const reason = normalizeProviderMetadata(entry.reason, MAX_PROVIDER_WARNING_CODE_POINTS);
    if (reason) exception.reason = reason;
    exceptions.push(exception);
  }
  return exceptions;
}

/**
 * Searches images on `svip.jina.ai`, falling back to `s.jina.ai` with
 * `X-Respond-With: no-content` on fallback-eligible failures. The legacy
 * response uses `imageWidth`/`imageHeight`/`source` fields and never carries
 * sheets or a recency filter.
 */
export async function searchJinaImages(params: SearchJinaImagesParams): Promise<JinaImageSearchOutcome> {
  const body: Record<string, unknown> = { q: params.query, type: "images", num: params.count };
  if (params.sheets) body.sheets = true;
  if (params.recency) body.tbs = WEB_SEARCH_RECENCY_TBS[params.recency];
  if (params.language) body.hl = params.language;
  if (params.country) body.gl = params.country;
  try {
    const data = await postJinaJson({
      url: JINA_SVIP_URL,
      apiKey: params.apiKey,
      body,
      timeoutSeconds: WEB_IMAGE_SEARCH_TIMEOUT,
      signal: params.signal,
      classifyFallback: true,
    });
    if (!Array.isArray(data?.results)) {
      throw new JinaSvipFallbackError("Image search response had no results array");
    }
    return {
      results: normalizeSvipImageResults(data.results),
      sheets: normalizeImageSheets(data.sheets),
      sheetExceptions: normalizeSheetExceptions(data.sheet_exceptions),
      endpoint: "svip.jina.ai",
      recencyDropped: false,
      sheetsUnavailable: false,
    };
  } catch (error) {
    if (params.signal?.aborted || !(error instanceof JinaSvipFallbackError)) throw error;
    const legacyBody: Record<string, unknown> = { q: params.query, type: "images", num: params.count };
    if (params.language) legacyBody.hl = params.language;
    if (params.country) legacyBody.gl = params.country;
    const data = await postJinaJson({
      url: JINA_URL,
      apiKey: params.apiKey,
      body: legacyBody,
      headers: { "X-Respond-With": "no-content" },
      timeoutSeconds: WEB_IMAGE_SEARCH_LEGACY_TIMEOUT,
      signal: params.signal,
      classifyFallback: false,
    });
    if (!Array.isArray(data?.data)) {
      throw new Error("Image search response had no data array");
    }
    return {
      results: normalizeLegacyImageResults(data.data),
      sheets: [],
      sheetExceptions: [],
      endpoint: "s.jina.ai",
      recencyDropped: Boolean(params.recency),
      sheetsUnavailable: Boolean(params.sheets),
    };
  }
}

export interface JinaScreenshot {
  mode: WebFetchScreenshotMode;
  title: string;
  url: string;
  inline?: { bytes: Uint8Array; mimeType: string };
  imageUrl?: string;
  content: string;
  warning?: string;
  usage?: JinaTokenUsage;
}

export interface FetchJinaScreenshotOptions {
  noCache?: boolean;
  signal?: AbortSignal;
}

/**
 * Requests a screenshot or full-page pageshot from Jina Reader. The response
 * usually carries an inline serialized Buffer plus a signed URL; the caller
 * prefers the verified inline payload and downloads the URL anonymously only
 * when inline data is missing or invalid.
 */
export async function fetchJinaScreenshot(
  url: string,
  mode: WebFetchScreenshotMode,
  apiKey: string,
  options: FetchJinaScreenshotOptions = {},
): Promise<JinaScreenshot> {
  const headers: Record<string, string> = {
    "X-Respond-With": mode,
    "X-Remove-Overlay": "true",
    "X-Timeout": "30",
  };
  if (options.noCache) headers["X-No-Cache"] = "true";
  const data = await postJinaJson({
    url: JINA_READER_URL,
    apiKey,
    body: { url },
    headers,
    timeoutSeconds: WEB_FETCH_SCREENSHOT_TIMEOUT,
    signal: options.signal,
    classifyFallback: false,
  });
  const payload = data?.data ?? data ?? {};
  const inlineRaw = mode === "pageshot" ? payload.pageshot : payload.screenshot;
  const inline = parseInlineImageBuffer(inlineRaw);
  const primaryUrl = mode === "pageshot" ? payload.pageshotUrl : payload.screenshotUrl;
  const secondaryUrl = mode === "pageshot" ? payload.screenshotUrl : undefined;
  const imageUrl = isValidHttpUrl(primaryUrl)
    ? primaryUrl
    : (isValidHttpUrl(secondaryUrl) ? secondaryUrl : undefined);
  const result: JinaScreenshot = {
    mode,
    title: typeof payload.title === "string" ? payload.title : "",
    url: isValidHttpUrl(payload.url) ? payload.url : url,
    content: typeof payload.content === "string" ? payload.content : "",
  };
  if (inline) result.inline = inline;
  if (imageUrl) result.imageUrl = imageUrl;
  const warning = normalizeProviderMetadata(payload.warning, MAX_PROVIDER_WARNING_CODE_POINTS);
  if (warning) result.warning = warning;
  const usage = normalizeTokenUsage(payload.usage);
  if (usage) result.usage = usage;
  return result;
}

export interface JinaQuestionExcerpt {
  text: string;
  rerankScore: number;
}

export interface JinaQuestionResult {
  title: string;
  url: string;
  excerpts: JinaQuestionExcerpt[];
  rerankScore: number;
  snippetSource: string;
}

export interface FetchJinaQuestionOptions {
  passages: number;
  passageSize: number;
  noCache?: boolean;
  signal?: AbortSignal;
}

function extractUnrankedReason(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const record = meta as Record<string, unknown>;
  const direct = normalizeProviderMetadata(record.unranked_reason, 80);
  if (direct) return direct;
  for (const key of ["reranker_detail", "ranking", "reranker"]) {
    const nested = record[key];
    if (nested && typeof nested === "object") {
      const reason = normalizeProviderMetadata((nested as Record<string, unknown>).unranked_reason, 80);
      if (reason) return reason;
    }
  }
  return undefined;
}

/**
 * Asks `svip.jina.ai` for question-focused excerpts from one URL. Success
 * requires `results[0].snippet` to be a non-empty string AND
 * `results[0].rerank_score` to be a number; anything else throws a fallback or
 * incomplete error so the caller retrieves the whole page instead.
 */
export async function fetchJinaQuestion(
  url: string,
  question: string,
  apiKey: string,
  options: FetchJinaQuestionOptions,
): Promise<JinaQuestionResult> {
  const headers: Record<string, string> = {};
  if (options.noCache) headers["X-No-Cache"] = "true";
  const data = await postJinaJson({
    url: JINA_SVIP_URL,
    apiKey,
    body: {
      q: question,
      url,
      topk: options.passages,
      chunk_size: options.passageSize,
      deep_timeout: 20000,
    },
    headers,
    timeoutSeconds: WEB_FETCH_QUESTION_TIMEOUT,
    signal: options.signal,
    classifyFallback: true,
  });
  const results = Array.isArray(data?.results) ? data.results : [];
  const first = results[0] as Record<string, unknown> | undefined;
  const firstSnippet = typeof first?.snippet === "string" ? first.snippet.trim() : "";
  const firstScore = typeof first?.rerank_score === "number" && Number.isFinite(first.rerank_score)
    ? first.rerank_score
    : undefined;
  if (!first || !firstSnippet || firstScore === undefined) {
    const unrankedReason = extractUnrankedReason(data?.meta);
    throw new JinaQuestionIncompleteError(
      unrankedReason
        ? `Question extraction was not ranked (${unrankedReason})`
        : "Question extraction returned no ranked excerpt",
      unrankedReason,
    );
  }
  const excerpts: JinaQuestionExcerpt[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const text = typeof entry.snippet === "string" ? entry.snippet.trim() : "";
    const score = typeof entry.rerank_score === "number" && Number.isFinite(entry.rerank_score)
      ? entry.rerank_score
      : undefined;
    if (!text || score === undefined) continue;
    excerpts.push({ text, rerankScore: score });
    if (excerpts.length >= options.passages) break;
  }
  return {
    title: typeof first.title === "string" ? first.title : "",
    url: isValidHttpUrl(first.url) ? first.url : url,
    excerpts,
    rerankScore: firstScore,
    snippetSource: typeof first.snippet_source === "string" && first.snippet_source
      ? first.snippet_source
      : "content",
  };
}
