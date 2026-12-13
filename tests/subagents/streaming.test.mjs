import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import jiti from "jiti";

const packageRoot = resolve(import.meta.dirname, "..", "..");
const load = jiti(import.meta.url, { moduleCache: false });
const { __testables } = await load(join(packageRoot, "src", "subagents", "session.ts"));
const { promptSession } = __testables;

function makeDetails(artifactsDir, overrides = {}) {
  const id = `subagent_${randomUUID()}`;
  return {
    version: 4,
    id,
    operation: "delegate",
    artifactsDir,
    sessionFile: join(artifactsDir, "session.jsonl"),
    sessionId: randomUUID(),
    originParentSessionId: "parent-session",
    lastParentSessionId: "parent-session",
    promptSnapshot: {
      version: 3,
      system: "test system",
      manifest: {
        contractVersion: 3,
        governanceVersion: 1,
        inheritParentSystem: true,
        effectiveSystemHash: "hash",
        governanceHash: "hash",
        contextCount: 0,
        fieldSources: {},
        sourceFiles: [],
      },
    },
    phase: "running",
    agent: { promptVersion: 2, name: "worker", effort: "high", inheritParentSystem: true },
    task: "Stream a bounded answer.",
    cwd: "/tmp/project",
    model: "provider/model",
    startedAt: Date.now(),
    finalText: "",
    retries: 0,
    toolErrors: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    timeline: [],
    ...overrides,
  };
}

// `history` is the native message array the child session already holds
// before this run prompts (a same-ID resume reopens the earlier task's
// messages); the script appends the run's own messages to it.
function createSession(script, history = []) {
  let subscriber;
  const session = {
    state: { messages: [...history] },
    agent: { abort() {} },
    subscribe(fn) {
      subscriber = fn;
      return () => { subscriber = undefined; };
    },
    async prompt() {
      await script((event) => subscriber?.(event), session);
    },
    dispose() {},
  };
  return session;
}

{
  // The background lifecycle consumes per-event detail snapshots: tool calls
  // publish immediately with the sanitized timeline entry, and the terminal
  // result carries the completed assistant text.
  const artifactsDir = mkdtempSync(join(tmpdir(), "pi-square-subagent-stream-"));
  const details = makeDetails(artifactsDir);
  const updates = [];
  const session = createSession(async (emit, current) => {
    emit({ type: "agent_start" });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "streamed but not observed" } });
    emit({ type: "tool_execution_start", toolName: "grep", args: { pattern: "needle", path: "." } });
    emit({
      type: "tool_execution_end",
      toolName: "grep",
      isError: false,
      result: { content: [{ type: "text", text: "1 match" }] },
    });
    emit({ type: "tool_execution_start", toolName: "web_search", args: { queries: ["installation guide"], secret: "private" } });
    emit({ type: "tool_execution_end", toolName: "web_search", isError: false, result: { content: [{ type: "text", text: "SECRET SEARCH RESULT" }] } });

    const message = {
      role: "assistant",
      content: [{ type: "text", text: "# Final\n\nComplete answer." }],
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, cost: { total: 0.0001 } },
      model: { provider: "provider", id: "model" },
      stopReason: "stop",
    };
    current.state.messages = [message];
    emit({ type: "message_end", message });
    emit({ type: "agent_end" });
  });

  const returned = await promptSession({
    session,
    prompt: "test prompt",
    details,
    definitionName: "worker",
    onUpdate(published) {
      updates.push({ at: Date.now(), details: published });
    },
  });

  const toolStart = updates.find(({ details: published }) => published.timeline.some((item) => item.kind === "tool" && item.phase === "start"));
  const toolEnd = updates.find(({ details: published }) => published.timeline.some((item) => item.kind === "tool" && item.phase === "end"));
  assert.ok(toolStart, "tool start should publish immediately");
  assert.ok(toolEnd, "tool end should publish immediately");

  assert.equal(returned.details.phase, "completed");
  const toolStarts = returned.details.timeline.filter((item) => item.kind === "tool" && item.phase === "start").map((item) => item.text);
  assert.deepEqual(toolStarts, [
    "grep /needle/ in .",
    "web_search 1 query: installation guide",
  ]);
  assert.doesNotMatch(toolStarts.join("\n"), /password|token|private|SECRET/);
  assert.equal(returned.details.finalText, "# Final\n\nComplete answer.");
  // Each published snapshot is a detached clone, so the job mirror never
  // mutates together with the still-running record.
  assert.notEqual(toolStart.details.timeline, returned.details.timeline);

  const persisted = JSON.parse(readFileSync(join(artifactsDir, "run.json"), "utf8"));
  assert.equal(persisted.phase, "completed");
  assert.equal(persisted.finalText, "# Final\n\nComplete answer.");
  rmSync(artifactsDir, { recursive: true, force: true });
}

const MODEL = { provider: "provider", id: "model" };
const USAGE = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
const text = (value) => ({ type: "text", text: value });
const assistant = (content, stopReason) => ({ role: "assistant", content, usage: USAGE, model: MODEL, stopReason });

// The progress shape #413.2 describes: a nonempty narration plus a read call.
const PROGRESS = assistant([text("I will check."), { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/index.ts" } }], "toolUse");
const READ_RESULT = { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [text("export {}")], isError: false };
function emitProgress(emit) {
  emit({ type: "message_end", message: PROGRESS });
  emit({ type: "tool_execution_start", toolName: "read", args: { path: "src/index.ts" } });
  emit({ type: "tool_execution_end", toolName: "read", isError: false, result: { content: [text("export {}")] } });
}

// What a same-ID resume finds in the native session before it prompts.
const HISTORY = [
  { role: "user", content: [text("first task")] },
  assistant([text("previous answer")], "stop"),
];

const answer = assistant([text("current answer")], "stop");
const empty = assistant([], "stop");
for (const { progress, reply, history, missed, expected, phase } of [
  { progress: true, reply: empty, expected: "", phase: "failed" },
  { progress: true, reply: answer, expected: "current answer", phase: "completed" },
  { progress: true, expected: "", phase: "failed" },
  { history: HISTORY, reply: empty, expected: "", phase: "failed" },
  { history: HISTORY, expected: "", phase: "failed" },
  { history: HISTORY, reply: answer, missed: true, expected: "current answer", phase: "failed" },
]) {
  const artifactsDir = mkdtempSync(join(tmpdir(), "pi-square-subagent-final-"));
  try {
    const details = makeDetails(artifactsDir, { operation: history ? "resume" : "delegate" });
    const session = createSession(async (emit, current) => {
      emit({ type: "agent_start" });
      current.state.messages.push({ role: "user", content: [text("current task")] });
      if (progress) {
        emitProgress(emit);
        current.state.messages.push(PROGRESS, READ_RESULT);
      }
      if (!reply) return;
      current.state.messages.push(reply);
      if (missed) return; // Only the persisted reply is available for recovery.
      emit({ type: "message_end", message: reply });
      emit({ type: "agent_end" });
    }, history);
    const result = await promptSession({ session, prompt: "current task", details });
    assert.equal(result.details.phase, phase);
    assert.equal(result.details.finalText, expected);
    assert.equal(result.details.salvagedFinalText, missed ? expected : undefined);
    assert.doesNotMatch(result.details.rawSessionOutput ?? "", /previous answer/);
    if (progress) assert.ok(result.details.timeline.some((item) => item.text === "I will check."));
    const persisted = JSON.parse(readFileSync(join(artifactsDir, "run.json"), "utf8"));
    assert.equal(persisted.phase, phase);
    assert.equal(persisted.finalText, expected);
  } finally {
    rmSync(artifactsDir, { recursive: true, force: true });
  }
}

{
  const artifactsDir = mkdtempSync(join(tmpdir(), "pi-square-subagent-stream-error-"));
  const details = makeDetails(artifactsDir);
  const updates = [];
  const session = createSession(async (emit) => {
    emit({ type: "agent_start" });
    throw new Error("controlled session failure");
  });

  const returned = await promptSession({
    session,
    prompt: "test failure",
    details,
    onUpdate(published) { updates.push(published); },
  });
  assert.equal(returned.details.phase, "failed");
  assert.match(returned.details.error, /controlled session failure/);
  assert.ok(updates.length >= 1, "progress before the failure was published");
  rmSync(artifactsDir, { recursive: true, force: true });
}

{
  const artifactsDir = mkdtempSync(join(tmpdir(), "pi-square-subagent-stream-initial-update-error-"));
  const details = makeDetails(artifactsDir);
  let disposeCount = 0;
  let promptCount = 0;
  const session = createSession(async () => { promptCount += 1; });
  session.dispose = () => { disposeCount += 1; };

  await assert.rejects(
    () => promptSession({
      session,
      prompt: "must not start",
      details,
      onUpdate() { throw new Error("initial update failed"); },
    }),
    /initial update failed/,
  );

  assert.equal(promptCount, 0, "a failed initial update must stop before prompting");
  assert.equal(disposeCount, 1, "a failed initial update must still dispose the child session exactly once");
  rmSync(artifactsDir, { recursive: true, force: true });
}

console.log("subagent background detail mirroring: event-bounded and terminal-safe");
