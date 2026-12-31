---
status: accepted
---

# Retire the Windows `pwsh` tool and platform shell guards

pi-square retires its only platform-exclusive tool and the shell policy around
it. The Windows `pwsh` tool and the rest of `src/shell/` duplicated part of
Pi's own terminal surface while making pi-square responsible for deciding which
shell a session may call, removing `bash` from the active tool set on Windows,
and rejecting calls to the other platform's shell. The owner decided that
terminal tools belong entirely to Pi on every platform, so the shell module,
its hooks, and its tests are removed outright.

## Decision

### Removed surface

The following are deleted outright, with no aliases, tombstones, or
compatibility shims:

- `src/shell/` in full: `index.ts`, `output.ts`, `platform.ts`, `spawn.ts`,
  and `tools/pwsh.ts`. This removes the `pwsh` model-callable tool, the
  `pwsh` → `powershell` binary probe, the bounded streaming output handling
  and private overflow log, the `ShellOutputAccumulator`, and the platform
  call guards.
- `tests/shell/` in full: `output.test.mjs`, `platform.test.mjs`,
  `pwsh.test.mjs`, and `spawn.test.mjs`.
- The `registerShellTools` import and call in `src/index.ts`. The entry point
  now registers only `notifications`, `ask-user`, `todo`, and `web` and
  installs no `session_start` or `tool_call` handler; no module of the
  extension registers a `tool_call` handler.
- The Windows `session_start` behavior that removed `bash` from the active
  tool set with `setActiveTools`, the startup probe and UI diagnostic when
  neither PowerShell runtime was found, and the global `tool_call` hook that
  blocked `bash` on Windows and `pwsh` on other platforms.
- The `shell/*` entries in `tests/run.mjs` and the off-Windows `pwsh` absence
  assertion in `tests/smoke.mjs`; the exact seven-tool assertion already
  covers the registered tool set.
- The Windows PowerShell execution statements in `README.md` and `AGENTS.md`,
  including the `## Platform shell tools` section and the Windows PowerShell
  validation gate.

The `ShellOutputAccumulator` in `src/shell/output.ts` was already reduced to a
single consumer, `src/shell/tools/pwsh.ts`, before this retirement. It leaves
with the feature rather than moving to `src/core/`.

### Retained behavior

`src/index.ts` registers notifications, `ask-user`, `todo`, and `web` and
installs no extension hooks of its own; `todo` registers `session_start` and
`session_tree`, and `notifications` registers `agent_end`. The extension still
registers seven platform-neutral tools (`ask`, `todo`,
`web_search`, `web_image_search`, `web_fetch`, `library_search`, and
`library_docs`); it registers no commands, no shortcuts, no custom message
renderers, and no prompt-replacement handler, and every retained tool
definition stays renderer-free. Pi's built-in `read`, `write`, `ls`, `edit`,
and `bash` tools stay Pi-owned and are never re-registered on any platform.
Shell tool availability is controlled by Pi itself, for example through its
`bash` tool and configuration such as `defaultTools` and `shellPath`.

`src/notifications/` stays intact. Its Windows sound playback uses the system
`powershell.exe` through `node:child_process` and shares no code with the
retired shell module. `src/core/sanitize.ts` and `src/core/paths.ts` keep
their exports because `ask-user` and `web` still consume them. No runtime or
development dependency, package script, or published entry point changes.

## Relationship to earlier records

This decision retires the `pwsh` tool and `src/shell/` that
[ADR-0025](0025-retire-anchored-editing.md) kept after removing their
zero-consumer exports, and it supersedes the shell retention statements in
that record and in [ADR-0023](0023-retire-tui-beautification.md). It also
supersedes the statement in [ADR-0002](0002-retire-low-usage-tools.md) that a
Windows session reaches a shell through `pwsh`; on every platform Pi's own
shell tools are the path.
Historical ADRs, plans, reviews, and `CHANGELOG.md` stay as written apart from
supersession notes.

This retirement follows the complete-retirement mechanic of
[ADR-0002](0002-retire-low-usage-tools.md), [ADR-0018](0018-retire-shadow-minds.md),
[ADR-0019](0019-retire-subagents.md), [ADR-0020](0020-retire-grep-find-display.md),
[ADR-0022](0022-retire-ssh.md), and [ADR-0025](0025-retire-anchored-editing.md):
each orphan whose only remaining consumer was the retired feature is deleted
with it rather than kept as dead code.

## Consequences

- The `pwsh` tool name is gone with no alias, and pi-square no longer decides,
  filters, or blocks shell tools on any platform.
- The extension registers no `tool_call` handler, and `src/index.ts`
  registers no `session_start` handler; the retained `todo` tool registers
  `session_start` and `session_tree`, and `notifications` registers
  `agent_end`.
- The published tarball shrinks by the five `src/shell/` files and the test
  suite by the four `shell` suites.
- A `major` changeset accompanies the change because a published tool and the
  package's platform shell policy are removed.
