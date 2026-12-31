---
status: accepted
---

# Retire Shadow Minds

> Note: the shared foundations this ADR kept in place for Subagents — the
> strict YAML-subset reader, the reliable-delivery core, the child-session
> executor seam, the package-path helpers, and the input-surface marker — were
> removed by ADR-0019 when Subagents was retired. The Shadow Minds retirement
> decision itself and the retained safe-write primitives remain in force.
>
> Note: [ADR-0025](0025-retire-anchored-editing.md) retires hash-anchored
> editing, the anchored `read`/`write` overrides, and the Config V2 loader,
> and removes the safe-write primitives and workspace path helpers as
> zero-consumer orphans. The Shadow Minds retirement decision remains in
> force.

pi-square retires the Shadow Minds feature completely because its maintenance
surface no longer justifies keeping an experimental, disabled-by-default
second execution stack inside the extension. The feature spanned configuration,
definition discovery, child-session execution, delivery, a completion gate,
scheduling, persistent result partitions, diagnostics, its own manager and
config guide, packaged reference assets, and a large dedicated test suite; all
of it is removed rather than deprecated, disabled behind another switch, or
kept as a compatibility layer. Its `/shadow` command, `/shadow <request>`
config guide, and `submit_shadow_result` tool name are gone with no alias or
tombstone, and the `shadowMinds` configuration section is removed from the
Config V2 schema so a configuration that still declares it is rejected as an
ordinary unknown field under the existing strict layer validation.

Every Shadow-specific integration point outside the feature directory is
removed: the registration root import and call, the `shadowMinds` schema,
types, defaults, constants, and fail-closed merge logic in the core
configuration reader, the Shadow-safe child tool catalog exports, the
`submit_shadow_result` timeline identity allowlist entry, the package `files`
entries, the publication verifier entries, the test-suite entry, and the
current documentation that described the feature as available. The packaged
Shadow reference assets are removed from the repository, and the Shadow user
guide is deleted. Comments in shared modules that named the retired feature
are corrected so they describe the remaining behavior alone.

User-owned data remains untouched: existing `~/.pi/agent/shadow-minds` and
`.pi/shadow-minds` definition directories, and any `<sessionDir>/.pi-square-shadow`
result partitions, are not read, migrated, or deleted by the extension. Generic
shared foundations that Shadow Minds consumed — the strict YAML-subset reader,
the reliable-delivery core with its policy hooks, the one-time child-session
executor seam, workspace path helpers, safe-write primitives, and the input
surface marker — stay in place without refactoring so this retirement does not
mix unrelated structural changes into the removal.

This decision supersedes ADR-0011. ADR-0011 stays in the repository as the
historical record of the experiment, marked superseded and no longer shipped
in the published package. Accepted historical statements in earlier ADRs and
`CHANGELOG.md` remain as written. The package version for this retirement is a
major release because a published configuration section, command, message
renderer, and feature contract are removed.
