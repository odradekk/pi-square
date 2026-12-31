import assert from "node:assert/strict";
import { resolve } from "node:path";
import jiti from "jiti";

const packageRoot = resolve(import.meta.dirname, "..", "..");
const load = jiti(import.meta.url, { moduleCache: false });
const { default: registerShellTools } = await load(resolve(packageRoot, "src", "shell", "index.ts"));

function createPi(active = []) {
  const tools = new Map();
  const events = new Map();
  const activeSnapshots = [];
  const pi = {
    registerTool(definition) { tools.set(definition.name, definition); },
    on(name, handler) {
      const handlers = events.get(name) ?? [];
      handlers.push(handler);
      events.set(name, handlers);
    },
    getActiveTools() { return [...active]; },
    setActiveTools(names) { active = [...names]; activeSnapshots.push([...names]); },
  };
  return { pi, tools, events, activeSnapshots, get active() { return active; } };
}

async function emit(runtime, name, event, ctx = {}) {
  let result;
  for (const handler of runtime.events.get(name) ?? []) {
    const next = await handler(event, ctx);
    if (next !== undefined) result = next;
  }
  return result;
}

{
  const runtime = createPi(["read", "bash", "pwsh"]);
  registerShellTools(runtime.pi, {
    platform: "win32",
    createPwshDefinition: () => ({ name: "pwsh", execute() {} }),
    probePwsh: async () => ({ available: true, binary: { name: "pwsh", flavor: "pwsh", version: "7.6.0" } }),
  });
  assert.deepEqual([...runtime.tools.keys()], ["pwsh"]);
  await emit(runtime, "session_start", { reason: "startup" }, { cwd: "C:\\work", hasUI: false });
  assert.deepEqual(runtime.active, ["read", "pwsh"]);
  assert.deepEqual(
    await emit(runtime, "tool_call", { toolName: "bash", input: { command: "echo no" } }),
    { block: true, reason: "bash is unavailable on Windows; use pwsh instead" },
  );
}

{
  const notifications = [];
  const runtime = createPi(["read", "bash", "pwsh"]);
  registerShellTools(runtime.pi, {
    platform: "win32",
    createPwshDefinition: () => ({ name: "pwsh", execute() {} }),
    probePwsh: async () => ({
      available: false,
      binary: null,
      reason: "not installed; api_key=pwsh-secret\x1b]0;owned\x07",
    }),
  });
  await emit(runtime, "session_start", { reason: "startup" }, {
    cwd: "C:\\work",
    hasUI: true,
    ui: { notify(message, level) { notifications.push({ message, level }); } },
  });
  assert.deepEqual(notifications, [{ message: "pwsh unavailable: not installed; api_key=[REDACTED]", level: "warning" }]);
  assert.deepEqual(runtime.active, ["read", "pwsh"]);
}

{
  const runtime = createPi(["read", "bash"]);
  registerShellTools(runtime.pi, { platform: "linux" });
  assert.deepEqual([...runtime.tools.keys()], []);
  await emit(runtime, "session_start", { reason: "startup" }, { cwd: "/work", hasUI: false });
  assert.deepEqual([...runtime.tools.keys()], [], "non-Windows bash stays Pi-native and is not registered by pi-square");
  assert.equal(runtime.activeSnapshots.length, 0);
  assert.deepEqual(
    await emit(runtime, "tool_call", { toolName: "pwsh", input: { command: "Write-Host no" } }),
    { block: true, reason: "pwsh is available only on Windows; use bash instead" },
  );
}

console.log("shell platform policy tests: OK");
