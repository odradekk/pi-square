/** A single option supplied by the tool caller. */
export interface QuestionOption {
  /** Machine-readable value returned in the answer. */
  value: string;
  /** Human-readable label shown in the TUI. */
  label: string;
  /** Optional decision context shown as secondary text. */
  description?: string;
}

export type QuestionType = "single" | "multi" | "text";

/** A question supplied by the tool caller before defaults are applied. */
export interface Question {
  /** Unique id used in response mapping. */
  id: string;
  /** Question text shown to the user. */
  text: string;
  /** Selection or free-text input type. */
  type: QuestionType;
  /** Optional short label used in the step header and review page. */
  header?: string;
  /** Available choices for single and multi questions. */
  options?: QuestionOption[];
  /** Whether free-text context can accompany a selection. */
  allowComment?: boolean;
  /** Placeholder shown in the optional comment editor. */
  commentPlaceholder?: string;
  /** Placeholder shown in the free-text answer editor for type text. */
  placeholder?: string;
  /** Whether the user must provide a selection, comment, or text answer. */
  required?: boolean;
}

/** A validated question with all behavioral defaults applied. */
export interface NormalizedQuestion {
  id: string;
  text: string;
  type: QuestionType;
  header?: string;
  options: QuestionOption[];
  allowComment: boolean;
  commentPlaceholder?: string;
  placeholder?: string;
  required: boolean;
}

/** Mutable answer state owned by the interactive wizard. */
export interface AnswerDraft {
  selected: string[];
  comment?: string;
  text?: string;
  skipped: boolean;
  completed: boolean;
}

export interface SelectedAnswerOption {
  value: string;
  label: string;
}

/** A submitted, self-contained answer returned to the model. */
export interface SubmittedAnswer {
  questionId: string;
  questionText: string;
  selected: SelectedAnswerOption[];
  comment?: string;
  text?: string;
  skipped: boolean;
}

export interface AskSubmittedPayload {
  version: 1;
  status: "submitted";
  answers: SubmittedAnswer[];
}

export interface AskCancelledPayload {
  version: 1;
  status: "cancelled";
  reason: "user" | "aborted";
}

export type AskErrorCode = "ASK_INVALID_INPUT" | "ASK_UI_UNAVAILABLE" | "ASK_UI_FAILED";

export interface AskErrorPayload {
  version: 1;
  status: "error";
  error: {
    code: AskErrorCode;
    message: string;
  };
}

export type AskPayload = AskSubmittedPayload | AskCancelledPayload | AskErrorPayload;

export interface AskProgress {
  phase: "asking" | "reviewing";
  totalQuestions: number;
  currentQuestion?: number;
  answeredCount: number;
  skippedCount: number;
}

export type PromptOutcome =
  | { status: "submitted"; drafts: AnswerDraft[] }
  | { status: "cancelled"; reason: "user" | "aborted" };

/** Structured metadata for native rendering. Draft answer content is never included. */
export interface AskDetails {
  version: 1;
  phase: "asking" | "reviewing" | "done" | "cancelled" | "error";
  totalQuestions: number;
  currentQuestion?: number;
  answeredCount: number;
  skippedCount: number;
  answers?: SubmittedAnswer[];
  reason?: "user" | "aborted";
  error?: AskErrorPayload["error"];
}
