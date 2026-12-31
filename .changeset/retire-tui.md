---
"@odradekk/pi-square": major
---

Retire the TUI beautification layer, package themes, and display configuration.

- Delete `themes/`, `src/display/`, `src/display-api.ts`, `src/banner/`, `src/footer/`, `src/prompt-manager/`, `src/todo/widget.ts`, `src/core/config-write.ts`, the display configuration migration reader, display-only web renderer helpers, and the dead spinner module. Remove the `./display` package export, the `pi.themes` declaration, packaged theme files, the `/display` and `/prompt-manager` commands, the banner and footer, the todo widget, and the frame-cost benchmark script.
- Move the anchored `read`/`write` built-in registration from the deleted display module into `src/anchored-edit/parent-builtins.ts`. It preserves settings `images.autoResize`, session-start active-tool baseline capture, anchored store initialization, `sourceInfo` ownership gating, `setAnchoredReadAvailable`, and baseline restoration when anchored editing is disabled or unavailable. Only `read` and `write` are re-registered; Pi's `ls`, `edit`, and non-Windows `bash` stay Pi-owned, and all pi-square extension tools remain renderer-free and use Pi's ordinary tool presentation.
- Retain hash-anchored editing (`read` anchors, `replace`, `insert`, write state), the `ask` interactive wizard, the `todo` tool (without its widget), notifications, web and library documentation tools, and Windows PowerShell execution. Text sanitization moves to `src/core/sanitize.ts`.
- Reduce strict Config V2 to `version: 2` plus agent-only `anchoredEditing: { enabled, autoRead }`, with `additionalProperties: false`. A layer containing `banner`, `footer`, `display`, or `ssh` is rejected as an unknown field; V1 and `statusline` layers keep their dedicated rejection diagnostic. The extension never writes, migrates, or deletes user configuration or theme settings.
- Migration is manual: remove the `display`, `banner`, `footer`, and `ssh` sections from `config/pi-square.json` and from any trusted `.pi/config/pi-square.json`, and set `version` to 2. If Pi's `settings.json` selects `pi-square-theme-dark` or `pi-square-theme-light`, choose a Pi built-in theme instead. No compatibility shim or automatic file rewrite is provided.
- Supersede ADR-0008 and ADR-0012, update the display-retention notes in ADR-0019 and ADR-0020, and record the cut line in ADR-0023.
