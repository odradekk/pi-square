---
status: accepted
---

> Note: [ADR-0023](0023-retire-tui-beautification.md) retires the entire
> operational display subsystem, its built-in overrides, catalog, families,
> Config V2 display schema, `/display`, and public Adapter v1 export. This
> record's retirement of the `grep`/`find` overrides and search family stays
> in force, while its references to the remaining display surface are
> historical.

# Retire the grep and find display overrides and the search family

pi-square retires its `grep` and `find` display support completely. Pi supplies
both model-callable tools itself; pi-square re-registered Pi's public factories
only to attach the shared operational display, catalog entries, and the
`search` family. That layer is removed without aliases, compatibility
branches, or runtime filtering, leaving five decorated Pi built-ins (`read`,
`ls`, `edit`, `write`, and non-Windows `bash`) and four families
(`filesystem`, `execution`, `remote`, and `workflow`). Pi's built-in `grep` and
`find` remain Pi-owned: whether a session offers them is controlled by Pi
configuration such as `defaultTools` or `--exclude-tools`, never by a
pi-square hardcoded tool block or a change to the active-tool baseline
restore.

The removed surface includes the built-in imports, registrations, target
extraction, output parsing, error sentences, collapsed summaries, preview and
lifecycle branches, catalog entries, and tests dedicated to `grep` and `find`.
The `search` family is removed from the display type union, `DISPLAY_FAMILIES`,
the strict Config V2 family schema, `/display`, migration validation, and the
public `./display` Adapter v1 family enum. A configuration that still declares
`display.families.search` is rejected as an unknown key by the strict Config V2
layer validation, and an Adapter v1 declaration with `family: "search"` is no
longer valid; no special migration record or tombstone remains. `display.tools`
keeps its existing generic name-pattern and entry-count validation and adds no
special case for the retired tool names.

The `matches` structured section capability had no remaining production
producer after `grep` left, so it is removed with the feature rather than kept
as dead code. This deletes `DisplayMatchItem`, `DisplayHighlightRange`, the
`matches` section block variant, `matchesSection`, `excerptWithHighlights`, and
`renderMatches`, along with the synthetic component and frame-cost examples
that exercised them. The `text-search` test suite is deleted, remaining
built-in and display tests are updated to the five decorated built-ins and four
families, and active user and maintainer documentation is synchronized.

`docs/design/tool-output/find.md`, `docs/design/tool-output/grep.md`, and
`docs/design/expanded-result-search.md` are deleted along with their references
in the active design index and maps. README, `AGENTS.md`,
`THIRD_PARTY_NOTICES.md`, the expanded-result documents, and the visual
vocabulary describe the current surface: pi-square ships no search tool and no
display override for Pi's built-ins, and Pi owns both their availability and
their executable resolution.

This decision supersedes the display-side consequences of
[ADR-0010](0010-retire-vendored-search-tools.md) — re-registering Pi's `grep`
and `find` for the shared display and keeping their catalog entries — while the
retirement of the vendored `rg` and `fd` tools, the supply model, and the
remaining consequences of ADR-0010 stay in force. It also updates the
five-family count recorded in
[ADR-0019](0019-retire-subagents.md) to four families; ADR-0019's Subagents
retirement remains in force. Historical ADRs, plans, reviews, and
`CHANGELOG.md` are left as written. The package version for this change is a
major release because a display family in the public Adapter v1 contract, a
Config V2 family field, and two Pi built-in display overrides are removed.
