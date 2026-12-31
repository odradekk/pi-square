// === Upstream endpoints ===

export const JINA_URL = "https://s.jina.ai/";
export const JINA_READER_URL = "https://r.jina.ai/";
export const JINA_SVIP_URL = "https://svip.jina.ai/";

export const CONTEXT7_API_BASE = "https://context7.com/api/v2";

// === Web search tool defaults and bounds ===

export const DEFAULT_WEB_SEARCH_LIMIT = 10;
export const MIN_WEB_SEARCH_LIMIT = 1;
export const MAX_WEB_SEARCH_LIMIT = 10;
export const RRF_K = 60;
export const WEB_SEARCH_KINDS = ["web", "news"] as const;
export type WebSearchKind = typeof WEB_SEARCH_KINDS[number];


export const WEB_SEARCH_RECENCIES = ["day", "week", "month", "year"] as const;
export type WebSearchRecency = typeof WEB_SEARCH_RECENCIES[number];
export const WEB_SEARCH_RECENCY_TBS: Readonly<Record<WebSearchRecency, string>> = Object.freeze({
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
});
export const WEB_SEARCH_SVIP_TIMEOUT = 30;

// === Image search tool defaults and bounds ===

export const DEFAULT_WEB_IMAGE_SEARCH_LIMIT = 8;
export const MIN_WEB_IMAGE_SEARCH_LIMIT = 1;
export const MAX_WEB_IMAGE_SEARCH_LIMIT = 10;
export const MAX_WEB_IMAGE_SEARCH_FOCUS = 2;
export const MAX_WEB_IMAGE_SEARCH_SHEETS = 2;
export const WEB_IMAGE_SEARCH_TIMEOUT = 40;
export const WEB_IMAGE_SEARCH_LEGACY_TIMEOUT = 30;
// === Web fetch tool defaults and bounds ===

export const WEB_FETCH_MODES = ["readable", "full", "screenshot", "pageshot"] as const;
export type WebFetchMode = typeof WEB_FETCH_MODES[number];
export type WebFetchContentMode = "readable" | "full";
export type WebFetchScreenshotMode = "screenshot" | "pageshot";
export const WEB_FETCH_MAX_SCREENSHOT_URLS = 2;
export const WEB_FETCH_SCREENSHOT_TIMEOUT = 40;
export const WEB_FETCH_QUESTION_TIMEOUT = 25;
export const WEB_FETCH_QUESTION_MAX_LENGTH = 500;
export const DEFAULT_WEB_FETCH_PASSAGES = 1;
export const MIN_WEB_FETCH_PASSAGES = 1;
export const MAX_WEB_FETCH_PASSAGES = 5;
export const DEFAULT_WEB_FETCH_PASSAGE_SIZE = 100;
export const MIN_WEB_FETCH_PASSAGE_SIZE = 50;
export const MAX_WEB_FETCH_PASSAGE_SIZE = 500;

export const DEFAULT_WEB_FETCH_MODE: WebFetchMode = "readable";
export const DEFAULT_WEB_FETCH_MAX_TOKENS = 12_000;
export const MIN_WEB_FETCH_MAX_TOKENS = 500;
export const MAX_WEB_FETCH_MAX_TOKENS = 50_000;
export const WEB_FETCH_THIN_CONTENT_THRESHOLD = 200;
export const WEB_FETCH_RETRY_TIMEOUT = 30;
export const WEB_FETCH_RETAIN_LINKS = ["all", "text", "none"] as const;
export type WebFetchRetainLinks = typeof WEB_FETCH_RETAIN_LINKS[number];

// === Web search ===

export interface WebSearchResultMatch {
  query: string;
  rank: number;
}

export interface WebSearchResult {
  title: string;
  url: string;
  description: string;
  matches: WebSearchResultMatch[];
  date?: string;
  source?: string;
}

/**
 * Small structured copy of a merged search result.
 * Holds lightweight fields for callers that inspect details; the full
 * model-facing text stays in `content`.
 */
export interface WebSearchResultDetail {
  title: string;
  url: string;
  description: string;
  provenance: string;
  date?: string;
  source?: string;
}

export interface WebSearchFailedQuery {
  query: string;
  error: string;
}

export interface WebSearchDetails {
  queries: string[];
  failedQueries: WebSearchFailedQuery[];
  count: number;
  phase: "searching" | "merging" | "done";
  totalBeforeDedup?: number;
  totalAfterDedup?: number;
  /** Structured copy of the merged results (success path only). */
  results?: WebSearchResultDetail[];
  /** Effective provider endpoint; `s.jina.ai` also marks a recency fallback. */
  endpoint?: "svip.jina.ai" | "s.jina.ai";
  /** Recency token (`day`, `week`, `month`, `year`) requested for this search. */
  recency?: string;
  /** True when a recency-filtered request fell back to `s.jina.ai`. */
  recencyFallback?: boolean;
  /** Bounded note stating a degraded provider path. */
  note?: string;
  error?: string;
}

// === Web fetch ===

export interface WebFetchPageMeta {
  url: string;
  finalUrl: string;
  lines: number;
  tokens?: number;
  retried: boolean;
}

export interface WebFetchFailedUrl {
  url: string;
  error: string;
  retried: boolean;
}

/**
 * Ordered per-page metadata for the fetch result.
 *
 * `start`/`end` are UTF-16 offsets into the final `content` string that bound
 * the page's serialized section; `bodyStart` bounds just the Markdown body
 * (page content plus optional links/images sections), excluding the metadata
 * header. Consumers can slice `result.content[0].text` with these offsets so
 * the large body text is not duplicated inside `details`.
 */
export interface WebFetchPageDetails {
  url: string;
  title: string;
  description?: string;
  finalUrl?: string;
  publishedTime?: string;
  warning?: string;
  lines: number;
  tokens?: number;
  usage?: string;
  retried: boolean;
  error?: string;
  /** Inclusive start offset of this page's serialized section in `content`. */
  start: number;
  /** Exclusive end offset of this page's serialized section in `content`. */
  end: number;
  /** Start offset of the Markdown body within `content` (success pages only). */
  bodyStart?: number;
  /** Question excerpt provenance when the page came from a question request. */
  snippetSource?: "content" | "full_content";
  rerankScore?: number;
  passages?: number;
  /** Bounded fallback or non-vision note attached to this page. */
  note?: string;
  /** Screenshot capture mode for `screenshot` and `pageshot` fetches. */
  screenshotMode?: WebFetchScreenshotMode;
  imageWidth?: number;
  imageHeight?: number;
  imageMimeType?: string;
  imageAttached?: boolean;
  imageSource?: "inline" | "url" | "content";
}

export interface WebFetchDetails {
  urls: string[];
  succeeded: number;
  failed: number;
  results: WebFetchPageMeta[];
  failedUrls: WebFetchFailedUrl[];
  /** Ordered per-page metadata with content offsets (completed batch only). */
  pages?: WebFetchPageDetails[];
  /** Number of pages that carried a provider warning (completed batch only). */
  warningCount?: number;
  phase: "fetching" | "done";
  /** Screenshot capture mode for the whole batch when it ran in one. */
  captureMode?: WebFetchScreenshotMode;
  /** Number of screenshot image blocks attached for the model. */
  imagesAttached?: number;
  /** Question excerpt provenance of the first question-extracted page. */
  snippetSource?: "content" | "full_content";
  rerankScore?: number;
  passages?: number;
  error?: string;
}

// === Web image search ===

export interface WebImageSearchResultDetail {
  index: number;
  title: string;
  imageUrl: string;
  pageUrl: string;
  host: string;
  width?: number;
  height?: number;
  source?: string;
  engine?: string;
  /** Set when a requested sheet did not supply this result's tile. */
  tileProblem?: string;
}

export interface WebImageSearchDetails {
  query: string;
  limit: number;
  phase: "searching" | "done";
  endpoint?: "svip.jina.ai" | "s.jina.ai";
  results?: WebImageSearchResultDetail[];
  count?: number;
  sheets?: number;
  focusImages?: number;
  imagesAttached?: number;
  omitted?: number;
  returnUrls?: boolean;
  recency?: string;
  recencyFallback?: boolean;
  note?: string;
  error?: string;
}

// === Context7 constants ===

export const CONTEXT7_ORIGIN = "https://context7.com";
export const CONTEXT7_RAW_CAP = 2 * 1024 * 1024; // 2 MiB
export const CONTEXT7_LIBRARY_SEARCH_MARKDOWN_CAP = 32_000;
export const CONTEXT7_LIBRARY_SEARCH_DETAILS_CAP = 128_000;
export const CONTEXT7_LIBRARY_DOCS_MARKDOWN_CAP = 200_000;
export const CONTEXT7_LIBRARY_DOCS_DETAILS_CAP = 128_000;
export const CONTEXT7_RETRY_WAIT_CAP_MS = 5_000;
export const CONTEXT7_ERROR_BODY_CAP = 8 * 1024;
export const CONTEXT7_RETRY_AFTER_METADATA_CAP_SECONDS = 86_400;
export const CONTEXT7_MAX_REQUESTS = 3;
export const CONTEXT7_REQUEST_TIMEOUT_MS = 60_000;
export const CONTEXT7_VERSION_MAX_LENGTH = 100;
export const CONTEXT7_LANGUAGE_MAX_LENGTH = 40;

export const DEFAULT_LIBRARY_SEARCH_LIMIT = 5;
export const MIN_LIBRARY_SEARCH_LIMIT = 1;
export const MAX_LIBRARY_SEARCH_LIMIT = 10;

export const DEFAULT_LIBRARY_DOCS_MAX_TOKENS = 12_000;
export const MIN_LIBRARY_DOCS_MAX_TOKENS = 500;
export const MAX_LIBRARY_DOCS_MAX_TOKENS = 50_000;

export const CONTEXT7_LIBRARY_ID_PATTERN = "^\\/[^\/]+\/[^\/]+([\\/@][^\/]+)?$";

// === Context7 mode and kind types ===

export const CONTEXT7_MODES = ["quality", "fast"] as const;
export type Context7Mode = typeof CONTEXT7_MODES[number];
export const CONTEXT7_KINDS = ["all", "code", "info"] as const;
export type Context7Kind = typeof CONTEXT7_KINDS[number];
export type Context7Status = "ready" | "pending" | "error";

// === Context7 client result types ===

export interface Context7SearchResult {
  status: Context7Status;
  data: unknown;
  retryAfter?: number;
  /** Bounded provider message carried by a 202 pending response. */
  message?: string;
  error?: string;
}

export interface Context7ContextResult {
  status: Context7Status;
  data: unknown;
  redirected: boolean;
  finalLibraryId: string;
  retryAfter?: number;
  /** Bounded provider message carried by a 202 pending response. */
  message?: string;
  /** Parsed provider JSON error body, when one was readable. */
  errorData?: Record<string, unknown>;
  error?: string;
}

export interface Context7VersionDetail {
  libraryId?: string;
  requested?: string;
  served?: string | null;
  status?: "verified" | "unverified";
  currentVersion?: string;
  noMatchIn?: string;
}

// === Context7 library_search tool detail types ===

export interface LibrarySearchCandidateDetail {
  rank: number;
  id: string;
  title: string;
  description?: string;
  branch?: string;
  lastUpdateDate?: string;
  state?: string;
  totalTokens?: number;
  totalSnippets?: number;
  stars?: number;
  trustScore?: number;
  benchmarkScore?: number;
  versions?: string[];
  source?: string;
}

export interface LibrarySearchCounts {
  received: number;
  invalid: number;
  eligible: number;
  returned: number;
  oversized: number;
  omitted: number;
}

export interface LibrarySearchDetails {
  libraryName: string;
  query: string;
  status: Context7Status;
  mode: Context7Mode;
  limit: number;
  searchFilterApplied?: boolean;
  candidates: LibrarySearchCandidateDetail[];
  counts: LibrarySearchCounts;
  phase: "searching" | "done";
  retryAfter?: number;
  error?: string;
}

// === Context7 library_docs tool detail types ===

export interface LibraryDocsCodeItemDetail {
  language?: string;
  code: string;
}

export interface LibraryDocsCodeSnippetDetail {
  title: string;
  description?: string;
  language?: string;
  source?: string;
  pageTitle?: string;
  tokens: number;
  rank?: number;
  codeList: LibraryDocsCodeItemDetail[];
}

export interface LibraryDocsInfoSnippetDetail {
  source?: string;
  breadcrumb?: string;
  tokens: number;
  rank?: number;
  content: string;
}
export interface LibraryDocsKindCounts {
  received: number;
  invalid: number;
  eligible: number;
  returned: number;
  oversized: number;
  omitted: number;
}

export interface LibraryDocsDetails {
  libraryId: string;
  finalLibraryId: string;
  query: string;
  status: Context7Status;
  redirected: boolean;
  kind: Context7Kind;
  mode: Context7Mode;
  maxTokens: number;
  requestedVersion?: string;
  language?: string;
  version?: Context7VersionDetail;
  rules: Record<string, unknown> | null;
  rulesOmitted: boolean;
  codeSnippets: LibraryDocsCodeSnippetDetail[];
  infoSnippets: LibraryDocsInfoSnippetDetail[];
  codeCounts: LibraryDocsKindCounts;
  infoCounts: LibraryDocsKindCounts;
  estimatedTokens: number;
  phase: "fetching" | "done";
  retryAfter?: number;
  error?: string;
}
