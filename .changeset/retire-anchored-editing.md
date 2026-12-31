---
"@odradekk/pi-square": major
---

Retire hash-anchored editing and the empty configuration loader (ADR-0025).

- Remove the `replace` and `insert` tools and the anchored `read`/`write` overrides of Pi's built-in tools; Pi's native `read`, `write`, `edit`, and `ls` tools are used unchanged.
- Remove the Config V2 `pi-square.json` loader and the `anchoredEditing` configuration. The extension ignores leftover configuration files and leaves `<sessionDir>/anchored-edit/` and `os.tmpdir()/pi-square-anchored-edit/` on disk for users to delete manually as described in the README upgrade notes.
- Remove the `diff`, `file-type`, and `xxhash-wasm` runtime dependencies and the `vitest` development dependency; the package now declares no runtime dependencies.
- Delete the orphaned `src/core/safe-write.ts` module and the workspace-boundary path helpers along with the retired feature.
