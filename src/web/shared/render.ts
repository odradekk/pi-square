/**
 * Produces a compact URL label for result headings.
 * Returns a string for every input without throwing, falling back to a truncated raw value when URL parsing fails.
 * Preserves the original host casing from valid URLs and truncates only the path or raw fallback text.
 */
export function shortenUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.length > 30 ? parsed.pathname.slice(0, 27) + "..." : parsed.pathname;
    return parsed.host + path;
  } catch {
    return url.length > 50 ? url.slice(0, 47) + "..." : url;
  }
}

/**
 * Produces a stable URL key for client-side result de-duplication.
 * Returns a string for every input without throwing, using a trimmed raw fallback when URL parsing fails.
 * Strips a leading `www.`, removes fragments, trailing path slashes, and common tracking parameters
 * (`utm_*`, `gclid`, `fbclid`, `msclkid`); sorts remaining query parameters; preserves protocol, host (lowercased),
 * path case, and meaningful query parameters.
 */
export function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.host.replace(/^www\./, "").toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, "");
    const params = new URLSearchParams(parsed.searchParams);
    for (const key of [...new Set(params.keys())]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || lower === "gclid" || lower === "fbclid" || lower === "msclkid") {
        params.delete(key);
      }
    }
    params.sort();
    const query = params.toString();
    return `${parsed.protocol}//${host}${path}${query ? `?${query}` : ""}`;
  } catch {
    return url.replace(/\/+$/, "");
  }
}

export const MAX_PROVIDER_DATE_CODE_POINTS = 80;
export const MAX_PROVIDER_SOURCE_CODE_POINTS = 120;
export const MAX_PROVIDER_WARNING_CODE_POINTS = 300;

/**
 * Normalizes untrusted provider metadata into one line: control
 * characters become spaces, whitespace collapses, and text is truncated by
 * Unicode code point so surrogate pairs stay intact. Returns undefined when
 * nothing printable remains.
 */
export function normalizeProviderMetadata(value: unknown, maxCodePoints: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const singleLine = value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!singleLine) return undefined;
  const points = Array.from(singleLine);
  return points.length > maxCodePoints ? points.slice(0, maxCodePoints).join("") : singleLine;
}
