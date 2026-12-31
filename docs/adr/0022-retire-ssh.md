---
status: accepted
---

# Retire the SSH tool and ssh2 dependency

pi-square retires its persistent SSH tool completely because its maintenance and security surface no longer justifies keeping a second remote-execution stack inside the extension. The `ssh` catalog entry, argument tables, display adapter helpers, secret-input presentation, `src/ssh/` implementation, `tests/ssh/`, SSH-specific display tests, `docs/design/tool-output/ssh.md`, and every active documentation reference are removed rather than deprecated, disabled behind a switch, or kept as a compatibility layer. The `remote` family remains with the five web and library documentation tools, and the four families (`filesystem`, `execution`, `remote`, `workflow`), the public Adapter v1 contract, and the display module boundaries are unchanged.

The `ssh` configuration section is removed from the strict Config V2 schema with no migration record or tombstone. A configuration that still declares a top-level `ssh` key is rejected as an ordinary unknown field by the existing layer validation, and that whole layer is ignored: its `banner`, `anchoredEditing`, and `display` values are not merged. Because the `/display` manager validates the complete configuration candidate, a configuration file that still contains `ssh` also prevents the manager from opening until the user removes the key. No code reads, migrates, or deletes user configuration or `~/.ssh` files; removing the retired key remains a user action.

The confirmation coordinator (`src/core/confirmation.ts`) becomes a zero-consumer orphan once SSH leaves: SSH was the only pi-square surface calling `ctx.ui.confirm`. The coordinator, its test suite, its session-start/shutdown wiring in `src/index.ts`, and the corresponding maintainer and user documentation are deleted with the feature. This supersedes the retention statement in [ADR-0019](0019-retire-subagents.md) that listed SSH as the coordinator's caller; the rest of ADR-0019 remains in force.

The `ssh2` runtime dependency and the `@types/ssh2` development dependency are removed, and `package-lock.json` is refreshed. Their unreachable transitive packages (`asn1`, `bcrypt-pbkdf`, `tweetnacl`, `cpu-features`, `buildcheck`, and `nan`) leave with them. No native runtime addon remains; `THIRD_PARTY_NOTICES.md` removes the ssh2, `cpu-features`, and libc-boundary entries. User-owned SSH keys and configuration files are untouched.

This decision follows the complete-retirement mechanic of [ADR-0002](0002-retire-low-usage-tools.md) and the strict-schema removal precedent of [ADR-0018](0018-retire-shadow-minds.md) and [ADR-0020](0020-retire-grep-find-display.md). The package version for this retirement is a major release because a published tool, a Config V2 section, a shared coordinator, and runtime dependencies are removed.
