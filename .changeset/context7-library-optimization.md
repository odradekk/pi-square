---
"@odradekk/pi-square": minor
---

Align the Context7 `library_search` and `library_docs` tools with the v2 API contract: order and budget snippets by the shared cross-array `rank`, distinguish 200 library moves from `@version` echoes, surface `version` fallback notes and 404 version details, add optional `library_docs` `version` and `language` parameters, allow anonymous low-rate requests when `CONTEXT7_API_KEY` is unset (with a free-key hint on anonymous 429), add a 60-second per-request timeout, retry 502, pass through bounded 202 provider reasons, and print compact single-line `library_search` candidates while keeping full metadata in `details`. See ADR-0024. The README key example now uses the `ctx7sk-...` format.
