---
status: accepted
---

# Retire anchored editing, its orphaned helpers, and the empty configuration loader

> Note: [ADR-0026](0026-retire-pwsh.md) retires the `pwsh` tool and
> `src/shell/`, so this record's `pwsh` / `src/shell/` references are
> historical; shell tools belong to Pi on every platform. The rest of this
> record remains in force.

pi-square retires its hash-anchored editing feature completely. The feature had
grown into the largest surface in the package — `src/anchored-edit/` (42 files)
and `tests/anchored-edit/` (78 tracked files) — while the owner decided that
Pi's own built-in editing tools should stand alone without a package-supplied
replacement. With the anchor store gone, the strict Config V2 schema had only a
version discriminator left and no functional setting, so the configuration
loader and its startup diagnostics go with it. The package returns to a small
set of independent extension tools and declares no runtime dependencies.

## Decision

### Removed surface

The following are deleted outright, with no aliases, tombstones, or
compatibility shims:

- `src/anchored-edit/` and `tests/anchored-edit/`, including the `replace` and
  `insert` model-callable tools, the anchored `read` and `write` built-in
  overrides, the parent built-in registration and ownership gating, the
  anchor store and schema quarantine, the cross-process target lock, the
  per-target operation boundary, the anchored read transform and auto-read
  appendix, the prompt resources, and `ERROR-CODES.md`.
- `tests/parent-builtins.test.mjs`.
- `src/core/safe-write.ts`, whose only consumers were the anchored lock and
  anchored filesystem-write modules.
- The workspace-boundary helpers `isWithinWorkspace`,
  `resolveWorkspacePath`, `WorkspaceBoundaryOptions`, and
  `ResolvedWorkspacePath` in `src/core/paths.ts`, together with
  `tests/core/workspace-path.test.mjs`. The module keeps only the
  production-consumed `getAgentPath`, which `src/web/shared/auth.ts` uses to
  read Pi-owned `auth.json`.
- The zero-consumer internal dead exports `platformShellTool` in
  `src/shell/platform.ts` and `registerPwshTool` in `src/shell/tools/pwsh.ts`,
  found during the orphan audit after the feature left.
- The empty Config V2 loader `src/core/config.ts`, `src/core/diagnostics.ts`,
  `getProjectPath` in `src/core/paths.ts`, `tests/config.test.mjs`, and the
  `session_start` configuration loading, `loadConfig`, `emitDiagnostics`, and
  shared anchored write state in `src/index.ts`. No functional configuration
  field remained once `anchoredEditing` left, so no configuration reader is
  retained.
- The `diff`, `file-type`, and `xxhash-wasm` runtime dependencies, which were
  imported only by the anchored editing module, and the `vitest` development
  dependency, which only `tests/anchored-edit/` used. `package-lock.json` is
  refreshed: the packages reachable only through vitest leave the lockfile,
  and `diff` remains only as a development transitive dependency of
  `@earendil-works/pi-coding-agent`. The package now declares no runtime
  dependencies.
- The anchored editing entries in `THIRD_PARTY_NOTICES.md`, and the removed
  feature's rules and configuration statements in `README.md`, `AGENTS.md`,
  and `CONTEXT.md`.

### Retained behavior

`src/index.ts` registers notifications, `ask-user`, `todo`, `web`, and shell
tools and installs no `session_start` configuration handler. The extension
still registers seven platform-neutral tools (`ask`, `todo`, `web_search`,
`web_image_search`, `web_fetch`, `library_search`, and `library_docs`) plus
Windows `pwsh`; it registers no commands, no shortcuts, no custom message
renderers, and no prompt-replacement handler, and every retained tool
definition stays renderer-free. Pi's built-in `read`, `write`, `ls`, `edit`,
and non-Windows `bash` stay Pi-owned and are never re-registered.
`src/core/sanitize.ts` stays because retained tools consume it, and TypeBox
stays because the retained tool schemas consume it.

### User data

The extension does not touch user disk residue. Leftover `config/pi-square.json`
and project `.pi/config/pi-square.json` files are silently ignored — never
read, migrated, rewritten, or deleted — and the former anchor store locations
(`<sessionDir>/anchored-edit/` and `os.tmpdir()/pi-square-anchored-edit/`) are
left untouched. Users may delete those files and directories manually as
described in the `README.md` upgrade notes.

## Relationship to earlier records

This decision supersedes [ADR-0005](0005-adopt-workspace-scoped-hash-anchored-editing.md)
and [ADR-0014](0014-anchored-operation-boundary.md) in full: the anchored
editing feature, its operation boundary, its store, and its lock no longer
exist. It supersedes the retention statements in
[ADR-0018](0018-retire-shadow-minds.md) and
[ADR-0019](0019-retire-subagents.md) for `src/core/safe-write.ts` and the
workspace-boundary helpers, and the statements in
[ADR-0022](0022-retire-ssh.md) and
[ADR-0023](0023-retire-tui-beautification.md) that kept anchored editing,
its minimal Config V2 schema, and `pi-square.json` validation in place;
their feature retirements remain in force. Historical ADRs, plans, reviews,
and `CHANGELOG.md` stay as written apart from supersession notes.

This retirement follows the complete-retirement mechanic of
[ADR-0002](0002-retire-low-usage-tools.md), [ADR-0018](0018-retire-shadow-minds.md),
[ADR-0019](0019-retire-subagents.md), [ADR-0020](0020-retire-grep-find-display.md),
and [ADR-0022](0022-retire-ssh.md): each orphan whose only remaining consumer
was the retired feature is deleted with it rather than kept as dead code.

## Consequences

- Pi's native `read`, `write`, `edit`, and `ls` tools are no longer overridden;
  the `replace` and `insert` tool names are gone with no alias.
- The package has zero runtime dependencies and ships no third-party code;
  source, test, and lockfile volume drop substantially.
- Configuration files are no longer read at session start; existing
  `pi-square.json` files are ignored and must be cleaned up by the user.
- A `major` changeset accompanies the change because published tools, built-in
  overrides, configuration behavior, and runtime dependencies are removed.
