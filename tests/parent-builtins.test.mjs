import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.env.NODE_PATH = [join(packageRoot, "node_modules"), process.env.NODE_PATH].filter(Boolean).join(":");
Module._initPaths();
const require = createRequire(import.meta.url);
const { default: jiti } = await import(pathToFileURL(require.resolve("jiti")).href);
const load = jiti(import.meta.url, { moduleCache: false });
const { default: registerParentBuiltins } = await load(join(packageRoot, "src", "anchored-edit", "parent-builtins.ts"));
const { createParentAnchoredWrite } = await load(join(packageRoot, "src", "anchored-edit", "auto-read.ts"));
const { anchoredStoreDir } = await load(join(packageRoot, "src", "anchored-edit", "paths.ts"));
const { loadAnchoredHashStore, PARENT_OWNER } = await load(join(packageRoot, "src", "anchored-edit", "workspace-support.ts"));

const OWN = { path: "/package/src/index.ts", source: "@odradekk/pi-square", scope: "user", origin: "package" };
const EXTERNAL = { path: "/other/extension.ts", source: "other", scope: "user", origin: "top-level" };
const CONFIG_ENABLED = { version: 2, anchoredEditing: { enabled: true, autoRead: true } };

function createHarness(options = {}) {
  const events = new Map();
  const definitions = new Map();
  const registrations = [];
  const notifications = [];
  const activeSnapshots = [];
  let active = [...(options.active ?? ["read", "edit", "write", "bash"])];
  const earlier = new Set(options.earlier ?? []);
  const pi = {
    registerTool(definition) {
      registrations.push(definition.name);
      definitions.set(definition.name, definition);
    },
    on(name, handler) {
      const list = events.get(name) ?? [];
      list.push(handler);
      events.set(name, list);
    },
    getActiveTools() { return [...active]; },
    setActiveTools(names) { active = [...names]; activeSnapshots.push([...names]); },
    getAllTools() {
      const tools = [
        { name: "web_search", sourceInfo: OWN },
        { name: "todo", sourceInfo: OWN },
      ];
      for (const name of definitions.keys()) {
        tools.push({ name, sourceInfo: earlier.has(name) ? EXTERNAL : OWN });
      }
      return tools;
    },
  };
  let available = [];
  const config = options.config ?? CONFIG_ENABLED;
  const parentWrite = createParentAnchoredWrite(() => config);
  registerParentBuiltins(pi, () => config, (value) => available.push(value), parentWrite);
  return {
    pi,
    events,
    definitions,
    registrations,
    notifications,
    activeSnapshots,
    parentWrite,
    get active() { return active; },
    get available() { return available; },
  };
}

function makeContext(cwd, sessionDir, overrides = {}) {
  return {
    cwd,
    mode: "tui",
    hasUI: overrides.hasUI ?? true,
    isProjectTrusted: () => true,
    model: { provider: "test", id: "test", input: ["text", "image"] },
    sessionManager: { getSessionDir: () => sessionDir, getBranch: () => [] },
    ui: { notify(...args) { (overrides.notifications ?? []).push(args); } },
    ...overrides,
  };
}

async function emitSessionStart(harness, ctx) {
  for (const handler of harness.events.get("session_start") ?? []) {
    await handler({ type: "session_start", reason: "test" }, ctx);
  }
}

async function withFixture(fn) {
  const root = mkdtempSync(join(tmpdir(), "pi-square-parent-builtins-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "workspace");
  const sessionDir = join(root, "session");
  mkdirSync(join(agentDir, "config"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(cwd, "sample.txt"), "first\nsecond\n", "utf8");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    await fn({ root, agentDir, cwd, sessionDir });
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
}


function lockAreaOf(sessionDir, cwd) {
  return join(anchoredStoreDir(sessionDir, realpathSync(cwd)), "locks");
}

function lockEntriesOf(sessionDir, cwd) {
  try {
    return readdirSync(lockAreaOf(sessionDir, cwd));
  } catch {
    return [];
  }
}

async function servedStateOf(sessionDir, cwd, target, content) {
  const store = await loadAnchoredHashStore(anchoredStoreDir(sessionDir, realpathSync(cwd)), PARENT_OWNER);
  try {
    return store.getServedState(realpathSync(target), content);
  } finally {
    store.release();
  }
}

function textOf(result) {
  return result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

function pngOfWidth(width) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typeAndData));
    return Buffer.concat([length, typeAndData, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const scanline = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(scanline)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test("anchored enabled registers read and write with native renderers and removes edit", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const harness = createHarness();
    const notifications = [];
    const ctx = makeContext(cwd, sessionDir, { notifications });
    await emitSessionStart(harness, ctx);

    assert.deepEqual(harness.registrations, ["read", "write"]);
    assert.deepEqual([...harness.available], [false, true]);
    assert.deepEqual(harness.active, ["read", "write", "bash"], "baseline restore removes edit");
    assert.deepEqual(harness.activeSnapshots.at(-1), ["read", "write", "bash"]);
    assert.ok(existsSync(join(sessionDir, "anchored-edit")), "session anchor store is initialized");
    assert.equal(notifications.length, 0);

    const factoryRead = createReadToolDefinition(cwd);
    const read = harness.definitions.get("read");
    assert.equal(typeof read.renderCall, "function", "read keeps Pi native call renderer");
    assert.equal(typeof read.renderResult, "function", "read keeps Pi native result renderer");
    assert.equal(read.renderShell, undefined, "read keeps the native render shell");
    assert.deepEqual(read.parameters, factoryRead.parameters);
    const write = harness.definitions.get("write");
    assert.equal(typeof write.renderCall, "function");
    assert.equal(typeof write.renderResult, "function");

    const result = await read.execute("pb:read", { path: "sample.txt" }, undefined, undefined, ctx);
    assert.match(textOf(result), /^[A-Za-z0-9]{3}│first$/m, "anchored read transforms model content");
  });
});

test("anchored disabled registers plain factory read/write and restores the baseline", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const harness = createHarness({ config: { version: 2, anchoredEditing: { enabled: false, autoRead: true } } });
    const ctx = makeContext(cwd, sessionDir, { notifications: [] });
    await emitSessionStart(harness, ctx);

    assert.deepEqual(harness.registrations, ["read", "write"]);
    assert.deepEqual([...harness.available], [false, false]);
    assert.deepEqual(harness.active, ["read", "edit", "write", "bash"], "baseline restored exactly");
    assert.ok(!existsSync(join(sessionDir, "anchored-edit")), "store is not initialized while disabled");

    const result = await harness.definitions.get("read").execute(
      "pb:read-disabled",
      { path: "sample.txt" },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(textOf(result), "first\nsecond\n", "plain read returns factory content");
  });
});

test("a later session with anchored editing disabled restores plain read and the active baseline", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const events = new Map();
    const definitions = new Map();
    const available = [];
    let active = ["read", "edit", "write", "bash"];
    const mutableConfig = { version: 2, anchoredEditing: { enabled: true, autoRead: true } };
    const pi = {
      registerTool(definition) { definitions.set(definition.name, definition); },
      on(name, handler) {
        const list = events.get(name) ?? [];
        list.push(handler);
        events.set(name, list);
      },
      getActiveTools() { return [...active]; },
      setActiveTools(names) { active = [...names]; },
      getAllTools() {
        return [
          { name: "web_search", sourceInfo: OWN },
          { name: "todo", sourceInfo: OWN },
          ...[...definitions.keys()].map((name) => ({ name, sourceInfo: OWN })),
        ];
      },
    };
    const parentWrite = createParentAnchoredWrite(() => mutableConfig);
    registerParentBuiltins(pi, () => mutableConfig, (value) => available.push(value), parentWrite);
    const ctx = makeContext(cwd, sessionDir, { notifications: [] });
    for (const handler of events.get("session_start") ?? []) await handler({}, ctx);
    assert.deepEqual(active, ["read", "write", "bash"]);
    assert.equal(available.at(-1), true);

    mutableConfig.anchoredEditing = { enabled: false, autoRead: true };
    for (const handler of events.get("session_start") ?? []) await handler({}, ctx);
    assert.deepEqual(active, ["read", "edit", "write", "bash"], "disabled reload restores the captured baseline");
    assert.equal(available.at(-1), false);
    const result = await definitions.get("read").execute("pb:reload-read", { path: "sample.txt" }, undefined, undefined, ctx);
    assert.equal(textOf(result), "first\nsecond\n", "reload re-registers a plain read definition");
  });
});

test("active-tool baseline is captured once and reused across reloads", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const harness = createHarness();
    const ctx = makeContext(cwd, sessionDir, { notifications: [] });
    await emitSessionStart(harness, ctx);
    assert.deepEqual(harness.activeSnapshots, [["read", "write", "bash"]]);
    // Another module adds an unowned active tool after the baseline capture.
    harness.pi.setActiveTools([...harness.active, "owned_reader"]);
    harness.activeSnapshots.length = 0;
    await emitSessionStart(harness, ctx);
    assert.deepEqual(harness.activeSnapshots.at(-1), ["read", "write", "bash"], "baseline restore uses the captured baseline");
  });
});

test("built-in ownership conflicts gate the anchored read surface", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const notifications = [];
    const harness = createHarness({ earlier: ["read"] });
    const ctx = makeContext(cwd, sessionDir, { notifications });
    await emitSessionStart(harness, ctx);
    assert.deepEqual([...harness.available], [false, false]);
    assert.deepEqual(harness.active, ["read", "edit", "write", "bash"], "edit stays active when read ownership lost");
    assert.equal(notifications.length, 1);
    assert.match(notifications[0][0], /ownership conflict: read/);
    assert.equal(notifications[0][1], "warning");

    const target = join(cwd, "plain-read-conflict.txt");
    writeFileSync(target, "before\n", "utf8");
    const result = await harness.definitions.get("write").execute(
      "pb:write-read-conflict",
      { path: "plain-read-conflict.txt", content: "after\n" },
      undefined,
      undefined,
      ctx,
    );
    assert.match(textOf(result), /Successfully wrote/);
    assert.equal(readFileSync(target, "utf8"), "after\n");
    assert.deepEqual(lockEntriesOf(sessionDir, cwd), [], "plain native write leaves no anchored lock");
    assert.equal(await servedStateOf(sessionDir, cwd, target, "after\n"), undefined, "plain native write publishes no served rows");
    assert.equal(harness.parentWrite.current()?.takeOutcome("pb:write-read-conflict"), undefined, "plain native write records no anchored outcome");
  });
});

test("write ownership conflict keeps read available but leaves the write seam inactive", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const notifications = [];
    const harness = createHarness({ earlier: ["write"] });
    const ctx = makeContext(cwd, sessionDir, { notifications });
    await emitSessionStart(harness, ctx);
    assert.deepEqual([...harness.available], [false, true], "read surface stays available");
    assert.deepEqual(harness.active, ["read", "write", "bash"]);
    assert.equal(notifications.length, 1);
    assert.match(notifications[0][0], /ownership conflict: write/);

    const write = harness.definitions.get("write");
    const result = await write.execute("pb:write-conflict", { path: "written.txt", content: "x\n" }, undefined, undefined, ctx);
    assert.match(textOf(result), /Successfully wrote/);
    assert.equal(readFileSync(join(cwd, "written.txt"), "utf8"), "x\n");
    assert.deepEqual(lockEntriesOf(sessionDir, cwd), [], "inactive write seam leaves no anchored lock");
    assert.equal(
      await servedStateOf(sessionDir, cwd, join(cwd, "written.txt"), "x\n"),
      undefined,
      "inactive write seam publishes no served rows",
    );
    assert.equal(harness.parentWrite.current()?.takeOutcome("pb:write-conflict"), undefined, "inactive write seam records no anchored outcome");
  });
});

test("available write seam records an anchored outcome", async () => {
  await withFixture(async ({ cwd, sessionDir }) => {
    const harness = createHarness();
    const ctx = makeContext(cwd, sessionDir, { notifications: [] });
    await emitSessionStart(harness, ctx);
    const result = await harness.definitions.get("write").execute(
      "pb:write-active",
      { path: "written.txt", content: "x\n" },
      undefined,
      undefined,
      ctx,
    );
    assert.match(textOf(result), /Successfully wrote/);
    const outcome = harness.parentWrite.current()?.takeOutcome("pb:write-active");
    assert.ok(outcome, "available write seam records its outcome");
    assert.equal(outcome.canonicalPath, join(cwd, "written.txt"));
    const lookup = await servedStateOf(sessionDir, cwd, join(cwd, "written.txt"), "x\n");
    assert.ok(lookup !== undefined && "served" in lookup, "available write seam publishes served rows");
    assert.deepEqual(lockEntriesOf(sessionDir, cwd), [], "available write seam releases its lock");
  });
});

test("invalid Pi settings skip the read override and notify a warning", async () => {
  await withFixture(async ({ agentDir, cwd, sessionDir }) => {
    writeFileSync(join(agentDir, "settings.json"), "{ invalid-json", { mode: 0o600 });
    const notifications = [];
    const harness = createHarness();
    const ctx = makeContext(cwd, sessionDir, { notifications });
    await emitSessionStart(harness, ctx);
    assert.deepEqual(harness.registrations, ["write"], "read override is blocked while write stays registered");
    assert.deepEqual([...harness.available], [false, false]);
    assert.deepEqual(harness.active, ["read", "edit", "write", "bash"]);
    assert.equal(notifications.length, 1);
    assert.match(notifications[0][0], /settings invalid; anchored read override blocked/);
    assert.equal(notifications[0][1], "warning");
  });
});

test("store initialization failure gates the anchored surface and notifies", async () => {
  await withFixture(async ({ root, cwd }) => {
    const blockedSession = join(root, "blocked-session");
    writeFileSync(blockedSession, "not a directory", "utf8");
    const notifications = [];
    const harness = createHarness();
    const ctx = makeContext(cwd, blockedSession, { notifications });
    await emitSessionStart(harness, ctx);
    assert.deepEqual(harness.registrations, ["read", "write"], "plain definitions are still registered");
    assert.deepEqual([...harness.available], [false, false]);
    assert.deepEqual(harness.active, ["read", "edit", "write", "bash"]);
    assert.equal(notifications.length, 1);
    assert.match(notifications[0][0], /Anchored read store unavailable/);
  });
});

test("images.autoResize setting passes through to the read factory", async () => {
  await withFixture(async ({ agentDir, cwd, sessionDir }) => {
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ images: { autoResize: false } }), { mode: 0o600 });
    const image = pngOfWidth(2001);
    writeFileSync(join(cwd, "wide.png"), image);
    const harness = createHarness();
    const ctx = makeContext(cwd, sessionDir, { notifications: [] });
    await emitSessionStart(harness, ctx);
    const result = await harness.definitions.get("read").execute(
      "pb:read-image",
      { path: "wide.png" },
      undefined,
      undefined,
      ctx,
    );
    assert.ok(result.content.some((part) => part.type === "image"), "image attachment is preserved");
    const imagePart = result.content.find((part) => part.type === "image");
    assert.equal(imagePart.data, image.toString("base64"), "autoResize=false preserves original image bytes");
    assert.doesNotMatch(textOf(result), /displayed at/);
  });
});

let failures = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL: ${name} — ${error instanceof Error ? error.stack : String(error)}`);
  }
}
console.log(`\n${tests.length} tests, ${failures} failed`);
if (failures > 0) process.exit(1);
