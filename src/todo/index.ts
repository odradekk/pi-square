import { stripVTControlCharacters } from "node:util";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { sanitizeDisplayLine, truncateCodePoints } from "../core/sanitize";
import {
  DEFAULT_TODO_TITLE,
  TODO_ENTRY_TYPE_V2,
  applyTodoAction,
  cloneTodoState,
  currentTodo,
  emptyTodoState,
  readTodoState,
  stateEntry,
  todoCounts,
} from "./state";
import type { TodoAction, TodoDetails, TodoError, TodoParams, TodoState } from "./types";
import { TODO_LIMITS, TodoOperationError } from "./validation";

const TodoIdSchema = Type.String({
  description: "Stable ASCII id used by later actions; generated as todo-N when omitted",
  minLength: 1,
  maxLength: TODO_LIMITS.id,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$",
});

const TodoTitleSchema = Type.String({
  description: "Concise title for the task list",
  minLength: 1,
  maxLength: TODO_LIMITS.title,
});

const TodoTextSchema = Type.String({
  description: "Single-line task text",
  minLength: 1,
  maxLength: TODO_LIMITS.text,
});

const TODO_ACTIONS = [
  "set",
  "add",
  "update",
  "start",
  "pause",
  "check",
  "uncheck",
  "clear",
  "list",
] as const;

const TodoItemSchema = Type.Object({
  id: Type.Optional(TodoIdSchema),
  text: TodoTextSchema,
  status: Type.Optional(StringEnum(["pending", "in_progress", "completed"] as const, {
    description: "Initial state; defaults to pending",
    default: "pending",
  })),
}, { additionalProperties: false });

const TodoItemsSchema = Type.Array(TodoItemSchema, {
  description: "Items for set or add",
  minItems: 1,
  maxItems: TODO_LIMITS.items,
});

export const TodoParamsSchema = Type.Object({
  action: StringEnum(TODO_ACTIONS, {
    description:
      "set replaces the list; add appends; update changes text or title; start/pause select current work; "
      + "check/uncheck change completion; clear removes the list; list reads it",
  }),
  title: Type.Optional(TodoTitleSchema),
  todos: Type.Optional(TodoItemsSchema),
  id: Type.Optional(TodoIdSchema),
  ids: Type.Optional(Type.Array(TodoIdSchema, {
    description: "Multiple item ids for check or uncheck",
    minItems: 1,
    maxItems: TODO_LIMITS.items,
    uniqueItems: true,
  })),
  text: Type.Optional(TodoTextSchema),
  advance: Type.Optional(Type.Boolean({
    description: "Start the next pending item after checking the current item (default: true)",
    default: true,
  })),
}, {
  additionalProperties: false,
  description: "Manage the current session's bounded, persistent three-state task list",
});

export const TODO_RECAP_TYPE = "pi-square.todo.recap";
export const TODO_RECAP_MAX_CHARS = 1_200;

function serialize(value: unknown): string {
  return JSON.stringify(value);
}

function inlineText(value: string): string {
  return sanitizeDisplayLine(value).replace(/\s+/g, " ").trim();
}

function buildTodoRecap(state: TodoState): string | undefined {
  const counts = todoCounts(state.items);
  if (counts.pending + counts.inProgress === 0) return undefined;

  const title = truncateCodePoints(inlineText(state.title) || DEFAULT_TODO_TITLE, 80);
  const parts = [
    `Todo plan "${title}" (${counts.completed}/${counts.total} completed, ${counts.inProgress} in progress, ${counts.pending} pending).`,
  ];
  const current = currentTodo(state.items);
  if (current) {
    parts.push(`Current: ${current.id} ${truncateCodePoints(inlineText(current.text), 160)}.`);
  }
  const pending = state.items.filter((item) => item.status === "pending");
  if (pending.length > 0) {
    const items = pending.map((item) => `${item.id} ${truncateCodePoints(inlineText(item.text), 120)}`);
    parts.push(`Pending: ${items.join("; ")}.`);
  }
  return truncateCodePoints(parts.join(" ").replace(/\s+/g, " ").trim(), TODO_RECAP_MAX_CHARS);
}

function safeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return stripVTControlCharacters(raw)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .slice(0, 1_000) || "Unknown todo failure";
}

function actionFromParams(params: unknown): TodoAction {
  if (params && typeof params === "object") {
    const action = (params as { action?: unknown }).action;
    if (TODO_ACTIONS.includes(action as TodoAction)) return action as TodoAction;
  }
  return "list";
}

function detailsFor(
  action: TodoAction,
  state: TodoState,
  changed: boolean,
  error?: TodoError,
): TodoDetails {
  const current = currentTodo(state.items);
  return {
    version: 1,
    status: error ? "error" : "ok",
    action,
    changed,
    stateVersion: 2,
    title: state.title,
    counts: todoCounts(state.items),
    ...(current ? { currentId: current.id } : {}),
    items: state.items.map((item) => ({ ...item })),
    ...(error ? { error } : {}),
  };
}

interface TodoRuntime {
  tool: ToolDefinition<typeof TodoParamsSchema, TodoDetails>;
  restore(context: unknown): void;
}

export function createTodoRuntime(pi: Pick<ExtensionAPI, "appendEntry">): TodoRuntime {
  let state = emptyTodoState();
  let initialized = false;

  function restore(context: unknown): void {
    state = readTodoState(context);
    initialized = true;
  }

  const tool: ToolDefinition<typeof TodoParamsSchema, TodoDetails> = {
    name: "todo",
    label: "Todo",
    description:
      "Create and maintain a bounded three-state task list for the current Pi session. "
      + "The Agent owns updates; state is persisted in the session snapshot. "
      + "Returns versioned JSON with the complete current snapshot.",
    promptSnippet:
      "Use todo for non-trivial work: set a concise plan, keep one item in progress, check items promptly, and pause when waiting.",
    promptGuidelines: [
      "Do not create a todo list for simple 1-2 step tasks or pure questions; use todo only for non-trivial multi-step or long-running work.",
      "Before non-trivial multi-step work, call todo with action=set and 2-6 short, verifiable items; the first pending item starts automatically.",
      "Update status as work progresses; do not skip states or batch-check completed items after the fact.",
      "Complete the current item with action=check; the next pending item starts automatically unless advance is false.",
      "Use action=start to switch current work, action=pause while waiting, action=add for newly discovered work, and action=update only for text or title changes.",
      "Use action=list before replacing an existing list, and action=clear only when abandoning work or when a completed list no longer needs a snapshot.",
      "Todo ids are stable ASCII identifiers. Omit ids when generated todo-N ids are sufficient.",
    ],
    executionMode: "sequential",
    parameters: TodoParamsSchema,

    async execute(_toolCallId, params, _signal, _onUpdate, context) {
      if (!initialized) {
        state = readTodoState(context);
        initialized = true;
      }
      const action = actionFromParams(params);
      const previous = cloneTodoState(state);

      try {
        const transition = applyTodoAction(previous, params as TodoParams);
        if (transition.changed) {
          try {
            pi.appendEntry(TODO_ENTRY_TYPE_V2, stateEntry(transition.state));
          } catch (error) {
            throw new TodoOperationError("TODO_PERSISTENCE_FAILED", safeMessage(error));
          }
          state = transition.state;
        }
        const details = detailsFor(action, state, transition.changed);
        return {
          content: [{ type: "text" as const, text: serialize(details) }],
          details,
        };
      } catch (error) {
        const todoError: TodoError = error instanceof TodoOperationError
          ? { code: error.code, message: error.message }
          : { code: "TODO_INTERNAL_ERROR", message: safeMessage(error) };
        state = previous;
        const details = detailsFor(action, state, false, todoError);
        return {
          content: [{ type: "text" as const, text: serialize(details) }],
          isError: true,
          details,
        };
      }
    },
  };

  return { tool, restore };
}

export default function registerTodo(pi: ExtensionAPI): void {
  const runtime = createTodoRuntime(pi);
  pi.on("session_start", (_event, context) => runtime.restore(context));
  pi.on("session_tree", (_event, context) => runtime.restore(context));
  pi.on("session_compact", (_event, context) => {
    let recap: string | undefined;
    try {
      recap = buildTodoRecap(readTodoState(context));
    } catch {
      return;
    }
    if (!recap) return;
    try {
      pi.sendMessage({
        customType: TODO_RECAP_TYPE,
        content: [{ type: "text", text: recap }],
        display: false,
      }, { triggerTurn: false });
    } catch {
      // A recap must never block compaction or break the session.
    }
  });
  pi.registerTool(runtime.tool);
}
