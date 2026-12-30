import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import jiti from "jiti";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir = mkdtempSync(join(tmpdir(), "pi-square-contract-agent-"));
const previous = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

try {
  const load = jiti(import.meta.url, { moduleCache: false });
  const register = (await load("../src/index.ts")).default;
  const { createAnchoredReplaceToolDefinition } = await load("../src/anchored-edit/workspace-replace.ts");
  const { createAnchoredInsertToolDefinition } = await load("../src/anchored-edit/workspace-insert.ts");
  const replaceTool = createAnchoredReplaceToolDefinition(process.cwd());
  assert.equal(replaceTool.parameters.type, "object");
  assert.equal(replaceTool.parameters.anyOf, undefined);
  assert.equal(replaceTool.parameters.additionalProperties, false);
  assert.deepEqual(replaceTool.parameters.required, ["remove_from", "remove_to", "replacement_text"]);
  assert.equal(replaceTool.renderCall, undefined, "replace definitions stay renderer-free before parent decoration");
  assert.equal(replaceTool.renderResult, undefined, "replace definitions stay renderer-free before parent decoration");
  const insertTool = createAnchoredInsertToolDefinition(process.cwd());
  assert.equal(insertTool.parameters.type, "object");
  assert.equal(insertTool.parameters.anyOf, undefined);
  assert.equal(insertTool.parameters.oneOf, undefined);
  assert.equal(insertTool.parameters.additionalProperties, false);
  assert.deepEqual(insertTool.parameters.required, ["anchor", "direction", "lines"]);
  assert.deepEqual(insertTool.parameters.properties.direction.enum, ["before", "after"]);
  assert.equal(insertTool.renderCall, undefined, "insert definitions stay renderer-free before parent decoration");
  assert.equal(insertTool.renderResult, undefined, "insert definitions stay renderer-free before parent decoration");

  const tools = new Map();
  const commands = new Map();
  const shortcuts = new Map();
  const renderers = new Map();
  const events = new Map();
  const entries = [];
  let activeTools = ["read", "bash"];
  const ownSourceInfo = { path: packageRoot, source: "@odradekk/pi-square", scope: "project", origin: "package" };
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
    getThinkingLevel() { return "high"; },
    getAllTools() { return [...tools.values()].map((definition) => ({ ...definition, sourceInfo: ownSourceInfo })); },
    getActiveTools() { return [...activeTools]; },
    setActiveTools(names) { activeTools = [...names]; },
  };
  register(pi);

  assert.deepEqual([...tools.keys()].sort(), [
    "ask", "library_docs", "library_search", "ssh", "todo",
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
  const sshTool = tools.get("ssh");
  assert.equal(sshTool.parameters.type, "object");
  assert.equal(sshTool.parameters.anyOf, undefined);
  assert.deepEqual(sshTool.parameters.required, ["operation"]);
  assert.deepEqual(sshTool.parameters.properties.operation.enum, [
    "connect", "command", "read", "input", "secret_input", "interrupt", "close", "list",
  ]);
  const askTool = tools.get("ask");
  assert.equal(typeof askTool?.renderCall, "function");
  assert.equal(typeof askTool?.renderResult, "function");
  assert.equal(askTool?.parameters?.properties?.questions?.maxItems, 10);
  assert.equal(askTool?.parameters?.properties?.questions?.items?.properties?.allowComment?.default, false);
  assert.equal(askTool?.parameters?.properties?.questions?.items?.properties?.required?.default, true);
  const todoTool = tools.get("todo");
  assert.equal(typeof todoTool?.renderCall, "function");
  assert.equal(typeof todoTool?.renderResult, "function");
  assert.equal(todoTool?.parameters?.type, "object");
  assert.equal(todoTool?.parameters?.anyOf, undefined);
  assert.deepEqual(todoTool?.parameters?.required, ["action"]);
  assert.equal(todoTool?.parameters?.properties?.action?.enum?.length, 9);
  assert.deepEqual([...commands.keys()].sort(), ["context", "display", "prompt-manager"]);
  assert.equal(commands.has("prompt-inspect"), false);
  assert.deepEqual([...shortcuts.keys()], ["alt+i"]);
  assert.deepEqual([...renderers.keys()], []);
  assert.deepEqual(
    readdirSync(join(packageRoot, "src", "notifications", "sounds")).sort(),
    ["question_bell.wav", "stop_bell.wav"],
    "used notification sounds must ship with the package",
  );

  const ctx = {
    cwd: process.cwd(),
    hasUI: false,
    mode: "rpc",
    isProjectTrusted: () => false,
    model: { provider: "test", id: "test" },
    sessionManager: { getBranch: () => entries },
    getSystemPrompt: () => "",
    getContextUsage: () => null,
  };
  for (const handler of events.get("session_start") ?? []) {
    await handler({ type: "session_start", reason: "startup" }, ctx);
  }
  assert.equal(shortcuts.has("alt+s"), false, "native footer must not register the former statusline shortcut");
  assert.equal(typeof tools.get("bash")?.renderCall, "function", "bash should use the shared display renderer after session start");
  assert.equal(typeof tools.get("bash")?.renderResult, "function", "bash should use the shared result renderer");
  const factoryRead = createReadToolDefinition(ctx.cwd);
  assert.deepEqual(tools.get("read")?.parameters, factoryRead.parameters, "anchored read must retain Pi's exact read schema");
  assert.equal(tools.get("anchored-edit"), undefined, "anchored editing must not register a second tool");

  for (const name of [
    "ssh", "bash",
    "read", "ls", "edit", "write",
    "web_search", "web_image_search", "web_fetch", "library_search", "library_docs",
    "ask", "todo",
  ]) {
    const tool = tools.get(name);
    assert.equal(tool?.renderShell, "self", `${name} parent tool must use the shared display shell`);
    assert.equal(typeof tool?.renderCall, "function", `${name} parent tool must render calls`);
    assert.equal(typeof tool?.renderResult, "function", `${name} parent tool must render results`);
  }
  assert.deepEqual(activeTools, ["read", "bash"]);

  // Prompt-manager remains the sole owner of system-prompt replacement;
  // observer count and registration order are intentionally not contractual.
  const beforeAgentHandlers = events.get("before_agent_start");
  const nativePrompt = "NATIVE SYSTEM\n\nNATIVE CONTEXT\n";
  const beforeAgentResults = [];
  for (const handler of beforeAgentHandlers) {
    const observed = await handler({
      type: "before_agent_start",
      prompt: "hello",
      systemPrompt: nativePrompt,
      systemPromptOptions: {
        customPrompt: "NATIVE SYSTEM",
        appendSystemPrompt: "NATIVE APPEND",
        contextFiles: [{ path: "/project/AGENTS.md", content: "NATIVE CONTEXT" }],
        cwd: ctx.cwd,
        skills: [],
      },
    }, ctx);
    if (observed !== undefined) beforeAgentResults.push(observed);
  }
  assert.equal(beforeAgentResults.length, 1, "prompt composition has exactly one replacing owner");
  const [result] = beforeAgentResults;
  assert.equal(result.systemPrompt, nativePrompt, "the sole replacing owner returns the native prompt unchanged");
  console.log("extension contract tests: OK");
} finally {
  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previous;
  rmSync(agentDir, { recursive: true, force: true });
}
