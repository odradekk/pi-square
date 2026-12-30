import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import { resizeImage } from "@earendil-works/pi-coding-agent";

/**
 * Safe image acquisition for the Jina visual tools.
 *
 * Images arrive either as inline base64/Buffer payloads or as signed provider
 * URLs. URL downloads are anonymous (never an `Authorization` header), reject
 * private and reserved destinations before every hop, cap redirects at three,
 * enforce a MIME whitelist with magic-byte agreement, and read at most 10 MB
 * in memory. Nothing is written to disk and no base64 payload is ever logged
 * or rendered.
 */

export const IMAGE_DOWNLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_DOWNLOAD_TIMEOUT_MS = 15_000;
export const IMAGE_DOWNLOAD_MAX_CONCURRENCY = 3;
export const IMAGE_DOWNLOAD_MAX_REDIRECTS = 3;
export const PREPARED_IMAGE_MAX_BYTES = 1_500_000;
export const PREPARED_IMAGE_JPEG_QUALITY = 80;

/** Whitelisted image MIME types. SVG is deliberately absent. */
export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class ImageDownloadError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ImageDownloadError";
    this.code = code;
  }
}

export interface LookupAddress {
  address: string;
  family?: number;
}

export type ImageLookup = (
  hostname: string,
  options: { all: true },
) => Promise<readonly LookupAddress[]>;

export interface DownloadImageOptions {
  signal?: AbortSignal;
  lookup?: ImageLookup;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface DownloadedImage {
  bytes: Uint8Array;
  mimeType: string;
  finalUrl: string;
}

export interface DecodedImage {
  bytes: Uint8Array;
  mimeType: string;
}

export interface ImageResizeLimits {
  maxWidth: number;
  maxHeight: number;
}

export interface PreparedImageContent {
  content: { type: "image"; data: string; mimeType: string };
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
}

const defaultLookup: ImageLookup = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true });
  return records.map((record) => ({ address: record.address, family: record.family }));
};

function abortError(): Error {
  const error = new Error("Image download aborted");
  error.name = "AbortError";
  return error;
}

export function normalizeImageMime(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const mime = value.split(";")[0]?.trim().toLowerCase();
  if (!mime) return undefined;
  return (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mime) ? mime : undefined;
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function parseIpv6(address: string): number[] | null {
  let value = address.toLowerCase();
  const zoneIndex = value.indexOf("%");
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);
  if (!net.isIPv6(value)) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups: number[] = [];
    const tokens = part.split(":");
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.includes(".")) {
        if (index !== tokens.length - 1) return null;
        const octets = ipv4Octets(token);
        if (!octets) return null;
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = parseGroups(halves[0] ?? "");
  if (!head) return null;
  if (halves.length === 2) {
    const tail = parseGroups(halves[1] ?? "");
    if (!tail) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
  }
  return head.length === 8 ? head : null;
}

function isForbiddenIPv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // 224.0.0.0/4 multicast and 240.0.0.0/4 reserved
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // reserved and documentation
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 documentation
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 documentation
  return false;
}

function embeddedIPv4(groups: number[]): number[] {
  return [
    (groups[6] >> 8) & 0xff,
    groups[6] & 0xff,
    (groups[7] >> 8) & 0xff,
    groups[7] & 0xff,
  ];
}

function isForbiddenIPv6(groups: number[]): boolean {
  if (groups.length !== 8) return true;
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1
  const firstFiveZero = groups.slice(0, 5).every((group) => group === 0);
  if (firstFiveZero && groups[5] === 0xffff) return isForbiddenIPv4(embeddedIPv4(groups)); // IPv4-mapped
  if (firstFiveZero && groups[5] === 0) return isForbiddenIPv4(embeddedIPv4(groups)); // IPv4-compatible
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) return isForbiddenIPv4(embeddedIPv4(groups)); // NAT64
  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  return false;
}

/** True when an IP literal is loopback, private, link-local, CGNAT, multicast, or reserved. */
export function isForbiddenAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const octets = ipv4Octets(address);
    return octets ? isForbiddenIPv4(octets) : true;
  }
  if (family === 6) {
    const groups = parseIpv6(address);
    return groups ? isForbiddenIPv6(groups) : true;
  }
  return true;
}

export function detectImageMime(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 6) {
    const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  }
  if (
    bytes.byteLength >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}

export function magicMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
  const detected = detectImageMime(bytes);
  return detected !== undefined && detected === mimeType;
}

/** Parses a JSON-serialized Buffer (`{ type: "Buffer", data: number[] }`) or byte array. */
export function bufferFromJsonBuffer(value: unknown, maxBytes = IMAGE_DOWNLOAD_MAX_BYTES): Uint8Array | null {
  let candidate: unknown;
  if (Array.isArray(value)) {
    candidate = value;
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.type === "Buffer" || record.type === "buffer" || Array.isArray(record.data)) {
      candidate = record.data;
    }
  }
  if (!Array.isArray(candidate) || candidate.length === 0 || candidate.length > maxBytes) return null;
  const bytes = new Uint8Array(candidate.length);
  for (let index = 0; index < candidate.length; index++) {
    const item = candidate[index];
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 255) return null;
    bytes[index] = item;
  }
  return bytes;
}

/** Parses an inline JSON Buffer payload and validates its magic bytes. */
export function parseInlineImageBuffer(value: unknown, maxBytes = IMAGE_DOWNLOAD_MAX_BYTES): DecodedImage | null {
  const bytes = bufferFromJsonBuffer(value, maxBytes);
  if (!bytes) return null;
  const mimeType = detectImageMime(bytes);
  if (!mimeType) return null;
  return { bytes, mimeType };
}

/** Decodes a base64 image body, validates its magic bytes, and checks the declared MIME when present. */
export function decodeBase64Image(
  value: unknown,
  declaredMime?: unknown,
  maxBytes = IMAGE_DOWNLOAD_MAX_BYTES,
): DecodedImage | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, "");
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) return null;
  if (Math.floor((cleaned.length * 3) / 4) > maxBytes + 3) return null;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(cleaned, "base64"));
  } catch {
    return null;
  }
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
  const detected = detectImageMime(bytes);
  if (!detected) return null;
  if (declaredMime !== undefined && declaredMime !== null) {
    const declared = normalizeImageMime(declaredMime);
    if (!declared || declared !== detected) return null;
  }
  return { bytes, mimeType: detected };
}

/**
 * Validates one image URL: HTTP(S) only, and every resolved address must be
 * public. IP literals are checked directly; hostnames go through DNS with an
 * injectable lookup so tests never touch the network.
 */
export async function assertSafeImageUrl(rawUrl: string, lookup: ImageLookup = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ImageDownloadError("unsafe-url", "Image URL is not valid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ImageDownloadError("unsafe-url", `Unsupported image URL scheme: ${url.protocol.replace(":", "")}`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) throw new ImageDownloadError("unsafe-url", "Image URL has no host");
  if (net.isIP(hostname)) {
    if (isForbiddenAddress(hostname)) {
      throw new ImageDownloadError("forbidden-address", "Image URL host is a private or reserved address");
    }
    return url;
  }
  let addresses: readonly LookupAddress[];
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    throw new ImageDownloadError("dns-error", `Could not resolve image host ${hostname}`);
  }
  if (!addresses || addresses.length === 0) {
    throw new ImageDownloadError("dns-error", `Could not resolve image host ${hostname}`);
  }
  for (const entry of addresses) {
    if (isForbiddenAddress(entry.address)) {
      throw new ImageDownloadError("forbidden-address", "Image URL host resolves to a private or reserved address");
    }
  }
  return url;
}

let activeDownloads = 0;
const waitingDownloads: Array<() => void> = [];

async function acquireDownloadSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError();
  if (activeDownloads < IMAGE_DOWNLOAD_MAX_CONCURRENCY) {
    activeDownloads += 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const grant = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const index = waitingDownloads.indexOf(grant);
      if (index >= 0) waitingDownloads.splice(index, 1);
      cleanup();
      reject(abortError());
    };
    waitingDownloads.push(grant);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function releaseDownloadSlot(): void {
  const next = waitingDownloads.shift();
  if (next) next();
  else activeDownloads -= 1;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const body = response.body;
  if (!body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new ImageDownloadError("too-large", `Image exceeds the ${maxBytes}-byte limit`);
    }
    return buffer;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The stream is already closing; the size error is what matters.
        }
        throw new ImageDownloadError("too-large", `Image exceeds the ${maxBytes}-byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Releasing a locked or closed reader must not replace the read result.
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function describeContentType(value: string | null): string {
  if (!value) return "missing";
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, 80) || "empty";
}

function combinedSignal(caller: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}

async function downloadWithRedirects(
  rawUrl: string,
  options: DownloadImageOptions,
  signal: AbortSignal,
): Promise<DownloadedImage> {
  const lookup = options.lookup ?? defaultLookup;
  const maxBytes = options.maxBytes ?? IMAGE_DOWNLOAD_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? IMAGE_DOWNLOAD_MAX_REDIRECTS;
  const fetchImpl = options.fetchImpl ?? fetch;
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new ImageDownloadError("unsafe-url", "Image URL is not valid");
  }

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertSafeImageUrl(current.toString(), lookup);
    const response = await fetchImpl(current.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "image/*" },
      signal,
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await Promise.resolve(response.body?.cancel()).catch(() => {});
      if (hop >= maxRedirects) {
        throw new ImageDownloadError("too-many-redirects", `Image download exceeded ${maxRedirects} redirects`);
      }
      if (!location) {
        throw new ImageDownloadError("http-error", `Image redirect ${response.status} had no Location header`);
      }
      try {
        current = new URL(location, current);
      } catch {
        throw new ImageDownloadError("unsafe-url", "Image redirect target is not a valid URL");
      }
      continue;
    }

    if (!response.ok) {
      await Promise.resolve(response.body?.cancel()).catch(() => {});
      throw new ImageDownloadError("http-error", `Image download failed with HTTP ${response.status}`);
    }

    const contentType = response.headers.get("content-type");
    const mimeType = normalizeImageMime(contentType);
    if (!mimeType) {
      await Promise.resolve(response.body?.cancel()).catch(() => {});
      throw new ImageDownloadError(
        "unsupported-type",
        `Unsupported image content type: ${describeContentType(contentType)}`,
      );
    }

    const bytes = await readBoundedBody(response, maxBytes);
    if (bytes.byteLength === 0) {
      throw new ImageDownloadError("empty-body", "Image response body was empty");
    }
    if (!magicMatchesMime(bytes, mimeType)) {
      throw new ImageDownloadError("magic-mismatch", `Image bytes did not match declared type ${mimeType}`);
    }
    return { bytes, mimeType, finalUrl: current.toString() };
  }

  throw new ImageDownloadError("too-many-redirects", `Image download exceeded ${maxRedirects} redirects`);
}

/**
 * Downloads one image anonymously with SSRF, redirect, MIME, magic-byte,
 * size, timeout, abort, and concurrency enforcement. The returned bytes stay
 * in memory.
 */
export async function downloadImage(rawUrl: string, options: DownloadImageOptions = {}): Promise<DownloadedImage> {
  const caller = options.signal;
  const timeoutMs = options.timeoutMs ?? IMAGE_DOWNLOAD_TIMEOUT_MS;
  if (caller?.aborted) throw abortError();
  await acquireDownloadSlot(caller);
  const combined = combinedSignal(caller, timeoutMs);
  try {
    const abortPromise = new Promise<never>((_, reject) => {
      const fail = () => reject(
        combined.timedOut()
          ? new ImageDownloadError("timeout", `Image download timed out after ${timeoutMs} ms`)
          : abortError(),
      );
      if (combined.signal.aborted) fail();
      else combined.signal.addEventListener("abort", fail, { once: true });
    });
    abortPromise.catch(() => {});
    const work = downloadWithRedirects(rawUrl, options, combined.signal);
    work.catch(() => {});
    return await Promise.race([work, abortPromise]);
  } catch (error) {
    if (caller?.aborted) throw abortError();
    if (combined.timedOut()) {
      throw new ImageDownloadError("timeout", `Image download timed out after ${timeoutMs} ms`);
    }
    throw error;
  } finally {
    combined.dispose();
    releaseDownloadSlot();
  }
}

/**
 * Resizes one image into a Pi `ImageContent` block through Pi's public
 * `resizeImage`. Returns null when the bytes do not match the declared MIME
 * or when resizing is unavailable or fails, so callers degrade gracefully
 * instead of failing the whole tool call.
 */
export async function prepareImageContent(
  bytes: Uint8Array,
  mimeType: string,
  limits: ImageResizeLimits,
): Promise<PreparedImageContent | null> {
  const normalizedMime = normalizeImageMime(mimeType);
  if (!normalizedMime || !magicMatchesMime(bytes, normalizedMime)) return null;
  try {
    const resized = await resizeImage(bytes, normalizedMime, {
      maxWidth: limits.maxWidth,
      maxHeight: limits.maxHeight,
      maxBytes: PREPARED_IMAGE_MAX_BYTES,
      jpegQuality: PREPARED_IMAGE_JPEG_QUALITY,
    });
    if (!resized || typeof resized.data !== "string" || !resized.data) return null;
    return {
      content: { type: "image", data: resized.data, mimeType: resized.mimeType },
      width: resized.width,
      height: resized.height,
      originalWidth: resized.originalWidth,
      originalHeight: resized.originalHeight,
    };
  } catch {
    return null;
  }
}

/**
 * Mirrors Pi's read tool convention: a present model whose declared input
 * modalities exclude `"image"` is non-vision. An unknown model context is
 * treated as vision-capable.
 */
export function supportsVision(ctx: unknown): boolean {
  const model = (ctx as { model?: { input?: unknown } } | undefined)?.model;
  if (!model) return true;
  if (!Array.isArray(model.input)) return true;
  return model.input.includes("image");
}
