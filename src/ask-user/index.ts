import { stripVTControlCharacters } from "node:util";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { AskUiUnavailableError, promptQuestions } from "./prompt";
import type {
  AnswerDraft,
  AskCancelledPayload,
  AskDetails,
  AskErrorCode,
  AskErrorPayload,
  AskProgress,
  AskSubmittedPayload,
  NormalizedQuestion,
  PromptOutcome,
  Question,
  SubmittedAnswer,
} from "./types";
import { ASK_LIMITS, AskValidationError, normalizeQuestions } from "./validation";

const OptionSchema = Type.Object({
  value: Type.String({
    description: "Machine-readable value returned in the answer",
    minLength: 1,
    maxLength: ASK_LIMITS.identifier,
  }),
  label: Type.String({
    description: "Human-readable label shown to the user",
    minLength: 1,
    maxLength: ASK_LIMITS.optionLabel,
  }),
  description: Type.Optional(Type.String({
    description: "Optional decision context shown as secondary text",
    minLength: 1,
    maxLength: ASK_LIMITS.optionDescription,
  })),
}, { additionalProperties: false });

const QuestionSchema = Type.Object({
  id: Type.String({
    description: "Unique identifier for this question",
    minLength: 1,
    maxLength: ASK_LIMITS.identifier,
  }),
  text: Type.String({
    description: "The question text displayed to the user",
    minLength: 1,
    maxLength: ASK_LIMITS.questionText,
  }),
  type: StringEnum(["single", "multi", "text"] as const, {
    description: "single = pick one, multi = pick any number, text = free-text answer",
  }),
  header: Type.Optional(Type.String({
    description: "Optional short label for the step header and review page (recommended up to 12 characters); blank is treated as unset",
    minLength: 1,
    maxLength: ASK_LIMITS.header,
  })),
  options: Type.Optional(Type.Array(OptionSchema, {
    description: "Available choices; required for single and multi, ignored for text",
    minItems: 1,
    maxItems: ASK_LIMITS.options,
  })),
  placeholder: Type.Optional(Type.String({
    description: "Placeholder text for the free-text editor when type is text; ignored for single and multi",
    minLength: 1,
    maxLength: ASK_LIMITS.placeholder,
  })),
  allowComment: Type.Optional(Type.Boolean({
    description: "Whether the user can add free-text alongside their selection (default: false)",
    default: false,
  })),
  commentPlaceholder: Type.Optional(Type.String({
    description: "Placeholder text for the optional comment editor; used only when allowComment is true",
    minLength: 1,
    maxLength: ASK_LIMITS.commentPlaceholder,
  })),
  required: Type.Optional(Type.Boolean({
    description: "Whether the user must provide a selection, comment, or text answer (default: true)",
    default: true,
  })),
}, { additionalProperties: false });

const AskParamsSchema = Type.Object({
  questions: Type.Array(QuestionSchema, {
    description: "One to ten questions presented in a persistent reviewable wizard",
    minItems: 1,
    maxItems: ASK_LIMITS.questions,
  }),
}, { additionalProperties: false });

interface AskUserNotifications {
  question(): void;
}

interface AskToolDependencies {
  prompt?: typeof promptQuestions;
}

const NO_NOTIFICATIONS: AskUserNotifications = Object.freeze({ question() {} });

function serialize(value: unknown): string {
  return JSON.stringify(value);
}

function safeReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return stripVTControlCharacters(raw)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .slice(0, 1_000) || "Unknown ask UI failure";
}

function isAnswerDraft(value: unknown): value is AnswerDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  if (!Array.isArray(draft.selected) || !draft.selected.every((item) => typeof item === "string")) return false;
  if (draft.comment !== undefined && typeof draft.comment !== "string") return false;
  if (draft.text !== undefined && typeof draft.text !== "string") return false;
  if (typeof draft.skipped !== "boolean" || typeof draft.completed !== "boolean") return false;
  return true;
}

function isPromptOutcome(value: unknown, expectedDrafts?: number): value is PromptOutcome {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const outcome = value as { status?: unknown; reason?: unknown; drafts?: unknown };
  if (outcome.status === "cancelled") return outcome.reason === "user" || outcome.reason === "aborted";
  if (outcome.status !== "submitted" || !Array.isArray(outcome.drafts)) return false;
  if (expectedDrafts !== undefined && outcome.drafts.length !== expectedDrafts) return false;
  return outcome.drafts.every(isAnswerDraft);
}

function buildSubmittedAnswers(questions: NormalizedQuestion[], drafts: AnswerDraft[]): SubmittedAnswer[] {
  return questions.map((question, index) => {
    const draft = drafts[index] ?? { selected: [], skipped: true, completed: true };
    if (question.type === "text") {
      const text = !draft.skipped && typeof draft.text === "string" && draft.text.trim().length > 0
        ? draft.text
        : undefined;
      return {
        questionId: question.id,
        questionText: question.text,
        selected: [],
        ...(text !== undefined ? { text } : {}),
        skipped: draft.skipped,
      };
    }
    const selectedValues = new Set(draft.selected);
    return {
      questionId: question.id,
      questionText: question.text,
      selected: question.options
        .filter((option) => selectedValues.has(option.value))
        .map((option) => ({ value: option.value, label: option.label })),
      ...(draft.comment !== undefined ? { comment: draft.comment } : {}),
      skipped: draft.skipped,
    };
  });
}

function progressDetails(progress: AskProgress): AskDetails {
  return {
    version: 1,
    phase: progress.phase,
    totalQuestions: progress.totalQuestions,
    ...(progress.currentQuestion !== undefined ? { currentQuestion: progress.currentQuestion } : {}),
    answeredCount: progress.answeredCount,
    skippedCount: progress.skippedCount,
  };
}

function errorResult(code: AskErrorCode, message: string, totalQuestions: number) {
  const payload: AskErrorPayload = { version: 1, status: "error", error: { code, message } };
  const details: AskDetails = {
    version: 1,
    phase: "error",
    totalQuestions,
    answeredCount: 0,
    skippedCount: 0,
    error: payload.error,
  };
  return {
    content: [{ type: "text" as const, text: serialize(payload) }],
    isError: true,
    details,
  };
}

function cancelledResult(reason: "user" | "aborted", totalQuestions: number) {
  const payload: AskCancelledPayload = { version: 1, status: "cancelled", reason };
  const details: AskDetails = {
    version: 1,
    phase: "cancelled",
    totalQuestions,
    answeredCount: 0,
    skippedCount: 0,
    reason,
  };
  return {
    content: [{ type: "text" as const, text: serialize(payload) }],
    ...(reason === "aborted" ? { isError: true } : {}),
    details,
  };
}

const UI_UNAVAILABLE_MESSAGE =
  "ask requires an interactive terminal TUI with custom UI support and is unavailable in RPC, JSON, or print mode";

export function createAskToolDefinition(
  notifications: AskUserNotifications = NO_NOTIFICATIONS,
  dependencies: AskToolDependencies = {},
): ToolDefinition<typeof AskParamsSchema, AskDetails> {
  const prompt = dependencies.prompt ?? promptQuestions;

  return {
    name: "ask",
    label: "Ask",
    description:
      "Present one to ten interactive questions in a reviewable terminal wizard. "
      + "Questions support single-select, multi-select, and free-text (type: \"text\") answers, optional short headers, "
      + "and optional multiline comments on selection questions. Unused branch-specific fields and blank optional strings "
      + "are silently ignored so OpenAI Responses API property filling stays valid. Submitted answers are returned as compact versioned JSON.",
    promptSnippet:
      "Use ask when a decision genuinely needs the user's judgment and has enumerable choices or a short free-text answer. "
      + "It supports single-select, multi-select, free-text (type: \"text\"), short headers, optional comments, back navigation, and review.",
    promptGuidelines: [
      "Ask only for decisions that need the user's judgment. If repository code, files, or tool output can confirm the answer, inspect them instead of calling ask.",
      "Group related questions into one ask call instead of interrupting with several consecutive ask calls.",
      "Use single or multi with 2-6 concise options for enumerable choices, and type \"text\" with placeholder for open-ended input. Unused branch-specific fields and blank optional strings (header, placeholder, commentPlaceholder) are silently ignored to stay compatible with OpenAI Responses API property filling.",
      "When an option is recommended, place it first and end its label with (Recommended).",
      "Keep questions concise; optional option descriptions should explain material trade-offs. For yes/no decisions, use concrete consequence labels rather than generic Yes and No.",
      "When asking multiple questions or long question text, provide a short header (at most 12 characters) so the step header and review page stay scannable.",
      "allowComment defaults to false and required defaults to true; set either explicitly when different behavior is intended.",
      "Question ids must be unique, and option values must be unique within each question.",
    ],
    parameters: AskParamsSchema,

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const rawQuestions = Array.isArray(params?.questions) ? params.questions as Question[] : [];
      let questions: NormalizedQuestion[];
      try {
        questions = normalizeQuestions(rawQuestions);
      } catch (error) {
        const message = error instanceof AskValidationError ? error.message : safeReason(error);
        return errorResult("ASK_INVALID_INPUT", message, rawQuestions.length);
      }

      if (!ctx.hasUI || ctx.mode !== "tui" || typeof ctx.ui?.custom !== "function") {
        return errorResult("ASK_UI_UNAVAILABLE", UI_UNAVAILABLE_MESSAGE, questions.length);
      }
      if (signal?.aborted) return cancelledResult("aborted", questions.length);

      let lastProgress = "";
      const emitProgress = (progress: AskProgress) => {
        const key = JSON.stringify(progress);
        if (key === lastProgress) return;
        lastProgress = key;
        onUpdate?.({
          content: [{
            type: "text" as const,
            text: serialize({
              version: 1,
              status: progress.phase,
              totalQuestions: progress.totalQuestions,
              ...(progress.currentQuestion !== undefined ? { currentQuestion: progress.currentQuestion } : {}),
              answeredCount: progress.answeredCount,
              skippedCount: progress.skippedCount,
            }),
          }],
          details: progressDetails(progress),
        });
      };

      emitProgress({
        phase: "asking",
        totalQuestions: questions.length,
        currentQuestion: 1,
        answeredCount: 0,
        skippedCount: 0,
      });
      notifications.question();

      try {
        const outcome = await prompt(ctx.ui, questions, signal, emitProgress);
        if (!isPromptOutcome(outcome, questions.length)) {
          return errorResult("ASK_UI_UNAVAILABLE", UI_UNAVAILABLE_MESSAGE, questions.length);
        }
        if (outcome.status === "cancelled") return cancelledResult(outcome.reason, questions.length);

        const answers = buildSubmittedAnswers(questions, outcome.drafts);
        const payload: AskSubmittedPayload = { version: 1, status: "submitted", answers };
        const answeredCount = answers.filter((answer) => !answer.skipped).length;
        const skippedCount = answers.filter((answer) => answer.skipped).length;
        return {
          content: [{ type: "text" as const, text: serialize(payload) }],
          details: {
            version: 1,
            phase: "done",
            totalQuestions: questions.length,
            answeredCount,
            skippedCount,
            answers,
          } satisfies AskDetails,
        };
      } catch (error) {
        if (error instanceof AskUiUnavailableError) {
          return errorResult("ASK_UI_UNAVAILABLE", UI_UNAVAILABLE_MESSAGE, questions.length);
        }
        return errorResult("ASK_UI_FAILED", safeReason(error), questions.length);
      }
    },
  };
}

export default function registerAskUser(
  pi: ExtensionAPI,
  notifications: AskUserNotifications = NO_NOTIFICATIONS,
): void {
  const definition = createAskToolDefinition(notifications);
  pi.registerTool(definition);
}
