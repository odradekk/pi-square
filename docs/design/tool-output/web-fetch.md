# `web_fetch`

**Family:** remote · **Scope:** parent only · **Owner:**
`src/web/tools/web-fetch.ts`, rendered by `src/display/remote-adapters.ts`

**Status:** Implemented.

`web_fetch` uses the remote-record grammar of [web-search.md](web-search.md). This
document records only what differs.

## Current output

```
⠋ ⌬ Web fetch https://example.com/                                           1ms
└─   urls=https://example.com/ · maxTokens=800

✓ ⌬ Web fetch https://example.com/                                           1ms
│    phase=done · urls=https://example.com/ · maxTokens=800
│  ## Example Domain
│  URL: https://example.com/
│  Usage: 29 tokens
│
│  This domain is for use in documentation examples without needing permission.
│  Avoid use in operations.
│
└─ [Learn more](https://iana.org/domains/example)
```

Expanded:

```
│    RESULTS ───────────────────────────────────────────────────────────────────
│      1. Example Domain
│        url=https://example.com/ · lines=3 · tokens=29 · usage=29 tokens ·
└─       retried=yes
```

## Defects

The remote-record defects 48 to 53 of [web-search.md](web-search.md) apply. In
addition:

| # | Defect | Convention |
|---|---|---|
| 54 | The collapsed body renders the reader's own header block, `URL:` and `Usage:`, as page content | — |
| 55 | Raw Markdown link syntax `[Learn more](https://iana.org/…)` is rendered | — |
| 56 | The record row prints `tokens=29` and `usage=29 tokens`, which state the same value twice, plus the internal `retried=yes` | C8 |

## Target design

### Header

```
● Web fetch example.com                                                   1.2s
```

The target is the URL without the scheme, elided in the middle. With several
URLs the target is the first host followed by `+2 more`.

### Collapsed entry

One row (C4). The inline summary states the fetched page counts:

```
● Web fetch example.com 1 page fetched                                    1.2s
```

The records render only when the entry is expanded, one record per URL, two
rows, in the layout of [web-search.md](web-search.md):

```
│    1  Example Domain
│       example.com · 3 lines · 29 tokens
└─   1 page fetched
```

A failed URL keeps its record and states the reason on the second row in the
warning tone:

```
│    2  Not fetched
│       example.com/missing · 404
```

### Inline summary

| Case | Row |
|---|---|
| One page | `1 page fetched` |
| Several pages | `3 pages fetched` |
| Mixed | `2 of 3 pages fetched` with the `partial` qualifier |
| All failed | `No page fetched` |
| Bounded content | `1 page fetched · content truncated` with the `truncated` badge |

### Expanded body

The same records, plus one `CONTENT` section for each successful URL with the
sanitized page text bounded by the policy. Sanitization removes the reader's
`URL:`, `Usage:`, `Published:`, and `Warning:` header block and converts
Markdown link syntax to the link text followed by the muted host. The `REQUEST`
and `SUMMARY` sections are removed, and `retried` is never rendered.

The optional `target_selector`, `remove_selector`, and `wait_for_selector`
inputs are normalized to comma-separated lists and sent as the
`X-Target-Selector`, `X-Remove-Selector`, and `X-Wait-For-Selector` headers.
`retain_links` sends `X-Retain-Links` only when set, and `strip_images: true`
sends `X-Retain-Images: none` and cannot be combined with `describe_images`.
Top-level comma lists are normalized without splitting commas inside quotes or
brackets. Selectors containing newlines, control characters, or non-Latin-1
code points are rejected before any request.

Reader `publishedTime` is normalized to one sanitized line capped at 80 code
points, renders as `Published:` in the page metadata, and appears as a muted
`published` value in the record body. A reader `warning` is normalized to one
sanitized line capped at 300 code points, rendered as `Warning:` before the
page body, listed in the expanded `Warnings` section, and raises the `warning`
qualifier.

### Screenshot and pageshot modes

`mode: "screenshot"` and `mode: "pageshot"` capture a viewport or full-page
screenshot from Jina Reader (`X-Respond-With: screenshot` or `pageshot`,
`X-Remove-Overlay: true`, `X-Timeout: 30`, optional `X-No-Cache: true`, and a
`{ url }` POST body). They accept at most two de-duplicated URLs, and every
content-only parameter (`max_tokens`, `include_links`, `describe_images`,
`target_selector`, `remove_selector`, `wait_for_selector`, `retain_links`,
`strip_images`, `question`, `passages`, `passage_size`) is silently ignored so
providers that populate every schema property stay usable. The tool prefers a
verified inline image payload (`data.pageshot` or `data.screenshot`, decoded
from the serialized Buffer with a magic-byte check) and downloads the signed
`screenshotUrl`/`pageshotUrl` anonymously only when inline data is missing or
invalid. Vision models receive the resized image (`1024×1024` for screenshot,
`1024×6000` for pageshot, `≤1.5 MB`); non-vision models receive a note and no
image block. A page with neither a valid image nor fallback `content` reports
an error for that page.

Collapsed summaries state `1 page captured`, `2 pages captured`,
`1 of 2 pages captured`, or `No page captured`. Expanded records show the URL,
the capture mode, the image dimensions, and `image attached` or `no image
attached`; the `Screenshots` section states `N screenshot(s) attached for the
model` as plain text. No base64 payload or bitmap data URI is ever rendered.

### Question excerpts

In `readable` or `full` mode, `question` requests ranked page excerpts from
`svip.jina.ai` with `{ q, url, topk, chunk_size, deep_timeout: 20000 }`, where
`topk` is `passages` (1-5, default 1) and `chunk_size` is `passage_size`
(50-500, default 100). `passages` and `passage_size` are ignored without a
question, and `question` is ignored in screenshot modes. The tool warns the
model not to use `question` for tables, code blocks, or exact lists.

A response counts as ranked only when `results[0].snippet` is a non-empty
string and `results[0].rerank_score` is a number. Success renders a `Question:`
line followed by the excerpts and records `snippetSource: "content"`,
`rerankScore`, and `passages` in the page details. Missing ranking data, an
empty excerpt, 404/405/5xx, timeout, network errors, and non-JSON fall back to
the ordinary full-page fetch with `snippetSource: "full_content"` and a
`Note:` explaining the reason (including `meta.unranked_reason` when present).
HTTP 401, 403, and caller cancellation never fall back. Expanded records mark
the source as `excerpt` or `full page`, the option row shows the question and
sizing, and fallback reasons appear in the `Notes` section.

## Acceptance criteria

1. The header target is the scheme-less URL.
2. Each URL produces one two-row record; a failed URL states its reason in the
   warning tone.
3. The collapsed entry is one row; it contains no page content and no reader
   header block.
4. The expanded `CONTENT` section contains no `URL:`, `Usage:`, `Published:`,
   or `Warning:` row and no raw Markdown link syntax.
5. `tokens`, `usage`, and `retried` are never printed as key-value pairs, and
   the token count appears once.
6. The inline summary states the fetched and requested page counts, and sets
   the `partial` or `truncated` qualifier when applicable.
7. The model-facing text is unchanged when no warning or publication time is
   returned.
8. Optional selectors and media flags reach the reader request headers, and
   `strip_images` with `describe_images` is rejected before any request.
9. Screenshot and pageshot modes send the capture headers, accept at most two
   URLs, ignore content-only options, prefer verified inline buffers, and
   render only bounded text metadata and attachment summaries.
10. Question extraction uses `svip.jina.ai` only when ranked, falls back to the
    full page with a `Note:` when unranked or fallback-eligible, and never
    falls back on 401, 403, or cancellation.
11. Every state is bounded at 39, 40, 63, 64, 80, 99, 100, and 120 columns in
    both bundled themes.

## Out of scope

- Rendering images or executing page scripts.
- Changing the reader mode contract.
