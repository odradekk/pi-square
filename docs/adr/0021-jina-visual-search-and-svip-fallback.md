---
status: accepted
---

# Jina visual search, screenshots, question excerpts, and svip fallback

pi-square extends its Jina integration with four P1 capabilities: the
parent-only `web_image_search` tool, `screenshot` and `pageshot` modes on
`web_fetch`, question-focused excerpts on `web_fetch`, and a `recency` filter
on `web_search`. The provider split is deliberate: `svip.jina.ai` serves image
search, recency-filtered web search, and question extraction, while
`r.jina.ai` continues to own page reads and captures, and `s.jina.ai` remains
the standard search fallback.

## Decision

### `svip.jina.ai` is the primary path, with an explicit fallback

Image search sends `{ q, type: "images", num, sheets?, tbs?, gl?, hl? }` to
`POST https://svip.jina.ai/` with a 40-second timeout. `sheets: true` is sent
only when the result can actually be attached: a vision-capable model and no
`return_urls`. When the endpoint returns 404, 405, a 5xx status, times out,
fails at the network layer, returns non-JSON, or omits the `results` array, the
tool falls back to `POST https://s.jina.ai/` with `{ q, type: "images", num,
gl?, hl? }` and `X-Respond-With: no-content`. The legacy response uses
`imageWidth`, `imageHeight`, and `source`; those fields are mapped into the
common result shape, and the result states that sheets and recency are not
available on the fallback path.

`web_search` with `recency` follows the same split. It sends `{ q, num, tbs,
gl?, hl? }` to `svip.jina.ai`, appends `(<query>) (site:a OR site:b)` operators
when `sites` is set, maps `snippet` to the description and keeps `date` and
`engine` as normalized metadata, and reuses the existing Reciprocal Rank
Fusion merge. Fallback-eligible failures fall back to `s.jina.ai` with the
original query and `site` query parameters. Each fallback result carries
`details.recencyFallback: true`, `details.endpoint: "s.jina.ai"`, and a note
that the recency filter was not applied. Combining `recency` with `kind:
"news"` is rejected as a parameter error because the news path is not
time-filtered.

`web_fetch` sends `{ q, url, topk, chunk_size, deep_timeout: 20000 }` to
`svip.jina.ai` when a `question` is present in `readable` or `full` mode. A
response counts as ranked only when `results[0].snippet` is a non-empty string
AND `results[0].rerank_score` is a number. Missing ranking data, an empty
excerpt, 404/405/5xx, timeout, network errors, and non-JSON fall back to the
ordinary `r.jina.ai` page read and mark `snippetSource: "full_content"` with a
`Note:` that includes `meta.unranked_reason` when present.

HTTP 401, 403, 429, and caller cancellation never fall back on any path. They
return a truthful error (or cancelled result) immediately, because credential
or quota failures are not endpoint-availability problems and retrying against a
second endpoint would hide them.

### Screenshot captures prefer verified inline buffers

`web_fetch` modes `screenshot` and `pageshot` call `POST https://r.jina.ai/`
with `Accept: application/json`, `X-Respond-With: screenshot | pageshot`,
`X-Remove-Overlay: true`, `X-Timeout: 30`, optional `X-No-Cache: true`, and a
`{ url }` body. They accept at most two de-duplicated URLs. Every content-only
parameter (`max_tokens`, `include_links`, `describe_images`,
`target_selector`, `remove_selector`, `wait_for_selector`, `retain_links`,
`strip_images`, `question`, `passages`, `passage_size`) is silently ignored in
screenshot mode, following the ADR-0004 precedent so providers such as the
OpenAI Responses API that populate every declared schema property remain
usable.

The response carries a signed URL and an inline serialized Buffer
(`{ type: "Buffer", data: number[] }`). The tool verifies the inline bytes and
prefers them over a download because they avoid one network round trip and the
four-hour URL expiry. Only when the inline payload is missing or invalid does
the tool download `pageshotUrl`/`screenshotUrl` anonymously. When neither a
valid image nor degraded `content` exists, that page reports an error.

### Image downloads are anonymous, bounded, and SSRF-safe

`src/web/shared/image-download.ts` is the single owner of image acquisition and
resizing. It accepts only `http:` and `https:` URLs, resolves IP literals
directly and hostnames through an injectable DNS lookup, and rejects loopback,
private, link-local, CGNAT, unspecified, multicast, and reserved addresses
(including IPv4-mapped IPv6). Redirects are manual, capped at three hops, and
re-validated for protocol and destination on every hop.

Requests carry only `Accept: image/*` and never an `Authorization` header; the
Jina key stays on the provider request that produced the signed URL. Responses
must declare one of `image/jpeg`, `image/png`, `image/webp`, or `image/gif`
(`image/svg+xml` is rejected), and the binary magic bytes must agree with the
declared MIME. Bodies stream in memory with a 10 MB cap and immediate reader
cancellation past the limit, a 15-second timeout merged with the caller
signal, and a three-download concurrency cap. Base64 and Buffer payloads are
validated with the same magic-byte, MIME, and size rules.

`prepareImageContent` wraps Pi's public `resizeImage` with `maxBytes:
1_500_000`, `jpegQuality: 80`, and per-purpose dimensions (`2048×2048` for
sheets, `1024×1024` for focus and screenshots, `1024×6000` for pageshots). A
null result or resize error skips that image and counts it as omitted; it never
fails the tool call. Non-vision models (`ctx?.model.input` without `"image"`)
skip image blocks and receive a short note instead.

### The terminal never renders bitmaps

The display layer renders only bounded text: numbered records, options, and a
plain summary such as `2 images attached for the model` or `1 screenshot
attached for the model`. No bitmap, inline `data:` URI, or base64 payload is
rendered, logged, or written to disk. Tool results may carry `ImageContent`
blocks for the model while the TUI copy stays text-only.

## Considered options

- **Always attach sheets and fail the call on any image error.** Rejected:
  sheets are a convenience, and one failed tile or an unavailable resizer
  should degrade to URLs rather than lose the search.
- **Use `s.jina.ai` for every search and skip `svip.jina.ai`.** Rejected: the
  measured contract shows `s.jina.ai` has no `recency` operator, no sheets, and
  no question ranking; falling back only on availability keeps the new
  capabilities while preserving standard behavior.
- **Fall back on 401/403/429 as well.** Rejected: those statuses describe
  credentials or billing, so a second call cannot succeed and would mask the
  real error.
- **Download the signed screenshot URL first and ignore inline data.**
  Rejected: the inline payload is already present and avoids a round trip and
  expiry risk; both paths share the same validation.
- **Render images in the terminal.** Rejected by the owner: expanded results
  show attachment summary text only.

## Consequences

- `web_search` output and details are unchanged when `recency` is not set.
- `web_image_search` is a new model-callable tool with a strict object schema,
  catalog entry, remote display branch, and dedicated unit and display tests.
- `web_fetch` keeps its existing readable/full behavior when `question` is
  absent and in non-screenshot modes; screenshot modes ignore content-only
  options instead of rejecting them.
- Image downloads require internet access to public hosts; an unreachable or
  private destination counts as omitted rather than as a tool failure.
- Provider fallback loses recency, sheets, or ranked excerpts depending on the
  path taken, and each loss is stated in the model-facing text and recorded in
  details.
