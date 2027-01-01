---
"@odradekk/pi-square": minor
---

Improve the `ask` and `todo` tools with backward-compatible additions and fixes.

- `ask` now accepts `type: "text"` free-text questions, optional `header` labels (24-character hard limit), and a `placeholder` for text questions, with strict pre-UI validation and `type` exposed as a `StringEnum` (`single`, `multi`, `text`) with no `anyOf`. Blank optional strings (including nested `options[].description`) are treated as unset and unused branch-specific fields are silently ignored so fully populated OpenAI Responses API schema objects remain valid.
- `ask` requires an interactive TUI (`hasUI`, `mode === "tui"`, callable `ui.custom`) and returns `ASK_UI_UNAVAILABLE` for RPC, JSON, print, undefined custom UI outcomes, and malformed prompt outcomes instead of leaking a `TypeError` or emitting an incomplete JSON v1 payload.
- `ask` enters the editor directly for text questions with submit validation, optional Skip, Back, multiline input, and Escape cancellation confirmation; headers label the step heading and review page while review details keep the full question text. Editor reads expand large-paste markers across draft transitions, Back navigation, and text/comment submissions, and rejected oversized content stays in the editor for correction.
- Both `ask` and `todo` return compact JSON v1 text without indentation changes to their payload fields or details, and both add negative prompt guidance (avoid asking for facts confirmable from the repository or tools, avoid trivial todo lists, and mark recommended options first as `(Recommended)`).
- `todo` injects one single-line, sanitized, bounded `pi-square.todo.recap` custom message (`display: false`, `triggerTurn: false`) after `session_compact` only when unfinished items remain, keeping the plan in model context without triggering a turn or restoring a TUI widget.
