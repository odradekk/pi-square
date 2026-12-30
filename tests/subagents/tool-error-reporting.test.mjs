import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import jiti from "jiti";
import { Type } from "typebox";
import { createPromptSnapshot } from "./lib/test-helpers.mjs";

const load = jiti(import.meta.url);
const { registerSubagentTool } = await load("../../src/subagents/tool.ts");
const { createSubagentId } = await load("../../src/subagents/artifacts.ts");
const { attachDeliveryController, createBackgroundState, createQueuedJob, notifyBackgroundChange } =
  await load("../../src/subagents/background.ts");
const { createSubagentDeliveryCore } = await load("../../src/subagents/delivery.ts");

// Pi 0.84.2 ignores isError returned by execute(). Exercise both the native
// execution event and the actual toolResult handed to the next model turn.
const root = mkdtempSync(join(tmpdir(), "pi-square-tool-error-loop-"));
const cwd = join(root, "workspace");
mkdirSync(cwd);
const previous = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = root;
const sessionManager = SessionManager.inMemory();
const background = createBackgroundState();
const state = { background, registry: { definitions: [] } };
const settingsManager = SettingsManager.inMemory({});
const faux = fauxProvider();
const resourceLoader = new DefaultResourceLoader({
  cwd, agentDir: root, settingsManager, noExtensions: true, noSkills: true,
  noPromptTemplates: true, noThemes: true, noContextFiles: true,
  extensionFactories: [(pi) => {
    attachDeliveryController(background, createSubagentDeliveryCore({
      pi, isIdle: () => false, notify: () => notifyBackgroundChange(background),
    }));
    registerSubagentTool(pi, state);
    pi.registerTool({
      name: "other_tool", label: "Other", description: "Unrelated result shape",
      parameters: Type.Object({}, { additionalProperties: false }),
      async execute() { return { content: [], details: { status: "error" } }; },
    });
  }],
});

function child(status) {
  const id = createSubagentId();
  const job = createQueuedJob({
    id, state: background, cwd, task: "test", parentSessionId: sessionManager.getSessionId(),
    promptSnapshot: createPromptSnapshot(),
  });
  if (status !== "queued") {
    job.status = job.details.phase = status;
    if (status === "completed") job.details.finalText = "sibling output";
    else job.details.error = "child failed";
    background.delivery.enqueue({ id, value: { id, status, details: job.details } });
  }
  return id;
}

let session;
try {
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, "auth.json"), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  await resourceLoader.reload();
  ({ session } = await createAgentSession({
    cwd, agentDir: root, modelRuntime, model: faux.getModel(), thinkingLevel: "off",
    noTools: "builtin", resourceLoader, settingsManager, sessionManager,
  }));
  const ends = new Map();
  session.subscribe((event) => {
    if (event.type === "tool_execution_end") ends.set(event.toolCallId, event);
  });
  const unknown = createSubagentId();
  const queued = child("queued");
  const failed = child("failed");
  const rejected = [
    ["delegate_subagent", { task: "audit", agent: "missing" }, "UNKNOWN_AGENT"],
    ["resume_subagent", { id: unknown, task: "continue" }, "SESSION_HISTORY_UNAVAILABLE"],
    ["wait_subagent", { ids: [unknown] }, "SUBAGENT_NOT_FOUND"],
    ["abort_subagent", { ids: [unknown] }, "SUBAGENT_NOT_FOUND"],
  ];
  faux.setResponses([
    fauxAssistantMessage([
      ...rejected.map(([name, args]) => fauxToolCall(name, args, { id: name })),
      fauxToolCall("wait_subagent", { ids: [child("completed"), failed] }, { id: "failed" }),
      // Claim the queued child before its parallel sibling cancels it.
      fauxToolCall("wait_subagent", { ids: [child("completed"), queued] }, { id: "aborted" }),
      fauxToolCall("abort_subagent", { ids: [queued, failed] }, { id: "cancel" }),
      fauxToolCall("wait_subagent", { ids: [child("completed")] }, { id: "ok" }),
      fauxToolCall("other_tool", {}, { id: "unrelated" }),
    ], { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  await session.prompt("exercise tool results");

  function check(id, isError) {
    const end = ends.get(id);
    const msg = session.state.messages.find((m) => m.role === "toolResult" && m.toolCallId === id);
    assert.equal(end?.isError, isError, `tool_execution_end: ${id}`);
    assert.equal(msg?.isError, isError, `toolResult: ${id}`);
    assert.deepEqual(msg.content, end.result.content);
    assert.deepEqual(msg.details, end.result.details);
    return msg;
  }
  for (const [name, , code] of rejected) assert.equal(check(name, true).details.error.code, code);
  for (const status of ["failed", "aborted"]) {
    const msg = check(status, true);
    assert.deepEqual(msg.details.results.map((r) => r.status), ["completed", status]);
    assert.match(msg.content[0].text, /sibling output/);
  }
  assert.equal(check("cancel", false).details.results[0].abortApplied, true);
  check("ok", false);
  check("unrelated", false);
  console.log("Pi native subagent tool errors and mixed wait results passed");
} finally {
  session?.dispose();
  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previous;
  rmSync(root, { recursive: true, force: true });
}
