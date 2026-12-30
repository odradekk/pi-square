import assert from "node:assert/strict";
import { Type } from "typebox";
import { visibleWidth } from "@earendil-works/pi-tui";
import jiti from "jiti";

const load = jiti(import.meta.url, { moduleCache: false });
const { DEFAULT_CONFIG } = await load("../../src/core/config.ts");
const { DisplayRuntime } = await load("../../src/display/runtime.ts");
const { decorateInternalTool } = await load("../../src/display/internal-adapters.ts");

const theme = {
  fg(_token, text) { return String(text); },
  bg(_token, text) { return String(text); },
  bold(text) { return String(text); },
  inverse(text) { return String(text); },
};
const runtime = new DisplayRuntime(structuredClone(DEFAULT_CONFIG), { environment: { isTTY: true } });

function fake(name) {
  const execute = async () => ({ content: [{ type: "text", text: "private result body" }], details: { status: "success", returned: 1 } });
  return {
    name,
    label: name,
    description: name,
    parameters: Type.Object({}, { additionalProperties: false }),
    execute,
  };
}
function context(args, overrides = {}) {
  return {
    args,
    toolCallId: "remote",
    invalidate() {},
    lastComponent: undefined,
    state: {},
    cwd: process.cwd(),
    executionStarted: true,
    argsComplete: true,
    isPartial: false,
    expanded: false,
    showImages: false,
    isError: false,
    ...overrides,
  };
}

const cases = [
  ["web_search", { queries: ["display systems"], sites: ["example.test"], limit: 5 }, /display systems/],
  ["web_fetch", { urls: ["https://example.test/a"], mode: "readable" }, /example\.test/],
  ["library_search", { libraryName: "react", query: "context" }, /react/],
  ["library_docs", { libraryId: "/facebook/react", query: "context" }, /facebook\/react/],
  ["ask", { questions: [{ id: "secret-question", text: "private question", options: [] }] }, /Questions/],
  ["todo", { action: "set", todos: [{ text: "private task" }] }, /set/],
];

for (const [name, args, expected] of cases) {
  const original = fake(name);
  const decorated = decorateInternalTool(original, runtime);
  assert.equal(decorated.execute, original.execute);
  assert.equal(decorated.renderShell, "self");
  const call = decorated.renderCall(args, theme, context(args));
  const callText = call.render(80).join("\n");
  assert.match(callText, expected, `${name} identity`);
  assert.doesNotMatch(callText, /ghp_SECRET|private question|private task/);
  for (const width of [39, 40, 63, 64, 80, 99, 100, 120]) {
    assert.ok(call.render(width).every((line) => visibleWidth(line) <= width), `${name} exceeded ${width}`);
  }

  const result = { content: [{ type: "text", text: "private result body" }], details: { status: "success", returned: 1 } };
  const collapsed = decorated.renderResult(result, { expanded: false, isPartial: false }, theme, context(args));
  const collapsedText = collapsed.render(80).join("\n");
  assert.match(collapsedText, expected, `${name} result identity`);
  // C4 revision: collapsed entries are exactly one row. The inline summary
  // states the outcome; payload content is visible only when expanded.
  assert.doesNotMatch(collapsedText, /private result body/, `${name} collapsed hides the payload`);
  const expanded = decorated.renderResult(result, { expanded: true, isPartial: false }, theme, context(args, { expanded: true }));
  const expandedText = expanded.render(80).join("\n");
  // Tools with structured domain sections (tree/commit) carry content
  // through records or empty-state indicators rather than the raw text
  // fallback; other tools expose the text via output fallback or a
  // content/markdown section.
  const hasStructuredDomain = name === "todo" || name === "ask";
  const isWebTool = ["web_search", "web_fetch", "library_search", "library_docs"].includes(name);
  if (!hasStructuredDomain && !isWebTool) {
    assert.match(expandedText, /private result body/);
  }
  // REQUEST, SUMMARY, ACTION, and RESULT sections are pruned restating titles (C8).
}

const webSearch = decorateInternalTool(fake("web_search"), runtime);
const webExpanded = webSearch.renderResult({
  content: [{ type: "text", text: "model output" }],
  details: {
    queries: ["Pi coding agent GitHub repository"],
    failedQueries: [],
    count: 1,
    phase: "done",
    totalBeforeDedup: 1,
    totalAfterDedup: 1,
    results: [{ title: "earendil-works/pi", url: "https://github.com/earendil-works/pi", description: "Pi agent toolkit", provenance: "[q1#1]" }],
  },
}, { expanded: true, isPartial: false }, theme, context({ queries: ["Pi coding agent GitHub repository"], limit: 5 }, { expanded: true })).render(100);
const resultTitleLine = webExpanded.find((line) => line.includes("earendil-works/pi"));
assert.ok(webExpanded[0]?.startsWith("● Web search"), "tool header remains flush-left");
assert.ok(resultTitleLine?.startsWith("  ") && resultTitleLine?.includes("earendil-works/pi"), "result record is indented under the quiet body indent");

runtime.dispose();
console.log("display remote tests: OK");
