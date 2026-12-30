import { fetchJson } from "../shared/http";
import {
  MAX_PROVIDER_DATE_CODE_POINTS,
  MAX_PROVIDER_SOURCE_CODE_POINTS,
  MAX_PROVIDER_WARNING_CODE_POINTS,
  normalizeProviderMetadata,
} from "../shared/render";
import { JINA_READER_URL, JINA_URL, type WebFetchRetainLinks, type WebSearchKind } from "../types";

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
  mode: "readable" | "full";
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
