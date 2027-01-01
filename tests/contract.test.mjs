import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import jiti from "jiti";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const load = jiti(import.meta.url, { moduleCache: false });
const register = (await load("../src/index.ts")).default;

const tools = new Map();
const commands = new Map();
const shortcuts = new Map();
const renderers = new Map();
const events = new Map();
const entries = [];
const pi = {
  registerTool(definition) { tools.set(definition.name, definition); },
  registerCommand(name, definition) { commands.set(name, definition); },
  registerShortcut(name, definition) { shortcuts.set(name, definition); },
  registerMessageRenderer(name, renderer) { renderers.set(name, renderer); },
  appendEntry(customType, data) { entries.push({ type: "custom", customType, data }); },
  on(name, handler) {
    const handlers = events.get(name) ?? [];
    handlers.push(handler);
    events.set(name, handlers);
  },
};
register(pi);

assert.deepEqual([...tools.keys()].sort(), [
  "ask", "library_docs", "library_search", "todo",
  "web_fetch", "web_image_search", "web_search",
]);
for (const name of ["web_search", "web_image_search", "web_fetch", "library_search", "library_docs"]) {
  const tool = tools.get(name);
  assert.equal(tool?.parameters?.type, "object", `${name} parameters must be an object schema`);
  assert.equal(tool?.parameters?.additionalProperties, false, `${name} parameters must reject unknown fields`);
  assert.equal(tool?.parameters?.anyOf, undefined, `${name} parameters must not use top-level anyOf`);
  assert.equal(tool?.parameters?.oneOf, undefined, `${name} parameters must not use top-level oneOf`);
}
assert.deepEqual(tools.get("web_search")?.parameters?.properties?.kind?.enum, ["web", "news"]);
assert.deepEqual(tools.get("web_search")?.parameters?.properties?.recency?.enum, ["day", "week", "month", "year"]);
assert.deepEqual(tools.get("web_image_search")?.parameters?.required, ["query"]);
assert.deepEqual(tools.get("web_image_search")?.parameters?.properties?.recency?.enum, ["day", "week", "month", "year"]);
assert.equal(tools.get("web_image_search")?.parameters?.properties?.focus?.maxItems, 2);
assert.equal(tools.get("web_image_search")?.parameters?.anyOf, undefined);
assert.deepEqual(tools.get("web_fetch")?.parameters?.properties?.mode?.enum, ["readable", "full", "screenshot", "pageshot"]);
assert.deepEqual(tools.get("web_fetch")?.parameters?.properties?.retain_links?.enum, ["all", "text", "none"]);
assert.equal(tools.get("web_fetch")?.parameters?.properties?.question?.maxLength, 500);
assert.equal(tools.get("web_fetch")?.parameters?.properties?.passages?.minimum, 1);
assert.equal(tools.get("web_fetch")?.parameters?.properties?.passage_size?.maximum, 500);
assert.deepEqual(tools.get("library_search")?.parameters?.properties?.mode?.enum, ["quality", "fast"]);
assert.equal(tools.get("library_search")?.parameters?.properties?.mode?.anyOf, undefined);
assert.deepEqual(tools.get("library_docs")?.parameters?.properties?.mode?.enum, ["quality", "fast"]);
assert.equal(tools.get("library_docs")?.parameters?.properties?.mode?.anyOf, undefined);
assert.deepEqual(tools.get("library_docs")?.parameters?.properties?.kind?.enum, ["all", "code", "info"]);
assert.equal(tools.get("library_docs")?.parameters?.properties?.kind?.anyOf, undefined);
assert.equal(tools.get("library_docs")?.parameters?.properties?.version?.maxLength, 100);
assert.equal(tools.get("library_docs")?.parameters?.properties?.language?.maxLength, 40);
const askTool = tools.get("ask");
assert.equal(askTool?.parameters?.type, "object");
assert.equal(askTool?.parameters?.additionalProperties, false);
assert.equal(askTool?.parameters?.anyOf, undefined);
assert.equal(askTool?.parameters?.properties?.questions?.maxItems, 10);
const askQuestion = askTool?.parameters?.properties?.questions?.items;
assert.deepEqual([...askQuestion.properties.type.enum], ["single", "multi", "text"]);
assert.equal(askQuestion.properties.type.anyOf, undefined);
assert.equal(askQuestion.properties.header.maxLength, 24);
assert.equal(askQuestion.properties.placeholder.maxLength, 200);
assert.equal(askQuestion.properties.options.minItems, 1);
assert.equal(askQuestion.properties.options.maxItems, 20);
assert.deepEqual(askQuestion.required, ["id", "text", "type"]);
assert.equal(askQuestion.additionalProperties, false);
assert.equal(askQuestion.properties.allowComment.default, false);
assert.equal(askQuestion.properties.required.default, true);
const todoTool = tools.get("todo");
assert.equal(todoTool?.parameters?.type, "object");
assert.equal(todoTool?.parameters?.anyOf, undefined);
assert.deepEqual(todoTool?.parameters?.required, ["action"]);
assert.equal(todoTool?.parameters?.properties?.action?.enum?.length, 9);
assert.deepEqual([...commands.keys()], [], "the package registers no commands");
assert.deepEqual([...shortcuts.keys()], [], "the package registers no shortcuts");
assert.deepEqual([...renderers.keys()], []);
assert.deepEqual(
  readdirSync(join(packageRoot, "src", "notifications", "sounds")).sort(),
  ["question_bell.wav", "stop_bell.wav"],
  "used notification sounds must ship with the package",
);

for (const name of [
  "web_search", "web_image_search", "web_fetch", "library_search", "library_docs",
  "ask", "todo",
]) {
  const tool = tools.get(name);
  assert.equal(tool?.renderShell, undefined, `${name} must keep Pi's default render shell`);
  assert.equal(tool?.renderCall, undefined, `${name} must stay renderer-free`);
  assert.equal(tool?.renderResult, undefined, `${name} must stay renderer-free`);
}
assert.equal(events.get("before_agent_start"), undefined, "no extension prompt-replacement handler is registered");
assert.equal(events.get("session_compact")?.length, 1, "todo registers one compaction recap handler");
console.log("extension contract tests: OK");
