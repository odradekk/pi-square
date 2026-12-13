import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import jiti from "jiti";
import { initTheme } from "@earendil-works/pi-coding-agent";
import {
  KeybindingsManager,
  setKeybindings,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { createPromptSnapshot, run, test } from "./lib/test-helpers.mjs";

initTheme();
setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS));
const keybindings = new KeybindingsManager(TUI_KEYBINDINGS);
const packageRoot = resolve(import.meta.dirname, "..", "..");
const load = jiti(import.meta.url, { moduleCache: false });
const { discoverSubagents } = await load(join(packageRoot, "src", "subagents", "definitions.ts"));
const { registerSubagentManager, __testables } = await load(join(packageRoot, "src", "subagents", "manager.ts"));
const {
  attachDeliveryController,
  createBackgroundState,
  createQueuedJob,
  createQueuedResumeJob,
} = await load(join(packageRoot, "src", "subagents", "background.ts"));
const {
  ensureArtifactsDir,
  initializeSessionFile,
  listParentSessionRuns,
  recordParentSessionRun,
  writeRunState,
} = await load(join(packageRoot, "src", "subagents", "artifacts.ts"));
const { isRunLeaseActive, tryAcquireRunLease } = await load(join(packageRoot, "src", "subagents", "lease.ts"));
const { createSubagentDeliveryCore } = await load(join(packageRoot, "src", "subagents", "delivery.ts"));
const {
  SubagentManager,
  createProductionServices,
  managerPanelWidth,
  managerRowBudget,
  snapshot,
} = __testables;
const themeModulePath = pathToFileURL(join(
  packageRoot,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "modes",
  "interactive",
  "theme",
  "theme.js",
)).href;
const { loadThemeFromPath } = await import(themeModulePath);

const theme = {
  fg(_color, text) { return String(text); },
  bold(text) { return String(text); },
};

function promptSnapshot() {
  return {
    version: 2,
    system: "SECRET SYSTEM",
    instructions: "SECRET PROFILE",
    output: "SECRET OUTPUT",
    manifest: {
      contractVersion: 2,
      governanceVersion: 1,
      inheritParentSystem: true,
      effectiveSystemHash: "0123456789abcdef0123456789abcdef",
      governanceHash: "governance",
      contextCount: 0,
      fieldSources: {},
      sourceFiles: [],
      definitionHash: "definition-hash",
    },
  };
}

function runDetails(overrides = {}) {
  const id = "subagent_11111111-1111-4111-8111-111111111111";
  return {
    version: 4,
    id,
    operation: "delegate",
    artifactsDir: `/tmp/${id}`,
    sessionFile: `/tmp/${id}/session.jsonl`,
    sessionId: "child-session",
    originParentSessionId: "parent-session",
    lastParentSessionId: "parent-session",
    promptSnapshot: promptSnapshot(),
    phase: "running",
    agent: { promptVersion: 2, name: "worker", inheritParentSystem: true },
    task: "Inspect files",
    cwd: packageRoot,
    startedAt: Date.now() - 1000,
    finalText: "",
    retries: 0,
    toolErrors: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
    timeline: [
      { kind: "tool", phase: "start", tool: "ls", args: { path: "src/components" }, text: "ls src/components" },
      { kind: "tool", phase: "end", tool: "ls", text: "ls: SECRET TOOL OUTPUT" },
    ],
    ...overrides,
  };
}

function data(overrides = {}) {
  const details = runDetails();
  return {
    running: [{ id: details.id, status: "running", createdAt: 1, updatedAt: 2, details }],
    session: [{ ...details, phase: "completed", finalText: "done" }],
    activeSessionIds: [],
    definitions: discoverSubagents(packageRoot).definitions,
    invalid: [],
    errors: [],
    ...overrides,
  };
}

function tui(rows = 30) {
  return { requestRender() {}, terminal: { rows } };
}

function render(component, width) {
  return component.render(width).map((line) => stripVTControlCharacters(line)).join("\n");
}

function fakeServices(initialData, overrides = {}) {
  let current = initialData;
  const calls = [];
  const services = {
    refresh() { return current; },
    subscribe() { return () => {}; },
    cancel(id) { calls.push(["cancel", id]); return { ok: true, message: "Cancellation requested." }; },
    queueResume(id, task) {
      calls.push(["resume", id, task]);
      const source = current.session.find((item) => item.id === id);
      const details = { ...source, phase: "running", operation: "resume", task };
      current = { ...current, running: [{ id, status: "queued", createdAt: 1, updatedAt: 1, details }] };
      return { ok: true, message: "Queued resume.", selectedId: id };
    },
    queueFresh(id, task) { calls.push(["fresh", id, task]); return { ok: true, message: "Queued fresh.", selectedId: id }; },
    deleteHistory(id) { calls.push(["delete-history", id]); return { ok: true, message: "Deleted history." }; },
    preview(scope, patch) {
      calls.push(["preview", scope, patch]);
      const before = current.definitions.find((definition) => definition.name === patch.name);
      return {
        content: `promptVersion: 2\nname: ${patch.name}\ndescription: ${patch.description ?? before?.description ?? ""}\n`,
        filePath: `${packageRoot}/.pi/subagents/${patch.name}.yaml`,
        definition: { ...before, ...patch, source: scope },
        errors: [],
      };
    },
    save(scope, patch, filePath) { calls.push(["save", scope, patch, filePath]); return { ok: true, message: "Saved overlay." }; },
    deleteOverlay(definition, scope, filePath) { calls.push(["delete-overlay", definition.name, scope, filePath]); return { ok: true, message: "Deleted overlay." }; },
    ...overrides,
  };
  return { services, calls, getData: () => current };
}

test("manager is an adaptive non-card workbench and never exposes prompt or tool result payloads", () => {
  const manager = new SubagentManager(data(), tui(), theme, keybindings, () => {});
  const narrow = render(manager, 40);
  const wide = render(manager, 120);
  assert.match(narrow, /^● Subagents/m);
  assert.match(narrow, /RUNNING.*SESSION.*DEFINITIONS/);
  assert.match(narrow, /ls src\/components/);
  assert.match(wide, /│/);
  assert.equal(managerPanelWidth(40), 40);
  assert.equal(managerPanelWidth(120), 100);
  assert.doesNotMatch(`${narrow}\n${wide}`, /SECRET SYSTEM|SECRET PROFILE|SECRET OUTPUT|SECRET TOOL OUTPUT/);
  for (const line of wide.split("\n")) assert.ok(Array.from(line).length <= 100);
  manager.dispose();
});

test("manager keeps resume task, review, and queueing inside one focused component", () => {
  const finished = runDetails({ phase: "completed", finalText: "done" });
  const initial = data({ running: [], session: [finished] });
  const fake = fakeServices(initial);
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.focused = true;
  manager.handleInput("\x1b[C");
  manager.handleInput("\r");
  assert.match(render(manager, 80), /SESSION \/ RESUME/);
  for (const character of "Continue with evidence") manager.handleInput(character);
  manager.handleInput("\r");
  assert.match(render(manager, 80), /SESSION \/ RESUME \/ REVIEW/);
  assert.match(render(manager, 80), /Continue with evidence/);
  manager.handleInput("\r");
  assert.deepEqual(fake.calls.find((call) => call[0] === "resume"), ["resume", finished.id, "Continue with evidence"]);
  assert.match(render(manager, 80), /RUNNING/);
  assert.match(render(manager, 80), /Queued resume/);
  assert.equal(closed, 0);
  manager.dispose();
});

test("manager blocks active leases but permits inactive stale running sessions", () => {
  const stale = runDetails({ phase: "running" });
  const staleData = data({ running: [], session: [stale], activeSessionIds: [] });
  const staleManager = new SubagentManager(staleData, tui(), theme, keybindings, () => {}, fakeServices(staleData).services);
  staleManager.handleInput("\x1b[C");
  staleManager.handleInput("\r");
  assert.match(render(staleManager, 80), /SESSION \/ RESUME/);
  staleManager.dispose();

  const activeData = data({ running: [], session: [stale], activeSessionIds: [stale.id] });
  const activeFake = fakeServices(activeData);
  const activeManager = new SubagentManager(activeData, tui(), theme, keybindings, () => {}, activeFake.services);
  activeManager.handleInput("\x1b[C");
  assert.match(render(activeManager, 100), /resume unavailable while active/);
  activeManager.handleInput("\r");
  const activeRendered = render(activeManager, 100);
  assert.match(activeRendered, /is active and cannot/);
  assert.match(activeRendered, /resume unavailable while active/);
  assert.doesNotMatch(activeRendered, /SESSION \/ RESUME/);
  assert.equal(activeFake.calls.some((call) => call[0] === "resume"), false);
  activeManager.dispose();
});

test("definition overlay editing stays in manager through scope, field, mode, editor, and review", () => {
  const initial = data({ running: [], session: [] });
  const fake = fakeServices(initial);
  const manager = new SubagentManager(initial, tui(36), theme, keybindings, () => {}, fake.services);
  manager.focused = true;
  manager.handleInput("\x1b[C");
  manager.handleInput("\x1b[C");
  manager.handleInput("\r");
  assert.match(render(manager, 100), /DEFINITIONS \/ SCOPE/);
  manager.handleInput("\r");
  assert.match(render(manager, 100), /DEFINITIONS \/ FIELD/);
  manager.handleInput("\r");
  assert.match(render(manager, 100), /DEFINITIONS \/ OVERLAY/);
  manager.handleInput("\x1b[B");
  manager.handleInput("\r");
  assert.match(render(manager, 100), /DEFINITIONS \/ VALUE/);
  manager.handleInput("\r");
  assert.match(render(manager, 100), /DEFINITIONS \/ REVIEW/);
  manager.handleInput("\r");
  assert.ok(fake.calls.some((call) => call[0] === "save"));
  assert.match(render(manager, 100), /Saved overlay/);
  manager.dispose();
});

test("escape walks back through manager history before restoring the editor", () => {
  let closed = 0;
  const initial = data({ running: [], session: [] });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fakeServices(initial).services);
  manager.handleInput("\x1b[C");
  manager.handleInput("\x1b[C");
  manager.handleInput("\r");
  assert.match(render(manager, 80), /DEFINITIONS \/ SCOPE/);
  manager.handleInput("\x1b");
  assert.match(render(manager, 80), /RUNNING.*SESSION.*DEFINITIONS/);
  assert.equal(closed, 0);
  manager.handleInput("\x1b");
  assert.equal(closed, 1);
  manager.dispose();
});

test("real dark and light themes stay bounded across widths and low terminal heights", () => {
  const initial = data();
  for (const file of ["pi-square-theme-dark.json", "pi-square-theme-light.json"]) {
    const realTheme = loadThemeFromPath(join(packageRoot, "themes", file));
    for (const width of [39, 40, 63, 64, 80, 99, 100, 120]) {
      for (const rows of [18, 30]) {
        const manager = new SubagentManager(initial, tui(rows), realTheme, keybindings, () => {});
        const lines = manager.render(width);
        assert.ok(lines.length <= managerRowBudget(rows));
        assert.ok(lines.length >= 5);
        for (const line of lines) assert.ok(visibleWidth(line) <= managerPanelWidth(width), `${file} exceeded ${width}`);
        assert.doesNotMatch(lines.join("\n"), /[⌛⏳◐◌\uFE0F]/u);
        manager.dispose();
      }
    }
  }
});

test("parameterized command emits a custom guide then the raw user request as one follow-up turn", async () => {
  const commands = new Map();
  const renderers = new Map();
  const events = [];
  const state = {
    registry: discoverSubagents(packageRoot),
    background: attachDeliveryController(createBackgroundState(), createSubagentDeliveryCore({ pi: { sendMessage() {} } })),
    refresh() {},
  };
  const pi = {
    registerCommand(name, definition) { commands.set(name, definition); },
    registerMessageRenderer(name, renderer) { renderers.set(name, renderer); },
    sendMessage(message, options) { events.push(["guide", message, options]); },
    sendUserMessage(message, options) { events.push(["user", message, options]); },
    getThinkingLevel() { return "off"; },
  };
  registerSubagentManager(pi, state);
  await commands.get("subagent").handler("hide worker in this project", { cwd: packageRoot, hasUI: true });
  assert.equal(renderers.has("pi-square.subagent-config-guide"), true);
  assert.deepEqual(events.map((event) => event[0]), ["guide", "user"]);
  assert.equal(events[0][1].customType, "pi-square.subagent-config-guide");
  assert.match(events[0][1].content, /Subagent Config Guide/);
  assert.match(events[0][1].content, /promptVersion: 2/);
  assert.doesNotMatch(events[0][1].content, /hide worker in this project|Operate as a read-only workspace explorer/);
  assert.equal(events[0][2].deliverAs, "followUp");
  assert.equal(events[0][2].triggerTurn, undefined);
  assert.equal(events[1][1], "hide worker in this project");
  assert.equal(events[1][2].deliverAs, "followUp");
});

test("no-argument command opens one non-overlay manager for a stable parent session", async () => {
  const commands = new Map();
  let customCalls = 0;
  let customOptions = "unset";
  const state = {
    registry: discoverSubagents(packageRoot),
    background: attachDeliveryController(createBackgroundState(), createSubagentDeliveryCore({ pi: { sendMessage() {} } })),
    refresh() {},
  };
  const pi = {
    registerCommand(name, definition) { commands.set(name, definition); },
    registerMessageRenderer() {},
    sendUserMessage() { throw new Error("must not send a user message"); },
    sendMessage() {},
    getThinkingLevel() { return "off"; },
  };
  registerSubagentManager(pi, state);
  await commands.get("subagent").handler("", {
    cwd: packageRoot,
    hasUI: true,
    sessionManager: { getSessionId() { return "parent-manager-session"; } },
    ui: {
      async custom(_factory, options) { customCalls += 1; customOptions = options; },
      notify() {},
    },
  });
  assert.equal(customCalls, 1);
  assert.equal(customOptions, undefined);
});

test("cancel review flow calls the cancel service and shows the success flash", () => {
  const job = { id: "subagent_22222222-2222-4222-8222-222222222222", status: "running", createdAt: 1, updatedAt: 2, details: runDetails() };
  const initial = data({ running: [job], session: [] });
  const fake = fakeServices(initial);
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.focused = true;
  manager.handleInput("\r");
  assert.match(render(manager, 80), /RUNNING \/ CANCEL/);
  assert.match(render(manager, 80), /Cancel/);
  assert.match(render(manager, 80), /cancel job/);
  manager.handleInput("\r");
  assert.deepEqual(fake.calls.find((call) => call[0] === "cancel"), ["cancel", job.id]);
  assert.match(render(manager, 80), /\u2713/);
  assert.match(render(manager, 80), /Cancellation requested/);
  assert.equal(closed, 0);
  manager.dispose();
});

test("delete history review flow requires its own confirmation and uses colon label grammar", () => {
  const finished = runDetails({ id: "subagent_33333333-3333-4333-8333-333333333333", phase: "done", finalText: "done" });
  const initial = data({ running: [], session: [finished] });
  const fake = fakeServices(initial);
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.focused = true;
  manager.handleInput("\x1b[C");
  manager.handleInput("d");
  assert.match(render(manager, 80), /SESSION \/ DELETE/);
  assert.match(render(manager, 80), /Delete history/);
  assert.match(render(manager, 80), /Agent:/);
  assert.match(render(manager, 80), /Task:/);
  assert.match(render(manager, 80), /delete history/);
  manager.handleInput("\r");
  assert.deepEqual(fake.calls.find((call) => call[0] === "delete-history"), ["delete-history", finished.id]);
  assert.match(render(manager, 80), /\u2713/);
  assert.match(render(manager, 80), /Deleted history/);
  assert.equal(closed, 0);
  manager.dispose();
});

test("fresh run review flow from session tab queues a new child", () => {
  const finished = runDetails({ id: "subagent_44444444-4444-4444-8444-444444444444", phase: "done", finalText: "done" });
  const initial = data({ running: [], session: [finished] });
  const fake = fakeServices(initial);
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.focused = true;
  manager.handleInput("\x1b[C");
  manager.handleInput("f");
  assert.match(render(manager, 80), /SESSION \/ FRESH/);
  for (const character of "New task") manager.handleInput(character);
  manager.handleInput("\r");
  assert.match(render(manager, 80), /SESSION \/ FRESH \/ REVIEW/);
  assert.match(render(manager, 80), /New task/);
  manager.handleInput("\r");
  assert.deepEqual(fake.calls.find((call) => call[0] === "fresh"), ["fresh", finished.id, "New task"]);
  assert.match(render(manager, 80), /\u2713/);
  assert.match(render(manager, 80), /Queued fresh/);
  assert.equal(closed, 0);
  manager.dispose();
});

test("declining a destructive review returns to browse without calling any service", () => {
  const job = { id: "subagent_55555555-5555-4555-8555-555555555555", status: "running", createdAt: 1, updatedAt: 2, details: runDetails() };
  const initial = data({ running: [job], session: [] });
  const fake = fakeServices(initial);
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.handleInput("\r");
  assert.match(render(manager, 80), /RUNNING \/ CANCEL/);
  manager.handleInput("\x1b");
  assert.match(render(manager, 80), /RUNNING.*SESSION.*DEFINITIONS/);
  assert.equal(fake.calls.some((call) => call[0] === "cancel"), false);
  assert.equal(closed, 0);
  manager.dispose();
});

test("declining delete-history review preserves the session entry", () => {
  const finished = runDetails({ id: "subagent_99999999-9999-4999-8999-999999999999", phase: "done", finalText: "done" });
  const initial = data({ running: [], session: [finished] });
  const fake = fakeServices(initial);
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.focused = true;
  manager.handleInput("\x1b[C");
  manager.handleInput("d");
  assert.match(render(manager, 80), /SESSION \/ DELETE/);
  manager.handleInput("\x1b");
  assert.match(render(manager, 80), /RUNNING.*SESSION.*DEFINITIONS/);
  assert.equal(fake.calls.some((call) => call[0] === "delete-history"), false);
  assert.equal(closed, 0);
  manager.dispose();
});

test("failed cancel operation shows error flash and preserves browse state on back", () => {
  const job = { id: "subagent_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "running", createdAt: 1, updatedAt: 2, details: runDetails() };
  const initial = data({ running: [job], session: [] });
  const fake = fakeServices(initial, {
    cancel() { return { ok: false, message: "Job is no longer active." }; },
  });
  let closed = 0;
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => { closed += 1; }, fake.services);
  manager.handleInput("\r");
  assert.match(render(manager, 80), /RUNNING \/ CANCEL/);
  manager.handleInput("\r");
  const text = render(manager, 80);
  assert.match(text, /\u2717/);
  assert.match(text, /no longer active/);
  manager.handleInput("\x1b");
  assert.match(render(manager, 80), /RUNNING.*SESSION.*DEFINITIONS/);
  assert.equal(closed, 0);
  manager.dispose();
});

test("error flash from a failed operation shows the \u2717 marker", () => {
  const stale = runDetails({ phase: "running" });
  const activeData = data({ running: [], session: [stale], activeSessionIds: [stale.id] });
  const manager = new SubagentManager(activeData, tui(), theme, keybindings, () => {});
  manager.handleInput("\x1b[C");
  manager.handleInput("\r");
  assert.match(render(manager, 100), /\u2717/);
  manager.dispose();
});

test("list rows show operational lifecycle markers", () => {
  const queued = { id: "subagent_66666666-6666-4666-8666-666666666666", status: "queued", createdAt: 1, updatedAt: 2, details: runDetails() };
  const running = { id: "subagent_77777777-7777-4777-8777-777777777777", status: "running", createdAt: 1, updatedAt: 2, details: runDetails() };
  const cancelling = { id: "subagent_88888888-8888-4888-8888-888888888888", status: "cancelling", createdAt: 1, updatedAt: 2, details: runDetails() };
  const initial = data({ running: [queued, running, cancelling], session: [] });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => {});
  const text = render(manager, 120);
  assert.match(text, /\u2013 queued/);
  assert.match(text, /\u2192 running/);
  assert.match(text, /\u00d7 cancelling/);
  manager.dispose();
});

test("session tab shows operational lifecycle markers for each phase", () => {
  const done = runDetails({ id: "subagent_aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", phase: "completed", finalText: "done" });
  const errored = runDetails({ id: "subagent_bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb", phase: "failed", error: "failed" });
  const aborted = runDetails({ id: "subagent_cccccccc-3333-4333-8333-cccccccccccc", phase: "aborted" });
  const initial = data({ running: [], session: [done, errored, aborted], activeSessionIds: [] });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => {});
  manager.handleInput("\x1b[C");
  const text = render(manager, 120);
  assert.match(text, /\u2713 completed/);
  assert.match(text, /\u2717 failed/);
  assert.match(text, /\u00d7 aborted/);
  manager.dispose();
});

test("inactive stale running session shows marker with inactive suffix", () => {
  const stale = runDetails({ id: "subagent_dddddddd-4444-4444-8444-dddddddddddd", phase: "running" });
  const initial = data({ running: [], session: [stale], activeSessionIds: [] });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => {});
  manager.handleInput("\x1b[C");
  const text = render(manager, 120);
  assert.match(text, /\u2192 running \(inactive\)/);
  manager.dispose();
});

test("manager blocks resume while a result is claimed or undelivered with distinct messages", () => {
  const finished = runDetails({ phase: "completed", finalText: "done" });

  const claimedData = data({ running: [], session: [finished], claimedIds: [finished.id], undeliveredIds: [finished.id] });
  const claimedFake = fakeServices(claimedData);
  const claimedManager = new SubagentManager(claimedData, tui(), theme, keybindings, () => {}, claimedFake.services);
  claimedManager.handleInput("\x1b[C");
  claimedManager.handleInput("\r");
  const claimedRendered = render(claimedManager, 120);
  assert.match(claimedRendered, /claimed by an active wait_subagent/);
  assert.doesNotMatch(claimedRendered, /SESSION \/ RESUME/);
  assert.equal(claimedFake.calls.some((call) => call[0] === "resume"), false);
  claimedManager.dispose();

  const pendingData = data({ running: [], session: [finished], claimedIds: [], undeliveredIds: [finished.id] });
  const pendingFake = fakeServices(pendingData);
  const pendingManager = new SubagentManager(pendingData, tui(), theme, keybindings, () => {}, pendingFake.services);
  pendingManager.handleInput("\x1b[C");
  pendingManager.handleInput("\r");
  const pendingRendered = render(pendingManager, 120);
  assert.match(pendingRendered, /has an undelivered result/);
  assert.match(pendingRendered, /wait_subagent/);
  assert.doesNotMatch(pendingRendered, /SESSION \/ RESUME/);
  assert.equal(pendingFake.calls.some((call) => call[0] === "resume"), false);
  pendingManager.dispose();
});

// ─── Parent-session ownership of the RUNNING list and Cancel (#278) ──

test("the manager lists and cancels only current-parent-session active jobs", () => {
  const currentId = "subagent_11111111-1111-4111-8111-111111111111";
  const foreignId = "subagent_22222222-2222-4222-8222-222222222222";
  const state = {
    registry: { definitions: [], invalid: [], errors: [], projectDir: null },
    background: attachDeliveryController(createBackgroundState(), createSubagentDeliveryCore({ pi: { sendMessage() {} } })),
  };
  createQueuedJob({
    state: state.background,
    id: currentId,
    task: "current session work",
    cwd: "/tmp",
    parentSessionId: "parent-session",
    promptSnapshot: promptSnapshot(),
  });
  const foreign = createQueuedJob({
    state: state.background,
    id: foreignId,
    task: "earlier session work",
    cwd: "/tmp",
    parentSessionId: "earlier-parent-session",
    promptSnapshot: promptSnapshot(),
  });

  const snap = snapshot(state, "parent-session");
  assert.deepEqual(
    snap.running.map((job) => job.id),
    [currentId],
    "an active job carried from an earlier parent session is not listed",
  );

  const services = createProductionServices({ sendMessage() {} }, { cwd: "/tmp" }, state, "parent-session");
  const rejected = services.cancel(foreignId);
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /no longer active in this session/);
  assert.equal(foreign.status, "queued", "the foreign job was not cancelled");
  assert.equal(foreign.abortController.signal.aborted, false);

  const accepted = services.cancel(currentId);
  assert.equal(accepted.ok, true);
  assert.equal(state.background.jobs.get(currentId).status, "aborted");
});

test("manager cancel re-reads the live job and refuses a finished one", () => {
  const currentId = "subagent_33333333-3333-4333-8333-333333333333";
  const state = {
    registry: { definitions: [], invalid: [], errors: [], projectDir: null },
    background: attachDeliveryController(createBackgroundState(), createSubagentDeliveryCore({ pi: { sendMessage() {} } })),
  };
  const job = createQueuedJob({
    state: state.background,
    id: currentId,
    task: "work",
    cwd: "/tmp",
    parentSessionId: "parent-session",
    promptSnapshot: promptSnapshot(),
  });
  job.status = "completed";
  job.details.phase = "completed";

  const services = createProductionServices({ sendMessage() {} }, { cwd: "/tmp" }, state, "parent-session");
  const result = services.cancel(currentId);
  assert.equal(result.ok, false);
  assert.match(result.message, /already finished as completed/);
});

// ─── Invalid and hidden definitions in the definitions list (#333) ──

function invalidEntry() {
  return {
    id: "broken",
    sources: ["/repo/.pi/subagents/broken.yaml"],
    errors: [
      "/repo/.pi/subagents/broken.yaml: line 3: inline comments are not supported — quote the value to keep a literal '#' or move the comment to its own line",
      "/repo/.pi/subagents/broken.yaml: line 4: 'NULL' — null spellings are case-sensitive; write lowercase null or ~",
    ],
  };
}

// Self-made definitions keep these tests independent of the package layer's
// bundled roles, which #334 removes.
function validDefinition(name, overrides = {}) {
  const filePath = `/repo/.pi/subagents/${name}.yaml`;
  return {
    promptVersion: 2,
    name,
    description: `The ${name} role.`,
    inheritParentSystem: true,
    visible: true,
    source: "project",
    filePath,
    fieldSources: {},
    layers: [{ source: "project", filePath, contentHash: "0".repeat(64), patch: { promptVersion: 2, name } }],
    ...overrides,
  };
}

test("invalid definitions stay listed with an error marker beside valid definitions", () => {
  const initial = data({ running: [], session: [], definitions: [validDefinition("worker")], invalid: [invalidEntry()] });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => {});
  manager.handleInput("\x1b[C");
  manager.handleInput("\x1b[C");
  const text = render(manager, 120);

  assert.match(text, /! broken/, "the invalid entry is listed and marked");
  assert.match(text, /● worker/, "valid definitions stay listed beside it");

  const markingTheme = {
    fg(color, text_) { return `⟦${color}⟧${String(text_)}⟦/${color}⟧`; },
    bold(text_) { return String(text_); },
  };
  const marked = new SubagentManager(initial, tui(), markingTheme, keybindings, () => {});
  marked.handleInput("\x1b[C");
  marked.handleInput("\x1b[C");
  const markedInvalid = marked.render(120).filter((line) => line.includes("broken"));
  assert.equal(markedInvalid.length, 1);
  assert.match(markedInvalid[0], /⟦error⟧!⟦\/error⟧/, "the marker carries the error color");
  marked.dispose();

  // Enter explains the invalid selection instead of opening the overlay editor.
  manager.handleInput("\x1b[B");
  manager.handleInput("\r");
  assert.match(render(manager, 120), /'broken' is invalid/);
  assert.doesNotMatch(render(manager, 120), /DEFINITIONS \/ SCOPE/);
  manager.dispose();
});

test("selecting an invalid definition shows its source, every error, and a repair hint", () => {
  const initial = data({ running: [], session: [], definitions: [validDefinition("worker")], invalid: [invalidEntry()] });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => {});
  manager.handleInput("\x1b[C");
  manager.handleInput("\x1b[C");
  manager.handleInput("\x1b[B");
  const text = render(manager, 120);
  assert.match(text, /State: invalid — excluded from delegation/);
  assert.match(text, /Sources:/);
  assert.match(text, /\/repo\/\.pi\/subagents\/broken\.yaml/);
  assert.match(text, /Errors:/);
  assert.match(text, /comments are not supported/, "every error is shown");
  assert.match(text, /spellings are case-sensitive/);
  assert.match(text, /Repair:/);
  manager.dispose();
});

test("hidden definitions keep a neutral dim marker and stay listed", () => {
  const initial = data({
    running: [],
    session: [],
    definitions: [validDefinition("worker"), validDefinition("archived-role", { visible: false })],
  });
  const manager = new SubagentManager(initial, tui(), theme, keybindings, () => {});
  manager.handleInput("\x1b[C");
  manager.handleInput("\x1b[C");
  const text = render(manager, 120);
  assert.match(text, /◦ archived-role/, "hidden definitions remain listed");
  assert.match(text, /● worker/, "visible definitions use the solid marker");
  manager.dispose();

  const markingTheme = {
    fg(color, text_) { return `⟦${color}⟧${String(text_)}⟦/${color}⟧`; },
    bold(text_) { return String(text_); },
  };
  const marked = new SubagentManager(initial, tui(), markingTheme, keybindings, () => {});
  marked.handleInput("\x1b[C");
  marked.handleInput("\x1b[C");
  const hiddenLines = marked.render(120).filter((line) => line.includes("archived-role"));
  assert.equal(hiddenLines.length, 1);
  assert.doesNotMatch(hiddenLines[0], /⟦error⟧/, "the hidden marker carries no hue");
  assert.match(hiddenLines[0], /⟦dim⟧◦⟦\/dim⟧/, "the hidden marker is dim");
  marked.dispose();
});

// ─── Active-run protection for manager history deletion (#413) ─────

function seedPersistedRun(root, id, overrides = {}) {
  process.env.PI_CODING_AGENT_DIR = root;
  const dir = ensureArtifactsDir(id);
  const sessionId = "019f0000-0000-7000-8000-000000000413";
  const details = runDetails({
    id, artifactsDir: dir, sessionFile: join(dir, "session.jsonl"), sessionId,
    promptSnapshot: createPromptSnapshot(), finalText: "done", ...overrides,
  });
  initializeSessionFile({
    id,
    artifactsDir: dir,
    sessionFile: details.sessionFile,
    header: { type: "session", version: 3, id: sessionId, timestamp: new Date(0).toISOString(), cwd: details.cwd },
  });
  writeRunState(dir, details);
  recordParentSessionRun(details.lastParentSessionId, id);
  return { dir, details };
}

function createManagerState() {
  return {
    registry: { definitions: [], invalid: [], errors: [], projectDir: null },
    background: attachDeliveryController(createBackgroundState(), createSubagentDeliveryCore({ pi: { sendMessage() {} }, isIdle: () => false })),
  };
}

test("manager deleteHistory refuses queued, running, and cancelling parent jobs while preserving lease, files, index, claim, and pending", () => {
  const root = join(tmpdir(), `pi-square-manager-delete-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    for (const [index, status] of ["queued", "running", "cancelling"].entries()) {
      const id = `subagent_41300000-0000-4000-8000-00000000000${index + 1}`;
      const { dir, details } = seedPersistedRun(root, id, { phase: "completed" });
      const state = createManagerState();
      const job = createQueuedResumeJob({ state: state.background, details, task: `resume ${status}`, parentSessionId: "parent-session" });
      job.status = status;
      job.details.phase = status;
      const claimResult = state.background.delivery.claim([id]);
      assert.equal(claimResult.ok, true);
      state.background.delivery.enqueue({ id, value: { id, status: "completed", details } });
      assert.equal(state.background.delivery.isClaimed(id), true);
      assert.equal(state.background.delivery.isPending(id), true);

      const services = createProductionServices({ sendMessage() {} }, { cwd: packageRoot }, state, "parent-session");
      const rejected = services.deleteHistory(id);
      assert.equal(rejected.ok, false, `${status} job must be refused`);
      assert.equal(existsSync(join(dir, "run.json")), true, `${status}: run.json preserved`);
      assert.equal(existsSync(details.sessionFile), true, `${status}: session.jsonl preserved`);
      assert.equal(listParentSessionRuns("parent-session").some((item) => item.id === id), true, `${status}: parent index preserved`);
      assert.equal(state.background.delivery.isClaimed(id), true, `${status}: delivery claim preserved`);
      assert.equal(state.background.delivery.isPending(id), true, `${status}: pending result preserved`);
      claimResult.claim.release();
    }

    // Active filesystem lease from another execution path is also refused without clearing claim/pending,
    // and once inactive the history deletes normally.
    const leasedId = "subagent_41300000-0000-4000-8000-000000000009";
    const { dir, details } = seedPersistedRun(root, leasedId, { phase: "running" });
    const state = createManagerState();
    const leaseAttempt = tryAcquireRunLease(leasedId);
    assert.equal(leaseAttempt.acquired, true);
    const leaseBefore = readFileSync(join(dir, ".active"), "utf8");
    const claimResult = state.background.delivery.claim([leasedId]);
    assert.equal(claimResult.ok, true);
    state.background.delivery.enqueue({ id: leasedId, value: { id: leasedId, status: "completed", details } });

    const services = createProductionServices({ sendMessage() {} }, { cwd: packageRoot }, state, "parent-session");
    const refused = services.deleteHistory(leasedId);
    assert.equal(refused.ok, false);
    assert.match(refused.message, /SUBAGENT_ACTIVE/);
    assert.equal(isRunLeaseActive(leasedId), true);
    assert.equal(readFileSync(join(dir, ".active"), "utf8"), leaseBefore);
    assert.equal(existsSync(join(dir, "run.json")), true);
    assert.equal(listParentSessionRuns("parent-session").some((item) => item.id === leasedId), true);
    assert.equal(state.background.delivery.isClaimed(leasedId), true);
    assert.equal(state.background.delivery.isPending(leasedId), true);

    // Release lease so the run is inactive: deletion now succeeds and clears pending delivery.
    leaseAttempt.lease.release();
    const deleted = services.deleteHistory(leasedId);
    assert.equal(deleted.ok, true);
    assert.equal(existsSync(dir), false);
    assert.equal(listParentSessionRuns("parent-session").some((item) => item.id === leasedId), false);
    assert.equal(state.background.delivery.isPending(leasedId), false);
    assert.equal(state.background.delivery.isClaimed(leasedId), false);
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("manager delete confirmation re-checks and refuses a run started after the confirmation screen opened", () => {
  const root = join(tmpdir(), `pi-square-manager-confirm-delete-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    const id = "subagent_41300000-0000-4000-8000-000000000010";
    const { dir, details } = seedPersistedRun(root, id, { phase: "completed" });
    const state = createManagerState();
    const services = createProductionServices({ sendMessage() {} }, { cwd: packageRoot }, state, "parent-session");
    const manager = new SubagentManager(snapshot(state, "parent-session"), tui(), theme, keybindings, () => {}, services);
    manager.focused = true;

    // Open SESSION tab and open the delete confirmation screen while the run is still inactive.
    manager.handleInput("\x1b[C");
    manager.handleInput("d");
    assert.match(render(manager, 100), /SESSION \/ DELETE/);

    // After the confirmation screen opened, the same run is queued/started and claimed in this parent session.
    const job = createQueuedResumeJob({ state: state.background, details, task: "resumed after dialog opened", parentSessionId: "parent-session" });
    const claimResult = state.background.delivery.claim([id]);
    assert.equal(claimResult.ok, true);
    state.background.delivery.enqueue({ id, value: { id, status: "completed", details } });

    manager.handleInput("\r");
    assert.match(render(manager, 100), /queued|active/);
    assert.ok(existsSync(join(dir, "run.json")));
    assert.ok(existsSync(details.sessionFile));
    assert.equal(state.background.delivery.isClaimed(id), true);
    assert.equal(state.background.delivery.isPending(id), true);
    assert.equal(state.background.jobs.get(id), job);

    // The active run can no longer enter the delete review.
    manager.handleInput("\x1b");
    manager.handleInput("d");
    const refusedBeforeConfirm = render(manager, 100);
    assert.match(refusedBeforeConfirm, /\u2717/);
    assert.doesNotMatch(refusedBeforeConfirm, /SESSION \/ DELETE/);
    claimResult.claim.release();
    manager.dispose();
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(root, { recursive: true, force: true });
  }
});

await run();
