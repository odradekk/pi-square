import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { getServiceKey } from "../shared/auth";
import { HttpError, errorMessage, isAbortError } from "../shared/errors";
import {
  fetchJinaPage,
  fetchJinaQuestion,
  fetchJinaScreenshot,
  isValidHttpUrl,
  JinaQuestionIncompleteError,
  JinaSvipFallbackError,
  type FetchJinaOptions,
  type JinaPageContent,
} from "../clients/jina";
import { downloadImage, prepareImageContent, supportsVision, type PreparedImageContent } from "../shared/image-download";
import {
  MAX_PROVIDER_DATE_CODE_POINTS,
  MAX_PROVIDER_WARNING_CODE_POINTS,
  normalizeProviderMetadata,
  normalizeUrl,
  shortenUrl,
} from "../shared/render";
import {
  DEFAULT_WEB_FETCH_MODE,
  DEFAULT_WEB_FETCH_MAX_TOKENS,
  DEFAULT_WEB_FETCH_PASSAGES,
  DEFAULT_WEB_FETCH_PASSAGE_SIZE,
  MAX_WEB_FETCH_MAX_TOKENS,
  MAX_WEB_FETCH_PASSAGES,
  MAX_WEB_FETCH_PASSAGE_SIZE,
  MIN_WEB_FETCH_MAX_TOKENS,
  MIN_WEB_FETCH_PASSAGES,
  MIN_WEB_FETCH_PASSAGE_SIZE,
  WEB_FETCH_MAX_SCREENSHOT_URLS,
  WEB_FETCH_MODES,
  WEB_FETCH_QUESTION_MAX_LENGTH,
  WEB_FETCH_RETAIN_LINKS,
  WEB_FETCH_RETRY_TIMEOUT,
  WEB_FETCH_THIN_CONTENT_THRESHOLD,
  type WebFetchContentMode,
  type WebFetchDetails,
  type WebFetchPageDetails,
  type WebFetchFailedUrl,
  type WebFetchMode,
  type WebFetchPageMeta,
  type WebFetchRetainLinks,
  type WebFetchScreenshotMode,
} from "../types";

function countNonWhitespace(text: string): number {
  return text.replace(/\s/g, "").length;
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

function webFetchDedupeKey(rawUrl: string): string {
  const normalized = normalizeUrl(rawUrl);
  try {
    const { hash } = new URL(rawUrl);
    return hash ? `${normalized}${hash}` : normalized;
  } catch {
    return normalized;
  }
}

function shouldRetryError(error: unknown): boolean {
  if (error instanceof HttpError) {
    return error.status === 408 || (error.status >= 500 && error.status <= 599);
  }
  return error instanceof TypeError;
}

function formatError(error: unknown): string {
  if (error instanceof HttpError) return `Jina ${error.status}: ${error.body}`;
  return errorMessage(error);
}

function formatTokenUsage(usage: JinaPageContent["tokenUsage"]): string | undefined {
  if (!usage) return undefined;
  if (usage.totalTokens !== undefined) return `${usage.totalTokens} tokens`;
  if (usage.promptTokens !== undefined || usage.completionTokens !== undefined) {
    return `${usage.promptTokens ?? 0}+${usage.completionTokens ?? 0} tokens`;
  }
  return undefined;
}

const MAX_SELECTOR_LENGTH = 500;
const SELECTOR_CONTROL_PATTERN = /[\r\n\0-\x1f\x7f]/;
const NON_LATIN1_PATTERN = /[^\x00-\xff]/;

function formatPageWarning(warning: string): string {
  return normalizeProviderMetadata(warning, MAX_PROVIDER_WARNING_CODE_POINTS) ?? "";
}

function splitTopLevelSelectors(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  let escaped = false;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (const char of value) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (quote) {
      current += char;
      if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "(") parenDepth += 1;
    else if (char === ")" && parenDepth > 0) parenDepth -= 1;
    else if (char === "[") bracketDepth += 1;
    else if (char === "]" && bracketDepth > 0) bracketDepth -= 1;
    if (char === "," && parenDepth === 0 && bracketDepth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

interface SelectorNormalization {
  value?: string;
  error?: string;
}

function normalizeSelector(value: unknown, field: string): SelectorNormalization {
  if (value === undefined || value === null) return {};
  if (typeof value !== "string") return { error: `${field} must be a string` };
  if (SELECTOR_CONTROL_PATTERN.test(value)) return { error: `${field} must not contain newlines or control characters` };
  if (NON_LATIN1_PATTERN.test(value)) return { error: `${field} must contain only Latin-1 characters` };
  const normalized = splitTopLevelSelectors(value).map((part) => part.trim()).filter(Boolean).join(", ");
  if (!normalized) return { error: `${field} must contain at least one selector` };
  if (normalized.length > MAX_SELECTOR_LENGTH) return { error: `${field} must be at most ${MAX_SELECTOR_LENGTH} characters` };
  return { value: normalized };
}

function webFetchInputError(urls: string[], message: string) {
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    details: {
      urls,
      succeeded: 0,
      failed: 0,
      results: [],
      failedUrls: [],
      phase: "done",
      error: message,
    } as WebFetchDetails,
  };
}

interface WebFetchContentOptions extends FetchJinaOptions {
  question?: string;
  passages?: number;
  passageSize?: number;
}

interface WebFetchQuestionMeta {
  question: string;
  snippetSource: "content" | "full_content";
  rerankScore?: number;
  passages?: number;
  note?: string;
}

interface WebFetchCaptureMeta {
  mode: WebFetchScreenshotMode;
  width?: number;
  height?: number;
  mimeType?: string;
  attached: boolean;
  source: "inline" | "url" | "content";
}

interface WebFetchOutcome {
  url: string;
  result?: JinaPageContent;
  error?: string;
  retried: boolean;
  image?: PreparedImageContent;
  question?: WebFetchQuestionMeta;
  capture?: WebFetchCaptureMeta;
  note?: string;
}

async function webFetchContentWithRetry(
  url: string,
  apiKey: string,
  options: WebFetchContentOptions,
  signal?: AbortSignal,
): Promise<WebFetchOutcome> {
  let retried = false;

  try {
    const result = await fetchJinaPage(url, apiKey, options, signal);
    if (countNonWhitespace(result.content) >= WEB_FETCH_THIN_CONTENT_THRESHOLD) {
      return { url, result, retried: false };
    }
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (!shouldRetryError(error)) {
      return { url, error: formatError(error), retried: false };
    }
  }

  retried = true;
  try {
    const result = await fetchJinaPage(
      url,
      apiKey,
      { ...options, browser: true, timeout: WEB_FETCH_RETRY_TIMEOUT, respondTiming: "network-idle" },
      signal,
    );
    return { url, result, retried };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return { url, error: formatError(error), retried };
  }
}

function describeQuestionFallback(error: unknown): string {
  if (error instanceof JinaQuestionIncompleteError) {
    const reason = error.unrankedReason ? ` (${error.unrankedReason})` : "";
    return `Question extraction returned no ranked excerpt${reason}`;
  }
  if (error instanceof HttpError) return `Question extraction returned HTTP ${error.status}`;
  const message = errorMessage(error);
  return message ? `Question extraction failed (${message})` : "Question extraction failed";
}

async function webFetchWithQuestion(
  url: string,
  apiKey: string,
  options: WebFetchContentOptions,
  signal?: AbortSignal,
): Promise<WebFetchOutcome> {
  if (!options.question) {
    return webFetchContentWithRetry(url, apiKey, options, signal);
  }
  try {
    const result = await fetchJinaQuestion(url, options.question, apiKey, {
      passages: options.passages ?? DEFAULT_WEB_FETCH_PASSAGES,
      passageSize: options.passageSize ?? DEFAULT_WEB_FETCH_PASSAGE_SIZE,
      noCache: options.noCache,
      signal,
    });
    const content = result.excerpts.map((excerpt) => excerpt.text).join("\n\n");
    const page: JinaPageContent = {
      title: result.title,
      finalUrl: result.url || url,
      description: "",
      content,
    };
    return {
      url,
      result: page,
      retried: false,
      question: {
        question: options.question,
        snippetSource: "content",
        rerankScore: result.rerankScore,
        passages: result.excerpts.length,
      },
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (!(error instanceof JinaSvipFallbackError)) {
      return { url, error: formatError(error), retried: false };
    }
    const explanation = describeQuestionFallback(error);
    const fallback = await webFetchContentWithRetry(url, apiKey, options, signal);
    if (fallback.result) {
      fallback.question = {
        question: options.question,
        snippetSource: "full_content",
        note: `${explanation}; returned the full page content instead.`,
      };
    }
    return fallback;
  }
}

async function fetchScreenshotOutcome(
  url: string,
  mode: WebFetchScreenshotMode,
  apiKey: string,
  noCache: boolean,
  vision: boolean,
  signal: AbortSignal | undefined,
  download: typeof downloadImage,
): Promise<WebFetchOutcome> {
  try {
    const captured = await fetchJinaScreenshot(url, mode, apiKey, { noCache, signal });
    const inlineBytes = captured.inline?.bytes;
    const inlineMime = captured.inline?.mimeType;
    let bytes = inlineBytes;
    let mimeType = inlineMime;
    let source: "inline" | "url" | "content" = inlineBytes ? "inline" : (captured.imageUrl ? "url" : "content");
    let downloadError: string | undefined;
    // Non-vision models never need the pixels; skip the anonymous download.
    if (vision && !bytes && captured.imageUrl) {
      try {
        const downloaded = await download(captured.imageUrl, { signal });
        bytes = downloaded.bytes;
        mimeType = downloaded.mimeType;
        source = "url";
      } catch (error) {
        if (isAbortError(error)) throw error;
        downloadError = errorMessage(error);
      }
    }
    const page: JinaPageContent = {
      title: captured.title,
      finalUrl: captured.url,
      description: "",
      content: captured.content,
    };
    if (captured.warning) page.warning = captured.warning;
    if (captured.usage) page.tokenUsage = captured.usage;
    if (!vision && (inlineBytes || captured.imageUrl)) {
      return {
        url,
        result: page,
        retried: false,
        capture: { mode, attached: false, source },
        note: "[Current model does not support images. The screenshot is omitted from this request.]",
      };
    }
    if (bytes && mimeType) {
      const prepared = await prepareImageContent(
        bytes,
        mimeType,
        mode === "pageshot" ? { maxWidth: 1024, maxHeight: 6000 } : { maxWidth: 1024, maxHeight: 1024 },
      );
      const capture: WebFetchCaptureMeta = {
        mode,
        attached: Boolean(prepared),
        source,
      };
      if (prepared) {
        capture.width = prepared.width;
        capture.height = prepared.height;
        capture.mimeType = prepared.content.mimeType;
      } else {
        capture.mimeType = mimeType;
      }
      const outcome: WebFetchOutcome = { url, result: page, retried: false, capture };
      if (prepared) outcome.image = prepared;
      else outcome.note = "The screenshot image could not be prepared for the model.";
      return outcome;
    }
    if (captured.content.trim()) {
      const note = downloadError
        ? `Screenshot could not be retrieved (${downloadError}); returned page content instead.`
        : "Screenshot was unavailable; returned page content instead.";
      return {
        url,
        result: page,
        retried: false,
        capture: { mode, attached: false, source: "content" },
        note,
      };
    }
    return { url, error: downloadError ?? "Screenshot was not returned", retried: false };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return { url, error: formatError(error), retried: false };
  }
}

export type WebFetchDownloader = typeof downloadImage;

export interface WebFetchDeps {
  /** Replaces the pinned image download path in tests. */
  download?: WebFetchDownloader;
}

export function createWebFetchToolDefinition(deps: WebFetchDeps = {}): ToolDefinition<any, any> {
  const download = deps.download ?? downloadImage;
  return {
    name: "web_fetch",
    label: "Web fetch",
    description:
      "Retrieve readable or full Markdown for one to five URLs via Jina Reader. Preserves input order, permits partial URL failure, and retries once on transient failure or thin content. Returns page metadata, content, optional link/image summaries, and reader warnings or publication times when present. Optional selector headers target, remove, or wait for DOM content. Set mode to \"screenshot\" for a viewport capture or \"pageshot\" for a full-page capture: these modes accept at most two URLs, attach the image only for vision models, and silently ignore every content-only option (max_tokens, include_links, describe_images, target_selector, remove_selector, wait_for_selector, retain_links, strip_images, question, passages, passage_size). Set question to receive the best-ranked excerpt for that question instead of the whole page in readable or full mode; do not use question for tables, code blocks, or exact lists.",
    promptSnippet: "Use web_fetch to read the content of web pages (1-5 URLs). Returns Markdown with metadata.",
    parameters: Type.Object({
      urls: Type.Array(Type.String(), {
        minItems: 1,
        maxItems: 5,
        description: "One to five HTTP(S) URLs to fetch (normalized and de-duplicated, preserving input order)",
      }),
      mode: Type.Optional(
        StringEnum(WEB_FETCH_MODES, {
          description: `"readable" extracts main content (default); "full" returns full page Markdown; "screenshot" captures a viewport screenshot; "pageshot" captures a full-page screenshot; both screenshot modes accept at most two URLs and ignore content-only options`,
        }),
      ),
      max_tokens: Type.Optional(
        Type.Number({
          minimum: MIN_WEB_FETCH_MAX_TOKENS,
          maximum: MAX_WEB_FETCH_MAX_TOKENS,
          description: `Maximum tokens per page (default: ${DEFAULT_WEB_FETCH_MAX_TOKENS}, range ${MIN_WEB_FETCH_MAX_TOKENS}-${MAX_WEB_FETCH_MAX_TOKENS})`,
        }),
      ),
      no_cache: Type.Optional(Type.Boolean({ description: "Bypass Jina cache when true" })),
      include_links: Type.Optional(Type.Boolean({ description: "Include a links summary when true" })),
      describe_images: Type.Optional(Type.Boolean({ description: "Include generated alt text and an images summary when true" })),
      target_selector: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: MAX_SELECTOR_LENGTH,
          description: "CSS selector for the content area to extract (comma-separated selectors are normalized)",
        }),
      ),
      remove_selector: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: MAX_SELECTOR_LENGTH,
          description: "CSS selector for elements to remove from the page (comma-separated selectors are normalized)",
        }),
      ),
      wait_for_selector: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: MAX_SELECTOR_LENGTH,
          description: "CSS selector to wait for before reading the page (comma-separated selectors are normalized)",
        }),
      ),
      retain_links: Type.Optional(
        StringEnum(WEB_FETCH_RETAIN_LINKS, {
          description: `"all", "text", or "none" controls link retention; omitted unless explicitly set`,
        }),
      ),
      strip_images: Type.Optional(
        Type.Boolean({
          description: "Remove images from the extracted content when true (sends X-Retain-Images: none); cannot be combined with describe_images",
        }),
      ),
      question: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: WEB_FETCH_QUESTION_MAX_LENGTH,
          description: "Question to answer with the best-ranked page excerpts in readable or full mode; do not use for tables, code blocks, or exact lists; ignored by screenshot modes",
        }),
      ),
      passages: Type.Optional(
        Type.Number({
          minimum: MIN_WEB_FETCH_PASSAGES,
          maximum: MAX_WEB_FETCH_PASSAGES,
          description: `Number of ranked excerpts requested with question (default: ${DEFAULT_WEB_FETCH_PASSAGES}, range ${MIN_WEB_FETCH_PASSAGES}-${MAX_WEB_FETCH_PASSAGES}); ignored without question`,
        }),
      ),
      passage_size: Type.Optional(
        Type.Number({
          minimum: MIN_WEB_FETCH_PASSAGE_SIZE,
          maximum: MAX_WEB_FETCH_PASSAGE_SIZE,
          description: `Excerpt chunk size requested with question (default: ${DEFAULT_WEB_FETCH_PASSAGE_SIZE}, range ${MIN_WEB_FETCH_PASSAGE_SIZE}-${MAX_WEB_FETCH_PASSAGE_SIZE}); ignored without question`,
        }),
      ),
    }, { additionalProperties: false }),
    async execute(_toolCallId: string, params: any, signal?: AbortSignal, onUpdate?: (update: any) => void, ctx?: unknown) {
      const rawUrls = (params.urls ?? [])
        .map((u: unknown) => String(u).trim())
        .filter(Boolean);
      const urls: string[] = [];
      const seen = new Set<string>();
      for (const raw of rawUrls) {
        const dedupeKey = webFetchDedupeKey(raw);
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          urls.push(raw);
        }
      }

      let mode: WebFetchMode = DEFAULT_WEB_FETCH_MODE;
      if (params.mode !== undefined) {
        if (typeof params.mode !== "string" || !(WEB_FETCH_MODES as readonly string[]).includes(params.mode)) {
          return webFetchInputError(urls, `mode must be one of ${WEB_FETCH_MODES.join(", ")}`);
        }
        mode = params.mode as WebFetchMode;
      }
      const isScreenshotMode = mode === "screenshot" || mode === "pageshot";
      const captureMode: WebFetchScreenshotMode | undefined = mode === "screenshot" || mode === "pageshot" ? mode : undefined;
      const maxTokens = clampInteger(params.max_tokens, DEFAULT_WEB_FETCH_MAX_TOKENS, MIN_WEB_FETCH_MAX_TOKENS, MAX_WEB_FETCH_MAX_TOKENS);

      if (urls.length === 0) {
        return {
          content: [{ type: "text" as const, text: "Error: At least one HTTP(S) URL is required." }],
          details: {
            urls: [],
            succeeded: 0,
            failed: 0,
            results: [],
            failedUrls: [],
            phase: "done",
            error: "At least one HTTP(S) URL is required",
          } as WebFetchDetails,
        };
      }

      const invalidUrls = urls.filter((url) => !isValidHttpUrl(url));
      if (invalidUrls.length > 0) {
        const message = `Invalid HTTP(S) URL${invalidUrls.length === 1 ? "" : "s"}: ${invalidUrls.join(", ")}`;
        return {
          content: [{ type: "text" as const, text: `Error: ${message}` }],
          details: {
            urls,
            succeeded: 0,
            failed: invalidUrls.length,
            results: [],
            failedUrls: invalidUrls.map((url) => ({ url, error: "Invalid HTTP(S) URL", retried: false })),
            phase: "done",
            error: message,
          } as WebFetchDetails,
        };
      }

      if (isScreenshotMode && urls.length > WEB_FETCH_MAX_SCREENSHOT_URLS) {
        return webFetchInputError(
          urls,
          `Screenshot modes accept at most ${WEB_FETCH_MAX_SCREENSHOT_URLS} URLs (got ${urls.length})`,
        );
      }

      // Content-only options are silently ignored in screenshot and pageshot
      // mode so providers that populate every schema property stay usable.
      let targetSelector: SelectorNormalization = {};
      let removeSelector: SelectorNormalization = {};
      let waitForSelector: SelectorNormalization = {};
      let question: string | undefined;
      const passages = clampInteger(params.passages, DEFAULT_WEB_FETCH_PASSAGES, MIN_WEB_FETCH_PASSAGES, MAX_WEB_FETCH_PASSAGES);
      const passageSize = clampInteger(params.passage_size, DEFAULT_WEB_FETCH_PASSAGE_SIZE, MIN_WEB_FETCH_PASSAGE_SIZE, MAX_WEB_FETCH_PASSAGE_SIZE);

      if (!isScreenshotMode) {
        if (params.strip_images === true && params.describe_images === true) {
          return webFetchInputError(urls, "strip_images and describe_images cannot both be true");
        }
        if (params.retain_links !== undefined && !WEB_FETCH_RETAIN_LINKS.includes(params.retain_links)) {
          return webFetchInputError(urls, "retain_links must be \"all\", \"text\", or \"none\"");
        }
        targetSelector = normalizeSelector(params.target_selector, "target_selector");
        if (targetSelector.error) return webFetchInputError(urls, targetSelector.error);
        removeSelector = normalizeSelector(params.remove_selector, "remove_selector");
        if (removeSelector.error) return webFetchInputError(urls, removeSelector.error);
        waitForSelector = normalizeSelector(params.wait_for_selector, "wait_for_selector");
        if (waitForSelector.error) return webFetchInputError(urls, waitForSelector.error);

        if (typeof params.question === "string") {
          const trimmedQuestion = params.question.trim();
          if (trimmedQuestion) {
            if (trimmedQuestion.length > WEB_FETCH_QUESTION_MAX_LENGTH) {
              return webFetchInputError(urls, `question must be at most ${WEB_FETCH_QUESTION_MAX_LENGTH} characters`);
            }
            question = trimmedQuestion;
          }
        }
      }

      const apiKey = getServiceKey("jina", "JINA_API_KEY");
      if (!apiKey) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: Missing JINA_API_KEY. Set the JINA_API_KEY environment variable or add a `jina` key to agent/auth.json.",
            },
          ],
          details: {
            urls,
            succeeded: 0,
            failed: 0,
            results: [],
            failedUrls: [],
            phase: "done",
            error: "Missing JINA_API_KEY",
          } as WebFetchDetails,
        };
      }

      const contentOptions: WebFetchContentOptions = {
        mode: isScreenshotMode ? "readable" : mode as WebFetchContentMode,
        maxTokens,
        noCache: params.no_cache,
        includeLinks: params.include_links,
        describeImages: params.describe_images,
        ...(targetSelector.value ? { targetSelector: targetSelector.value } : {}),
        ...(removeSelector.value ? { removeSelector: removeSelector.value } : {}),
        ...(waitForSelector.value ? { waitForSelector: waitForSelector.value } : {}),
        ...(params.retain_links !== undefined ? { retainLinks: params.retain_links as WebFetchRetainLinks } : {}),
        ...(params.strip_images === true ? { stripImages: true } : {}),
        ...(question ? { question, passages, passageSize } : {}),
      };

      onUpdate?.({
        content: [{ type: "text" as const, text: "Fetching..." }],
        details: {
          urls,
          succeeded: 0,
          failed: 0,
          results: [],
          failedUrls: [],
          phase: "fetching",
          ...(captureMode ? { captureMode } : {}),
        } as WebFetchDetails,
      });

      try {
        const vision = supportsVision(ctx);
        const outcomes = await Promise.all(urls.map((url) =>
          captureMode
            ? fetchScreenshotOutcome(url, captureMode, apiKey, params.no_cache === true, vision, signal, download)
            : webFetchWithQuestion(url, apiKey, contentOptions, signal),
        ));

        const parts: string[] = [];
        const pages: WebFetchPageDetails[] = [];
        const results: WebFetchPageMeta[] = [];
        const failedUrls: WebFetchFailedUrl[] = [];
        const imageItems: Array<{ type: "image"; data: string; mimeType: string }> = [];
        let imagesAttached = 0;
        let warningCount = 0;

        for (const outcome of outcomes) {
          if (outcome.result) {
            const page = outcome.result;
            const serialized = outcome.capture
              ? serializeScreenshotPage(outcome.url, page, outcome.capture, outcome.note)
              : serializePage(outcome.url, page, params, outcome.question, outcome.note);
            parts.push(serialized.text);
            const lines = page.content.split("\n").length;
            const tokens = page.tokenUsage?.totalTokens;
            const usage = formatTokenUsage(page.tokenUsage);
            results.push({
              url: outcome.url,
              finalUrl: page.finalUrl,
              lines,
              tokens,
              retried: outcome.retried,
            });
            const displayPage: WebFetchPageDetails = {
              url: outcome.url,
              title: page.title || shortenUrl(outcome.url),
              lines,
              retried: outcome.retried,
              // Offsets are resolved against the joined content below.
              start: 0,
              end: 0,
              bodyStart: serialized.bodyStart,
            };
            if (page.description) displayPage.description = page.description;
            if (page.finalUrl && page.finalUrl !== outcome.url) displayPage.finalUrl = page.finalUrl;
            if (tokens !== undefined) displayPage.tokens = tokens;
            if (usage) displayPage.usage = usage;
            const publishedTime = normalizeProviderMetadata(page.publishedTime, MAX_PROVIDER_DATE_CODE_POINTS);
            if (publishedTime) displayPage.publishedTime = publishedTime;
            const warning = page.warning ? formatPageWarning(page.warning) : undefined;
            if (warning) {
              displayPage.warning = warning;
              warningCount += 1;
            }
            if (outcome.question) {
              displayPage.snippetSource = outcome.question.snippetSource;
              if (outcome.question.rerankScore !== undefined) displayPage.rerankScore = outcome.question.rerankScore;
              if (outcome.question.passages !== undefined) displayPage.passages = outcome.question.passages;
              if (outcome.question.note) displayPage.note = outcome.question.note;
            }
            if (outcome.capture) {
              displayPage.screenshotMode = outcome.capture.mode;
              if (outcome.capture.width !== undefined) displayPage.imageWidth = outcome.capture.width;
              if (outcome.capture.height !== undefined) displayPage.imageHeight = outcome.capture.height;
              if (outcome.capture.mimeType) displayPage.imageMimeType = outcome.capture.mimeType;
              displayPage.imageAttached = outcome.capture.attached;
              displayPage.imageSource = outcome.capture.source;
              if (outcome.note) displayPage.note = outcome.note;
              if (outcome.image) {
                imageItems.push(outcome.image.content);
                imagesAttached += 1;
              }
            } else if (outcome.note && !outcome.question?.note) {
              displayPage.note = outcome.note;
            }
            pages.push(displayPage);
          } else {
            parts.push(`## ${shortenUrl(outcome.url)}\n\n[Failed: ${outcome.error}]`);
            failedUrls.push({ url: outcome.url, error: outcome.error!, retried: outcome.retried });
            const failedPage: WebFetchPageDetails = {
              url: outcome.url,
              title: shortenUrl(outcome.url),
              lines: 0,
              retried: outcome.retried,
              error: outcome.error!,
              start: 0,
              end: 0,
            };
            if (captureMode) failedPage.screenshotMode = captureMode;
            pages.push(failedPage);
          }
        }

        // Rebuild the joined content (byte-for-byte identical to
        // parts.join("\n\n---\n\n")) while recording absolute UTF-16 offsets
        // for each page section so consumers can slice the body straight out
        // of `content` without duplicating it inside `details`.
        const SECTION_SEPARATOR = "\n\n---\n\n";
        let content = "";
        let offset = 0;
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          const page = pages[i];
          if (!part || !page) continue;
          if (i > 0) {
            content += SECTION_SEPARATOR;
            offset += SECTION_SEPARATOR.length;
          }
          const start = offset;
          page.start = start;
          page.end = start + part.length;
          if (page.bodyStart !== undefined) {
            page.bodyStart = start + page.bodyStart;
          }
          content += part;
          offset += part.length;
        }

        const contentBlocks: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
          { type: "text" as const, text: content },
          ...imageItems,
        ];

        const details: WebFetchDetails = {
          urls,
          succeeded: results.length,
          failed: failedUrls.length,
          results,
          failedUrls,
          pages,
          ...(warningCount > 0 ? { warningCount } : {}),
          ...(captureMode ? { captureMode, imagesAttached } : {}),
          phase: "done",
        };
        const questionPage = pages.find((page) => page.snippetSource !== undefined);
        if (questionPage) {
          details.snippetSource = questionPage.snippetSource!;
          if (questionPage.rerankScore !== undefined) details.rerankScore = questionPage.rerankScore;
          if (questionPage.passages !== undefined) details.passages = questionPage.passages;
        }

        return {
          content: contentBlocks,
          details,
        };
      } catch (error) {
        if (isAbortError(error)) {
          return {
            content: [{ type: "text" as const, text: "Request cancelled." }],
            details: {
              urls,
              succeeded: 0,
              failed: 0,
              results: [],
              failedUrls: [],
              phase: "done",
              error: "Cancelled",
            } as WebFetchDetails,
          };
        }
        const message = errorMessage(error);
        return {
          content: [{ type: "text" as const, text: message }],
          details: {
            urls,
            succeeded: 0,
            failed: 0,
            results: [],
            failedUrls: [],
            phase: "done",
            error: message,
          } as WebFetchDetails,
        };
      }
    },
  };
}

export function registerWebFetchTool(pi: ExtensionAPI): void {
  pi.registerTool(createWebFetchToolDefinition());
}


function serializePage(
  url: string,
  page: JinaPageContent,
  params: any,
  question?: WebFetchQuestionMeta,
  note?: string,
): { text: string; bodyStart: number } {
  const lines: string[] = [];
  const heading = page.title || shortenUrl(url);
  lines.push(`## ${heading}`);
  lines.push(`URL: ${url}`);
  if (page.finalUrl && page.finalUrl !== url) {
    lines.push(`Final URL: ${page.finalUrl}`);
  }
  if (page.description) {
    lines.push(`Description: ${page.description}`);
  }
  const publishedTime = normalizeProviderMetadata(page.publishedTime, MAX_PROVIDER_DATE_CODE_POINTS);
  if (publishedTime) lines.push(`Published: ${publishedTime}`);
  const usage = formatTokenUsage(page.tokenUsage);
  if (usage) lines.push(`Usage: ${usage}`);
  const warning = page.warning ? formatPageWarning(page.warning) : undefined;
  if (warning) lines.push(`Warning: ${warning}`);
  if (question) {
    const questionText = normalizeProviderMetadata(question.question, WEB_FETCH_QUESTION_MAX_LENGTH);
    if (questionText) lines.push(`Question: ${questionText}`);
    if (question.snippetSource === "full_content") lines.push("Snippet source: full_content");
    if (question.snippetSource === "content" && question.passages !== undefined && question.passages > 1) {
      lines.push(`Passages: ${question.passages}`);
    }
  }
  const effectiveNote = note ?? question?.note;
  const noteText = effectiveNote ? normalizeProviderMetadata(effectiveNote, 300) : undefined;
  if (noteText) lines.push(`Note: ${noteText}`);
  lines.push("");
  // The body (page content plus optional links/images sections) begins right
  // after the metadata header and its trailing blank line.
  const bodyStart = lines.join("\n").length + 1;
  lines.push(page.content);

  if (params.include_links && page.links && page.links.length > 0) {
    lines.push("");
    lines.push("### Links");
    for (const link of page.links) {
      const l = link as unknown as Record<string, unknown>;
      const text = typeof l.text === "string" ? l.text : "";
      const href = typeof l.url === "string" ? l.url : "";
      if (text && href) lines.push(`- [${text}](${href})`);
      else if (href) lines.push(`- ${href}`);
    }
  }

  if (params.describe_images && page.images && page.images.length > 0) {
    lines.push("");
    lines.push("### Images");
    for (const img of page.images) {
      const i = img as unknown as Record<string, unknown>;
      const alt = typeof i.alt === "string" ? i.alt : "";
      const src = typeof i.url === "string" ? i.url : "";
      if (alt && src) lines.push(`- ${alt}: ${src}`);
      else if (src) lines.push(`- ${src}`);
    }
  }

  return { text: lines.join("\n"), bodyStart };
}


function serializeScreenshotPage(
  url: string,
  page: JinaPageContent,
  capture: WebFetchCaptureMeta,
  note?: string,
): { text: string; bodyStart: number } {
  const lines: string[] = [];
  const heading = page.title || shortenUrl(url);
  lines.push(`## ${heading}`);
  lines.push(`URL: ${url}`);
  if (page.finalUrl && page.finalUrl !== url) lines.push(`Final URL: ${page.finalUrl}`);
  const publishedTime = normalizeProviderMetadata(page.publishedTime, MAX_PROVIDER_DATE_CODE_POINTS);
  if (publishedTime) lines.push(`Published: ${publishedTime}`);
  const usage = formatTokenUsage(page.tokenUsage);
  if (usage) lines.push(`Usage: ${usage}`);
  const warning = page.warning ? formatPageWarning(page.warning) : undefined;
  if (warning) lines.push(`Warning: ${warning}`);
  const label = capture.mode === "pageshot" ? "Full-page screenshot" : "Screenshot";
  if (capture.width !== undefined && capture.height !== undefined) {
    lines.push(`${label}: ${capture.width}×${capture.height} (${capture.mimeType ?? "image"})`);
  } else if (capture.source === "content") {
    lines.push(`${label}: unavailable; returned page content instead.`);
  } else {
    lines.push(`${label}: not attached.`);
  }
  const noteText = note ? normalizeProviderMetadata(note, 300) : undefined;
  if (noteText) lines.push(`Note: ${noteText}`);
  lines.push("");
  const bodyStart = lines.join("\n").length + 1;
  if (capture.source === "content" && page.content) lines.push(page.content);
  return { text: lines.join("\n"), bodyStart };
}
