```
  ┌──────────────┐
  │  │        │  │    π²
  │  │        │  │    pi-square
  └──┘        └──┘    ──────────────────────────────────
                       unified local extension package for Pi
```

# pi-square

`pi-square` is a unified extension package for Pi. It provides interactive questions, a session todo list, Jina web search, image search, and web fetch, Context7 library documentation tools, and notification sounds.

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
- Seven platform-neutral extension tools (`ask`, `todo`, `web_search`, `web_image_search`, `web_fetch`, `library_search`, and `library_docs`); no commands, shortcuts, or custom message renderers, and every extension tool stays renderer-free
- Pi's built-in `read`, `write`, `ls`, `edit`, and `bash` definitions stay Pi-owned and are never re-registered on any platform

## Interactive questions

The `ask` tool presents one to ten questions in a focused Pi-native wizard. Questions support single-select, multi-select, and free-text (`type: "text"`) answers. Its theme-driven form uses a compact step rail, distinct focus and selection states, responsive option summaries, a stable paged details area, and a command bar that reflows vertically in narrow terminals. The form remains left-aligned and contracts to half the terminal width on wide screens while preserving a 60-column readable minimum. Choices remain editable while moving between questions, optional comments use Pi's multiline editor, and multi-question calls end on a compact review checklist before submission. A free-text question opens the editor directly: Enter submits, optional questions expose Skip through the Tab-focused action bar, non-first questions expose Back, and Escape cancels the call with confirmation when a draft exists. An optional short `header` labels the question heading and review rows, while review details keep the full question text. Required questions must contain a selection, comment, or non-empty text answer; optional questions expose an explicit Skip action.

`allowComment` defaults to `false` and `required` defaults to `true`, matching the public schema. Option descriptions are supported; `options` is required for `single` and `multi`. Blank optional strings (`header`, `placeholder`, `commentPlaceholder`, and `options[].description`) are treated as unset, and unused branch-specific fields are silently ignored: `text` ignores `options`, `allowComment`, and `commentPlaceholder`; option questions ignore `placeholder`, and `commentPlaceholder` applies only when `allowComment` is `true`. Non-empty optional strings keep their length and control-character limits: a `header` is limited to 24 characters (12 are recommended), and comments and text answers are limited to 4,000 characters. Duplicate question IDs or option values are rejected before the wizard opens. This keeps fully populated schema objects from OpenAI Responses API clients valid. Pasted editor text is expanded across draft transitions and submission, and rejected oversized input stays in the editor for correction. Successful, cancelled, and failed calls return a compact single-line JSON v1 model payload. Cancellation discards all unsubmitted answer drafts. `ask` requires an interactive TUI and returns a controlled `ASK_UI_UNAVAILABLE` error in RPC, JSON, or print mode, when custom UI is unavailable, or when a prompt outcome is malformed.

## Session todo

The `todo` tool maintains a bounded, branch-aware task list for the current Pi session. Tasks use `pending`, `in_progress`, and `completed` states, with at most one current task. `set` starts the first pending item, completing the current item advances to the next pending item by default, and `pause` explicitly leaves unfinished work without a current item. The Agent owns all writes and the tool has no separate TUI widget; prompt guidance discourages lists for simple 1-2 step tasks or pure questions and encourages timely status updates.

Model-facing results are compact single-line JSON v1 snapshots. The input contract accepts `set`, `add`, `update`, `start`, `pause`, `check`, `uncheck`, `clear`, and `list`; the old `create`, `replace`, and `status` aliases are no longer registered. Lists are limited to 20 items, explicit IDs must be unique stable ASCII identifiers, and failed or idempotent operations do not append persistence snapshots. Existing `pi-square.todo.v1` session entries are migrated when restored; new mutations write `pi-square.todo.v2` state. After `/compact` or automatic compaction, if the current branch still has pending or in-progress items, pi-square silently adds one sanitized, length-bounded single-line plan recap to the model context with no TUI card and no extra turn; an empty or fully completed list adds nothing.

## Local search

pi-square ships no text-search or file-discovery tool and no vendored search binary: the `rg` and `fd` tools and their wrapper tools were retired in 11.0. Pi's own built-in `grep` and `find` tools are not registered or configured by pi-square. Their availability is controlled by Pi itself — for example through `defaultTools` in Pi settings or `--exclude-tools` on the Pi command line — and pi-square does not hardcode a policy that disables them.

When Pi enables them, Pi resolves the `rg` and `fd` executables itself: it uses its own tools directory, then `PATH`, and otherwise downloads the current release from GitHub on first use. Search is therefore unavailable in an environment that has neither executable and no network access to GitHub, including a session started with `PI_OFFLINE=1`, a restricted corporate proxy, and Android/Termux, where Pi never downloads. Install ripgrep and fd through the platform package manager in such an environment.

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

## Upgrading from earlier releases

Earlier major releases removed the package-provided themes, the shared TUI display layer, the `/display` manager, the banner and operational footer, Prompt Manager, and the todo widget, and later removed hash-anchored editing, the `replace` and `insert` tools, the anchored `read` and `write` overrides, and the configuration loader. If your `settings.json` selects `pi-square-theme-dark` or `pi-square-theme-light`, select a Pi built-in theme instead; Pi silently falls back to its built-in theme when an unknown theme name is configured. Pi's native `read`, `write`, `edit`, and `ls` tools are used unchanged, pi-square declares no runtime dependencies, and it no longer reads `config/pi-square.json` or `.pi/config/pi-square.json`. An existing `pi-square.json` is silently ignored and is never modified or deleted; you can delete it, the former session anchor-store directories at `<sessionDir>/anchored-edit/` (for example `~/.pi/agent/sessions/<workspace>/anchored-edit/`), and the temporary `pi-square-anchored-edit/` directory under your OS temp directory at any time.

This major release removes the Windows `pwsh` tool and pi-square's platform shell guards. Shell tools now belong to Pi on every platform: pi-square registers no shell tool, leaves `bash` in the active tool set on Windows, and blocks no shell calls. They are provided by Pi itself and controlled by Pi configuration such as `defaultTools` and `shellPath`.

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
