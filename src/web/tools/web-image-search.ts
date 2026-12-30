import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { getServiceKey } from "../shared/auth";
import { errorMessage, isAbortError } from "../shared/errors";
import {
  decodeBase64Image,
  downloadImage,
  prepareImageContent,
  supportsVision,
  type PreparedImageContent,
} from "../shared/image-download";
import { MAX_PROVIDER_WARNING_CODE_POINTS, normalizeProviderMetadata } from "../shared/render";
import {
  isValidHttpUrl,
  searchJinaImages,
  type JinaImageResult,
} from "../clients/jina";
import {
  DEFAULT_WEB_IMAGE_SEARCH_LIMIT,
  MAX_WEB_IMAGE_SEARCH_FOCUS,
  MAX_WEB_IMAGE_SEARCH_LIMIT,
  MAX_WEB_IMAGE_SEARCH_SHEETS,
  MIN_WEB_IMAGE_SEARCH_LIMIT,
  WEB_SEARCH_RECENCIES,
  type WebImageSearchDetails,
  type WebImageSearchResultDetail,
  type WebSearchRecency,
} from "../types";

const MAX_TITLE_CODE_POINTS = 200;
const SHEET_LIMITS = { maxWidth: 2048, maxHeight: 2048 } as const;
const FOCUS_LIMITS = { maxWidth: 1024, maxHeight: 1024 } as const;
const NON_VISION_NOTE = "[Current model does not support images. Pictures are given as URLs.]";

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

function normalizeIso2(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return undefined;
  return /^[A-Za-z]{2}$/.test(text) ? text : "";
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function imageSearchError(query: string, limit: number, message: string) {
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    details: { query, limit, phase: "done", error: message } as WebImageSearchDetails,
  };
}

function validateFocus(value: unknown): { indices?: number[]; error?: string } {
  if (value === undefined) return {};
  if (!Array.isArray(value)) return { error: "focus must be an array of one or two result numbers" };
  if (value.length === 0 || value.length > MAX_WEB_IMAGE_SEARCH_FOCUS) {
    return { error: `focus accepts one or two result numbers` };
  }
  const seen = new Set<number>();
  const indices: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > MAX_WEB_IMAGE_SEARCH_LIMIT) {
      return { error: `focus entries must be whole numbers between 1 and ${MAX_WEB_IMAGE_SEARCH_LIMIT}` };
    }
    if (!seen.has(item)) {
      seen.add(item);
      indices.push(item);
    }
  }
  return { indices };
}

interface AttachedSheet {
  prepared: PreparedImageContent;
}

export type WebImageSearchDownloader = typeof downloadImage;

export interface WebImageSearchDeps {
  /** Replaces the pinned image download path in tests. */
  download?: WebImageSearchDownloader;
}

export function createWebImageSearchToolDefinition(deps: WebImageSearchDeps = {}): ToolDefinition<any, any> {
  const download = deps.download ?? downloadImage;
  return {
    name: "web_image_search",
    label: "Image search",
    description:
      "Search the web for images via Jina and return numbered image and page URLs. With a vision-capable model, Jina sheet images and up to two requested full-size focus images are attached; non-vision models receive URLs only. Use return_urls to skip downloads and sheets.",
    promptSnippet: "Use web_image_search to find images and get their URLs plus optional attached image sheets.",
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Image search query (1-500 characters)",
      }),
      limit: Type.Optional(
        Type.Number({
          minimum: MIN_WEB_IMAGE_SEARCH_LIMIT,
          maximum: MAX_WEB_IMAGE_SEARCH_LIMIT,
          description: `Maximum image results (default: ${DEFAULT_WEB_IMAGE_SEARCH_LIMIT}, range ${MIN_WEB_IMAGE_SEARCH_LIMIT}-${MAX_WEB_IMAGE_SEARCH_LIMIT})`,
        }),
      ),
      recency: Type.Optional(
        StringEnum(WEB_SEARCH_RECENCIES, {
          description: "\"day\", \"week\", \"month\", or \"year\" restricts results by age; the fallback endpoint ignores it",
        }),
      ),
      focus: Type.Optional(
        Type.Array(Type.Number({ minimum: 1, maximum: MAX_WEB_IMAGE_SEARCH_LIMIT }), {
          minItems: 1,
          maxItems: MAX_WEB_IMAGE_SEARCH_FOCUS,
          description: "One or two 1-based result numbers whose original images are attached at full size",
        }),
      ),
      language: Type.Optional(
        Type.String({ minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$", description: "Two-letter language code (e.g. 'en'), lowercased" }),
      ),
      country: Type.Optional(
        Type.String({ minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$", description: "Two-letter country code (e.g. 'US'), uppercased" }),
      ),
      return_urls: Type.Optional(
        Type.Boolean({ description: "Return only numbered result URLs; skip sheet images and image downloads" }),
      ),
    }, { additionalProperties: false }),
    async execute(_toolCallId: string, params: any, signal?: AbortSignal, onUpdate?: (update: any) => void, ctx?: unknown) {
      const query = typeof params?.query === "string" ? params.query.trim() : "";
      const limit = clampInteger(params?.limit, DEFAULT_WEB_IMAGE_SEARCH_LIMIT, MIN_WEB_IMAGE_SEARCH_LIMIT, MAX_WEB_IMAGE_SEARCH_LIMIT);
      const returnUrls = params?.return_urls === true;

      if (!query) {
        return imageSearchError(query, limit, "query must be a non-empty string");
      }
      if (query.length > 500) {
        return imageSearchError(query, limit, "query must be at most 500 characters");
      }

      const recencyInput = params?.recency;
      let recency: WebSearchRecency | undefined;
      if (recencyInput !== undefined) {
        if (typeof recencyInput !== "string" || !(WEB_SEARCH_RECENCIES as readonly string[]).includes(recencyInput)) {
          return imageSearchError(query, limit, `recency must be one of ${WEB_SEARCH_RECENCIES.join(", ")}`);
        }
        recency = recencyInput as WebSearchRecency;
      }

      const languageInput = normalizeIso2(params?.language);
      if (languageInput === "") return imageSearchError(query, limit, "language must be a two-letter code");
      const countryInput = normalizeIso2(params?.country);
      if (countryInput === "") return imageSearchError(query, limit, "country must be a two-letter code");
      const language = languageInput ? languageInput.toLowerCase() : undefined;
      const country = countryInput ? countryInput.toUpperCase() : undefined;

      const focus = validateFocus(params?.focus);
      if (focus.error) return imageSearchError(query, limit, focus.error);
      const focusIndices = focus.indices ?? [];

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
            query,
            limit,
            phase: "done",
            error: "Missing JINA_API_KEY",
          } as WebImageSearchDetails,
        };
      }

      const vision = supportsVision(ctx);
      const wantSheets = !returnUrls && vision;

      onUpdate?.({
        content: [{ type: "text" as const, text: "Searching images..." }],
        details: { query, limit, phase: "searching" } as WebImageSearchDetails,
      });

      try {
        const outcome = await searchJinaImages({
          query,
          apiKey,
          count: limit,
          sheets: wantSheets,
          recency,
          language,
          country,
          signal,
        });
        const results = outcome.results;

        for (const index of focusIndices) {
          if (index > results.length) {
            return imageSearchError(query, limit, `focus index ${index} is out of range for ${results.length} result${results.length === 1 ? "" : "s"}`);
          }
        }

        const notes: string[] = [];
        let omitted = 0;
        const tileProblems = new Map<number, string>();
        const attachedSheets: AttachedSheet[] = [];
        const attachedFocus: Array<{ index: number; prepared: PreparedImageContent }> = [];

        if (outcome.sheetsUnavailable && !returnUrls) {
          notes.push("Sheets are unavailable from the fallback endpoint.");
        }
        if (outcome.recencyDropped) {
          notes.push("The fallback endpoint did not apply the recency filter.");
        }

        if (wantSheets && outcome.sheets.length > 0) {
          const declaredCoverage = new Set<number>();
          for (const sheet of outcome.sheets) {
            for (const number of sheet.resultNumbers) declaredCoverage.add(number);
          }
          const attachedCoverage = new Set<number>();
          const failedCoverage = new Set<number>();
          for (let sheetIndex = 0; sheetIndex < outcome.sheets.length; sheetIndex++) {
            const sheet = outcome.sheets[sheetIndex];
            if (sheetIndex >= MAX_WEB_IMAGE_SEARCH_SHEETS) {
              for (const number of sheet.resultNumbers) failedCoverage.add(number);
              continue;
            }
            const decoded = decodeBase64Image(sheet.data, sheet.mimeType);
            if (!decoded) {
              omitted += 1;
              for (const number of sheet.resultNumbers) failedCoverage.add(number);
              continue;
            }
            const prepared = await prepareImageContent(decoded.bytes, decoded.mimeType, SHEET_LIMITS);
            if (!prepared) {
              omitted += 1;
              for (const number of sheet.resultNumbers) failedCoverage.add(number);
              continue;
            }
            attachedSheets.push({ prepared });
            for (const number of sheet.resultNumbers) attachedCoverage.add(number);
          }
          for (const number of declaredCoverage) {
            if (!attachedCoverage.has(number) && failedCoverage.has(number)) {
              tileProblems.set(number, "sheet image omitted");
            }
          }
        }

        for (const exception of outcome.sheetExceptions) {
          if (exception.result === undefined) continue;
          const reason = exception.reason
            ?? (exception.drawn === false
              ? "sheet tile was not drawn"
              : exception.drawn === true
                ? "sheet tile was drawn with an exception"
                : "sheet exception");
          const prior = tileProblems.get(exception.result);
          const combined = prior && prior !== reason ? `${prior}; ${reason}` : reason;
          tileProblems.set(
            exception.result,
            normalizeProviderMetadata(combined, MAX_PROVIDER_WARNING_CODE_POINTS) ?? reason,
          );
        }

        if (wantSheets && !outcome.sheetsUnavailable) {
          const total = results.length;
          if (outcome.sheets.length === 0) {
            notes.push(
              total > 0
                ? `No sheet image was returned; ${total} result${total === 1 ? "" : "s"} ${total === 1 ? "is" : "are"} available as URLs only.`
                : "No sheet image was returned.",
            );
          } else if (attachedSheets.length === 0) {
            notes.push(
              total > 0
                ? `No sheet image could be attached; ${total} result${total === 1 ? "" : "s"} ${total === 1 ? "is" : "are"} available as URLs only.`
                : "No sheet image could be attached.",
            );
          }
        }

        if (!returnUrls && vision && focusIndices.length > 0) {
          for (const focusIndex of focusIndices) {
            const result = results[focusIndex - 1];
            if (!result || !isValidHttpUrl(result.imageUrl)) {
              omitted += 1;
              continue;
            }
            try {
              const downloaded = await download(result.imageUrl, { signal });
              const prepared = await prepareImageContent(downloaded.bytes, downloaded.mimeType, FOCUS_LIMITS);
              if (!prepared) {
                omitted += 1;
                continue;
              }
              attachedFocus.push({ index: focusIndex, prepared });
            } catch (error) {
              if (isAbortError(error)) throw error;
              omitted += 1;
            }
          }
        }

        if (!vision) notes.push(NON_VISION_NOTE);
        if (omitted > 0) {
          notes.push(`${omitted} image${omitted === 1 ? "" : "s"} could not be attached and ${omitted === 1 ? "was" : "were"} omitted.`);
        }

        const detailResults: WebImageSearchResultDetail[] = results.map((result: JinaImageResult, index: number) => {
          const pageUrl = result.pageUrl || result.imageUrl;
          const detail: WebImageSearchResultDetail = {
            index: index + 1,
            title: normalizeProviderMetadata(result.title, MAX_TITLE_CODE_POINTS) || hostOf(pageUrl) || `Result ${index + 1}`,
            imageUrl: result.imageUrl,
            pageUrl: result.pageUrl,
            host: hostOf(pageUrl),
          };
          if (result.width !== undefined) detail.width = result.width;
          if (result.height !== undefined) detail.height = result.height;
          if (result.source) detail.source = result.source;
          if (result.engine) detail.engine = result.engine;
          const tileProblem = tileProblems.get(index + 1);
          if (tileProblem) detail.tileProblem = tileProblem;
          return detail;
        });

        const lines: string[] = [];
        if (detailResults.length === 0) {
          lines.push("No images found.");
        }
        for (const detail of detailResults) {
          lines.push(`[${detail.index}] ${detail.title}`);
          const metaParts: string[] = [];
          if (detail.host) metaParts.push(detail.host);
          if (detail.width !== undefined && detail.height !== undefined) metaParts.push(`${detail.width}×${detail.height}`);
          if (detail.source) metaParts.push(detail.source);
          if (detail.engine) metaParts.push(detail.engine);
          if (metaParts.length > 0) lines.push(`    ${metaParts.join(" · ")}`);
          lines.push(`    image: ${detail.imageUrl}`);
          if (detail.pageUrl) lines.push(`    page: ${detail.pageUrl}`);
          if (detail.tileProblem) lines.push(`    tile: ${detail.tileProblem}`);
          lines.push("");
        }
        const textBody = lines.join("\n").trimEnd();
        const textLines: string[] = [];
        if (textBody) textLines.push(textBody);
        if (notes.length > 0) {
          if (textLines.length > 0) textLines.push("");
          for (const note of notes) textLines.push(note);
        }
        const text = textLines.join("\n");

        const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
          { type: "text" as const, text },
        ];
        for (const attached of attachedSheets) {
          content.push(attached.prepared.content);
        }
        for (const attached of attachedFocus) {
          content.push({ type: "text" as const, text: `Result ${attached.index} at full size:` });
          content.push(attached.prepared.content);
        }

        const imagesAttached = attachedSheets.length + attachedFocus.length;
        const details: WebImageSearchDetails = {
          query,
          limit,
          phase: "done",
          endpoint: outcome.endpoint,
          results: detailResults,
          count: detailResults.length,
          sheets: attachedSheets.length,
          focusImages: attachedFocus.length,
          imagesAttached,
          omitted,
          returnUrls,
        };
        if (recency) details.recency = recency;
        if (outcome.recencyDropped) details.recencyFallback = true;
        if (notes.length > 0) details.note = notes.join(" ");

        return { content, details };
      } catch (error) {
        if (isAbortError(error)) {
          return {
            content: [{ type: "text" as const, text: "Search cancelled." }],
            details: { query, limit, phase: "done", error: "Cancelled" } as WebImageSearchDetails,
          };
        }
        const message = errorMessage(error);
        return {
          content: [{ type: "text" as const, text: `Search error: ${message}` }],
          details: { query, limit, phase: "done", error: message } as WebImageSearchDetails,
        };
      }
    },
  };
}

export function registerWebImageSearchTool(pi: ExtensionAPI): void {
  pi.registerTool(createWebImageSearchToolDefinition());
}
