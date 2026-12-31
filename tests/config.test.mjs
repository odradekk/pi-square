import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jiti from "jiti";

const agentDir = mkdtempSync(join(tmpdir(), "pi-square-config-agent-"));
const projectDir = mkdtempSync(join(tmpdir(), "pi-square-config-project-"));
const previous = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

function writeAgent(value) {
  writeFileSync(join(agentDir, "config", "pi-square.json"), JSON.stringify(value));
}

function writeProject(value) {
  writeFileSync(join(projectDir, ".pi", "config", "pi-square.json"), JSON.stringify(value));
}

function removeProject() {
  rmSync(join(projectDir, ".pi", "config", "pi-square.json"), { force: true });
}

try {
  mkdirSync(join(agentDir, "config"), { recursive: true });
  mkdirSync(join(projectDir, ".pi", "config"), { recursive: true });

  const load = jiti(import.meta.url, { moduleCache: false });
  const { loadConfig, DEFAULT_CONFIG } = await load("../src/core/config.ts");

  assert.deepEqual(Object.keys(DEFAULT_CONFIG).sort(), ["anchoredEditing", "version"]);
  assert.equal(DEFAULT_CONFIG.version, 2);
  assert.equal(DEFAULT_CONFIG.anchoredEditing.enabled, true);
  assert.equal(DEFAULT_CONFIG.anchoredEditing.autoRead, true);

  // Valid agent layer: anchored editing applies; a valid project layer is merged
  // only for its version discriminator.
  writeAgent({ version: 2, anchoredEditing: { enabled: true, autoRead: false } });
  writeProject({ version: 2 });
  const loaded = loadConfig(projectDir);
  assert.equal(loaded.config.version, 2);
  assert.equal(loaded.config.anchoredEditing.enabled, true);
  assert.equal(loaded.config.anchoredEditing.autoRead, false);
  assert.equal(loaded.diagnostics.length, 0);
  assert.ok(loaded.sources.includes(join(agentDir, "config", "pi-square.json")));
  assert.ok(loaded.sources.includes(join(projectDir, ".pi", "config", "pi-square.json")));

  // anchoredEditing is agent-only: a project layer that supplies it is rejected
  // atomically and cannot override agent settings.
  writeProject({ version: 2, anchoredEditing: { enabled: false, autoRead: true } });
  const projectAnchored = loadConfig(projectDir);
  assert.equal(projectAnchored.config.anchoredEditing.enabled, true, "project layer must not override agent-only anchored editing");
  assert.equal(projectAnchored.config.anchoredEditing.autoRead, false, "project layer must not override the agent-only auto-read setting");
  assert.equal(projectAnchored.diagnostics.length, 1);
  assert.match(projectAnchored.diagnostics[0].message, /config ignored/);
  assert.equal(projectAnchored.sources.length, 1, "rejected project layer must not enter sources");

  // Unknown fields reject the whole layer rather than being ignored.
  for (const unknownField of [
    { banner: { enabled: true } },
    { footer: { mode: "native" } },
    { display: { motion: "reduced" } },
    { ssh: {} },
  ]) {
    writeProject({ version: 2, ...unknownField });
    const rejected = loadConfig(projectDir);
    assert.equal(rejected.diagnostics.length, 1, `unknown field must reject layer: ${Object.keys(unknownField)[0]}`);
    assert.match(rejected.diagnostics[0].message, /config ignored/);
    assert.equal(rejected.config.anchoredEditing.autoRead, false, "agent settings survive a rejected project layer");
    assert.equal(rejected.sources.length, 1);
  }

  // Invalid anchoredEditing values fail schema validation.
  writeProject({ version: 2, anchoredEditing: { enabled: "yes" } });
  const badAnchorType = loadConfig(projectDir);
  assert.equal(badAnchorType.diagnostics.length, 1);
  assert.match(badAnchorType.diagnostics[0].message, /config ignored/);

  // Legacy V1 and the former statusline settings remain rejected with the
  // explicit migration diagnostic.
  for (const legacy of [
    { version: 1, anchoredEditing: { enabled: false } },
    { version: 2, statusline: { enabled: false } },
  ]) {
    writeProject(legacy);
    const legacyResult = loadConfig(projectDir);
    assert.equal(legacyResult.diagnostics.length, 1);
    assert.ok(legacyResult.diagnostics.some((d) => /configuration V1 and the former statusline settings are no longer supported/.test(d.message)));
    assert.equal(legacyResult.config.anchoredEditing.autoRead, false);
  }

  // Malformed JSON emits a warning and leaves agent values in effect.
  writeFileSync(join(projectDir, ".pi", "config", "pi-square.json"), "{ invalid-json");
  const unreadable = loadConfig(projectDir);
  assert.equal(unreadable.diagnostics.length, 1);
  assert.match(unreadable.diagnostics[0].message, /config ignored/);

  // Invalid agent layer is ignored and defaults remain.
  removeProject();
  writeAgent({ version: 1, anchoredEditing: { enabled: false } });
  const legacyAgent = loadConfig(projectDir);
  assert.equal(legacyAgent.config.anchoredEditing.enabled, true);
  assert.equal(legacyAgent.config.anchoredEditing.autoRead, true);
  assert.equal(legacyAgent.diagnostics.length, 1);
  assert.ok(legacyAgent.diagnostics.some((d) => /configuration V1/.test(d.message)));

  writeAgent({ version: 2, anchoredEditing: { enabled: "no" } });
  const invalidAgent = loadConfig(projectDir);
  assert.equal(invalidAgent.config.anchoredEditing.enabled, true);
  assert.equal(invalidAgent.diagnostics.length, 1);
  assert.match(invalidAgent.diagnostics[0].message, /config ignored/);

  console.log("config tests: OK");
} finally {
  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previous;
  rmSync(agentDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
}
