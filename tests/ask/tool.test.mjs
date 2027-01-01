import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.env.NODE_PATH = [join(packageRoot, "node_modules"), process.env.NODE_PATH].filter(Boolean).join(":");
Module._initPaths();
const require = createRequire(import.meta.url);
const { default: jiti } = await import(pathToFileURL(require.resolve("jiti")).href);
const load = jiti(import.meta.url, { moduleCache: false });
const { createAskToolDefinition } = load(join(packageRoot, "src", "ask-user", "index.ts"));

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function validQuestions(overrides = {}) {
  return [{
    id: "choice",
    text: "Choose",
    type: "single",
    options: [{ value: "a", label: "Alpha", description: "First choice" }],
    ...overrides,
  }];
}

function context(hasUI = true, overrides = {}) {
  return {
    hasUI,
    mode: "tui",
    ui: { custom() {} },
    ...overrides,
  };
}

function parse(result) {
  return JSON.parse(result.content[0].text);
}

test("ask schema exposes strict bounded questions and option descriptions", () => {
  const definition = createAskToolDefinition();
  const schema = definition.parameters;
  const question = schema.properties.questions.items;
  const option = question.properties.options.items;

  assert.equal(definition.name, "ask");
  assert.equal(definition.renderShell, undefined);
  assert.equal(definition.renderCall, undefined);
  assert.equal(definition.renderResult, undefined);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.questions.minItems, 1);
  assert.equal(schema.properties.questions.maxItems, 10);
  assert.equal(question.additionalProperties, false);
  assert.deepEqual([...question.properties.type.enum], ["single", "multi", "text"]);
  assert.equal(question.properties.type.anyOf, undefined);
  assert.equal(question.properties.header.maxLength, 24);
  assert.equal(question.properties.placeholder.maxLength, 200);
  assert.equal(question.properties.options.maxItems, 20);
  assert.equal(question.properties.options.minItems, 1);
  assert.equal(question.properties.allowComment.default, false);
  assert.equal(question.properties.required.default, true);
  assert.deepEqual(question.required, ["id", "text", "type"]);
  assert.equal(option.additionalProperties, false);
  assert.equal(option.properties.description.maxLength, 1000);
});

test("ask normalizes defaults, streams count-only progress, and returns JSON v1", async () => {
  let notified = 0;
  let receivedQuestions;
  const updates = [];
  const definition = createAskToolDefinition({ question() { notified += 1; } }, {
    async prompt(_ui, questions, _signal, onProgress) {
      receivedQuestions = questions;
      onProgress({ phase: "reviewing", totalQuestions: 2, answeredCount: 1, skippedCount: 1 });
      return {
        status: "submitted",
        drafts: [
          { selected: ["b", "a"], comment: "exact\ncomment", skipped: false, completed: true },
          { selected: [], skipped: true, completed: true },
        ],
      };
    },
  });

  const result = await definition.execute("ask-1", { questions: [
    {
      id: "choice",
      text: "Choose",
      type: "multi",
      options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }],
      allowComment: true,
    },
    {
      id: "optional",
      text: "Optional",
      type: "single",
      options: [{ value: "x", label: "X" }],
      required: false,
    },
  ] }, undefined, (update) => updates.push(update), context());

  assert.equal(notified, 1);
  assert.equal(receivedQuestions[0].required, true);
  assert.equal(receivedQuestions[1].allowComment, false);
  assert.ok(updates.length >= 2);
  assert.ok(updates.every((update) => !Object.hasOwn(update.details, "answers")));
  assert.ok(updates.every((update) => !update.content[0].text.includes("exact")));

  const payload = parse(result);
  assert.deepEqual(payload, {
    version: 1,
    status: "submitted",
    answers: [
      {
        questionId: "choice",
        questionText: "Choose",
        selected: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }],
        comment: "exact\ncomment",
        skipped: false,
      },
      {
        questionId: "optional",
        questionText: "Optional",
        selected: [],
        skipped: true,
      },
    ],
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.details.phase, "done");
  assert.equal(result.details.answeredCount, 1);
  assert.equal(result.details.skippedCount, 1);
});

test("user cancellation is normal and discards every draft", async () => {
  const definition = createAskToolDefinition(undefined, {
    async prompt() { return { status: "cancelled", reason: "user" }; },
  });
  const result = await definition.execute("ask-2", { questions: validQuestions() }, undefined, undefined, context());
  assert.deepEqual(parse(result), { version: 1, status: "cancelled", reason: "user" });
  assert.equal(result.isError, undefined);
  assert.equal(result.details.answers, undefined);
  assert.equal(result.details.phase, "cancelled");
});

test("pre-abort and running abort are errors without opening or retaining answers", async () => {
  let promptCalls = 0;
  const definition = createAskToolDefinition(undefined, {
    async prompt() { promptCalls += 1; return { status: "cancelled", reason: "aborted" }; },
  });
  const pre = new AbortController();
  pre.abort();
  const preResult = await definition.execute("ask-3", { questions: validQuestions() }, pre.signal, undefined, context());
  assert.equal(promptCalls, 0);
  assert.equal(preResult.isError, true);
  assert.deepEqual(parse(preResult), { version: 1, status: "cancelled", reason: "aborted" });

  const runningResult = await definition.execute("ask-4", { questions: validQuestions() }, undefined, undefined, context());
  assert.equal(promptCalls, 1);
  assert.equal(runningResult.isError, true);
  assert.equal(runningResult.details.answers, undefined);
});

test("ask rejects semantic ambiguity before opening the UI", async () => {
  let promptCalls = 0;
  let notifications = 0;
  const definition = createAskToolDefinition({ question() { notifications += 1; } }, {
    async prompt() { promptCalls += 1; throw new Error("must not run"); },
  });
  const result = await definition.execute("ask-5", { questions: [{
    id: "duplicate",
    text: "Duplicate options",
    type: "multi",
    options: [{ value: "x", label: "One" }, { value: "x", label: "Two" }],
  }] }, undefined, undefined, context());

  assert.equal(result.isError, true);
  assert.equal(parse(result).error.code, "ASK_INVALID_INPUT");
  assert.match(parse(result).error.message, /duplicated/);
  assert.equal(promptCalls, 0);
  assert.equal(notifications, 0);
});

test("ask classifies no-UI and component failures with stable error codes", async () => {
  const noUiDefinition = createAskToolDefinition();
  const noUi = await noUiDefinition.execute("ask-6", { questions: validQuestions() }, undefined, undefined, context(false));
  assert.equal(noUi.isError, true);
  assert.equal(parse(noUi).error.code, "ASK_UI_UNAVAILABLE");

  const failingDefinition = createAskToolDefinition(undefined, {
    async prompt() { throw new Error("broken\x1b]0;owned\x07 ui"); },
  });
  const failed = await failingDefinition.execute("ask-7", { questions: validQuestions() }, undefined, undefined, context());
  assert.equal(failed.isError, true);
  assert.equal(parse(failed).error.code, "ASK_UI_FAILED");
  assert.equal(parse(failed).error.message, "broken ui");
});

test("text questions return compact JSON v1 with selected [] and optional text", async () => {
  let receivedQuestions;
  const updates = [];
  const definition = createAskToolDefinition(undefined, {
    async prompt(_ui, questions, _signal, onProgress) {
      receivedQuestions = questions;
      onProgress({ phase: "asking", totalQuestions: 2, currentQuestion: 2, answeredCount: 0, skippedCount: 0 });
      return {
        status: "submitted",
        drafts: [
          { selected: [], text: "Use SQLite\nkeep it simple", skipped: false, completed: true },
          { selected: [], skipped: true, completed: true },
        ],
      };
    },
  });

  const result = await definition.execute("ask-text", { questions: [
    {
      id: "storage",
      text: "Which storage should the prototype use?",
      header: "Storage",
      type: "text",
      placeholder: "Describe the storage choice",
      required: true,
    },
    {
      id: "notes",
      text: "Anything else?",
      type: "text",
      required: false,
    },
  ] }, undefined, (update) => updates.push(update), context());

  assert.equal(result.isError, undefined);
  assert.deepEqual(receivedQuestions[0].options, []);
  assert.equal(receivedQuestions[0].header, "Storage");
  assert.equal(receivedQuestions[0].placeholder, "Describe the storage choice");
  assert.equal(receivedQuestions[0].allowComment, false);

  const payload = parse(result);
  assert.deepEqual(payload, {
    version: 1,
    status: "submitted",
    answers: [
      {
        questionId: "storage",
        questionText: "Which storage should the prototype use?",
        selected: [],
        text: "Use SQLite\nkeep it simple",
        skipped: false,
      },
      {
        questionId: "notes",
        questionText: "Anything else?",
        selected: [],
        skipped: true,
      },
    ],
  });
  assert.equal(result.content[0].text, JSON.stringify(payload));
  assert.equal(result.content[0].text.includes("\n"), false);
  assert.ok(updates.length >= 2);
  assert.ok(updates.every((update) => !update.content[0].text.includes("\n")));
  assert.ok(updates.every((update) => !update.content[0].text.includes("SQLite")));
  assert.equal(result.details.answeredCount, 1);
  assert.equal(result.details.skippedCount, 1);
});

test("ask validates header, text placeholder, and comment bounds before opening the UI", async () => {
  let promptCalls = 0;
  let notifications = 0;
  const definition = createAskToolDefinition({ question() { notifications += 1; } }, {
    async prompt() { promptCalls += 1; throw new Error("must not run"); },
  });

  const cases = [
    [{ id: "h", text: "Q", type: "single", header: "x".repeat(25), options: [{ value: "a", label: "A" }] }, /header must be at most 24/],
    [{ id: "h", text: "Q", type: "single", header: "two\nlines", options: [{ value: "a", label: "A" }] }, /header contains unsupported control/],
    [{ id: "m", text: "Q", type: "single" }, /options must contain between 1 and 20 items/],
    [{ id: "c", text: "Q", type: "single", allowComment: true, commentPlaceholder: "x".repeat(201), options: [{ value: "a", label: "A" }] }, /commentPlaceholder must be at most 200/],
    [{ id: "c", text: "Q", type: "single", allowComment: true, commentPlaceholder: "bad\tvalue", options: [{ value: "a", label: "A" }] }, /commentPlaceholder contains unsupported control/],
    [{ id: "p", text: "Q", type: "text", placeholder: "x".repeat(201) }, /placeholder must be at most 200/],
    [{ id: "p", text: "Q", type: "text", placeholder: "bad\tvalue" }, /placeholder contains unsupported control/],
    [{ id: "o", text: "Q", type: "single", options: [{ value: "a", label: "A", description: "x".repeat(1001) }] }, /description must be at most 1000/],
    [{ id: "o", text: "Q", type: "single", options: [{ value: "a", label: "A", description: "bad\u000bvalue" }] }, /description contains unsupported control/],
    [{ id: "t", text: "Q", type: "choice", options: [{ value: "a", label: "A" }] }, /type must be single, multi, or text/],
  ];

  for (const [question, pattern] of cases) {
    const result = await definition.execute("ask-validation", { questions: [question] }, undefined, undefined, context());
    assert.equal(result.isError, true);
    assert.equal(parse(result).error.code, "ASK_INVALID_INPUT");
    assert.match(parse(result).error.message, pattern);
  }
  assert.equal(promptCalls, 0);
  assert.equal(notifications, 0);
});

test("ask accepts fully populated provider questions and blank optional strings", async () => {
  let receivedQuestions;
  const definition = createAskToolDefinition(undefined, {
    async prompt(_ui, questions) {
      receivedQuestions = questions;
      return {
        status: "submitted",
        drafts: [
          { selected: ["a"], skipped: false, completed: true },
          { selected: ["b"], skipped: false, completed: true },
          { selected: [], text: "explained", skipped: false, completed: true },
          { selected: [], skipped: true, completed: true },
        ],
      };
    },
  });

  const result = await definition.execute("ask-filled", { questions: [
    {
      id: "single-filled",
      text: "Pick one",
      type: "single",
      header: "Mode",
      options: [{ value: "a", label: "A", description: "" }],
      placeholder: "ignored placeholder",
      allowComment: false,
      commentPlaceholder: "x".repeat(300),
      required: true,
    },
    {
      id: "multi-filled",
      text: "Pick many",
      type: "multi",
      header: "   ",
      options: [{ value: "a", label: "A" }, { value: "b", label: "B" }],
      placeholder: "",
      allowComment: true,
      commentPlaceholder: "  ",
      required: false,
    },
    {
      id: "text-filled",
      text: "Explain",
      type: "text",
      header: "Notes",
      options: [{ value: "x", label: "X" }],
      placeholder: "Type here",
      allowComment: true,
      commentPlaceholder: "x".repeat(300),
      required: true,
    },
    {
      id: "text-blank",
      text: "More",
      type: "text",
      header: "",
      options: [],
      placeholder: "  ",
      allowComment: false,
      commentPlaceholder: "",
      required: false,
    },
  ] }, undefined, undefined, context());

  assert.equal(result.isError, undefined);
  assert.equal(receivedQuestions.length, 4);
  assert.equal(receivedQuestions[0].header, "Mode");
  assert.equal(receivedQuestions[0].placeholder, undefined);
  assert.equal(receivedQuestions[0].commentPlaceholder, undefined);
  assert.equal(receivedQuestions[0].allowComment, false);
  assert.deepEqual(receivedQuestions[0].options.map((option) => option.value), ["a"]);
  assert.equal(receivedQuestions[0].options[0].description, undefined);

  assert.equal(receivedQuestions[1].header, undefined);
  assert.equal(receivedQuestions[1].placeholder, undefined);
  assert.equal(receivedQuestions[1].commentPlaceholder, undefined);
  assert.equal(receivedQuestions[1].allowComment, true);
  assert.equal(receivedQuestions[1].required, false);

  assert.equal(receivedQuestions[2].header, "Notes");
  assert.equal(receivedQuestions[2].placeholder, "Type here");
  assert.deepEqual(receivedQuestions[2].options, []);
  assert.equal(receivedQuestions[2].allowComment, false);
  assert.equal(receivedQuestions[2].commentPlaceholder, undefined);

  assert.equal(receivedQuestions[3].header, undefined);
  assert.equal(receivedQuestions[3].placeholder, undefined);
  assert.equal(receivedQuestions[3].allowComment, false);
  assert.equal(receivedQuestions[3].required, false);
  assert.equal(receivedQuestions[3].commentPlaceholder, undefined);
});

test("ask rejects malformed submitted drafts with a controlled UI error", async () => {
  const malformed = [
    [{}],
    [{ selected: ["a"], skipped: false }],
    [{ selected: ["a"], skipped: false, completed: "yes" }],
    [{ selected: "a", skipped: false, completed: true }],
    [{ selected: [1], skipped: false, completed: true }],
    [{ selected: [], comment: 5, skipped: false, completed: true }],
    [{ selected: [], text: 5, skipped: false, completed: true }],
    [{ selected: [], skipped: "no", completed: true }],
    [],
  ];
  for (const drafts of malformed) {
    const definition = createAskToolDefinition(undefined, {
      async prompt() { return { status: "submitted", drafts }; },
    });
    const result = await definition.execute("ask-drafts", { questions: validQuestions() }, undefined, undefined, context());
    assert.equal(result.isError, true);
    assert.equal(parse(result).error.code, "ASK_UI_UNAVAILABLE");
    assert.doesNotMatch(parse(result).error.message, /TypeError|Cannot read/);
  }

  const mismatched = createAskToolDefinition(undefined, {
    async prompt() {
      return {
        status: "submitted",
        drafts: [{ selected: ["a"], skipped: false, completed: true }],
      };
    },
  });
  const mismatchResult = await mismatched.execute("ask-length", {
    questions: [
      { id: "one", text: "One", type: "single", options: [{ value: "a", label: "A" }] },
      { id: "two", text: "Two", type: "single", options: [{ value: "b", label: "B" }] },
    ],
  }, undefined, undefined, context());
  assert.equal(mismatchResult.isError, true);
  assert.equal(parse(mismatchResult).error.code, "ASK_UI_UNAVAILABLE");
});

test("ask rejects non-TUI modes and unavailable custom UI without leaking TypeError", async () => {
  let promptCalls = 0;
  const injected = createAskToolDefinition(undefined, {
    async prompt() {
      promptCalls += 1;
      return { status: "submitted", drafts: [] };
    },
  });

  for (const mode of ["rpc", "json", "print"]) {
    const result = await injected.execute("ask-mode", { questions: validQuestions() }, undefined, undefined, context(true, { mode }));
    assert.equal(result.isError, true);
    assert.equal(parse(result).error.code, "ASK_UI_UNAVAILABLE");
    assert.match(parse(result).error.message, /interactive terminal TUI/);
  }
  assert.equal(promptCalls, 0);

  const noCustom = await createAskToolDefinition().execute(
    "ask-custom",
    { questions: validQuestions() },
    undefined,
    undefined,
    context(true, { ui: {} }),
  );
  assert.equal(noCustom.isError, true);
  assert.equal(parse(noCustom).error.code, "ASK_UI_UNAVAILABLE");

  const undefinedCustom = await createAskToolDefinition().execute(
    "ask-undefined",
    { questions: validQuestions() },
    undefined,
    undefined,
    context(true, { ui: { async custom() { return undefined; } } }),
  );
  assert.equal(undefinedCustom.isError, true);
  assert.equal(parse(undefinedCustom).error.code, "ASK_UI_UNAVAILABLE");
  assert.doesNotMatch(parse(undefinedCustom).error.message, /TypeError|Cannot read/);

  const invalidOutcome = await createAskToolDefinition(undefined, {
    async prompt() { return undefined; },
  }).execute("ask-outcome", { questions: validQuestions() }, undefined, undefined, context());
  assert.equal(invalidOutcome.isError, true);
  assert.equal(parse(invalidOutcome).error.code, "ASK_UI_UNAVAILABLE");
  assert.doesNotMatch(parse(invalidOutcome).error.message, /TypeError|Cannot read/);
});

let failures = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL: ${name} — ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(`\n${tests.length} tests, ${failures} failed`);
if (failures > 0) process.exit(1);
