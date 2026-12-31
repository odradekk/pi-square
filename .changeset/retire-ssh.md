---
"@odradekk/pi-square": major
---

Retire the `ssh` tool and the `ssh2` dependency.

- Remove the parent-only `ssh` tool, its persistent session manager, secret-input prompt, terminal-output projection, display catalog entry, display adapter helpers, test suites, and active documentation.
- Remove the `ssh` section from strict Config V2 with no migration layer. A configuration that still contains a top-level `ssh` key is rejected as an unknown field and its whole layer is ignored. A leftover `ssh` key in the agent `pi-square.json` prevents `/display` from opening; in a trusted project `pi-square.json` it notifies the validation error and prevents that project scope from loading or saving while `/display` still opens with the agent snapshot. Remove the key manually to recover. pi-square does not read `~/.ssh` files, does not migrate or interpret the retired `ssh` configuration, and does not delete user configuration or key files (the configuration reader and `/display` writer still read and validate `pi-square.json`).
- Remove the now-unused `ConfirmationCoordinator` and its tests, superseding the retention statement in ADR-0019.
- Remove `ssh2` and `@types/ssh2` and refresh the lockfile, dropping the unreachable transitive and optional native packages; update third-party notices to the current no-native-addon state.
