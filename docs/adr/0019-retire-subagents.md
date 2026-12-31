---
status: accepted
---

# Retire Subagents

> Note: [ADR-0020](0020-retire-grep-find-display.md) retires the `search`
> family together with pi-square's `grep` and `find` display overrides, so the
> five-family count recorded below is four families. The Subagents retirement
> decision and the rest of this record remain in force.
>
> Note: [ADR-0023](0023-retire-tui-beautification.md) retires the display
> subsystem, operational footer, Prompt Manager, and their remaining
> display-only foundations, superseding this record's retention statements
> for them. The Subagents retirement and the rest of this record remain in
> force.
>
> Note: [ADR-0022](0022-retire-ssh.md) supersedes this record's retention
> statement for the confirmation coordinator: when SSH was retired, the
> coordinator had no remaining production caller and was removed with it.
> The rest of this record remains in force.
>
> Note: [ADR-0025](0025-retire-anchored-editing.md) retires hash-anchored
> editing, its owner-scoped hash store, and the Config V2 loader, and removes
> the safe-write primitives and workspace path helpers as zero-consumer
> orphans. The Subagents retirement and the rest of this record remain in
> force.

pi-square retires the Subagents feature completely because its maintenance
surface no longer justifies keeping a persistent delegated-execution stack and
its many rendering surfaces inside the extension. The feature spanned four
model-callable tools (`delegate_subagent`, `resume_subagent`, `wait_subagent`,
`abort_subagent`), the `/subagent` manager and its `/subagent <request>`
configuration guide, two background message renderers, definition discovery
and layered YAML overlays, child session execution and artifacts, background
result delivery, the child transcript viewer and live view feed, the roster
below the footer, packaged reference assets, and a large dedicated test suite;
all of it is removed rather than deprecated, disabled behind another switch,
or kept as a compatibility layer. The four tool names and the `/subagent`
command are gone with no alias or tombstone.

The display layer loses its `agent` tool family. The four catalog entries, the
family itself, its Adapter v1 value, the subagent-only argument and preview
tables in the internal adapter, and the catalog's parent/child availability
metadata — which had no production reader outside catalog self-validation and
tests — are removed, and the catalog invariant that every family holds at
least one tool now covers five families. A configuration that still declares
`display.families.agent` is rejected as an unknown key by the strict Config V2
layer validation, while `display.tools` keeps its existing name-pattern and
entry-count validation. Prompt Manager
loses the subagent catalog segment: it stays the sole owner of system-prompt
replacement and now reports the native system prompt as its single
`native-system` segment, returning the native prompt unchanged. The commands
`/prompt-manager`, `/context`, and `alt+i` keep their existing views, message
statistics, and usage bar, and the now-unused `inheritedSystemCore` helper is
removed.

Every shared foundation that no consumer kept after this retirement is removed
with the feature rather than left as dead code. ADR-0018 kept the strict
YAML-subset reader, the reliable-delivery core, the child-session executor
seam, the path helpers, the safe-write primitives, and the input-surface
marker because Shadow Minds had consumed some of them and Subagents still
consumed the rest; this decision supersedes that retention for every piece
whose only remaining consumer was Subagents. The child tool catalog
(`src/tool-catalog.ts`), the YAML-subset reader
(`src/core/yaml-subset.ts`), the footer trailer slot
(`src/footer/trailer.ts`, whose only producer was the roster), the child
anchored-edit entry points (`child-read.ts`, `child-edit.ts`, `child-write.ts`),
the child-only anchor-partition helpers, the package-path helpers, and the
input-surface marker (`src/core/input-surface.ts`, whose only reader was the
roster and whose remaining wrapper had no observable effect) are deleted; the
delivery core and the child-session executor live inside `src/subagents/` and
leave with it. The pieces other features still use stay in place: the
safe-write primitives and the confirmation coordinator keep their callers in
anchored editing, display configuration writes, and SSH, and the parent's
owner-scoped anchored editing keeps its hash-store schema.

Anchored editing keeps its owner-scoped SQLite layout (store schema version 8),
its strict schema validation, and its operation boundary unchanged. The owner
partition remains the store's identity model, and the parent keeps the
`parent` owner. An existing store opens without quarantine, migration, or a
fresh read because its version-8 layout and strict shape validation are
unchanged, while the startup `pruneMissingForAllOwners` pass still removes
records for files that no longer exist across every owner partition, dropping
rows for missing files rather than resetting the store. Only the child
compositions and the child-partition reconciliation are removed. The
read-prune now lives with the parent read transform that calls it, and the
`requireServed` and explicit-owner options stay available on the replace
definition they still describe.

User-owned data remains untouched: existing `~/.pi/agent/subagents/` and
`.pi/subagents/` definition directories, subagent history and run artifacts
under the agent directory, and existing `<sessionDir>/anchored-edit/hash-store.sqlite`
owner partitions are not read, migrated, listed, or deleted by the extension.
Removing the code is the whole change; to remove the data a user removes those
directories themselves.

This decision supersedes ADR-0007, ADR-0009, ADR-0016, and ADR-0017 in full,
and the remaining naming decision of ADR-0004, whose only remaining subject was
the two subagent tools. It also supersedes ADR-0018's retention statement for
the shared foundations that had no consumer after this retirement, while
leaving ADR-0018's Shadow Minds retirement untouched. The superseded ADRs stay
in the repository as historical records, and accepted historical statements in
earlier ADRs and `CHANGELOG.md` remain as written. The package version for this
retirement is a major release because four tools, one command, two message
renderers, a display family in the public Adapter v1 contract, and packaged
reference assets are removed.
