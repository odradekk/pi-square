```
  ┌──────────────┐
  │  │        │  │    π²
  │  │        │  │    pi-square
  └──┘        └──┘    ──────────────────────────────────
                       unified local extension package for Pi
```

# pi-square

`pi-square` is a unified extension package for Pi. It provides hash-anchored file editing, interactive questions, a session todo list, web search and fetch, library documentation tools, and PowerShell execution.

## Installation

Install the public npm package for the current user:

```bash
pi install npm:@odradekk/pi-square
```

Use `-l` to install it for only the current project. The package requires Pi 0.84.2 and Node.js 24.

## Runtime contract

- Pi 0.84.2
- Node.js 24
- One extension entry point: `src/index.ts`
- Pi-native `SYSTEM.md`, `APPEND_SYSTEM.md`, and `AGENTS.md` discovery; pi-square does not replace the system prompt

## Hash-anchored editing

`anchoredEditing.enabled` defaults to `true`, making anchored editing the parent-session editing path for `read` and `write` and exposing the `replace` and `insert` tools. Set it to `false` in agent configuration to restore Pi's factory-faithful `read` and `edit` tools without changing the on-disk anchor store. `anchoredEditing.autoRead` is also agent-only and defaults to `true`; when enabled, a successful changed Pi `write` appends a bounded fresh hashline preview, and successful `replace` and `insert` results retain their authoritative anchored diffs. Set it to `false` to suppress those post-edit anchors while retaining anchored reads, replace, insert, and write-state clearing. Both settings apply on the next session start.

When anchored editing is enabled, Pi `read` adds stable, unique three-character prefixes to text lines after Pi has read the file. Use the `insert` tool to add one or more literal lines immediately before or after one observed anchor (the anchor line itself is never modified) — every `lines` item is exactly one logical line, an empty-string item inserts one real blank line, the file's BOM and LF, CRLF, or CR convention are preserved, and an empty file is initialized through its synthetic anchor row with `before` and `after` as the same operation — and the `replace` tool with the bare start and end anchors of an inclusive range to modify or delete existing lines. Both verify that the target anchors were served for the file's exact current content version — for `insert` this served-anchor requirement is mandatory for every caller, the parent included — and apply the edit atomically, returning an authoritative anchored difference whose fresh rows serve the next edit. Authorization stays version-bound with one trusted exception: your own successful `replace` or `insert` atomically carries the anchors that demonstrably survived it — every observed line outside the replaced range, or every observed line for an insertion, which modifies no observed row — from the exact version you read to the installed one in the same publication step. One read therefore authorizes several non-conflicting edits, and same-target edits issued concurrently execute in the boundary's linear order and all apply without self-generated stale refusals. Anchors whose lines were consumed never stay authorized, even when identical replacement text reappears; the synthetic empty-file anchor expires once the file is initialized. Any other change — an external modification of the file (even far outside the range you are replacing), another owner's edit, a whole-file `write` (which supplies no line-survival proof), or a state-recording failure — still invalidates the previous read's authorization until you read again; a stale refusal returns the current range with fresh anchors whose immediate retry applies, so the cost is one refused call rather than a lost edit. There is no revert and no persistent undo history: recovery from an unwanted edit is a follow-up `replace` (through the returned diff rows or a new read) or Pi's own file history. Consecutive unchanged reads and changes limited to trailing whitespace keep the same prefixes. The feature preserves Pi image attachments and honors `offset` and `limit`.

### Workspace boundary and errors

The parent anchored tools follow Pi 0.84.2's native path authority: anchored `read`, `insert`, `replace`, and write-state handling accept absolute paths, `~` paths, cwd-relative paths (including `../`), and canonical targets reached through symlinks, under the same OS permissions as Pi's built-in tools, with no workspace-containment refusal. Only supported text files within their size limits are anchored; directories, binary or unsupported text files, and over-limit sources return named errors without an anchored edit, and a missing target keeps Pi's native not-found failure. `replace` and `insert` edit existing files only — `write` remains the creation path — while `insert` also initializes an existing empty file through its served synthetic anchor (the `HASH│` row an empty-file read returns), with `before` and `after` as the same initialization. State for every target, external ones included, belongs to the workspace that initiated the operation: the snapshot and served-state data live in the workspace's Pi session directory at `anchored-edit/hash-store.sqlite` (for example `~/.pi/agent/sessions/<workspace>/anchored-edit/hash-store.sqlite`), partitioned by owner (the `parent` owner for the parent session); a non-persisted session (such as print mode) falls back to a workspace-keyed directory under the OS temp directory. The store schema is undo-free and owner-aware: owner identity is part of the store's type and layout (one connection per store file, snapshots and served rows never shared across owners or stores). The first open of an older store — any previous schema version, including the pre-owner-aware layout, or an undo-bearing database — quarantines that database and its sidecars once and rebuilds a fresh store, so cached snapshots and served state from before the upgrade are lost explicitly and recover through a new read, which re-records both; a fresh store produces no migration residue. Consequently two different workspaces keep independent state and lock files for the same external file and do not coordinate on it — an accepted last-write-wins possibility that matches Pi's native cross-workspace behavior — while two sessions in the same workspace still coordinate through the shared store and locks. On macOS, a filename that differs only by unicode normalization or quote form still reads through Pi's native filename-variant matching; such a read succeeds but may carry no anchors (the anchored transform passes the factory result through unchanged), which is a graceful degradation, not a refusal.

Every anchored operation runs through one per-target operation boundary. Anchored reads hold the target's cross-process exclusion from reading file bytes through committing the matching snapshot and served hashes as one transaction, and every mutation — `replace`, `insert`, and the anchored `write` — uses Pi's per-file mutation queue as the outer in-process serializer and the anchored cross-process lock as the inner one, so same-process writer pairs always settle in a well-defined order instead of contending with themselves, and the publication of the new snapshot together with the acting owner's surviving served rows completes before the next queued same-target operation validates. The lock files live under `anchored-edit/locks/` beside the initiating session's store and are keyed per operation key — the canonical target, or the file's stable identity when an existing file has multiple hard links, so editing through either name coordinates and every known alias for the acting owner advances in the same mutation publication — with external targets' locks staying attributed to the workspace that initiated the edit, so parallel edits to different files never contend. Lock ownership is a complete atomic record (a random token plus local process identity, with a strictly-numeric process start time) published without a partial-state window. Removal is marker-guarded: a remover first publishes a short-lived per-target removal marker, which excludes every other remover while the occupied canonical path excludes successors before the verified rename-take. It then deletes only the retired exact file, so a successor installed after the take remains untouched; a stale verifier arriving after a successor installed walks away without moving it. Dead claims are reclaimed only after winning a guard derived from that claim's unique token; the guard covers the final read and take, so competing reclaimers cannot displace a successor. A lock whose owner is confirmed dead locally is reclaimed, while a live, foreign-host, or malformed lock is only ever waited on — elapsed time alone never proves death. A second Pi session in the same workspace comes under the same discipline: non-conflicting structured mutations under the shared owner may both apply in lock order through the survivor transition, while overlapping or consumed anchors make the later operation refuse recoverably; neither case silently overwrites another edit. A bounded wait or cancellation — including anchored writes waiting on the lock — ends in `[E_FILE_LOCKED]` (nothing was modified; retry), while `[E_RANGE_STALE]` is reserved for a range that no longer matches the file after the lock was acquired and returns the current range with fresh anchors for the retry. Anchored writes resolve the public factory's final path once immediately before it registers Pi's queue; the same frozen target then supplies the queue key, lock, write path, and state key without a second application-level resolution. Anchored write definitions execute sequentially, and each completed outcome is keyed by the immutable Pi tool-call ID, so identical calls and later middleware argument rewrites cannot overwrite, leak, or consume another call's outcome. A cancellation observed after a completed operation is repaired by the result observer into truthful native success instead of an `Operation aborted` error for bytes already written. A replace or insert whose file commit succeeded but whose anchor recording failed keeps the truthful success, suppresses fresh anchors, and warns with `[E_STATE_UNAVAILABLE]` to read again before the next edit; an anchored `write` whose state recording fails behaves the same way — the write is reported truthfully with a bounded note directing a fresh read, and the unrecorded state cannot authorize a later replace because the write's state publication is one transaction that either clears and reinstalls the served rows for the written version or leaves the previous version's rows (stale against the written bytes, refusing every old anchor — unchanged rows included — until a fresh read). Every successful write performs that clearing publication; the agent-only `autoRead` setting only controls whether fresh anchors are appended and served. When the complete anchored surface is unavailable (another extension owns the built-in `read` or `write`, or the anchor store could not be initialized), the parent write uses Pi's plain factory path with no anchored lock, store change, or anchor appendix, instead of running half-activated.

Records for files that no longer exist are pruned across every owner partition in the store, so stale records never outlive their files.

The complete [anchored-edit error-code table](src/anchored-edit/ERROR-CODES.md) lists every stable code. `[E_STALE_ANCHOR]`, `[E_AMBIGUOUS_ANCHOR]`, and `[E_RANGE_STALE]` return fresh anchored feedback: call `read` before retrying. Environment failures remain failed results rather than completed warnings.

## Interactive questions

The `ask` tool presents one to ten single-select or multi-select questions in a focused Pi-native wizard. Its theme-driven form uses a compact step rail, distinct focus and selection states, responsive option summaries, a stable paged details area, and a command bar that reflows vertically in narrow terminals. The form remains left-aligned and contracts to half the terminal width on wide screens while preserving a 60-column readable minimum. Choices remain editable while moving between questions, optional comments use Pi's multiline editor, and multi-question calls end on a compact review checklist before submission. Required questions must contain a selection or comment; optional questions expose an explicit Skip action. Escape cancels the whole call, with confirmation when unsubmitted selections or comments would be discarded.

`allowComment` defaults to `false` and `required` defaults to `true`, matching the public schema. Option descriptions are supported, comments are limited to 4,000 characters, and duplicate question IDs or option values are rejected before the wizard opens. Successful, cancelled, and failed calls return a self-contained JSON v1 model payload. Cancellation discards all unsubmitted answer drafts, and `ask` remains unavailable outside an interactive terminal.

## Session todo

The `todo` tool maintains a bounded, branch-aware task list for the current Pi session. Tasks use `pending`, `in_progress`, and `completed` states, with at most one current task. `set` starts the first pending item, completing the current item advances to the next pending item by default, and `pause` explicitly leaves unfinished work without a current item. The Agent owns all writes and the tool has no separate TUI widget.

Model-facing results are self-contained JSON v1 snapshots. The input contract accepts `set`, `add`, `update`, `start`, `pause`, `check`, `uncheck`, `clear`, and `list`; the old `create`, `replace`, and `status` aliases are no longer registered. Lists are limited to 20 items, explicit IDs must be unique stable ASCII identifiers, and failed or idempotent operations do not append persistence snapshots. Existing `pi-square.todo.v1` session entries are migrated when restored; new mutations write `pi-square.todo.v2` state.

## Local search

pi-square ships no text-search or file-discovery tool and no vendored search binary: the `rg` and `fd` tools and their wrapper tools were retired in 11.0. Pi's own built-in `grep` and `find` tools are not registered or configured by pi-square. Their availability is controlled by Pi itself — for example through `defaultTools` in Pi settings or `--exclude-tools` on the Pi command line — and pi-square does not hardcode a policy that disables them.

When Pi enables them, Pi resolves the `rg` and `fd` executables itself: it uses its own tools directory, then `PATH`, and otherwise downloads the current release from GitHub on first use. Search is therefore unavailable in an environment that has neither executable and no network access to GitHub, including a session started with `PI_OFFLINE=1`, a restricted corporate proxy, and Android/Termux, where Pi never downloads. Install ripgrep and fd through the platform package manager in such an environment.

## Platform shell tools

Model-callable shell tools are platform-exclusive. Linux, macOS, and other non-Windows hosts expose Pi's native `bash` tool, which pi-square does not re-register, and do not register `pwsh`. Windows exposes `pwsh`, removes `bash` from the active tool set, and blocks later `bash` calls even if it is manually re-enabled. PowerShell 7 is preferred, with Windows PowerShell 5.1 as the fallback. If neither runtime is available, Windows fails closed with a startup diagnostic and a structured unavailable result instead of enabling bash. This policy applies to the session; Pi's user-invoked `!command` Bash Mode remains unchanged.

`pwsh` streams output snapshots at approximately 100 ms intervals. Model-facing stdout and stderr are merged in arrival order and limited to the last 2,000 lines or 50 KiB. When that limit is exceeded, the complete merged output is written to a private temporary log and the result reports its path. Successful output no longer includes the old `-- pwsh flavor=...` footer; nonzero exits, timeouts, and cancellation append bash-style status text, with structured metadata retained in `details`.

## Web and library documentation tools

The `web_search`, `web_image_search`, and `web_fetch` tools run through Jina, and the `library_search` and `library_docs` tools run through Context7. `library_search` discovers library candidates and exact Context7 library IDs, and `library_docs` retrieves bounded documentation for one exact library ID — pass the ID returned by `library_search` into `library_docs`.

Set `JINA_API_KEY` and, optionally, `CONTEXT7_API_KEY`, or add the keys to Pi-owned `auth.json`; environment variables take precedence:

```json
{
  "jina": {
    "key": "jina-..."
  },
  "context7": {
    "key": "ctx7sk-..."
  }
}
```

`CONTEXT7_API_KEY` is optional: without it, `library_search` and `library_docs` send anonymous Context7 requests at the provider's low anonymous rate limits, and a free key from https://context7.com/dashboard raises the limit; an anonymous `429` suggests setting the key. `library_docs` accepts an optional `version` (which overrides a `/owner/repo/version` or `/owner/repo@version` suffix in `libraryId`) and an optional `language` soft-ranking preference that prioritizes matching examples without filtering language-neutral docs. Context7 v2 responses order snippets across `codeSnippets` and `infoSnippets` by their shared `rank`, and the tools surface provider version-fallback notes and library-move notices. `library_search` prints compact single-line candidate blocks, keeps all metadata in `details`, and notes when teamspace library policies filtered the results.

`web_fetch` keeps its ordinary generic HTTP(S) behavior: it accepts any ordinary URL, including a remote PDF URL when the Jina Reader can process it, with no dedicated PDF handling.

`web_fetch` sends each target URL to Jina Reader in the JSON POST body so hash routes and query strings arrive intact, and accepts optional DOM inputs: `target_selector`, `remove_selector`, and `wait_for_selector` (comma-separated lists normalized), `retain_links` (`"all"`, `"text"`, or `"none"`), and `strip_images` (which removes images and cannot be combined with `describe_images`). Reader `publishedTime` and `warning` fields are surfaced additively as `Published:` and `Warning:` metadata without changing the output when they are absent.

`web_search` accepts `kind: "news"` to request news results; the provider bills news searches at a higher rate (5×). Result publication dates and sources returned by Jina are shown additively in the result text and structured details. `recency` (`"day"`, `"week"`, `"month"`, or `"year"`) restricts web results by age through `svip.jina.ai` and `tbs` operators, and cannot be combined with `kind: "news"`; when `svip.jina.ai` is unavailable, the query falls back to `s.jina.ai` without the recency filter and states that in the result.

`web_image_search` searches `svip.jina.ai` for images and returns numbered results with titles, hosts, dimensions, image URLs, and page URLs. With a vision-capable model, Jina sheet images and up to two requested full-size `focus` images are attached as image content; non-vision models receive URLs only and a non-vision note, including with `return_urls: true`. `return_urls: true` skips sheets and image downloads. Optional `sheet_exceptions` entries are normalized onto the matching result's `tileProblem`; if requested sheets are absent or cannot be attached, the text says no sheet image was attached and how many results are available as URLs only. When `svip.jina.ai` fails with a fallback-eligible error, the tool falls back to `s.jina.ai` with `X-Respond-With: no-content`, maps the legacy `imageWidth`/`imageHeight`/`source` fields, and notes that sheets and recency are unavailable there.

`web_fetch` also supports `mode: "screenshot"` and `mode: "pageshot"` (at most two URLs). These modes request Jina Reader captures with `X-Remove-Overlay: true`, prefer the verified inline image buffer, and fall back to an anonymous download of the signed URL when the inline data is invalid. Vision models receive the resized image; non-vision models receive a note instead. Content-only options are ignored in screenshot modes. In `readable` or `full` mode, passing `question` requests ranked page excerpts from `svip.jina.ai` (`passages` and `passage_size` tune the request); when ranking is incomplete or the endpoint fails with a fallback-eligible error, the tool returns the full page and notes why. `question` is not intended for tables, code blocks, or exact lists.

Image downloads in `web_image_search` and `web_fetch` screenshot modes are anonymous, accept only HTTP(S) public destinations, reject private and reserved addresses on every redirect hop, and pin each validated hop to its single checked IP with a custom DNS lookup while preserving the original hostname for the HTTP `Host` header and TLS verification. They whitelist JPEG, PNG, WebP, and GIF with magic-byte checks (rejecting SVG), reject a `Content-Length` above 10 MB before reading the body, keep a streaming byte cap for missing or forged headers, run at most three downloads at once, and resize with Pi's `resizeImage`. Model-facing results never include bitmap or base64 data for terminal rendering; screenshot results attach images through Pi's image content and describe the attachment in details.

## Built-in ownership

pi-square registers its own anchored `read` and `write` definitions from Pi 0.84.2 public factories at `session_start`; all pi-square extension tools remain renderer-free and use Pi's ordinary tool presentation. Pi's `ls`, `edit`, and non-Windows `bash` definitions are not re-registered. Pi's built-in `grep` and `find` are not re-registered; they stay Pi-owned and follow Pi's own tool configuration. When anchored editing is enabled, the `read` seam adds anchors to model-visible content, while the narrow anchored `write` wrapper resolves one canonical target and carries its call ID and AbortSignal into the factory's injected filesystem operations; Pi's public factory still owns validation, the mutation queue, cancellation checkpoints, result wording, and ordinary errors. The active parent list replaces Pi `edit` with `replace`, and the parent-only anchored `insert` extension tool registers under the same availability gates (`read` ownership and store readiness), adding literal lines adjacent to one served anchor. When anchored editing is disabled, Pi's factory-faithful `read`, `edit`, and `write` definitions and active-tool order return. Schemas and prompt metadata remain Pi-owned.

`read` preserves Pi's effective `images.autoResize`. If Pi's global or trusted-project settings fail to parse, the read override is skipped and a bounded warning is sent through Pi's notification API.

Earlier extension owners are detected per tool through Pi's public `sourceInfo`; only losing tools are marked blocked, active-tool ordering is restored exactly, and `/reload` is required after removing the conflicting extension. Public Pi APIs cannot observe an unknown owner that registers after pi-square and loses first-wins ownership, so this is explicitly best-effort rather than complete conflict detection. pi-square does not monkey-patch `pi.registerTool` or message component prototypes.

## Configuration

Non-secret settings live in `config/pi-square.json` at agent or project scope. Configuration V2 is strict. Both `anchoredEditing` settings are agent-only: a project configuration that supplies them is rejected as a whole.

```json
{
  "version": 2,
  "anchoredEditing": {
    "enabled": true,
    "autoRead": true
  }
}
```

Unknown fields reject that configuration layer rather than being ignored. The retired `banner`, `footer`, `display`, and `ssh` sections are not accepted. V1 configuration and the former `statusline` settings are rejected with a diagnostic that asks you to remove them and set `version` to 2. Remove obsolete keys manually; pi-square does not read, migrate, rewrite, or delete user configuration or theme settings. Credentials and model definitions remain in Pi-owned `auth.json` and `models.json`.

### Upgrading from earlier releases

This major release removes the package-provided themes, the shared TUI display layer, the `/display` manager, the banner and operational footer, Prompt Manager, and the todo widget. If your `settings.json` selects `pi-square-theme-dark` or `pi-square-theme-light`, select a Pi built-in theme instead; Pi silently falls back to its built-in theme when an unknown theme name is configured. If `pi-square.json` contains `display`, `banner`, `footer`, or `ssh`, delete those sections so the layer validates again.

## Development

Run the quality gates from the package root:

```bash
npm test
npm run typecheck
npm run smoke
npm run package:check
npm run changeset:status
```

## Versioning

Changesets manages package versions and release notes:

```bash
npm run changeset
npm run changeset:status
npm run changeset:version
```

Create a changeset with each release-relevant change. `changeset:status` previews pending releases, and `changeset:version` consumes pending changesets to update `package.json` and `CHANGELOG.md`. Changesets compares work against the configured `main` branch, so a newly initialized repository needs an initial commit before change detection commands can run.

The public package is released from `main` by `.github/workflows/release.yml`. Changesets opens a Version Packages pull request; after that pull request is merged, the protected `npm` environment requires approval before CI publishes with npm trusted publishing. CI creates the npm provenance statement, package tag, and GitHub release. Run `npm run package:check` locally to inspect and validate the publication tarball.
