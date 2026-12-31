---
status: accepted
---

# Context7 v2 response contract, optional parameters, and anonymous auth

pi-square's `library_search` and `library_docs` tools call Context7's public
`/api/v2/libs/search` and `/api/v2/context` endpoints with `type=json`. The v2
responses carry ordering, library-move, and version-fallback information that
the tools previously discarded, and the provider supports optional version
and language inputs plus anonymous low-rate requests. This decision aligns the
two existing tools with that contract without expanding the tool surface.

## Decision

### Keep the two-stage v2 endpoints

`library_search` continues to resolve a name to an exact `/owner/repo` ID and
`library_docs` continues to fetch documentation for one exact ID from the v2
endpoints. The newer `/api/v3/search` one-shot search, `/api/v3/fetch` page
reader, experimental source tools (`grep-code`, `read-code`, `glob-code`,
`find-symbol`, `diff-code`), `get-upgrade-guide`, `submit-docs-feedback`,
`docs/code`, `docs/info`, provider caching, and custom TUI renderers are
explicitly out of scope. `web_fetch` already owns generic page reads, and the
retained tool set stays renderer-free (ADR-0023).

### Align with the `type=json` response contract

- `codeSnippets[]` and `infoSnippets[]` carry a shared 1-based integer `rank`
  that can interleave across the two arrays. The tool parses optional positive
  integer ranks and selects snippets in one merged, stable order: ranked units
  first by ascending rank, unranked units afterwards in provider array order.
  The `max_tokens`, text, and details budgets consume that merged order so a
  highly ranked info snippet is not displaced by lower-ranked code. Optional
  `rules` stay first and outside the rank order. The model-facing Markdown
  follows the merged order; `details.codeSnippets[]` and
  `details.infoSnippets[]` keep their array shapes and add optional `rank`.
- A 200 response's top-level `libraryId` may move a library to a new base
  `/owner/repo`, but it may also simply echo `@<requestedVersion>` when the
  separate `version` parameter was used. Only a base-ID change marks a
  migration: `redirected` becomes true, `finalLibraryId` moves to the new ID
  (keeping the clean base ID when the response only echoed `@<requestedVersion>`
  of a separate-version request), and a single `Context7 moved:` line leads the
  model text. A `@<version>` echo of the same base leaves `redirected` as the
  301 outcome and does not report a move.
- The optional top-level `version` object (`libraryId`, `requested`, `served`
  as string or null, `status` `verified` or `unverified`, optional
  `currentVersion` and `noMatchIn`) is parsed into `details.version`. The model
  text leads with one `sanitizeDisplayLine`-cleaned line: `noMatchIn` reports
  that the served default docs may include APIs absent from the requested
  version; `unverified` or a null `served` value reports the fallback and any
  current version; a verified match reports the served version. Absent
  `version` and `rules` fields are silent. Provider-supplied library IDs are
  accepted only up to 500 characters without whitespace or control characters,
  version fields are single-line and length-bounded, and header notes are
  truncated so the text, details, and token budgets always hold; a `202`
  provider reason is folded onto one bounded line.

### Optional inputs and anonymous low-rate auth

- `library_docs` accepts optional `version` (max 100 characters, no whitespace
  or control characters after trimming) and `language` (max 40 characters, no
  control characters). `version` is sent to context retrieval and overrides a
  version suffix in `libraryId`; `/owner/repo/version` and `/owner/repo@version`
  IDs stay supported. `language` is a soft ranking preference only. Invalid or
  blank values fail before networking; upstream may still reject version syntax
  with a provider 400. `library_search` never receives these parameters.
- `CONTEXT7_API_KEY` is optional. When it is absent, requests omit
  `Authorization` and use Context7's anonymous low rate limits; when present,
  requests send `Authorization: Bearer <key>`. GET requests send
  `Accept: application/json` and no `Content-Type`. An anonymous final `429`
  appends the guidance to set a free key; keyed `429` and `401` responses keep
  the provider error text.
- Each single HTTP attempt has a 60-second default timeout combined with the
  caller's `AbortSignal` (`AbortSignal.timeout` with `AbortSignal.any`), and a
  timeout returns a clear timeout error while a caller abort still propagates
  `AbortError`. `429`, `500`, `502`, `503`, and `504` share the existing single
  retry with the 5-second wait cap and three-request budget. A `202` reads a
  bounded body and surfaces its provider reason alongside `Retry-After` without
  polling, and a context `404` keeps its provider error text while parsing an
  optional body `version` into details.

### Compact search text with complete details

`library_search` prints `[rank] title`, `ID:`, a single-line description with
collapsed whitespace, and only the useful metadata: snippets, a reputation
label mapped from `trustScore` (`>=7` High, `>=4` Medium, `>0` Low, `0`
Unknown), a positive benchmark score, versions (first ten plus `(+N more)`),
and source when present. Branch, update date, state, token count, and stars
stay only in `details.candidates[]`, whose fields remain unchanged. When
`searchFilterApplied` is true, one note about teamspace library policies leads
the text.

## Consequences

- The two tools expose the provider's existing ordering, move, version, and
  rate-limit semantics instead of silently discarding them, and anonymous
  users can call them immediately.
- Model-facing output changes shape for both tools, while `details` stays
  backward compatible with additive fields (`rank`, `requestedVersion`,
  `language`, `version`). The changeset is `minor`.
- Focused fixture tests cover shared-rank ordering and budgets, move versus
  version-echo handling, version notes, optional parameter validation, timeout
  and abort separation, anonymous auth and 429 guidance, bounded `202` reasons,
  `404` version details, compact search text, and realistic provider fixtures
  without real network requests.
