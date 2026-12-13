import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { getAgentDir as getSdkAgentDir } from "@earendil-works/pi-coding-agent";
import jiti from "jiti";
import { createPromptSnapshot, run, test, waitFor } from "./lib/test-helpers.mjs";

const packageRoot = resolve(import.meta.dirname, "..", "..");
const jitiPath = resolve(packageRoot, "node_modules", "jiti", "lib", "jiti.mjs");
const load = jiti(import.meta.url, { moduleCache: false });
const { subagentsStateRoot } = await load(join(packageRoot, "src", "subagents", "agent-paths.ts"));
const artifacts = await load(join(packageRoot, "src", "subagents", "artifacts.ts"));
const { isRunLeaseActive, tryAcquireRunLease } = await load(join(packageRoot, "src", "subagents", "lease.ts"));
const {
  artifactsDirFor,
  createSubagentId,
  deleteParentSessionRun,
  ensureArtifactsDir,
  initializeSessionFile,
  isValidSubagentId,
  listParentSessionRuns,
  listRunDirs,
  readRunState,
  recordParentSessionRun,
  resolveChildSessionFile,
  tryReadRunState,
  validateRunArtifacts,
  writeRunState,
} = artifacts;
const {
  withTransientFsRetries,
  fsRetryCount,
  resolveDirectRegularSessionFile,
} = artifacts.__testables;

const ID = "subagent_00000000-0000-4000-8000-000000000001";
const SESSION_ID = "019f0000-0000-7000-8000-000000000001";

function makeTempRoot() {
  return join(tmpdir(), `pi-square-artifacts-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

function details(root, overrides = {}) {
  const artifactsDir = join(root, "state", "subagents", ID);
  return {
    version: 4,
    id: ID,
    operation: "delegate",
    artifactsDir,
    sessionFile: join(artifactsDir, "session.jsonl"),
    sessionId: SESSION_ID,
    originParentSessionId: "parent-session",
    lastParentSessionId: "parent-session",
    promptSnapshot: createPromptSnapshot(),
    phase: "running",
    task: "task",
    cwd: "/tmp/project",
    startedAt: 1,
    finalText: "",
    retries: 0,
    toolErrors: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 },
    timeline: [],
    ...overrides,
  };
}

function createValidArtifacts(root, overrides = {}) {
  process.env.PI_CODING_AGENT_DIR = root;
  const dir = ensureArtifactsDir(ID);
  const value = details(root, overrides);
  initializeSessionFile({
    id: ID,
    artifactsDir: dir,
    sessionFile: value.sessionFile,
    header: { type: "session", version: 3, id: SESSION_ID, timestamp: new Date(0).toISOString(), cwd: value.cwd },
  });
  writeRunState(dir, value);
  return { dir, value };
}

test("new public IDs use the UUID namespace and old IDs are invalid", () => {
  assert.equal(isValidSubagentId(createSubagentId()), true);
  assert.equal(isValidSubagentId(ID), true);
  assert.equal(isValidSubagentId("subagent_1717945200000_001"), false);
});

test("artifactsDirFor returns <agentDir>/state/subagents/<id>", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  assert.equal(artifactsDirFor(ID), resolve(root, "state", "subagents", ID));
});

test("writeRunState and readRunState round trip version 4 details", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    const dir = ensureArtifactsDir(ID);
    const original = details(root, { finalText: "hello" });
    writeRunState(dir, original);
    assert.deepEqual(readRunState(dir), original);
    assert.equal(existsSync(join(dir, "run.json.tmp")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("old run-state versions are rejected", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    const dir = ensureArtifactsDir(ID);
    writeFileSync(join(dir, "run.json"), JSON.stringify({ ...details(root), version: 1 }), "utf8");
    assert.throws(() => readRunState(dir), /unsupported format version/);
    assert.equal(tryReadRunState(dir), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parent-session index lists only owned V4 runs and supports confirmed deletion", () => {
  const root = makeTempRoot();
  try {
    const { dir } = createValidArtifacts(root);
    recordParentSessionRun("parent-session", ID);
    assert.deepEqual(listParentSessionRuns("different-parent"), []);
    assert.deepEqual(listParentSessionRuns("parent-session").map((item) => item.id), [ID]);
    assert.throws(() => deleteParentSessionRun("different-parent", ID), /SUBAGENT_NOT_FOUND/);
    deleteParentSessionRun("parent-session", ID);
    assert.equal(existsSync(dir), false);
    assert.deepEqual(listParentSessionRuns("parent-session"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("initializeSessionFile creates a native header and rejects a conflicting one", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    const dir = ensureArtifactsDir(ID);
    const file = join(dir, "session.jsonl");
    const header = { type: "session", version: 3, id: SESSION_ID, timestamp: new Date(0).toISOString(), cwd: root };
    initializeSessionFile({ id: ID, artifactsDir: dir, sessionFile: file, header });
    const first = readFileSync(file, "utf8");
    assert.throws(
      () => initializeSessionFile({ id: ID, artifactsDir: dir, sessionFile: file, header: { ...header, id: "other" } }),
      /PERSISTENCE_FAILED/,
    );
    assert.equal(readFileSync(file, "utf8"), first);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("validateRunArtifacts accepts a header-only native session", () => {
  const root = makeTempRoot();
  try {
    const { dir } = createValidArtifacts(root);
    const validated = validateRunArtifacts(ID);
    assert.equal(validated.artifactsDir, resolve(dir));
    assert.equal(validated.details.id, ID);
    assert.equal(validated.sessionEntries.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("validateRunArtifacts rejects malformed JSONL without modifying it", () => {
  const root = makeTempRoot();
  try {
    const { value } = createValidArtifacts(root);
    const damaged = `${readFileSync(value.sessionFile, "utf8")}{ broken\n`;
    writeFileSync(value.sessionFile, damaged, "utf8");
    assert.throws(() => validateRunArtifacts(ID), /SESSION_HISTORY_UNAVAILABLE/);
    assert.equal(readFileSync(value.sessionFile, "utf8"), damaged);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("filesystem retry accounting reports actual additional attempts", () => {
  let attempts = 0;
  const value = withTransientFsRetries(() => {
    attempts += 1;
    if (attempts <= 3) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return "ok";
  });
  assert.equal(value, "ok");
  assert.equal(attempts, 4);

  let permanent;
  try {
    withTransientFsRetries(() => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
  } catch (error) {
    permanent = error;
  }
  assert.equal(fsRetryCount(permanent), 0);
});

test("resolveChildSessionFile rejects a symlinked session file, even inside the artifacts directory", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    // A regular file resolves normally.
    const { dir } = createValidArtifacts(root);
    assert.equal(resolveChildSessionFile(ID).sessionFile, join(dir, "session.jsonl"));

    // A symlink pointing to a file inside the same artifacts directory is a
    // rewritten artifact: the boundary rejects it rather than resolving it.
    const inner = join(dir, "inner-target.jsonl");
    writeFileSync(inner, readFileSync(join(dir, "session.jsonl")));
    rmSync(join(dir, "session.jsonl"));
    symlinkSync(inner, join(dir, "session.jsonl"));
    assert.throws(() => resolveChildSessionFile(ID), /missing or invalid/);

    // A symlink pointing outside the directory is rejected the same way.
    const outside = join(root, "outside.jsonl");
    writeFileSync(outside, readFileSync(inner));
    rmSync(join(dir, "session.jsonl"));
    symlinkSync(outside, join(dir, "session.jsonl"));
    assert.throws(() => resolveChildSessionFile(ID), /missing or invalid/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveChildSessionFile rejects non-regular session paths", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    const { dir } = createValidArtifacts(root);
    const sessionFile = join(dir, "session.jsonl");
    rmSync(sessionFile);
    mkdirSync(sessionFile);
    assert.throws(() => resolveChildSessionFile(ID), /missing or invalid/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("session path resolution rejects a file replaced during canonicalization", () => {
  const path = "/artifacts/session.jsonl";
  let observations = 0;
  const regular = { dev: 1, ino: 2, isFile: () => true };
  const replacement = { dev: 1, ino: 3, isFile: () => false };
  assert.throws(
    () => resolveDirectRegularSessionFile(path, "/artifacts", {
      lstat(candidate) {
        assert.equal(candidate, path);
        observations += 1;
        return observations === 1 ? regular : replacement;
      },
      realpath(candidate) {
        assert.equal(candidate, path);
        return "/artifacts/target.jsonl";
      },
    }),
    /changed while resolving/,
  );
  assert.equal(observations, 2);
});

test("session path resolution rejects mutable intermediate path components", () => {
  assert.throws(
    () => resolveDirectRegularSessionFile("/artifacts/link/session.jsonl", "/artifacts", {
      lstat: () => ({ dev: 1, ino: 2, isFile: () => true }),
      realpath: () => "/artifacts/target/session.jsonl",
    }),
    /not directly inside/,
  );
});

test("resume validation maps a session-file identity refusal to SESSION_HISTORY_UNAVAILABLE", () => {
  const root = makeTempRoot();
  try {
    const { value } = createValidArtifacts(root);
    const stable = { dev: 1, ino: 2, size: 3, isFile: () => true };
    const replacement = { dev: 1, ino: 3, size: 3, isFile: () => true };
    let observations = 0;
    let read = false;
    let closed = false;
    assert.throws(
      () => validateRunArtifacts(ID, {
        lstat(candidate) {
          assert.equal(candidate, value.sessionFile);
          observations += 1;
          return observations === 1 ? stable : replacement;
        },
        open(candidate) {
          assert.equal(candidate, value.sessionFile);
          return 7;
        },
        fstat(descriptor) {
          assert.equal(descriptor, 7);
          return stable;
        },
        read() {
          read = true;
          return 0;
        },
        close(descriptor) {
          assert.equal(descriptor, 7);
          closed = true;
        },
      }),
      (error) => {
        assert.equal(error?.info?.code, "SESSION_HISTORY_UNAVAILABLE");
        assert.match(String(error?.info?.cause ?? ""), /changed while opening/);
        return true;
      },
    );
    assert.equal(read, false, "the replacement target is never read");
    assert.equal(closed, true, "the opened descriptor is still closed on refusal");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listRunDirs ignores old-ID directories and sorts valid directories by mtime", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  const newerId = "subagent_00000000-0000-4000-8000-000000000002";
  try {
    const older = ensureArtifactsDir(ID);
    const newer = ensureArtifactsDir(newerId);
    mkdirSync(join(root, "state", "subagents", "subagent_1717945200000_001"), { recursive: true });
    const now = Date.now() / 1000;
    utimesSync(older, now - 100, now - 100);
    utimesSync(newer, now, now);
    assert.deepEqual(listRunDirs(), [newer, older]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteParentSessionRun preserves not-found semantics without leaving an activity lease", () => {
  const root = makeTempRoot();
  process.env.PI_CODING_AGENT_DIR = root;
  try {
    // Missing artifacts directory -> SUBAGENT_NOT_FOUND (not PERSISTENCE_FAILED).
    assert.throws(
      () => deleteParentSessionRun("parent-session", ID),
      (error) => error?.info?.code === "SUBAGENT_NOT_FOUND",
    );

    // Existing directory without run.json -> SUBAGENT_NOT_FOUND, lease released.
    const emptyDir = ensureArtifactsDir(ID);
    assert.throws(
      () => deleteParentSessionRun("parent-session", ID),
      (error) => error?.info?.code === "SUBAGENT_NOT_FOUND",
    );
    assert.equal(existsSync(emptyDir), true);
    assert.equal(existsSync(join(emptyDir, ".active")), false);
    assert.equal(isRunLeaseActive(ID), false);

    // Foreign parent -> SUBAGENT_NOT_FOUND, files + index intact, lease released.
    const { dir } = createValidArtifacts(root);
    recordParentSessionRun("parent-session", ID);
    assert.throws(
      () => deleteParentSessionRun("different-parent", ID),
      (error) => error?.info?.code === "SUBAGENT_NOT_FOUND",
    );
    assert.equal(existsSync(join(dir, "run.json")), true);
    assert.equal(existsSync(join(dir, ".active")), false);
    assert.equal(isRunLeaseActive(ID), false);
    assert.deepEqual(listParentSessionRuns("parent-session").map((item) => item.id), [ID]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteParentSessionRun refuses cross-process active runs and reclaims dead leases", async () => {
  const root = makeTempRoot();
  const childScript = join(tmpdir(), `pi-square-delete-lease-child-${process.pid}-${Date.now()}.mjs`);
  writeFileSync(childScript, `
import jiti from ${JSON.stringify(jitiPath)};
process.env.PI_CODING_AGENT_DIR = ${JSON.stringify(root)};
const load = jiti(import.meta.url, { moduleCache: false });
const { tryAcquireRunLease } = await load(${JSON.stringify(resolve(packageRoot, "src", "subagents", "lease.ts"))});
const result = tryAcquireRunLease(${JSON.stringify(ID)});
if (!result.acquired) process.exit(2);
process.stdout.write("ready\\n");
setInterval(() => {}, 1000);
`, "utf8");

  let child;
  try {
    const { dir, value } = createValidArtifacts(root, { phase: "running" });
    recordParentSessionRun("parent-session", ID);
    const runBefore = readFileSync(join(dir, "run.json"), "utf8");
    const sessionBefore = readFileSync(value.sessionFile, "utf8");

    child = spawn(process.execPath, [childScript], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    await waitFor(() => output.includes("ready"), "child lease acquisition", 3000);
    const leaseBefore = readFileSync(join(dir, ".active"), "utf8");

    assert.throws(
      () => deleteParentSessionRun("parent-session", ID),
      (error) => error?.info?.code === "SUBAGENT_ACTIVE",
    );
    assert.equal(isRunLeaseActive(ID), true);
    assert.equal(readFileSync(join(dir, ".active"), "utf8"), leaseBefore);
    assert.equal(readFileSync(join(dir, "run.json"), "utf8"), runBefore);
    assert.equal(readFileSync(value.sessionFile, "utf8"), sessionBefore);
    assert.deepEqual(listParentSessionRuns("parent-session").map((item) => item.id), [ID]);

    // Once the holder dies, the stale lease is reclaimed and deletion succeeds.
    child.kill("SIGKILL");
    await new Promise((resolveExit) => child.once("exit", resolveExit));
    deleteParentSessionRun("parent-session", ID);
    assert.equal(existsSync(dir), false);
    assert.deepEqual(listParentSessionRuns("parent-session"), []);
  } finally {
    if (child && !child.killed) child.kill("SIGKILL");
    rmSync(childScript, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteParentSessionRun holds the lease across ownership check and atomic sibling rename before rmSync", () => {
  const root = makeTempRoot();
  try {
    const { dir } = createValidArtifacts(root, { phase: "completed" });
    recordParentSessionRun("parent-session", ID);
    let stagedPath;
    deleteParentSessionRun("parent-session", ID, "", {
      renameSync(from, to) {
        stagedPath = to;
        assert.equal(from, dir);
        assert.equal(dirname(to), dirname(dir), "staging dir must be a sibling in the state root");
        assert.notEqual(basename(to), basename(dir));
        assert.equal(isValidSubagentId(basename(to)), false, "staging dir must not look like a live run ID");
        assert.equal(existsSync(join(from, ".active")), true, ".active must remain intact until atomic rename");
        assert.equal(tryAcquireRunLease(ID).acquired, false, "concurrent run/resume is blocked while deleting");
        renameSync(from, to);
        assert.equal(existsSync(dir), false, "canonical artifactsDir disappears atomically on rename");
      },
      rmSync(target, options) {
        assert.notEqual(target, dir, "must never recursively delete artifactsDir in place");
        assert.equal(target, stagedPath);
        assert.equal(existsSync(join(target, ".active")), true, ".active moved into the staging dir before removal");
        rmSync(target, options);
      },
    });

    assert.ok(stagedPath);
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(stagedPath), false);
    assert.deepEqual(listParentSessionRuns("parent-session"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleteParentSessionRun releases the lease when atomic rename fails", () => {
  const root = makeTempRoot();
  try {
    const { dir } = createValidArtifacts(root, { phase: "completed" });
    recordParentSessionRun("parent-session", ID);
    assert.throws(
      () => deleteParentSessionRun("parent-session", ID, "", {
        renameSync() {
          throw Object.assign(new Error("rename denied"), { code: "EACCES" });
        },
        rmSync() {
          throw new Error("rmSync must not run if rename failed");
        },
      }),
      (error) => error?.info?.code === "PERSISTENCE_FAILED",
    );
    assert.equal(existsSync(dir), true);
    assert.equal(existsSync(join(dir, ".active")), false, "failed rename releases our lease");
    assert.equal(isRunLeaseActive(ID), false);
    assert.deepEqual(listParentSessionRuns("parent-session").map((item) => item.id), [ID]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function withAgentEnv({ coding, legacy }, fn) {
  const previousCoding = process.env.PI_CODING_AGENT_DIR;
  const previousLegacy = process.env.PI_AGENT_DIR;
  if (coding === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = coding;
  if (legacy === undefined) delete process.env.PI_AGENT_DIR;
  else process.env.PI_AGENT_DIR = legacy;
  try {
    return fn();
  } finally {
    if (previousCoding === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousCoding;
    if (previousLegacy === undefined) delete process.env.PI_AGENT_DIR;
    else process.env.PI_AGENT_DIR = previousLegacy;
  }
}

test("Pi profiles isolate runs, leases and parent indexes without moving legacy history", () => {
  const original = makeTempRoot();
  const other = makeTempRoot();
  try {
    withAgentEnv({ coding: original }, () => {
      const { dir, value } = createValidArtifacts(original, { finalText: "original" });
      recordParentSessionRun("parent-session", ID);
      const first = tryAcquireRunLease(ID);
      assert.ok(first.acquired);
      try {
        // Simulate switching profiles while the former override is still set.
        withAgentEnv({ coding: other, legacy: original }, () => {
          assert.deepEqual(listRunDirs(), []);
          assert.deepEqual(listParentSessionRuns("parent-session"), []);
          assert.equal(isRunLeaseActive(ID), false);
          const second = createValidArtifacts(other, { finalText: "other" });
          assert.equal(second.dir, resolve(other, "state", "subagents", ID));
          recordParentSessionRun("parent-session", ID);
          const lease = tryAcquireRunLease(ID);
          assert.ok(lease.acquired);
          lease.lease.release();
          deleteParentSessionRun("parent-session", ID);
          assert.equal(existsSync(second.dir), false);
          assert.deepEqual(listParentSessionRuns("parent-session"), []);
        });
        assert.equal(isRunLeaseActive(ID), true);
        assert.deepEqual(listRunDirs(), [dir]);
        assert.deepEqual(listParentSessionRuns("parent-session"), [value]);
        assert.equal(validateRunArtifacts(ID).sessionEntries.length, 1);
      } finally {
        first.lease.release();
      }
    });
  } finally {
    rmSync(original, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test("state paths follow Pi's default and path expansion, never PI_AGENT_DIR", () => {
  for (const coding of [undefined, "relative-agent", "~/isolated-agent"]) {
    for (const legacy of [undefined, makeTempRoot()]) {
      withAgentEnv({ coding, legacy }, () => {
        // Path checks only: never create a run under the user's home directory.
        assert.equal(subagentsStateRoot(), resolve(getSdkAgentDir(), "state", "subagents"));
      });
    }
  }
});

await run();
