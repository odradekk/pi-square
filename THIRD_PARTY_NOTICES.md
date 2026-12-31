# Third-Party Notices

This extension vendors a hash-anchored editing implementation and ships no prebuilt executable, no native addon, and no text-search or file-discovery tool or display override: the retired `rg` and `fd` binaries were removed in 11.0, and Pi's built-in `grep` and `find` tools remain Pi-owned.

## Included Software

### hash-anchored editing (`src/anchored-edit/`)
- Upstream: https://github.com/YuGiMob/pi-hashline-edit-pro
- License: MIT — Copyright (c) 2026 RimuruW and Yugimob
- Version: `2.5.3`, vendored at exact commit `1635cbfd9e7ea3d51f262774b08ded1948caa3ba` from `https://github.com/YuGiMob/pi-hashline-edit-pro.git`.
- The vendored implementation covers the upstream root `index.ts`, `src/`, and `prompts/` trees as one owned module under `src/anchored-edit/`. Its test suite is retained under `tests/anchored-edit/` and is not published. Upstream's error-code table is retained as `src/anchored-edit/ERROR-CODES.md`.
- Modification status: adapted and substantially reworked for pi-square. Adaptations beyond upstream: entry imports re-rooted to the module directory; prompt references changed from `../prompts/` to `./prompts/`; the retained `read` parameter schema uses a strict top-level `Type.Object` with `additionalProperties: false` on the pinned TypeBox `1.3.7`; `Array.prototype.findLast` is replaced with an equivalent ES2022 reverse scan; range resolution was rewritten as one discriminated success-or-failure result resolved exactly once (#264); and the upstream optional-owner store was replaced by a required-owner, schema-version-8 repository with one connection per store path, typed owner views, row-level version-bound served hashes, and quarantine of every incompatible layout (including current-version files whose table shapes deviate). Anchored persistence, locking, and coordination now run through pi-square's own per-target operation boundary (`src/anchored-edit/operations.ts`, #264), including the atomic lock records with marker-guarded verified removal in `file-lock.ts` and the identity-checked temporary-file handling in `fs-write.ts` built on the shared safe-write primitives. pi-square's enabled built-in read and renderer-free `replace` definition use that seam with workspace-attributed snapshot and served state. The upstream revert/undo tool, persistent undo table, vendored edit registration, replace renderer, and workspace-confinement mode are not shipped as active extension behavior.

### `diff`
- Upstream: https://github.com/kpdecker/jsdiff
- License: BSD-3-Clause
- Version: `8.0.4`, installed as an exact npm dependency. The same version is already pinned by `@earendil-works/pi-coding-agent` `0.84.2`, so the dependency dedupes to one installed copy. Vendored editing uses its `diffLines` API for anchored replace diffs.

### `file-type`
- Upstream: https://github.com/sindresorhus/file-type
- License: MIT
- Version: `21.3.4`, installed as an exact npm dependency. Pure JavaScript; used only for magic-byte sniffing when classifying files as text, image, or binary.

### `xxhash-wasm`
- Upstream: https://github.com/jungomi/xxhash-wasm
- License: MIT
- Version: `1.1.0`, installed as an exact npm dependency. WebAssembly xxHash used to derive the stable per-line hash anchors.

## Notes

- This package ships no vendored executable and no text-search or file-discovery tool or display override. Pi's own built-in `grep` and `find` tools, when enabled by the user through Pi configuration, resolve their own ripgrep and fd executables from Pi's tools directory, `PATH`, or a GitHub release download, outside this package's control.
- The hash-anchored editing module's `diff`, `file-type`, and `xxhash-wasm` dependencies are portable JavaScript/WASM installed by npm with lockfile integrity metadata. The retained dormant vendor entry is unregistered. Enabled pi-square anchored editing stores its SQLite snapshot and served-hash records under the initiating session's directory at `<sessionDir>/anchored-edit/hash-store.sqlite` (workspace-keyed temp fallback for non-persisted sessions), partitioned by owner; the undo-free, owner-aware schema contains no revert history, and Git ignores these files.
