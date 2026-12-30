---
"@odradekk/pi-square": minor
---

Enhance the Jina web tools with additive, backward-compatible behavior. `web_fetch` now posts `{ url }` to the reader endpoint so hash routes survive, accepts optional target/remove/wait selector headers plus `retain_links` and `strip_images`, and surfaces reader warnings and publication times when present. `web_search` accepts `kind: "news"` and shows returned result dates and sources when present. The four web tools also declare strict top-level object schemas that reject unknown fields.
