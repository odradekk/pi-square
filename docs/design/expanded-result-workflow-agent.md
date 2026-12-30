# Workflow Expanded Results

Scope: `todo`, `ask`, `time`
Parent tools: all three.
Primary family contract: state and user action first, structured payload second, private prompts and raw session artifacts never.

## Shared workflow grammar

Expanded workflow results use this order:

1. Error, cancellation, or declined action.
2. Operation/state summary.
3. Structured payload, task list, answers, or time values.
4. Bounded issues, activity, and diagnostics.

These tools often return JSON or privacy-sensitive metadata. The expanded renderer must preserve model-facing JSON exactly while presenting selected fields structurally.

## todo

Expanded sections:

- `ERROR` for semantic, persistence, or validation failures.
- `ACTION`: action, target IDs, advance policy, and changed/idempotent state.
- `SUMMARY`: total, pending, in-progress, completed, and current task ID when display policy permits.
- `TASKS`: bounded three-state records with order, state, current marker, and task text.
- `PERSISTENCE`: snapshot version, branch/session restore state, and failure reason when exposed.

Rules:

- Model-facing JSON v1 remains byte-identical and canonical.
- The expanded display parses only the tool-owned structured result; it does not independently mutate or re-read widget state.
- Failed and idempotent operations do not create fake task changes.
- Internal IDs may appear only in expanded operational metadata, never in the read-only above-editor widget.

## ask

Expanded sections:

- `ERROR` for validation, UI, component, cancellation, or abort failures.
- `REQUEST`: question count, required/optional counts, and allow-comment state.
- `PROGRESS` for partial asks: completed, answered, skipped, and remaining counts.
- `ANSWERS`: submitted structured answers with selected values and bounded comments.
- `RESULT`: status (`submitted`, `cancelled`, or error), version, and reason.

Rules:

- Call-phase output never exposes question text; expanded final results may expose submitted answers because they are the user's confirmed response.
- Drafts are never shown during partial updates.
- Escape-cancellation discard semantics remain explicit.
- Display JSON is derived from the same self-contained JSON v1 payload returned to the model.

## time

Expanded sections:

- `ERROR` when unavailable.
- `LOCAL`: local date/time, hour/minute/second, and timezone.
- `ISO`: ISO 8601 value with offset.
- `DETAILS`: bounded machine fields exposed by the tool.

Rules:

- The display calls no clock itself; it renders only the tool result.
- The compact result remains one row; expanded output may align fields but must not imply timezone conversion or scheduling capability.

## Workflow regression cases

- Todo restore, damaged snapshot, and idempotent operation displays.
- Ask partial progress shows counts only; submitted answers appear only after terminal submission.
- All outputs remain bounded and theme-portable across the standard width matrix.
