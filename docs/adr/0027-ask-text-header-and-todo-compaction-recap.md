---
status: accepted
---

# Ask text/header inputs, compact JSON results, and the post-compaction todo recap

pi-square's `ask` and `todo` tools had four gaps in real sessions: `ask`
misclassified RPC mode as UI-capable and crashed on `ui.custom()` returning
`undefined`, its question type used a schema union that some providers expand
into `anyOf`, it could not ask an open free-text question or show a short label
on long questions, and `todo` lost the active plan from model context after
`/compact` because todo snapshots are persisted as plain custom entries that
never enter LLM context. Both tools also returned indented JSON, spending tokens
on whitespace. This decision closes those gaps while keeping the existing
three-state todo machine, the JSON v1 result shapes, and the renderer-free
boundary from [ADR-0023](0023-retire-tui-beautification.md).

## Decision

### `ask` schema and boundary validation

- `questions[].type` becomes `StringEnum(["single", "multi", "text"] as const)`
  so the serialized schema exposes `enum` and no `anyOf`.
- `type: "text"` supplies free-text answers without adding a `preview` field.
  Because OpenAI Responses API clients populate every declared schema
  property, unused branch-specific fields are silently ignored instead of
  rejected: `text` ignores `options`, `allowComment`, and `commentPlaceholder`;
  `single` and `multi` ignore `placeholder`, and apply `commentPlaceholder`
  only when `allowComment` is `true`. Blank optional strings (`header`,
  `placeholder`, `commentPlaceholder`, and `options[].description`) are treated
  as unset. Non-empty optional values still enforce their length and
  control-character bounds.
- An optional `header` (hard limit 24 characters, prompt guidance recommends
  12) provides a compact label for the step header and multi-question review
  page. An optional `placeholder` (200 characters) applies only to `text`.
- Option questions still require 1–20 options with unique values, and lengths,
  control characters, and duplicate ids are validated before the wizard opens,
  so invalid input fails closed without emitting progress or a notification.
- Submitted text answers add `text` only when the user answered and did not
  skip; `single` and `multi` answer objects keep their existing fields. The
  response keeps the complete JSON v1 shape, serialized as compact
  `JSON.stringify(payload)` instead of indented JSON.

### `ask` runtime availability and free-text wizard flow

- `ask` requires `ctx.hasUI`, `ctx.mode === "tui"`, and a callable
  `ctx.ui.custom`. RPC (`mode: "rpc"`, `hasUI: true`), JSON, and print modes
  return the controlled `ASK_UI_UNAVAILABLE` error instead of attempting a
  custom UI or reading an undefined outcome.
- `promptQuestions` and the tool guard an `undefined` or malformed `ui.custom`
  result and map it to `ASK_UI_UNAVAILABLE`; an internal `TypeError` is never
  exposed.
- A `type: "text"` question enters the Pi editor immediately. Enter submits
  with trimmed non-empty validation for required questions; optional questions
  expose Skip through the Tab-focused action bar, non-first questions expose
  Back, and Escape requests cancellation with confirmation when a draft exists.
  All editor reads during input, draft updates, Tab action focus, Back
  question switches, dirty checks, and text/comment submissions use the
  editor's expanded text, so a Pi editor paste marker never becomes an answer;
  the comment editor also saves with Tab. When length or control validation
  rejects a submission, the expanded content is restored into the editor for
  correction. Multiline input, placeholders, Back, review return, abort, and
  draft privacy in progress updates follow the existing wizard rules.
- The tool validates the returned prompt outcome strictly: submitted drafts
  must match the question count and carry string-array `selected`, optional
  string `comment` and `text`, boolean `skipped`, and boolean `completed`
  fields. Malformed or partial drafts return `ASK_UI_UNAVAILABLE` instead of
  producing an incomplete JSON v1 payload.
- When a `header` is present, the question section heading and multi-question
  review row use it as the compact label through `sanitizeDisplayLine`; the
  review detail keeps the full question text.

### Prompt guidance for both tools

- `ask` adds negative guidance to inspect repository code, files, and tool
  output instead of asking the user for facts the agent can confirm, to batch
  related questions into one call, to put a recommended option first with a
  `(Recommended)` suffix, and to provide short headers on multi-question calls.
- `todo` keeps its nine actions, three states, single-current invariant, and
  validation. Its guidelines now say not to create a list for simple 1-2 step
  tasks or pure questions, and to update status as work progresses instead of
  skipping states or batch-checking later.

### Post-compaction todo recap

- `src/todo/` subscribes to `session_compact` in addition to `session_start`
  and `session_tree`. It reads the current branch state and returns without
  side effects when reading fails, state is damaged, the list is empty, or all
  items are completed.
- When any item is `pending` or `in_progress`, the handler builds one
  single-line recap containing the sanitized title, `completed/total` and state
  counts, the current item's id and text, and a compact pending list. Every
  field passes through `sanitizeDisplayLine` (control escaping and credential
  redaction) and `truncateCodePoints`; the whole recap is bounded to 1,200 code
  points.
- The recap is injected as one custom message with
  `customType: "pi-square.todo.recap"`, `display: false`, and
  `{ triggerTurn: false }`. It enters `sessionManager.buildSessionContext()`
  and agent state for the next model call, never renders a TUI card or widget,
  and never steers or starts a turn. Pi 0.84.2's `isStreaming` covers
  post-run compaction, so omitting `triggerTurn: false` would steer queue a
  message and ask for continuation; explicit `triggerTurn: false` appends the
  custom message for manual and automatic compaction without that risk. Pi
  1.12.0 appends immediately when idle and defers to the turn boundary while
  streaming, with the same no-turn behavior.
- The tool subscribes to no `before_agent_start` handler and adds no timers,
  call-count reminders, or repeated reminders outside `session_compact`.

### `todo` result serialization

`todo` keeps its complete JSON v1 snapshot and `details` fields unchanged but
serializes the model-facing text with compact `JSON.stringify(payload)`.

## Relationship to ADR-0023

[ADR-0023](0023-retire-tui-beautification.md) removed custom tool renderers,
the todo widget, themes, and display configuration. This record preserves
that boundary: all retained tool definitions stay renderer-free, the `ask`
wizard remains the single TUI surface pi-square owns, and the compaction recap
is context-only with `display: false`. It changes the retained tools' input
schemas, model-facing JSON text, prompt guidance, and post-compaction context
without restoring any presentation layer.

## Non-goals

- No five-state or expanded todo lifecycle; the three-state machine stays.
- No stale-task reminders, periodic nudges, or turn-count reminders.
- No `preview` field on `ask` questions.
- No todo widget, custom message renderer, theme, or configuration setting.
- No new dependency or package entry point.

## Consequences

- Model callers can ask open free-text questions and label long questions
  without a separate tool, and RPC/JSON/print hosts receive a stable
  `ASK_UI_UNAVAILABLE` error rather than a crash.
- Both tools produce compact single-line JSON text, reducing result tokens
  while preserving the JSON v1 contracts and details.
- A compacted session with unfinished todos carries one bounded, sanitized
  recap to the next model call, at the cost of one small hidden custom message
  per compaction while unfinished work exists.
- A `minor` changeset accompanies the backward-compatible additions and fixes.
