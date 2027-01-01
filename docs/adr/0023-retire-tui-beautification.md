---
status: accepted
---

> Note: [ADR-0025](0025-retire-anchored-editing.md) retires hash-anchored
> editing, the anchored `read`/`write` overrides, parent built-ins, and the
> Config V2 loader. This record's retirement of the display layer and themes
> stays in force; its statements about anchored editing, parent built-ins,
> and configuration are historical.
>
> Note: [ADR-0026](0026-retire-pwsh.md) retires the Windows `pwsh` tool and
> `src/shell/`, so this record's `non-Windows bash` and `Windows shell tools`
> retention statements are historical; shell tools belong to Pi on every
> platform. This record's retirement of the display layer and themes stays in
> force.
> Note: [ADR-0027](0027-ask-text-header-and-todo-compaction-recap.md) adds
> `ask` free-text and header inputs, compact JSON results for `ask` and `todo`,
> and a display-hidden todo recap custom message after compaction. This
> record's retirement of the display layer, todo widget, and custom tool
> renderers stays in force.

# Retire the TUI beautification layer, themes, and display configuration

pi-square grew a large presentation stack around a small set of model-callable
tools: a shared operational display runtime (`src/display/`, 23 files), matched
Pi themes, an operational footer, a session banner, Prompt Manager, a todo
widget, the public `./display` Adapter v1 entry point, the `/display` manager
and its configuration writer and migration reader, frame-cost tooling, and a
large dedicated test and design-document surface. The presentation stack
accounted for roughly a third of the shipped source and test code while its
behavior lived in renderer callbacks that Pi's native tool renderer already
handles. The owner selected a clean cut line: keep the tool behavior, remove
every custom presentation surface and theme, and let Pi render tool calls and
results natively.

## Decision

### Removed surface

The following are deleted outright, with no aliases, tombstones, or
compatibility shims:

- `themes/` and the `pi.themes` package declaration.
- `src/banner/`, `src/footer/`, `src/display/`, `src/display-api.ts`, and the
  public `./display` package export.
- `src/prompt-manager/`, Prompt Manager's `/prompt-manager` command, theme
  picker, and prompt-replacement hook. pi-square leaves Pi's native
  `SYSTEM.md`, `APPEND_SYSTEM.md`, and `AGENTS.md` discovery and system prompt
  untouched.
- `src/todo/widget.ts` and the todo widget lifecycle; the `todo` tool and its
  session state remain.
- `src/core/config-write.ts`, `src/display/migration.ts`, the `/display`
  command, and the display-oriented safe-file-write lock helpers in
  `src/core/safe-write.ts`.
- The display-only web renderer helpers (`sanitizeTerminalText`,
  `sanitizeMarkdownForTerminal`, `escapeMarkdownText`, `formatMarkdownLink`,
  `formatMarkdownUrl`, `renderToolTitle`, `renderError`, `renderNoResult`,
  `appendTextPreview`, the preview line constant), `SpinnerState`, and the
  dead spinner module.
- `docs/design/` (including the tool-output display contracts), the display,
  banner, footer, todo-widget, prompt-manager, and release display-export test
  suites, the frame-cost benchmark script and `npm run bench:frames`.
- The `Symbol.for("pi-tool-display.api.v1")` global ownership guard and all
  display ownership diagnostics.

### Retained behavior and extracted core

The anchored-edit read/write built-in logic that lived inside
`src/display/builtins.ts` moves to
`src/anchored-edit/parent-builtins.ts` and preserves its behavioral contracts:
`session_start` baseline capture, `images.autoResize` passthrough through one
public `SettingsManager`, anchored store initialization, conditional `read` and
`write` re-registration, active-tool selection replacing Pi `edit` with
`replace` while anchored editing is available, `sourceInfo` ownership gating,
baseline restoration when anchored editing is disabled or unavailable, and the
`setAnchoredReadAvailable` feed for `replace`, `insert`, and auto-read. Only
`read` and `write` are re-registered; Pi's `ls`, `edit`, and non-Windows `bash`
remain Pi-owned. Registration uses Pi's public factories directly and adds no
custom `renderCall`, `renderResult`, or `renderShell`; Pi renders all
pi-square extension tools with its ordinary presentation.

Retained modules keep their functional behavior and lose only presentation:
`src/index.ts` assembles configuration, `parent-builtins`, anchored
`replace`/`insert`/auto-read, notifications, `ask-user`, `todo`, `web`, and
Windows `shell` tools. `ask-user` keeps its interactive Pi-native wizard and
points its text sanitization at `src/core/sanitize.ts`, which now owns the
production-consumed primitives `sanitizeDisplayText`, `sanitizeDisplayLine`,
and `truncateCodePoints`. Tool result details and model-facing content remain
unchanged for the retained tools.

### Configuration and package boundaries

Configuration V2 becomes minimal and strict: `version: 2` plus agent-only
`anchoredEditing` (`enabled`, `autoRead`) at agent scope, and only
`version: 2` at project scope, with `additionalProperties: false`. A layer
that still contains `banner`, `footer`, `display`, or `ssh` is rejected as an
unknown field; V1 and former `statusline` layers keep their dedicated
rejection diagnostic. pi-square never writes, migrates, or deletes user
configuration or theme settings. Users remove obsolete sections and switch any
`pi-square-theme-*` selection in Pi's `settings.json` to a Pi built-in theme
themselves.

The package exports only `.` and `./package.json`; the allowlisted publication
roots drop `themes`, and verification scripts and release tests follow. The
version stays at the currently published package version until Changesets
computes the next major release from the accompanying changeset.

## Relationship to earlier records

This decision supersedes [ADR-0008](0008-single-row-collapsed-entries-content-column.md)
and [ADR-0012](0012-self-defined-calm-palette.md) in full: the collapsed-entry
grammar, content column, and self-defined calm palette describe a presentation
layer that no longer exists. It also supersedes the retention statements in
[ADR-0019](0019-retire-subagents.md) and
[ADR-0020](0020-retire-grep-find-display.md) for display, footer, Prompt
Manager, and related display-only foundations that have no remaining consumer,
while their tool-retirement decisions remain in force. ADR-0001 and the
`docs/design/` specifications it delegated to are historical records; the active
repository no longer ships them. Historical ADRs, plans, reviews, and
`CHANGELOG.md` stay as written apart from supersession notes.

## Consequences

- The package ships only functional tool code and the `ask` wizard's own
  interactive prompt. Pi's native rendering replaces every custom tool entry,
  footer, banner, theme, diff view, and todo widget.
- Source, test, and design-document volume drops substantially; no runtime
  dependency is removed because `diff`, `file-type`, and `xxhash-wasm` remain
  used by anchored editing.
- A `major` changeset accompanies the change: a public package export, packaged
  themes, commands, configuration fields, and rendering behavior are removed.
  The changeset documents the manual configuration and theme cleanup required
  before upgrading.
- `README.md`, `AGENTS.md`, `CONTEXT.md`, and `THIRD_PARTY_NOTICES.md` describe
  the retained tool behavior and the minimal configuration schema without
  claiming removed surfaces.
