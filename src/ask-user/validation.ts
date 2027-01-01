import type { AnswerDraft, NormalizedQuestion, PromptOutcome, Question, QuestionOption } from "./types";

export const ASK_LIMITS = Object.freeze({
  questions: 10,
  options: 20,
  identifier: 128,
  questionText: 2_000,
  header: 24,
  optionLabel: 500,
  optionDescription: 1_000,
  commentPlaceholder: 200,
  placeholder: 200,
  comment: 4_000,
  textAnswer: 4_000,
});

const MACHINE_CONTROLS = /[\u0000-\u001f\u007f-\u009f]/u;
const DISPLAY_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

export class AskValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AskValidationError";
  }
}

export function countCharacters(value: string): number {
  return Array.from(value).length;
}

function validateString(
  value: unknown,
  field: string,
  maximum: number,
  controls: RegExp = DISPLAY_CONTROLS,
): asserts value is string {
  if (typeof value !== "string") throw new AskValidationError(`${field} must be a string`);
  const length = countCharacters(value);
  if (value.trim().length === 0) throw new AskValidationError(`${field} must not be blank`);
  if (length > maximum) throw new AskValidationError(`${field} must be at most ${maximum} characters`);
  if (controls.test(value)) throw new AskValidationError(`${field} contains unsupported control characters`);
}

function normalizeOptionalString(
  value: unknown,
  field: string,
  maximum: number,
  controls: RegExp = DISPLAY_CONTROLS,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new AskValidationError(`${field} must be a string`);
  if (value.trim().length === 0) return undefined;
  validateString(value, field, maximum, controls);
  return value;
}

function normalizeOptions(question: Question & { options: unknown }, prefix: string): QuestionOption[] {
  if (!Array.isArray(question.options) || question.options.length < 1 || question.options.length > ASK_LIMITS.options) {
    throw new AskValidationError(`${prefix}.options must contain between 1 and ${ASK_LIMITS.options} items`);
  }

  const optionValues = new Set<string>();
  return question.options.map((rawOption, optionIndex) => {
    const optionPrefix = `${prefix}.options[${optionIndex}]`;
    if (!rawOption || typeof rawOption !== "object" || Array.isArray(rawOption)) {
      throw new AskValidationError(`${optionPrefix} must be an object`);
    }
    const option = rawOption as QuestionOption;
    validateString(option.value, `${optionPrefix}.value`, ASK_LIMITS.identifier, MACHINE_CONTROLS);
    validateString(option.label, `${optionPrefix}.label`, ASK_LIMITS.optionLabel);
    const description = normalizeOptionalString(
      option.description,
      `${optionPrefix}.description`,
      ASK_LIMITS.optionDescription,
    );
    if (optionValues.has(option.value)) {
      throw new AskValidationError(`option value ${JSON.stringify(option.value)} is duplicated in question ${JSON.stringify(question.id)}`);
    }
    optionValues.add(option.value);
    return {
      value: option.value,
      label: option.label,
      ...(description !== undefined ? { description } : {}),
    };
  });
}

export function normalizeQuestions(input: Question[]): NormalizedQuestion[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > ASK_LIMITS.questions) {
    throw new AskValidationError(`questions must contain between 1 and ${ASK_LIMITS.questions} items`);
  }

  const questionIds = new Set<string>();
  return input.map((rawQuestion, questionIndex) => {
    const prefix = `questions[${questionIndex}]`;
    if (!rawQuestion || typeof rawQuestion !== "object" || Array.isArray(rawQuestion)) {
      throw new AskValidationError(`${prefix} must be an object`);
    }
    const question = rawQuestion as Question;
    validateString(question.id, `${prefix}.id`, ASK_LIMITS.identifier, MACHINE_CONTROLS);
    validateString(question.text, `${prefix}.text`, ASK_LIMITS.questionText);
    if (questionIds.has(question.id)) throw new AskValidationError(`question id ${JSON.stringify(question.id)} is duplicated`);
    questionIds.add(question.id);

    if (question.type !== "single" && question.type !== "multi" && question.type !== "text") {
      throw new AskValidationError(`${prefix}.type must be single, multi, or text`);
    }
    if (question.required !== undefined && typeof question.required !== "boolean") {
      throw new AskValidationError(`${prefix}.required must be a boolean`);
    }
    if (question.allowComment !== undefined && typeof question.allowComment !== "boolean") {
      throw new AskValidationError(`${prefix}.allowComment must be a boolean`);
    }
    const required = question.required ?? true;
    const headerValue = normalizeOptionalString(
      question.header,
      `${prefix}.header`,
      ASK_LIMITS.header,
      MACHINE_CONTROLS,
    );
    const header = headerValue !== undefined ? { header: headerValue } : {};

    if (question.type === "text") {
      // Providers such as OpenAI Responses populate every declared schema
      // property. Sibling branch fields and blank optional strings are ignored
      // so a text question stays usable with a fully filled schema object.
      const placeholder = normalizeOptionalString(
        question.placeholder,
        `${prefix}.placeholder`,
        ASK_LIMITS.placeholder,
        MACHINE_CONTROLS,
      );
      return {
        id: question.id,
        text: question.text,
        type: "text",
        ...header,
        options: [],
        allowComment: false,
        required,
        ...(placeholder !== undefined ? { placeholder } : {}),
      };
    }

    const options = normalizeOptions(question as Question & { options: unknown }, prefix);
    const allowComment = question.allowComment ?? false;
    const commentPlaceholder = allowComment
      ? normalizeOptionalString(
        question.commentPlaceholder,
        `${prefix}.commentPlaceholder`,
        ASK_LIMITS.commentPlaceholder,
        MACHINE_CONTROLS,
      )
      : undefined;

    return {
      id: question.id,
      text: question.text,
      type: question.type,
      ...header,
      options,
      allowComment,
      required,
      ...(commentPlaceholder !== undefined ? { commentPlaceholder } : {}),
    };
  });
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

export function isPromptOutcome(value: unknown, expectedDrafts?: number): value is PromptOutcome {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const outcome = value as { status?: unknown; reason?: unknown; drafts?: unknown };
  if (outcome.status === "cancelled") return outcome.reason === "user" || outcome.reason === "aborted";
  if (outcome.status !== "submitted" || !Array.isArray(outcome.drafts)) return false;
  if (expectedDrafts !== undefined && outcome.drafts.length !== expectedDrafts) return false;
  return outcome.drafts.every(isAnswerDraft);
}

export function validateComment(value: string): string | undefined {
  if (countCharacters(value) > ASK_LIMITS.comment) {
    return `Comment must be at most ${ASK_LIMITS.comment} characters`;
  }
  if (DISPLAY_CONTROLS.test(value)) return "Comment contains unsupported control characters";
  return undefined;
}

export function validateAnswerText(value: string): string | undefined {
  if (countCharacters(value) > ASK_LIMITS.textAnswer) {
    return `Answer must be at most ${ASK_LIMITS.textAnswer} characters`;
  }
  if (DISPLAY_CONTROLS.test(value)) return "Answer contains unsupported control characters";
  return undefined;
}
