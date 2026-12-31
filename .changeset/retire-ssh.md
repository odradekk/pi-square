---
"@odradekk/pi-square": major
---

Retire the `ssh` tool and the `ssh2` dependency.

- Remove the parent-only `ssh` tool, its persistent session manager, secret-input prompt, terminal-output projection, display catalog entry, display adapter helpers, test suites, and active documentation.
- Remove the `ssh` section from strict Config V2 with no migration layer. A configuration that still contains a top-level `ssh` key is rejected as an unknown field and its whole layer is ignored; because the complete candidate is validated, a leftover `ssh` key also prevents `/display` from opening until the user deletes it from `pi-square.json`. No code reads, migrates, or deletes user configuration or `~/.ssh` files.
- Remove the now-unused `ConfirmationCoordinator` and its tests, superseding the retention statement in ADR-0019.
- Remove `ssh2` and `@types/ssh2` and refresh the lockfile, dropping the unreachable transitive and optional native packages; update third-party notices to the current no-native-addon state.
