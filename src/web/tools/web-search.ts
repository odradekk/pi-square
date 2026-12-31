import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { getServiceKey } from "../shared/auth";
import { errorMessage, isAbortError } from "../shared/errors";
import { searchJina, searchJinaWithRecency, type JinaSearchEntry } from "../clients/jina";
import {
  MAX_PROVIDER_DATE_CODE_POINTS,
  MAX_PROVIDER_SOURCE_CODE_POINTS,
  normalizeProviderMetadata,
  normalizeUrl,
} from "../shared/render";
import {
  DEFAULT_WEB_SEARCH_LIMIT,
  MAX_WEB_SEARCH_LIMIT,
  MIN_WEB_SEARCH_LIMIT,
  RRF_K,
  WEB_SEARCH_KINDS,
  WEB_SEARCH_RECENCIES,
  type WebSearchDetails,
  type WebSearchFailedQuery,
  type WebSearchKind,
  type WebSearchRecency,
  type WebSearchResult,
  type WebSearchResultDetail,
  type WebSearchResultMatch,
} from "../types";

interface QuerySuccess {
  ok: true;
  qi: number;
  query: string;
  entries: JinaSearchEntry[];
  endpoint: "svip.jina.ai" | "s.jina.ai";
  recencyFallback: boolean;
}

interface QueryFailure {
  ok: false;
  qi: number;
  query: string;
  error: string;
}

interface MergedEntry {
  title: string;
  url: string;
  description: string;
  normalizedUrl: string;
  score: number;
  matches: WebSearchResultMatch[];
  bestRank: number;
  firstQueryIndex: number;
  date?: string;
  source?: string;
}

function normalizeSite(site: string): string | null {
  const trimmed = site.trim();
  if (!trimmed) return null;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    return parsed.hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

function webSearchInputError(queries: string[], count: number, message: string) {
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    details: { queries, failedQueries: [], count, phase: "done", error: message } as WebSearchDetails,
  };
}

function formatProvenance(matches: WebSearchResultMatch[], queries: string[]): string {
  const parts = matches.map((m) => {
    const qi = queries.indexOf(m.query);
    return `q${qi >= 0 ? qi + 1 : 1}#${m.rank}`;
  });
  return `[${parts.join(", ")}]`;
}

export function createWebSearchToolDefinition(): ToolDefinition<any, any> {
  return {
    name: "web_search",
    label: "Web search",
    description:
      "Search the web using one to three queries via Jina. Returns ranked result summaries with titles, URLs, descriptions, and dates or sources when the provider reports them, merged across queries using Reciprocal Rank Fusion. Partial query failure is reported per query. Set kind to \"news\" for news results; the provider bills news results at a higher rate (5×). Set recency to restrict web results by age; recency is not supported with kind \"news\".",
    promptSnippet: "Use web_search to find information on the web. Accepts one to three queries and returns ranked summaries.",
    parameters: Type.Object({
      queries: Type.Array(Type.String(), {
        minItems: 1,
        maxItems: 3,
        description: "One to three search queries (trimmed and de-duplicated)",
      }),
      limit: Type.Optional(
        Type.Number({ minimum: MIN_WEB_SEARCH_LIMIT, maximum: MAX_WEB_SEARCH_LIMIT, description: `Maximum results after merging (default: ${DEFAULT_WEB_SEARCH_LIMIT})` }),
      ),
      sites: Type.Optional(
        Type.Array(Type.String(), {
          maxItems: 5,
          description: "Up to five HTTP(S) hosts or hostnames to restrict results to",
        }),
      ),
      language: Type.Optional(
        Type.String({ minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$", description: "Two-letter language code (e.g. 'en'), lowercased" }),
      ),
      country: Type.Optional(
        Type.String({ minLength: 2, maxLength: 2, pattern: "^[A-Za-z]{2}$", description: "Two-letter country code (e.g. 'US'), uppercased" }),
      ),
      no_cache: Type.Optional(Type.Boolean({ description: "Bypass Jina cache when true" })),
      kind: Type.Optional(
        StringEnum(WEB_SEARCH_KINDS, {
          description: `"web" returns general web results (default); "news" requests news results and is billed by the provider at a higher rate (5×)`,
        }),
      ),
      recency: Type.Optional(
        StringEnum(WEB_SEARCH_RECENCIES, {
          description: `"day", "week", "month", or "year" restricts web results by age; not supported with kind "news"; a fallback endpoint ignores the filter`,
        }),
      ),
    }, { additionalProperties: false }),
    async execute(_toolCallId: string, params: any, signal?: AbortSignal, onUpdate?: (update: any) => void) {
      const rawQueries: string[] = (Array.isArray(params.queries) ? params.queries : [])
        .map((query: unknown) => String(query).trim())
        .filter((query: string) => query.length > 0);
      const queries: string[] = [...new Set<string>(rawQueries)];

      const count = clampInteger(params.limit, DEFAULT_WEB_SEARCH_LIMIT, MIN_WEB_SEARCH_LIMIT, MAX_WEB_SEARCH_LIMIT);

      const siteInputs: string[] = (Array.isArray(params.sites) ? params.sites : [])
        .map((site: unknown) => String(site).trim())
        .filter((site: string) => site.length > 0);
      const normalizedSites: Array<string | null> = siteInputs.map(normalizeSite);
      const invalidSites = siteInputs.filter((_site: string, index: number) => normalizedSites[index] === null);
      const sites: string[] = [...new Set<string>(normalizedSites.filter((site): site is string => site !== null))];

      const languageInput = params.language ? String(params.language).trim() : "";
      const countryInput = params.country ? String(params.country).trim() : "";
      const language = languageInput ? languageInput.toLowerCase() : undefined;
      const country = countryInput ? countryInput.toUpperCase() : undefined;

      if (queries.length === 0) {
        return webSearchInputError([], count, "At least one non-empty query is required");
      }
      if (queries.length > 3) {
        return webSearchInputError(queries, count, "At most three unique queries are allowed");
      }
      if (siteInputs.length > 5) {
        return webSearchInputError(queries, count, "At most five sites are allowed");
      }
      if (invalidSites.length > 0) {
        return webSearchInputError(queries, count, `Invalid site: ${invalidSites.join(", ")}`);
      }
      if (languageInput && !/^[A-Za-z]{2}$/.test(languageInput)) {
        return webSearchInputError(queries, count, "language must be a two-letter code");
      }
      if (countryInput && !/^[A-Za-z]{2}$/.test(countryInput)) {
        return webSearchInputError(queries, count, "country must be a two-letter code");
      }

      if (params.kind !== undefined && params.kind !== "web" && params.kind !== "news") {
        return webSearchInputError(queries, count, "kind must be \"web\" or \"news\"");
      }
      const kind: WebSearchKind = params.kind === "news" ? "news" : "web";

      const recencyInput = params.recency;
      let recency: WebSearchRecency | undefined;
      if (recencyInput !== undefined) {
        if (typeof recencyInput !== "string" || !(WEB_SEARCH_RECENCIES as readonly string[]).includes(recencyInput)) {
          return webSearchInputError(queries, count, `recency must be one of ${WEB_SEARCH_RECENCIES.join(", ")}`);
        }
        recency = recencyInput as WebSearchRecency;
      }
      if (recency && kind === "news") {
        return webSearchInputError(queries, count, "recency is not supported with kind \"news\"");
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
            queries,
            failedQueries: [],
            count,
            phase: "done",
            error: "Missing JINA_API_KEY",
          } as WebSearchDetails,
        };
      }

      onUpdate?.({
        content: [{ type: "text" as const, text: "Searching..." }],
        details: { queries, failedQueries: [], count, phase: "searching" } as WebSearchDetails,
      });

      try {
        const queryOutcomes = await Promise.all(
          queries.map(async (query, qi) => {
            try {
              if (recency) {
                const outcome = await searchJinaWithRecency({
                  query,
                  apiKey,
                  count,
                  sites,
                  language,
                  country,
                  noCache: params.no_cache,
                  recency,
                  signal,
                });
                return {
                  ok: true as const,
                  qi,
                  query,
                  entries: outcome.entries,
                  endpoint: outcome.endpoint,
                  recencyFallback: outcome.recencyFallback,
                };
              }
              const entries = await searchJina({
                query,
                apiKey,
                count,
                sites,
                language,
                country,
                noCache: params.no_cache,
                kind,
                signal,
              });
              return { ok: true as const, qi, query, entries, endpoint: "s.jina.ai" as const, recencyFallback: false };
            } catch (error) {
              if (isAbortError(error)) throw error;
              return { ok: false as const, qi, query, error: errorMessage(error) };
            }
          }),
        );

        const failedQueries: WebSearchFailedQuery[] = queryOutcomes
          .filter((o): o is QueryFailure => !o.ok)
          .map((o) => ({ query: o.query, error: o.error }));

        const successes = queryOutcomes.filter((o): o is QuerySuccess => o.ok);

        if (successes.length === 0) {
          const error = failedQueries.map((f) => `${f.query}: ${f.error}`).join("; ");
          return {
            content: [{ type: "text" as const, text: `Search error: ${error}` }],
            details: {
              queries,
              failedQueries,
              count,
              phase: "done",
              error,
            } as WebSearchDetails,
          };
        }

        onUpdate?.({
          content: [{ type: "text" as const, text: "Merging results..." }],
          details: { queries, failedQueries, count, phase: "merging" } as WebSearchDetails,
        });

        const merged = new Map<string, MergedEntry>();
        let totalBeforeDedup = 0;

        for (const { qi, query, entries } of successes) {
          for (let rank = 0; rank < entries.length; rank++) {
            const entry = entries[rank];
            totalBeforeDedup++;
            const norm = normalizeUrl(entry.url);
            const oneBasedRank = rank + 1;
            const rrfScore = 1 / (RRF_K + oneBasedRank);

            const existing = merged.get(norm);
            if (existing) {
              existing.score += rrfScore;
              existing.matches.push({ query, rank: oneBasedRank });
              if (entry.description.length > existing.description.length) {
                existing.description = entry.description;
              }
              existing.bestRank = Math.min(existing.bestRank, oneBasedRank);
              existing.firstQueryIndex = Math.min(existing.firstQueryIndex, qi);
              if (!existing.date && entry.date) existing.date = entry.date;
              if (!existing.source && entry.source) existing.source = entry.source;
            } else {
              merged.set(norm, {
                title: entry.title,
                url: entry.url,
                description: entry.description,
                normalizedUrl: norm,
                score: rrfScore,
                matches: [{ query, rank: oneBasedRank }],
                bestRank: oneBasedRank,
                firstQueryIndex: qi,
                ...(entry.date ? { date: entry.date } : {}),
                ...(entry.source ? { source: entry.source } : {}),
              });
            }
          }
        }

        const sorted = [...merged.values()].sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
          if (a.firstQueryIndex !== b.firstQueryIndex) return a.firstQueryIndex - b.firstQueryIndex;
          return a.normalizedUrl.localeCompare(b.normalizedUrl);
        });

        const limited = sorted.slice(0, count);

        const results: WebSearchResult[] = limited.map((e) => ({
          title: e.title,
          url: e.url,
          description: e.description,
          matches: e.matches,
          ...(e.date ? { date: e.date } : {}),
          ...(e.source ? { source: e.source } : {}),
        }));

        // Lightweight structured copy for callers that inspect details; the
        // full model text is assembled separately below and stays
        // byte-for-byte stable when no date or source metadata is present.
        const resultDetails: WebSearchResultDetail[] = results.map((r) => ({
          title: r.title,
          url: r.url,
          description: r.description,
          provenance: formatProvenance(r.matches, queries),
          ...(r.date ? { date: r.date } : {}),
          ...(r.source ? { source: r.source } : {}),
        }));

        const lines: string[] = [];
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          lines.push(`[${i + 1}] ${r.title}`);
          lines.push(`    ${r.url}`);
          if (r.description) lines.push(`    ${r.description}`);
          const meta: string[] = [];
          const date = normalizeProviderMetadata(r.date, MAX_PROVIDER_DATE_CODE_POINTS);
          const source = normalizeProviderMetadata(r.source, MAX_PROVIDER_SOURCE_CODE_POINTS);
          if (date) meta.push(`Date: ${date}`);
          if (source) meta.push(`Source: ${source}`);
          if (meta.length > 0) lines.push(`    ${meta.join(" · ")}`);
          lines.push(`    ${formatProvenance(r.matches, queries)}`);
          lines.push("");
        }

        let text = lines.join("\n").trimEnd();
        let recencyFallback = false;
        let endpoint: "svip.jina.ai" | "s.jina.ai" | undefined;
        if (recency) {
          recencyFallback = successes.some((success) => success.recencyFallback === true);
          endpoint = successes.every((success) => success.endpoint === "svip.jina.ai")
            ? "svip.jina.ai"
            : "s.jina.ai";
          if (recencyFallback) {
            text = `${text}\n\nNote: Results from the fallback endpoint s.jina.ai did not apply the recency filter.`;
          }
        }

        const details: WebSearchDetails = {
          queries,
          failedQueries,
          count,
          phase: "done",
          totalBeforeDedup,
          totalAfterDedup: sorted.length,
          results: resultDetails,
        };
        if (recency) details.recency = recency;
        if (endpoint) details.endpoint = endpoint;
        if (recencyFallback) {
          details.recencyFallback = true;
          details.note = "Results from the fallback endpoint s.jina.ai did not apply the recency filter.";
        }

        return {
          content: [{ type: "text" as const, text }],
          details,
        };
      } catch (error) {
        if (isAbortError(error)) {
          return {
            content: [{ type: "text" as const, text: "Search cancelled." }],
            details: { queries, failedQueries: [], count, phase: "done", error: "Cancelled" } as WebSearchDetails,
          };
        }
        const message = errorMessage(error);
        return {
          content: [{ type: "text" as const, text: `Search error: ${message}` }],
          details: { queries, failedQueries: [], count, phase: "done", error: message } as WebSearchDetails,
        };
      }
    },
  };
}

export function registerWebSearchTool(pi: ExtensionAPI): void {
  pi.registerTool(createWebSearchToolDefinition());
}
