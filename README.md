```
   ┌──────────────┐
   │  │        │  │    π²
   │  │        │  │    pi-square
   └──┘        └──┘    ──────────────────────────────────
                        unified local extension package for Pi
```

# pi-square

`pi-square` is a unified extension package for Pi. It provides Prompt Manager, session tools, persistent SSH shells, web search and fetch, library documentation tools, a unified operational interface TUI, and PowerShell execution.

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
- Package-provided themes
- Pi-native `SYSTEM.md`, `APPEND_SYSTEM.md`, and `AGENTS.md` discovery
- The native system prompt, returned unchanged by Prompt Manager

## Themes

The package provides the matched `pi-square-theme-dark` and `pi-square-theme-light` variants. A warm neutral ladder carries the reading surface, a low-chroma indigo accent carries identity, and the semantic status colors stay low in chroma (green success, red failure, amber warning). Both variants include explicit HTML export colors and the complete Pi 0.84.2 theme token set. The two variants share a hue skeleton but are calibrated independently against their own backgrounds rather than mirrored. Every token clears the palette gates in [ADR 0012](docs/adr/0012-self-defined-calm-palette.md): body text at 12:1 or better, supporting tones down to 3.5:1, `accentStrong` always outranking `accent`, success and error separated by at least 1.3:1 in luminance so red/green color vision deficiency keeps a second channel, and no two tokens that must be told apart collapsing onto one xterm-256 index. The display runtime itself uses only Pi's standard semantic tokens, so any valid third-party Pi theme remains supported.

## Operational display

Every parent-session tool that pi-square displays — Pi's `read`, `ls`, `edit`, `write`, and non-Windows `bash`; the default anchored `replace` and `insert` tools; and pi-square's remote and workflow tools — uses one calm, evidence-first operational grammar. The canonical state model is lifecycle-plus-qualifier: six lifecycles (`queued`, `pending`, `running`, `completed`, `failed`, `aborted`) determine the marker, and seven orthogonal qualifiers (`warning`, `partial`, `retrying`, `cancelling`, `truncated`, `projected`, `needs-input`) coexist without flattening into free text. One static `●` marks every tool entry in every state; color carries the state through existing semantic tokens (queued/pending/aborted muted, running accent, completed success, warning warning, failed error). When the terminal reports no color, the renderer falls back to a distinguishable one-cell glyph set (`–` queued, `○` pending, `●` running, `✓` completed, `!` warning, `×` failed, `·` aborted). The title carries the tool identity in sentence case, and no two tools of one family share a title (`Read` versus `List`); no family icon is rendered. The header is always exactly one row: a long target is truncated with `…` and the duration stays on the header row. Path targets are workspace-relative, use `~` under the home directory, and elide in the middle when too long without ever losing the file name. Qualifiers such as `truncated`, `partial`, or `needs-input` never render header badges; the marker color and the inline outcome sentence carry the signal. Duration is the first item dropped when the terminal is narrow, then the inline summary elides before dropping, then the target truncates. A collapsed entry is exactly one row carrying the state marker, title, target, an inline muted outcome summary in counts and sizes (`60 lines · 2.1 KB`, `2 directories · 4 files`), and elapsed duration; a failure states one human sentence inline. Running and queued entries are also one row and never stream a live tail into the collapsed view. Only the mutation family (`edit`, `insert`, `replace`, `write`) keeps a bounded diff/preview body below the collapsed row so file mutations stay reviewable without expanding; payloads of every other tool are visible only when expanded. On terminals of 100 columns or more, entries render in a 60 percent content column (at least 60 cells, left-aligned), and expanded entries keep the same column so expansion never causes horizontal jumps; below the wide tier entries keep full width. Hue carries two levels: the state marker and diff added/removed lines take semantic state tokens, and tool titles take the identity token, while targets, inline summaries, and body text stay neutral. Nothing is colored for decoration, and success or failure never tints a row background. The raw platform text of a failure appears exactly once, in an expanded `ERROR` section. The expanded body adds information instead of restating the header: sections that only repeat the identity, target, or status (`FILE`, `TARGET`, `DIRECTORY`, `QUERY`, `REQUEST`, `SUMMARY`, `ACTION`, `PERSISTENCE`, `STATUS`) are not rendered, and a label-led section rule is drawn only between two or more sections. A body never ends with an empty row. The pending call transitions into its partial or final presentation in one visual slot instead of leaving a duplicate call entry behind. Expanded results use a closed internal section model: path and list records, code and Markdown blocks, diffs, activity ledgers, issues, and diagnostics are grouped by tool semantics instead of rendering one undifferentiated text blob. Strong framing is reserved for diffs, confirmations, and managers. Terminal controls, source-authored Markdown links, malformed URLs, and common credential forms are neutralized before display without changing model-facing arguments or results.

Unified diffs use right-aligned dim line numbers, red and green change markers, three context lines, a `(+N, -M)` header, and word-level emphasis on the changed segment of a replaced line; they use semantic theme colors rather than syntax highlighting. The same shared layout, sanitization, theme, diff, and motion layers serve pi-square's footer, banner, Prompt Manager, ask wizard, and todo widget. Ordinary Pi user and assistant messages remain native and are not patched. Collapsed output follows each tool's effective `resultMode`; expanded output reveals bounded internal sections under `expandedMaxLines`; errors remain visible even when normal results are hidden. The per-tool expanded contracts are documented under `docs/design/`.

Motion is session-owned and uses one scheduler for all pending surfaces. The marker never animates; the scheduler drives only the elapsed duration. `full` uses a 120 ms interval (approximately 8.3 FPS), `reduced` uses a 1 s interval, and `off` is static. Non-TTY, test, CI, and incapable terminal environments downgrade deterministically.

Run `/display` to open the non-overlay manager. It provides searchable global, family, and tool nodes; effective value and source labels; current/dark/light previews at 40, 80, and 120 columns; agent/project scope selection; per-node reset; and a CURRENT/STAGED review before save. Saves use a workspace-bounded lock, full-file compare-and-swap fingerprint, symlink and identity checks, mode preservation, complete candidate validation, and atomic rename. A stale external write returns to review instead of overwriting it. Successful policy and motion saves apply immediately; resolving a renderer ownership conflict still requires `/reload`.

When a legacy display configuration is detected (deprecated `diffIndicators` field, `footer.mode`, or `motion: "reduced"` meaning change), the manager auto-opens a migration review showing scope, provenance, every detected change, canonical defaults, and the complete staged canonical display. Approval writes one atomic canonical candidate through the existing safe writer; decline performs no write and returns to browse. The `m` key re-opens the migration review from browse.

## Operational footer

The TUI uses a two-row operational footer (plus an optional third overflow row) that preserves Pi's native data semantics in a compact two-row layout. The first row aligns model, provider, and thinking level against cumulative usage (input ↑, output ↓), cache read/write with latest hit rate, and subscription-aware cost. The second row starts with `Loc:` followed by project path, git branch, and session name, aligned against a thin context bar with native 70% warning and 90% error thresholds. Data is read directly from Pi's read-only session manager, model registry, context API, and footer data provider on every render; the extension does not poll git, persist duplicate usage state, or copy internal session data.

At 120 columns the footer shows all available fields. At 80 columns it keeps core usage and context while dropping provider and session detail. At 40 columns it prioritizes context risk, model, and thinking level. The matched dark and light themes use one restrained accent, dim/muted supporting text, and semantic color only for risk or cancellation; the footer has no background cards, emoji, or decorative animation.

Display diagnostics publish through Pi's official `ctx.ui.setStatus()` API, and a conditional third footer row displays them with their own state markers (! for diagnostics, · for other extension statuses) rather than a blanket warning marker.

The redesigned footer is always installed in TUI mode. The former `footer.mode` field is accepted only as a deprecated V2 migration input, has no runtime effect, and can be explicitly removed from `/display` review. The former `/statusline` command, `alt+s` shortcut, and `statusline.enabled`/`statusline.shortcut` settings are not registered.

## Banner

In the TUI, `session_start` installs a compact operational π² header through `ctx.ui.setHeader()`, colored only from standard semantic theme tokens. Display ownership and settings diagnostics appear as a bounded warning row. Set `"banner": { "enabled": false }` in `config/pi-square.json` to restore Pi's built-in header instead.

## Interactive questions

The `ask` tool presents one to ten single-select or multi-select questions in a focused Pi-native wizard. Its theme-driven form uses a compact step rail, distinct focus and selection states, responsive option summaries, a stable paged details area, and a command bar that reflows vertically in narrow terminals. The form remains left-aligned and contracts to half the terminal width on wide screens while preserving a 60-column readable minimum. Choices remain editable while moving between questions, optional comments use Pi's multiline editor, and multi-question calls end on a compact review checklist before submission. Required questions must contain a selection or comment; optional questions expose an explicit Skip action. Escape cancels the whole call, with confirmation when unsubmitted selections or comments would be discarded. The tool call uses the shared operational interface renderer and exposes only a question count, never question or option text. Partial updates show bounded progress metadata, and expanded successful results reveal the sanitized JSON v1 answer payload within the configured display budget.

`allowComment` now defaults to `false` and `required` defaults to `true`, matching the public schema. Option descriptions are supported, comments are limited to 4,000 characters, and duplicate question IDs or option values are rejected before the TUI opens. Successful, cancelled, and failed calls return a self-contained JSON v1 model payload instead of the previous Markdown answer text. Consumers that parse `ask` output must migrate to the `version`, `status`, and structured `answers` fields. Cancellation discards all unsubmitted answer drafts, and `ask` remains unavailable outside an interactive terminal.

## Session todo

The `todo` tool maintains a bounded, branch-aware task list for the current Pi session. Tasks use `pending`, `in_progress`, and `completed` states, with at most one current task. `set` starts the first pending item, completing the current item advances to the next pending item by default, and `pause` explicitly leaves unfinished work without a current item. The Agent owns all writes; the persistent above-editor widget is intentionally read-only.

The widget uses a quiet left-aligned content column: narrow terminals use the available width, while wide terminals contract to approximately half width with a 60-column readable minimum. Its height is limited to roughly 30% of the terminal, between 5 and 12 rows. Short lists remain complete; longer lists show a viewport around the current task with explicit hidden-item counts. Internal IDs stay out of the widget, completed/current/pending states use semantic theme colors, and the widget closes when every task is complete or the list is cleared.

Calls and results use the shared operational interface renderer. Calls expose the action and safe control metadata without task text; collapsed results state the task counts inline in the one-row entry, and expanded results reveal the task records and the sanitized JSON v1 snapshot within the configured display budget. Model-facing results are self-contained JSON v1 snapshots. The input contract accepts `set`, `add`, `update`, `start`, `pause`, `check`, `uncheck`, `clear`, and `list`; the old `create`, `replace`, and `status` aliases are no longer registered. Lists are limited to 20 items, explicit IDs must be unique stable ASCII identifiers, and failed or idempotent operations do not append persistence snapshots. Existing `pi-square.todo.v1` session entries are migrated when restored; new mutations write `pi-square.todo.v2` state.

## Local search

pi-square ships no text-search or file-discovery tool and no vendored search binary: the `rg` and `fd` tools and their wrapper tools were retired in 11.0. Pi's own built-in `grep` and `find` tools are not registered, displayed, or configured by pi-square. Their availability is controlled by Pi itself — for example through `defaultTools` in Pi settings or `--exclude-tools` on the Pi command line — and pi-square does not hardcode a policy that disables them.

When Pi enables them, Pi resolves the `rg` and `fd` executables itself: it uses its own tools directory, then `PATH`, and otherwise downloads the current release from GitHub on first use. Search is therefore unavailable in an environment that has neither executable and no network access to GitHub, including a session started with `PI_OFFLINE=1`, a restricted corporate proxy, and Android/Termux, where Pi never downloads. Install ripgrep and fd through the platform package manager in such an environment.

## Persistent SSH shell

The parent session exposes one `ssh` tool for bounded persistent remote POSIX shells. `connect` selects an agent-configured profile and allowlisted target, verifies its pinned OpenSSH SHA-256 host fingerprint, authenticates with an SSH agent or private-key file, and returns a session ID. `command` preserves the same remote shell's working directory, exported environment, and other shell state across calls. A session permits one foreground command at a time; `read`, `input`, `secret_input`, and `interrupt` continue a command that exceeds the bounded wait or pauses for input, while `close` and `list` manage the current connection set. Commands that invoke `exec` or `exit` can intentionally terminate that persistent shell, so avoid them when later calls must reuse the session or receive its completion marker.

`input` is only for non-secret text. `secret_input` opens a dedicated masked TUI prompt and writes the submitted bytes once to the current channel; the value is never a tool argument or result and is not written to a pi-square log or artifact. Encrypted private keys use the same masked prompt during connection. Secret input is unavailable outside the interactive TUI. Agent forwarding and password login are disabled.

Profiles and target fingerprints are accepted only from agent-level `config/pi-square.json`; a project layer containing `ssh` is rejected atomically. Selecting a non-default allowlisted target requires confirmation the first time that exact endpoint is used in each parent Pi session. Remote commands run without per-command confirmation after a session connects; the profile/target allowlist, pinned host verification, and alternate-target confirmation remain the authorization boundary. Unknown and changed host keys fail closed.

Pi exposes only one extension confirmation selector at a time, so pi-square serializes its remaining SSH endpoint confirmations in FIFO order. Only the confirmation prompts are serialized; approved operations can continue concurrently.

Connections live only for the current parent Pi session. The default limits are eight sessions globally, three per profile, and a 30-minute idle timeout; running foreground commands are not treated as idle. Handshake and transport errors remain contained within the SSH tool, and transport loss invalidates the session instead of silently reconnecting with lost shell state. Output uses a raw 256 KiB in-memory ring per session and 24,000-character cursor pages, reports expired cursors and truncation, and never spills remote output to local files. Model and TUI copies apply bounded single-line terminal semantics before removing remaining controls, so carriage-return, backspace, and erase-line progress refreshes retain only their latest visible state while newline-completed logs remain intact. Profile and session listings are also bounded. The first version supports direct connections and Bourne-compatible POSIX shells; full-screen TUI programs, SFTP/remote file tools, ProxyJump, proxies, port forwarding, arbitrary targets, and cross-Pi-session persistence are out of scope.

## Platform shell tools

Model-callable shell tools are platform-exclusive. Linux, macOS, and other non-Windows hosts expose Pi's native `bash` tool and do not register `pwsh`. Windows exposes `pwsh`, removes `bash` from the active tool set, and blocks later `bash` calls even if it is manually re-enabled. PowerShell 7 is preferred, with Windows PowerShell 5.1 as the fallback. If neither runtime is available, Windows fails closed with a startup diagnostic and a structured unavailable result instead of enabling bash. This policy applies to the session; Pi's user-invoked `!command` Bash Mode remains unchanged.

Both shell tools use the shared operational interface renderer. Calls show the complete bounded command preview plus safe runtime metadata; partial results show the current bounded output, and expanded final results reveal the selected output tail within the effective display policy. Display copies remove terminal escape sequences and redact credential forms without altering model-facing arguments.

`pwsh` streams output snapshots at approximately 100 ms intervals; the shared display consumes those partial results without adding a separate renderer timer. Model-facing stdout and stderr are merged in arrival order and limited to the last 2,000 lines or 50 KiB. When that limit is exceeded, the complete merged output is written to a private temporary log and the result reports its path. Successful output no longer includes the old `-- pwsh flavor=...` footer; nonzero exits, timeouts, and cancellation append bash-style status text, with structured metadata retained in `details`.

## Web and library documentation tools

The `web_search`, `web_image_search`, and `web_fetch` tools run through Jina, and the `library_search` and `library_docs` tools run through Context7; all five use the shared operational interface renderer. `library_search` discovers library candidates and exact Context7 library IDs, and `library_docs` retrieves bounded documentation for one exact library ID — pass the ID returned by `library_search` into `library_docs`. Calls expose allowlisted query, URL, mode, limit, cache, search-kind, selector, and media metadata. Collapsed results show bounded counts, status, phase, truncation, and error metadata without result content; expanded results reveal the unchanged model-facing ranked or Markdown text within the configured display budget. Display copies remove terminal controls, neutralize unsafe credential forms, and preserve provider ordering.

Set `JINA_API_KEY` and `CONTEXT7_API_KEY`, or add the keys to Pi-owned `auth.json`; environment variables take precedence:

```json
{
  "jina": {
    "key": "jina-..."
  },
  "context7": {
    "key": "ctx7-..."
  }
}
```

`web_fetch` keeps its ordinary generic HTTP(S) behavior: it accepts any ordinary URL, including a remote PDF URL when the Jina Reader can process it, with no dedicated PDF handling.

`web_fetch` sends each target URL to Jina Reader in the JSON POST body so hash routes and query strings arrive intact, and accepts optional DOM inputs: `target_selector`, `remove_selector`, and `wait_for_selector` (comma-separated lists normalized), `retain_links` (`"all"`, `"text"`, or `"none"`), and `strip_images` (which removes images and cannot be combined with `describe_images`). Reader `publishedTime` and `warning` fields are surfaced additively as `Published:` and `Warning:` metadata without changing the output when they are absent.

`web_search` accepts `kind: "news"` to request news results; the provider bills news searches at a higher rate (5×). Result publication dates and sources returned by Jina are shown additively in the result text and display records. `recency` (`"day"`, `"week"`, `"month"`, or `"year"`) restricts web results by age through `svip.jina.ai` and `tbs` operators, and cannot be combined with `kind: "news"`; when `svip.jina.ai` is unavailable, the query falls back to `s.jina.ai` without the recency filter and states that in the result.

`web_image_search` searches `svip.jina.ai` for images and returns numbered results with titles, hosts, dimensions, image URLs, and page URLs. With a vision-capable model, Jina sheet images and up to two requested full-size `focus` images are attached as image content; non-vision models receive URLs only and a non-vision note, including with `return_urls: true`. `return_urls: true` skips sheets and image downloads. Optional `sheet_exceptions` entries are normalized onto the matching result's `tileProblem`; if requested sheets are absent or cannot be attached, the text says no sheet image was attached and how many results are available as URLs only. When `svip.jina.ai` fails with a fallback-eligible error, the tool falls back to `s.jina.ai` with `X-Respond-With: no-content`, maps the legacy `imageWidth`/`imageHeight`/`source` fields, and notes that sheets and recency are unavailable there.

`web_fetch` also supports `mode: "screenshot"` and `mode: "pageshot"` (at most two URLs). These modes request Jina Reader captures with `X-Remove-Overlay: true`, prefer the verified inline image buffer, and fall back to an anonymous download of the signed URL when the inline data is invalid. Vision models receive the resized image; non-vision models receive a note instead. Content-only options are ignored in screenshot modes. In `readable` or `full` mode, passing `question` requests ranked page excerpts from `svip.jina.ai` (`passages` and `passage_size` tune the request); when ranking is incomplete or the endpoint fails with a fallback-eligible error, the tool returns the full page and notes why. `question` is not intended for tables, code blocks, or exact lists.

Image downloads in `web_image_search` and `web_fetch` screenshot modes are anonymous, accept only HTTP(S) public destinations, reject private and reserved addresses on every redirect hop, and pin each validated hop to its single checked IP with a custom DNS lookup while preserving the original hostname for the HTTP `Host` header and TLS verification. They whitelist JPEG, PNG, WebP, and GIF with magic-byte checks (rejecting SVG), reject a `Content-Length` above 10 MB before reading the body, keep a streaming byte cap for missing or forged headers, run at most three downloads at once, and resize with Pi's `resizeImage`. The terminal display never renders bitmaps or base64 data; expanded results show bounded metadata and an attached-image summary.

## Built-in ownership and adapters

pi-square recreates five Pi public built-in definitions from Pi 0.84.2 factories — `read`, `ls`, `edit`, `write`, and non-Windows `bash` — at `session_start` and spreads each complete definition. Pi's built-in `grep` and `find` are not re-registered; they stay Pi-owned and follow Pi's own tool configuration. Ordinary built-ins replace renderer fields only. When anchored editing is enabled, the declared `read` seam adds anchors to model-visible content, while the narrow anchored `write` wrapper resolves one canonical target and carries its call ID and AbortSignal into the factory's injected filesystem operations; Pi's public factory still owns validation, the mutation queue, cancellation checkpoints, result wording, and ordinary errors. The active parent list replaces Pi `edit` with `replace`, and the parent-only anchored `insert` extension tool registers under the same availability gates (`read` ownership and store readiness), adding literal lines adjacent to one served anchor. When anchored editing is disabled, Pi's factory-faithful `read`, `edit`, and `write` definitions and active-tool order return. Schemas and prompt metadata remain Pi-owned. `write` pending output may show a workspace-bounded, 1 MB maximum projected diff; it never claims that preview as an authoritative final state. When Pi `edit` is restored, its results use Pi's returned diff details.

`read` preserves Pi's effective `images.autoResize`; non-Windows `bash` preserves `shellPath` and `shellCommandPrefix`. If Pi's global or trusted-project settings fail to parse, only those two overrides are blocked: native definitions remain on first startup, and a previously loaded valid definition remains in effect until reload. A bounded warning appears in the footer status area, banner, and `/display`.

Known `pi-tool-display` global ownership blocks every built-in override. Earlier extension owners are detected per tool through Pi's public `sourceInfo`; only losing tools are marked blocked, active-tool ordering is restored exactly, and `/reload` is required after removing the conflicting renderer. Public Pi APIs cannot observe an unknown renderer that registers after pi-square and loses first-wins ownership, so this is explicitly best-effort rather than complete conflict detection. pi-square does not monkey-patch `pi.registerTool` or message component prototypes.

Third-party and MCP extensions can opt in explicitly through the major-version public entry point:

```ts
import {
  decorateToolForDisplay,
  type ToolDisplayAdapterV1,
} from "@odradekk/pi-square/display";

const adapter: ToolDisplayAdapterV1 = {
  version: 1,
  title: "MCP lookup",
  family: "remote",
  fields: [
    { kind: "text", source: "args", path: ["query"], phase: "call" },
    { kind: "preview", source: "result", path: ["text"], phase: "result" },
    { kind: "count", source: "details", path: ["count"], label: "items", phase: "result" },
  ],
};

decorateToolForDisplay(toolDefinition, adapter);
pi.registerTool(toolDefinition);
```

Adapter v1 is declarative: the only presentation kinds are `text`, `path`, `url`, `count`, `command`, `preview`, `diff`, and `progress`. It accepts at most 16 fields; source paths have at most eight 64-character data-property segments; labels are limited to 32 characters and titles to 80. Functions, accessors, Components, raw renderers, arbitrary theme tokens, and unknown fields are rejected. Runtime values still pass through mandatory control cleaning, redaction, and display budgets.

When no matching runtime is active, the unchanged tool object and validated static adapter enter a 128-entry bounded versioned queue. Runtime installation drains the queue and decorates the same object identity retained by Pi. Shutdown and reload restore the exact original property descriptors only while pi-square still owns them; a renderer installed later by another extension is not overwritten. If pi-square is absent, the original/default shell and native renderers remain untouched. There is no automatic tool scan: each third-party definition must call the adapter API.

This major release adds an explicit package export map for `.`, `./display`, and `./package.json`. Undeclared deep imports are no longer supported; consumers must use the root extension entry or the declarative display entry point.

## Configuration

Non-secret settings live in `config/pi-square.json` at agent or project scope. Configuration V2 is strict. SSH profiles and both `anchoredEditing` settings are agent-only settings: a project configuration that supplies any of these fields is rejected as a whole.

```json
{
  "version": 2,
  "display": {
    "motion": "full",
    "defaults": {
      "resultMode": "preview",
      "previewLines": 5,
      "expandedMaxLines": 4000,
      "showMetadata": false,
      "showDuration": true,
      "wordWrap": true,
      "diffView": "unified",
      "diffSplitMinWidth": 120,
      "diffCollapsedLines": 12
    },
    "families": {
      "filesystem": {
        "resultMode": "preview"
      }
    },
    "tools": {
      "write": {
        "diffView": "split",
        "previewLines": 16
      }
    }
  },
  "banner": {
    "enabled": false
  },
  "anchoredEditing": {
    "enabled": true,
    "autoRead": true
  },
  "ssh": {
    "maxSessions": 8,
    "profiles": [
      {
        "name": "development",
        "defaultTarget": "primary",
        "targets": [
          {
            "name": "primary",
            "host": "dev.example.com",
            "port": 22,
            "username": "developer",
            "fingerprints": [
              "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
            ]
          }
        ],
        "auth": {
          "method": "agent"
        },
        "maxSessions": 3,
        "idleTimeoutMinutes": 30,
        "connectTimeoutMs": 20000,
        "keepaliveIntervalMs": 15000,
        "keepaliveCountMax": 3
      }
    ]
  }
}
```

Replace the sample fingerprint with the target's independently verified OpenSSH SHA-256 fingerprint. Agent authentication uses `auth.socket` when supplied, then `SSH_AUTH_SOCK`, with Pageant as the Windows fallback. Private-key authentication instead uses `{ "method": "privateKey", "privateKeyPath": "~/.ssh/id_ed25519" }`; key content and passphrases do not belong in configuration.

### Operational display

The shared tool display uses a calm, evidence-first grammar. A collapsed entry is one row: state marker, tool title, target, outcome, and elapsed duration, separated by single spaces at every width. Body output is indented without tree rails, and expanded entries show evidence rather than repeating the header's outcome.

The mutation family (`edit`, `insert`, `replace`, `write`) remains reviewable without expanding: `edit` and `write` keep a bounded preview/diff body, while the anchored mutations `replace` and `insert` render only their authoritative unified diff in collapsed and expanded success states. Metadata is off by default; when `showMetadata` is enabled, it appears only in expanded entries as one bounded muted row. Renderer-side clipping ends with a `⋯ +N ...` count row; qualifiers such as truncation or partial results never render header badges — the state marker color and the outcome sentence carry the signal.
With `motion: "full"` on a color-capable interactive terminal, a running state marker breathes slowly through accent brightness. `reduced`, `off`, CI, non-TTY, dumb-terminal, and no-color sessions keep the marker static; no-color sessions use the distinguishable fallback glyphs instead of animation.

### Hash-anchored editing

`anchoredEditing.enabled` defaults to `true`, making anchored editing the only parent-session editing path: Pi `read` supplies anchors, `insert` and `replace` are active, and Pi `edit` is absent (`revert` was removed with the undo store; `replace` is the only range-editing path, while `insert` adds lines adjacent to one observed anchor without modifying it). Set it to `false` in agent configuration to restore Pi's factory-faithful `read` and `edit` tools without changing the on-disk anchor store. `anchoredEditing.autoRead` is also agent-only and defaults to `true`; when it is enabled, a successful changed Pi `write` appends a bounded fresh hashline preview, and successful `replace` and `insert` results retain their authoritative anchored diffs. Set it to `false` to suppress those post-edit anchors while retaining anchored reads, replace, insert, and write-state clearing. Both settings apply on the next session start.

When anchored editing is enabled, Pi `read` adds stable, unique three-character prefixes to text lines after Pi has read the file. Use the `insert` tool to add one or more literal lines immediately before or after one observed anchor (the anchor line itself is never modified) — every `lines` item is exactly one logical line, an empty-string item inserts one real blank line, the file's BOM and LF, CRLF, or CR convention are preserved, and an empty file is initialized through its synthetic anchor row with `before` and `after` as the same operation — and the `replace` tool with the bare start and end anchors of an inclusive range to modify or delete existing lines. Both verify that the target anchors were served for the file's exact current content version — for `insert` this served-anchor requirement is mandatory for every caller, the parent included — and apply the edit atomically, returning an authoritative anchored difference whose fresh rows serve the next edit. Authorization stays version-bound with one trusted exception (#299): your own successful `replace` or `insert` atomically carries the anchors that demonstrably survived it — every observed line outside the replaced range, or every observed line for an insertion, which modifies no observed row — from the exact version you read to the installed one in the same publication step. One read therefore authorizes several non-conflicting edits, and same-target edits issued concurrently execute in the boundary's linear order and all apply without self-generated stale refusals. Anchors whose lines were consumed never stay authorized, even when identical replacement text reappears; the synthetic empty-file anchor expires once the file is initialized. Any other change — an external modification of the file (even far outside the range you are replacing), another owner's edit, a whole-file `write` (which supplies no line-survival proof), or a state-recording failure — still invalidates the previous read's authorization until you read again; a stale refusal returns the current range with fresh anchors whose immediate retry applies, so the cost is one refused call rather than a lost edit. There is no revert and no persistent undo history: recovery from an unwanted edit is a follow-up `replace` (through the returned diff rows or a new read) or Pi's own file history. Consecutive unchanged reads and changes limited to trailing whitespace keep the same prefixes. The feature preserves Pi image attachments and honors `offset` and `limit`.

### Workspace boundary and errors

The parent anchored tools follow Pi 0.84.2's native path authority: anchored `read`, `insert`, `replace`, and write-state handling accept absolute paths, `~` paths, cwd-relative paths (including `../`), and canonical targets reached through symlinks, under the same OS permissions as Pi's built-in tools, with no workspace-containment refusal. Only supported text files within their size limits are anchored; directories, binary or unsupported text files, and over-limit sources return named errors without an anchored edit, and a missing target keeps Pi's native not-found failure. `replace` and `insert` edit existing files only — `write` remains the creation path — while `insert` also initializes an existing empty file through its served synthetic anchor (the `HASH│` row an empty-file read returns), with `before` and `after` as the same initialization. State for every target, external ones included, belongs to the workspace that initiated the operation: the snapshot and served-state data live in the workspace's Pi session directory at `anchored-edit/hash-store.sqlite` (for example `~/.pi/agent/sessions/<workspace>/anchored-edit/hash-store.sqlite`), partitioned by owner (the `parent` owner for the parent session); a non-persisted session (such as print mode) falls back to a workspace-keyed directory under the OS temp directory. The store schema is undo-free and owner-aware: owner identity is part of the store's type and layout (one connection per store file, snapshots and served rows never shared across owners or stores). The first open of an older store — any previous schema version, including the pre-owner-aware layout, or an undo-bearing database — quarantines that database and its sidecars once and rebuilds a fresh store, so cached snapshots and served state from before the upgrade are lost explicitly and recover through a new read, which re-records both; a fresh store produces no migration residue. Consequently two different workspaces keep independent state and lock files for the same external file and do not coordinate on it — an accepted last-write-wins possibility that matches Pi's native cross-workspace behavior — while two sessions in the same workspace still coordinate through the shared store and locks. On macOS, a filename that differs only by unicode normalization or quote form still reads through Pi's native filename-variant matching; such a read succeeds but may carry no anchors (the anchored transform passes the factory result through unchanged), which is a graceful degradation, not a refusal.

Every anchored operation runs through one per-target operation boundary (#264). Anchored reads hold the target's cross-process exclusion from reading file bytes through committing the matching snapshot and served hashes as one transaction, and every mutation — `replace`, `insert`, and the anchored `write` — uses Pi's per-file mutation queue as the outer in-process serializer and the anchored cross-process lock as the inner one, so same-process writer pairs always settle in a well-defined order instead of contending with themselves, and the publication of the new snapshot together with the acting owner's surviving served rows completes before the next queued same-target operation validates (#299). The lock files live under `anchored-edit/locks/` beside the initiating session's store and are keyed per operation key — the canonical target, or the file's stable identity when an existing file has multiple hard links, so editing through either name coordinates and every known alias for the acting owner advances in the same mutation publication — with external targets' locks staying attributed to the workspace that initiated the edit, so parallel edits to different files never contend. Lock ownership is a complete atomic record (a random token plus local process identity, with a strictly-numeric process start time) published without a partial-state window. Removal is marker-guarded: a remover first publishes a short-lived per-target removal marker, which excludes every other remover while the occupied canonical path excludes successors before the verified rename-take. It then deletes only the retired exact file, so a successor installed after the take remains untouched; a stale verifier arriving after a successor installed walks away without moving it. Dead claims are reclaimed only after winning a guard derived from that claim's unique token; the guard covers the final read and take, so competing reclaimers cannot displace a successor. A lock whose owner is confirmed dead locally is reclaimed, while a live, foreign-host, or malformed lock is only ever waited on — elapsed time alone never proves death. A second Pi session in the same workspace comes under the same discipline: non-conflicting structured mutations under the shared owner may both apply in lock order through the survivor transition, while overlapping or consumed anchors make the later operation refuse recoverably; neither case silently overwrites another edit. A bounded wait or cancellation — including anchored writes waiting on the lock — ends in `[E_FILE_LOCKED]` (nothing was modified; retry), while `[E_RANGE_STALE]` is reserved for a range that no longer matches the file after the lock was acquired and returns the current range with fresh anchors for the retry. Anchored writes resolve the public factory's final path once immediately before it registers Pi's queue; the same frozen target then supplies the queue key, lock, write path, and state key without a second application-level resolution. Anchored write definitions execute sequentially, and each completed outcome is keyed by the immutable Pi tool-call ID, so identical calls and later middleware argument rewrites cannot overwrite, leak, or consume another call's outcome. A cancellation observed after a completed operation is repaired by the result observer into truthful native success instead of an `Operation aborted` error for bytes already written. A replace or insert whose file commit succeeded but whose anchor recording failed keeps the truthful success, suppresses fresh anchors, and warns with `[E_STATE_UNAVAILABLE]` to read again before the next edit; an anchored `write` whose state recording fails behaves the same way — the write is reported truthfully with a bounded note directing a fresh read, and the unrecorded state cannot authorize a later replace because the write's state publication is one transaction that either clears and reinstalls the served rows for the written version or leaves the previous version's rows (stale against the written bytes, refusing every old anchor — unchanged rows included — until a fresh read). Every successful write performs that clearing publication; the agent-only `autoRead` setting only controls whether fresh anchors are appended and served. When the complete anchored surface is unavailable (another extension owns the built-in `read` or `write`, or the anchor store could not be initialized), the parent write uses Pi's plain factory path with no anchored lock, store change, or anchor appendix, instead of running half-activated.

Records for files that no longer exist are pruned across every owner partition in the store, so stale records never outlive their files.

The complete [anchored-edit error-code table](src/anchored-edit/ERROR-CODES.md) lists every stable code. `[E_STALE_ANCHOR]`, `[E_AMBIGUOUS_ANCHOR]`, and `[E_RANGE_STALE]` return fresh anchored feedback: call `read` before retrying. Environment failures remain failed results rather than completed warnings.

Display policy resolution is deliberately cross-axis: package defaults, agent defaults/family/tool, then project defaults/family/tool. Project scope therefore wins over every agent-level specificity. Families are `filesystem`, `execution`, `remote`, and `workflow`. `motion` accepts `full`, `reduced`, or `off`; `resultMode` accepts `hidden`, `summary`, or `preview`; `diffView` accepts `auto`, `split`, or `unified`. `wordWrap: true` wraps rows, previews, and evidence text to the terminal width; `wordWrap: false` preserves explicit logical lines and truncates each overwide line without continuation rows. `previewLines` is 1-80, `expandedMaxLines` is 0-20,000, `diffSplitMinWidth` is 70-240, and `diffCollapsedLines` is 4-240. Boolean and numeric bounds are validated at the layer boundary, tool names use a bounded stable identifier format, and `display.tools` accepts at most 128 entries. Use `/display` to inspect field-level provenance and stage safe writes instead of editing by hand.

`footer.mode` is deprecated, ignored at runtime, and retained only so V2 files can be migrated through the `/display` review. V1 is no longer accepted. Migrate by deleting `footer` and the complete `statusline` object, changing `"version": 1` to `"version": 2`, and configuring the `display` section. The former SSH `confirmCommands` profile field is also no longer accepted; remove it because connected SSH sessions now run commands without per-command confirmation. Unknown fields reject that configuration layer rather than being ignored. Credentials and model definitions remain in Pi-owned `auth.json` and `models.json`.

## Development

Run the quality gates from the package root:

```bash
npm test
npm run typecheck
npm run smoke
npm run package:check
npm run changeset:status
```

Run the optional, non-blocking frame-cost report to measure the render cost of pi-square TUI surfaces. It reports the cost of one operational display entry, the frame cost of a synthetic history at 10, 50, and 100 entries (cold and cached), and the footer cost, in both bundled themes at width 120. It is a development report, not a required CI gate, and wall-clock timings are never asserted in CI:

```bash
npm run bench:frames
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
