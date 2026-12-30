# `web_image_search`

**Family:** remote · **Scope:** parent only · **Owner:**
`src/web/tools/web-image-search.ts`, rendered by `src/display/remote-adapters.ts`

**Status:** Implemented.

`web_image_search` uses the remote-record grammar of
[web-search.md](web-search.md). This document records its own layout and the
image-specific rules.

## Header

```
● Image search red panda 8 images · 1 sheet                         1.2s
```

The title is `Image search`. The target is the search query. Collapsed entries
are exactly one row. The inline summary states the result count and, when a
sheet image was attached, the sheet count: `8 images · 1 sheet`, `8 images`,
`No images`, or `8 images · 1 omitted`. A failure states one sentence such as
`Search provider returned 401`.

## Expanded records

Each result is a two-row record in the shared remote layout:

```
│    1  Red Panda
│       example.com · 1600×900 · image images.example/panda.jpg · google
│    2  Sleepy Panda
│       example.com · 800×600 · image images.example/sleep.jpg · Flickr
```

The first row carries the 1-based number and the normalized title. The second
row carries the host, dimensions when reported, a scheme-less middle-elided
image URL, and the provider source or engine when present. A result whose
sheet tile could not be attached adds `sheet image omitted`; a provider
`sheet_exceptions` reason for that result is normalized and shown there too.

## Options and attachment summary

Request options that the header does not show — `limit`, `recency`,
`language`, `country`, `focus`, and `return_urls` — appear as one bounded muted
`Options` row, and only when the model set them. The `Images` section states
`N image(s) attached for the model` as plain text. The expanded terminal view
never renders a bitmap, an inline `data:` URI, or base64 data.

`Notes` carries bounded degraded-path messages: sheets unavailable from the
fallback endpoint, requested sheets that were not returned or could not be
attached (with the count available as URLs only), recency not applied by the
fallback endpoint, the non-vision note `[Current model does not support
images. Pictures are given as URLs.]` (including with `return_urls: true`),
and omitted-image counts.

## Model-facing output

The text block is a numbered list of each result with the title, a metadata
line (host, `WIDTH×HEIGHT`, source/engine), `image: <url>`, `page: <url>`, and a
`tile:` line when a sheet tile was omitted or the provider reported a
`sheet_exceptions` reason. Titles and metadata are normalized
to single bounded lines; only validated HTTP(S) URLs appear. Base64 data never
enters the text block.

For vision-capable models without `return_urls`, up to two decoded sheet images
and up to two `focus` originals are attached as `ImageContent` blocks after the
text. Each focus original is preceded by a short `Result N at full size:` text
block. A sheet or focus image that fails validation, sizing, or download is
counted in `omitted` and noted in the text without failing the call.

## Provider paths

| Condition | Endpoint | Behavior |
|---|---|---|
| Default | `svip.jina.ai` | `{ q, type: "images", num, sheets?, tbs?, gl?, hl? }`, 40 s timeout |
| 404, 405, 5xx, timeout, network error, non-JSON, missing `results` | `s.jina.ai` | `{ q, type: "images", num, gl?, hl? }` with `X-Respond-With: no-content`; maps `imageWidth`/`imageHeight`/`source` |
| 401, 403, 429, caller cancellation | none | Error result, no fallback |

`sheets: true` is sent only for a vision-capable model when `return_urls` is
not `true`. A fallback result always notes that sheets are unavailable and,
when `recency` was set, that the fallback endpoint did not apply the time
filter.

## Acceptance criteria

1. The header shows `●`, the title `Image search`, and the query target.
2. The collapsed entry is exactly one row with an inline count summary.
3. Expanded records show the rank, title, host, dimensions, image URL, and
   optional source or tile problem.
4. Only validated HTTP(S) URLs appear in model or display text.
5. Sheet and focus images are attached for vision models only, capped at two
   each, resized through Pi `resizeImage`, and summarized as plain text.
6. Base64 data and bitmaps never appear in the terminal display or logs.
7. Fallback notes and `endpoint` details reflect the actual provider path.
8. Every state is bounded at 39, 40, 63, 64, 80, 99, 100, and 120 columns in
   both bundled themes.

## Out of scope

- Rendering images inside the TUI.
- Writing downloaded images to disk.
- Fetching arbitrary, user-supplied image URLs outside search results or
  requested focus results.
