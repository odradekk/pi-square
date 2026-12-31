# pi-square Agent Guide

## Project Overview

- **Name:** `pi-square` (pi-squared).
- **Language:** TypeScript using ECMAScript modules. Tests and supporting scripts also use JavaScript ESM.
- **Purpose:** A unified local extension package for the Pi coding agent. It provides interactive questions, a session todo list, Jina web search, image search, and web fetch, Context7 library documentation tools, notification sounds, and Windows PowerShell execution.
- **Built on:** Node.js 24, Pi 0.84.2, the Pi extension API, Pi TUI and AI packages, and TypeBox. The public npm package is loaded by Pi directly from `src/index.ts`.

## Architecture

- `src/index.ts` is the single extension entry point. It registers each feature module, with no configuration loading and no `session_start` handler of its own.
- `src/core/` owns shared paths and text sanitization. `src/core/paths.ts` owns `getAgentPath`, the agent-directory path helper consumed by `src/web/shared/auth.ts`; `src/core/sanitize.ts` owns the bounded control-character, credential-redaction, and code-point truncation primitives used by retained tool supports. pi-square has no configuration loader: it never reads, validates, writes, migrates, or deletes `pi-square.json` or any other user configuration file, and leftover configuration on disk is silently ignored.
- Feature directories under `src/` own individual tools or behavior: `ask-user/`, `notifications/`, `shell/`, `todo/`, and `web/`. Pi's built-in `read`, `write`, `ls`, `edit`, and non-Windows `bash` stay Pi-owned and are never re-registered; hash-anchored editing, the `replace` and `insert` tools, the anchored `read`/`write` overrides, and the empty Config V2 loader were retired completely under ADR-0025. The package registers no commands, no shortcuts, and no custom message renderers, and every retained tool definition is renderer-free. `src/web/` owns the Jina web search, image search, and web fetch tools plus the Context7 `library_search` and `library_docs` tools, including bounded HTTP handling, bounded result content and structured details, optional API key auth with anonymous low-rate fallback, per-request timeouts, shared-rank snippet ordering, version-fallback and library-move notices, and optional `version`/`language` parameters (ADR-0024), `svip.jina.ai` recency and question extraction with explicit fallback, screenshot and pageshot capture with verified inline buffers, and the shared safe image download module (`src/web/shared/image-download.ts`) that enforces anonymous requests, SSRF-safe HTTP(S) destinations pinned to the single validated IP per hop through a custom `node:http`/`node:https` lookup (preserving the original hostname for `Host` and TLS verification), MIME and magic-byte whitelists, `Content-Length` and streaming size limits, in-memory concurrency limits, and Pi `resizeImage` preparation (ADR-0021). `src/shell/` owns platform shell selection, Windows PowerShell execution, and bounded streaming output.
- Local text search and file discovery belong to Pi. pi-square ships no search tool and no vendored search binary: the `rg` and `fd` tools and the `bin/` directory were retired in 11.0, and the former search family was retired with the display layer under ADR-0023 after ADR-0020 retired the `grep` and `find` overrides. Pi resolves its own built-ins and executables itself (its tools directory, then `PATH`, then a GitHub release download), so search is unavailable in an offline environment that has neither executable; whether Pi offers `grep` and `find` to the model is controlled by Pi configuration such as `defaultTools` or `--exclude-tools`, not by pi-square.
- `tests/` contains contract, unit, integration, and smoke coverage. `tests/run.mjs` is the main test-suite orchestrator, while `tests/smoke.mjs` exercises a real Pi session.

Keep functionality within its owning module. Shared code belongs in `src/core/` only when it is genuinely used across features.

## Documentation

Maintain these documents with the corresponding changes:

- `README.md`: user-visible capabilities, runtime requirements, upgrade notes, and development commands.
- `AGENTS.md`: architecture, repository rules, quality gates, and versioning policy for contributors and coding agents.
- `THIRD_PARTY_NOTICES.md`: vendored and native runtime dependency versions, upstream sources, licenses, target coverage, modification status, and runtime library boundaries.
- `CHANGELOG.md`: generated or updated by `npm run changeset:version` from pending changesets. Review generated release notes before committing a version bump.

Documentation must describe the repository as it exists. Do not claim that a command, dependency, CI job, or release workflow is available before it has been added and verified.

## Repository conventions

### Issue tracker

Issues are tracked in GitHub Issues for `odradekk/pi-square` using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles map directly to same-named GitHub labels. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repo with `CONTEXT.md` at the root and ADRs in `docs/adr/`. See `docs/agents/domain.md`.

### Ticket dispatch and acceptance

Dispatching a `ready-for-agent` ticket to a worktree agent, accepting the pull request it opens, and landing it. See `docs/ticket-sop.md`.

## Rules and Constraints

- Use Pi's `getAgentDir()` for agent-level state and `PI_CODING_AGENT_DIR` for isolated test fixtures. Never infer the state root from the installation path.
- Test tool errors through Pi's execution loop: Pi 0.84.2 ignores `isError` on resolved tool results unless a `tool_result` hook sets the flag.

- Preserve the Node.js 24 and Pi 0.84.2 runtime contract unless the change explicitly updates compatibility and documentation.
- Keep the project ESM-only and compatible with the strict settings in `tsconfig.json`, including unused-symbol checks and no emitted JavaScript.
- Register extension behavior through `src/index.ts`. The package exports only `.` and `./package.json`; do not add other package entry points or deep-import contracts without an explicit architecture change.
- Validate tool inputs at their boundaries. Reject invalid input rather than relying on unchecked values internally.
- Keep every model-callable tool parameter schema provider-compatible: use a strict top-level `Type.Object` with `additionalProperties: false`; never use top-level `Type.Union`, `anyOf`, or `oneOf`. Represent operation or mode branches with a required `StringEnum`, enforce branch-specific field combinations at execution validation, and add contract coverage for the top-level object shape, absent unions, and required discriminator. Split a branch into its own tool when a branch-specific field must not appear in sibling branches at all: models served through the OpenAI Responses API populate every declared schema property, so a field that sibling modes reject would make the shared schema unusable for them.
- pi-square has no configuration loader and reads no `pi-square.json`; a leftover configuration file is silently ignored and is never validated, rewritten, or deleted. Credentials and model definitions belong to Pi-owned `auth.json` and `models.json`; never commit secrets.
- Preserve feature ownership and avoid unrelated refactors. Add shared abstractions only when multiple modules have a demonstrated common requirement.
- Keep model-callable shell tools platform-exclusive: non-Windows sessions expose Pi's native bash only, and Windows sessions expose pwsh only. pi-square does not re-register non-Windows `bash`; `src/shell/` registers only Windows pwsh and platform call guards.
- Keep retained tool definitions renderer-free. `ask`, `todo`, `web_search`, `web_image_search`, `web_fetch`, `library_search`, `library_docs`, and Windows `pwsh` define no `renderCall`, `renderResult`, or `renderShell`; Pi uses its ordinary tool presentation. The custom interactive wizard in `src/ask-user/prompt.ts` is the one TUI surface pi-square owns. Do not patch Pi message components or register custom renderers for extension tools.
- Do not introduce emoji presentation characters, decorative background cards, or undifferentiated log rows.
- Add or update focused tests for behavior changes. Defect fixes require a regression test, and public contract changes require contract coverage. Keep explanatory documentation out of the test contract: do not add tests that read or assert the wording, examples, headings, links, or source synchronization of README files, guides under `docs/`, ADRs, changelogs, notices, Changeset prose, or similar human-facing documents. Verify those documents directly against the repository instead. Runtime inputs and machine-enforced declarations are not explanatory documentation — tests may cover prompt resources, schemas, package metadata, workflow configuration, and publication manifests when the program or release machinery consumes them.
- Keep `THIRD_PARTY_NOTICES.md` synchronized with every native runtime dependency or licensing change. The package currently vendors no executable; adding one again requires verified provenance, supported targets, runtime constraints, and its notice entry.
- Prefer existing dependencies and platform APIs. Inspect `package.json` and `package-lock.json` before adding a dependency, and keep the lockfile synchronized.
- Preserve unrelated working-tree changes. Keep each change focused and review the final diff before completion.

## Quality Gates

Apply the current gates according to the change risk:

- For code changes, run `npm test` and `npm run typecheck`.
- Also run `npm run smoke` when a change affects extension loading, module or tool registration, prompt composition, skill discovery, or other end-to-end Pi behavior.
- Changes to shell platform selection, PowerShell encoding, process-tree cancellation, or streaming require real Windows validation with PowerShell 7 and Windows PowerShell 5.1 before commit, in addition to injected-platform and Linux process tests.
- For documentation-only changes, verify referenced paths, versions, commands, and links against the repository. Code checks are not required unless the documentation change accompanies code.
- Report every check run and any check that could not run. A passing type check does not replace behavioral testing.

GitHub Actions runs tests, type checking, smoke coverage, and publication tarball validation for pull requests and `main`. There is currently no configured linter. The planned lint gate is ESLint flat config with typescript-eslint, covering `src/**/*.ts` and applying appropriate JavaScript rules to `tests/**/*.mjs`. Do not require `npm run lint` until the dependencies, configuration, script, and an initial passing baseline are committed.

## Versioning

This project publishes the public npm package `@odradekk/pi-square` with Changesets. The CLI is installed as a development dependency and configured in `.changeset/config.json`. The release workflow creates a Version Packages pull request from pending changesets, then publishes the merged version through the protected `npm` GitHub Environment with npm trusted publishing. CI creates provenance, the package tag, and the GitHub release; repository secrets must never contain a long-lived npm publishing token.

Add a changeset for every change that requires a package release and select the version level for the entire `@odradekk/pi-square` package. Use `npm run changeset` to create one, `npm run changeset:status` to inspect pending releases, and `npm run changeset:version` to consume pending changesets and update package metadata and `CHANGELOG.md`. Use `npm run package:check` before release to verify the allowlisted tarball. Change detection compares against `main` and therefore requires the repository to have an initial commit.

- **patch:** Backward-compatible fixes and corrections, including metadata and documentation fixes.
- **minor:** New backward-compatible capabilities, such as tools, configuration options, or other non-breaking additions.
- **major:** Breaking changes to schemas, configuration formats, tool contracts, public behavior, or supported Pi/runtime compatibility.

Tests, internal refactors, and repository maintenance that do not change shipped behavior or published documentation do not require a release. When uncertain, choose the smallest level that accurately communicates the compatibility impact and explain the decision in the changeset.

## Package Maintenance and Release Runbook

### Routine Maintenance

1. Start from an up-to-date `main` with a clean package worktree, then run `npm ci`. Do not mix release work with unrelated parent-repository or local configuration changes.
2. Make the smallest coherent implementation change. Keep the Node.js, Pi, ESM, package resource, platform, security, and ownership contracts above unless the change explicitly updates and documents them.
3. Update owned tests and documentation in the same change. Synchronize `README.md` for user-visible behavior, `AGENTS.md` for durable maintainer policy, and `THIRD_PARTY_NOTICES.md` for dependency, native binary, WASM, provenance, or licensing changes.
4. Keep `package-lock.json` synchronized with every dependency or package metadata change. Update the three `@earendil-works/pi-*` development and peer versions together when changing the supported Pi version, and update the runtime contract in both `README.md` and this file.
5. Add one changeset for every release-relevant change. Use `patch`, `minor`, or `major` according to the policy above; do not edit `package.json.version` or `CHANGELOG.md` manually.
6. Run the applicable local gates before opening a pull request:

   ```bash
   npm test
   npm run typecheck
   npm run smoke
   npm run package:check
   npm run changeset:status
   ```

7. Review `npm run package:check` for the package name, allowlisted files, executable assets, compressed and unpacked size limits, and absence of tests, credentials, local configuration, `.changeset`, or other development-only files.
8. Commit focused Conventional Commits, push a topic branch, open a ready pull request against `main`, and merge only after the `CI` workflow passes. Never bypass repository hooks or required checks for a release.

Documentation-only repository policy changes that are not included in the npm tarball do not need a changeset. User-visible README changes, package metadata changes, compatibility changes, and shipped asset changes do.

### Standard Release

1. Merge release-relevant pull requests with their changesets into `main`. The `Release` workflow must create or update the `chore: version package` pull request; maintainers do not run a separate local version commit.
2. Review the Version Packages pull request before merging. Confirm all of the following:
   - `package.json` and both root version fields in `package-lock.json` contain the same intended version.
   - `CHANGELOG.md` accurately groups every pending major, minor, and patch change.
   - Expected changeset files are consumed and unrelated files are absent.
   - The calculated version follows SemVer and no version with that number already exists on npm.
3. Merge the Version Packages pull request only when the release contents are final. A push to `main` with no remaining changesets causes `scripts/check-release.mjs` to check whether that exact version is unpublished.
4. When the publish job waits on the protected `npm` GitHub Environment, review the version, commit, workflow run, and npm registry state, then approve the deployment. Approval authorizes an irreversible registry write.
5. The publish job must use the pinned Node.js and npm versions, run `npm ci`, all tests, type checking, smoke coverage, and `npm run package:check`, then invoke `npm run release`. Publishing must use npm trusted publishing through OIDC; do not add `NPM_TOKEN`, `NODE_AUTH_TOKEN`, or another long-lived write credential to repository or environment secrets.
6. Changesets must publish the package, move `latest`, create the `v<version>` Git tag, and create the matching GitHub Release. A successful compile or npm upload alone is not a completed release.

### Post-Release Verification

After every release, verify all public surfaces before declaring completion:

```bash
npm view @odradekk/pi-square name version dist-tags --json
npm view @odradekk/pi-square@<version> dist --json
gh release list --repo odradekk/pi-square --limit 5
RELEASE_AGENT_DIR="$(mktemp -d)"
PI_CODING_AGENT_DIR="$RELEASE_AGENT_DIR" pi install npm:@odradekk/pi-square
```

- Confirm `latest` points to the new stable version and no bootstrap, prerelease, or deprecated version owns `latest`.
- Confirm npm exposes an attestation URL and SLSA provenance for the released version, and that the provenance identifies `odradekk/pi-square`, `.github/workflows/release.yml`, `main`, and the `npm` Environment.
- Confirm the GitHub Release is non-draft, non-prerelease, and uses the expected `v<version>` tag.
- Install into an isolated `PI_CODING_AGENT_DIR`; verify the package version, allowlisted assets, TypeScript extension entry, and representative tool registration without changing the maintainer's active Pi configuration.
- For a release defect, publish a new patch version through the same workflow. npm versions are immutable: never overwrite, reuse, or silently replace a published version.

### Failure Recovery and Security

- Before npm accepts a version, fix the cause in a normal pull request and rerun the protected workflow. The registry preflight makes retries safe by skipping versions that already exist.
- If trusted publishing returns `ENEEDAUTH` or `E404`, do not fall back to a write token. Verify the npm CLI version, `id-token: write`, GitHub-hosted runner, package `repository.url`, and the case-sensitive npm trusted-publisher fields: owner `odradekk`, repository `pi-square`, workflow `release.yml`, Environment `npm`, and allowed action `npm publish`.
- If npm accepted the version but tag or GitHub Release creation failed, first verify the registry version and integrity, then rerun or repair only the missing Git metadata. Do not publish the same version again.
- Keep the `npm` Environment restricted to `main` with required reviewer approval. Keep Actions pinned to reviewed commit SHAs and preserve the minimum job-level permissions.
- Keep npm package publishing set to require 2FA and disallow traditional tokens. Any temporary bootstrap credential must be short-lived, scoped to the minimum package operation, kept out of files and logs, and revoked immediately after OIDC succeeds.
- Treat unexpected tarball files, missing provenance, changed native asset hashes, registry/tag divergence, or a release from an unrecognized workflow as a release-blocking security incident.
