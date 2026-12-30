---
"@odradekk/pi-square": minor
---

Enhance the Jina web tools with additive, backward-compatible behavior. `web_fetch` posts `{ url }` to the reader endpoint so hash routes survive, preserves distinct hash fragments during URL de-duplication, accepts optional target/remove/wait selector headers plus `retain_links` and `strip_images`, and surfaces sanitized reader warnings and publication times when present. `web_search` accepts `kind: "news"` and shows sanitized returned result dates and sources when present.

The four web tools also tighten their top-level parameter schemas with `additionalProperties: false` to align with the repository's unified strict tool contract and reject unknown fields.
