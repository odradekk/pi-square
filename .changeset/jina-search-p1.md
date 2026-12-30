---
"@odradekk/pi-square": minor
---

Add the parent-only `web_image_search` tool with Jina sheet images, optional full-size focus images for vision models, and automatic fallback from `svip.jina.ai` to `s.jina.ai`. Extend `web_fetch` with `screenshot` and `pageshot` modes (at most two URLs, verified inline buffers, anonymous signed-URL download fallback) and question-focused excerpts in `readable` and `full` modes with full-page fallback when ranking is incomplete. Add a `recency` filter to `web_search` with `tbs` operators on `svip.jina.ai` and a documented fallback that omits the filter.

Image downloads now go through a shared safe module that enforces anonymous HTTP(S) requests, SSRF checks on every redirect hop, MIME and magic-byte whitelists, in-memory size and concurrency limits, and Pi `resizeImage` preparation. The TUI renders attachment summaries as plain text and never renders bitmaps or base64 data.
