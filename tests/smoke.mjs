import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import jiti from "jiti";

jiti(import.meta.url, { moduleCache: false });

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir = mkdtempSync(join(tmpdir(), "pi-square-smoke-agent-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
const cwd = join(agentDir, "workspace");
mkdirSync(cwd, { recursive: true });
writeFileSync(join(cwd, "sample.txt"), "pi-square-smoke-needle\n", "utf8");
writeFileSync(join(cwd, "AGENTS.md"), "SMOKE PROJECT INSTRUCTIONS\n", "utf8");
writeFileSync(join(agentDir, "SYSTEM.md"), "SMOKE NATIVE SYSTEM\n", "utf8");
writeFileSync(join(agentDir, "auth.json"), "{}\n", "utf8");
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
  packages: [{ source: packageRoot }],
  quietStartup: true,
  // #218: a small keep-recent window lets Pi's own prepareCompaction find a
  // cut point on the smoke-sized conversation so the real seam reaches the
  // extension takeover.
  compaction: { keepRecentTokens: 200 },
}, null, 2) + "\n");
const settingsManager = SettingsManager.create(cwd, agentDir);
// noSkills suppresses the host's default skill discovery (Pi 0.84.2 always
// auto-loads ~/.agents/skills); a package-contributed skill path still loads
// and trips the zero-skills assertion below.
const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noSkills: true });
await resourceLoader.reload();
// The shared in-memory session the smoke run drives.
const smokeSession = SessionManager.inMemory();
const created = await createAgentSession({
  cwd,
  agentDir,
  resourceLoader,
  settingsManager,
  sessionManager: smokeSession,
});

try {
  const { session, extensionsResult } = created;
  const runner = session._extensionRunner;
  assert.ok(runner, "extension runner should exist");
  await runner.emit({ type: "session_start", reason: "startup" });

  const paths = runner.getExtensionPaths().map((path) => path.replaceAll("\\", "/"));
  const expectedExtensionPath = join(packageRoot, "src/index.ts").replaceAll("\\", "/");
  assert.equal(paths.length, 1, `expected one extension entry, got ${paths.join(", ")}`);
  assert.equal(paths[0], expectedExtensionPath);

  const expectedTools = [
    "ask",
    "library_docs", "library_search",
    "todo", "web_fetch", "web_image_search", "web_search",
  ];
  const allToolNames = extensionsResult.runtime.getAllTools().map((tool) => tool.name).sort();
  const extensionTools = allToolNames.filter((name) => expectedTools.includes(name));
  assert.deepEqual(extensionTools, expectedTools);
  assert.ok(!allToolNames.includes("ask_user"));
  assert.ok(!allToolNames.includes("pwsh"), "pwsh must not be registered off Windows");
  assert.ok(allToolNames.includes("bash"), "bash must remain registered off Windows");
  assert.ok(allToolNames.includes("read"), "Pi native read must remain registered");
  assert.ok(allToolNames.includes("edit"), "Pi native edit must remain registered");
  assert.ok(allToolNames.includes("write"), "Pi native write must remain registered");

  const commands = extensionsResult.runtime.getCommands().map((command) => command.name).sort();
  const extensionCommands = commands.filter((name) => !name.startsWith("skill:"));
  assert.deepEqual(extensionCommands, [], "the package registers no commands");

  const skills = resourceLoader.getSkills().skills;
  assert.equal(skills.length, 0, "the package must not contribute skills");

  assert.equal(resourceLoader.getSystemPrompt(), "SMOKE NATIVE SYSTEM\n");
  assert.ok(resourceLoader.getAgentsFiles().agentsFiles.some((file) => file.content.includes("SMOKE PROJECT INSTRUCTIONS")));

  const nativePrompt = "SMOKE NATIVE SYSTEM\n\nSMOKE PROJECT INSTRUCTIONS\n";
  const promptPatch = await runner.emitBeforeAgentStart(
    "smoke",
    undefined,
    nativePrompt,
    {
      customPrompt: "SMOKE NATIVE SYSTEM",
      contextFiles: resourceLoader.getAgentsFiles().agentsFiles,
      cwd,
      skills,
      selectedTools: [...expectedTools, "bash", "read", "edit"],
    },
  );
  assert.equal(promptPatch, undefined, "the package registers no prompt-replacement handler");
  const systemPrompt = promptPatch?.systemPrompt ?? nativePrompt;
  assert.equal(systemPrompt, nativePrompt, "prompt composition keeps the native prompt unchanged");
  assert.equal(systemPrompt.includes("System environment:"), false);

  const toolByName = (name) => {
    const tool = session.agent.state.tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `tool not active: ${name}`);
    return tool;
  };
  for (const name of expectedTools) {
    assert.ok(session.agent.state.tools.some((tool) => tool.name === name), `extension tool must be active: ${name}`);
  }
  assert.ok(session.agent.state.tools.some((tool) => tool.name === "edit"), "Pi native edit must stay active");
  assert.ok(session.agent.state.tools.some((tool) => tool.name === "write"), "Pi native write must stay active");

  const bashResult = await toolByName("bash").execute("smoke:bash", { command: "printf pi-square-bash" }, undefined, undefined);
  assert.equal(bashResult.content[0].text, "pi-square-bash");

  const readResult = await toolByName("read").execute("smoke:native-read", { path: "sample.txt" }, undefined, undefined);
  const readText = readResult.content[0].text;
  assert.match(readText, /pi-square-smoke-needle/);
  assert.doesNotMatch(readText, /^[A-Za-z0-9]{3}│/m, "Pi native read returns no pi-square anchor prefixes");

  const todoResult = await toolByName("todo").execute("smoke:todo", {
    action: "set",
    todos: [{ id: "smoke", text: "verify native state" }],
  }, undefined, undefined);
  assert.equal(todoResult.details.counts.total, 1);
  assert.equal(todoResult.details.currentId, "smoke");
  assert.equal(JSON.parse(todoResult.content[0].text).version, 1);

  // The fake model and stream stub existed only for the compaction seams; the
  // remaining sections run model-agnostic like the rest of the smoke.
  session.agent.state.model = undefined;

  console.log("pi-square smoke: OK");
} finally {
  created.session.dispose?.();
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(agentDir, { recursive: true, force: true });
}
