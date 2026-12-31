import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));
const suites = [
  "config.test.mjs",
  "core/workspace-path.test.mjs",
  "core/sanitize.test.mjs",
  "native-prompt.test.mjs",
  "parent-builtins.test.mjs",
  "release/package.test.mjs",
  "shell/platform.test.mjs",
  "shell/output.test.mjs",
  "shell/spawn.test.mjs",
  "shell/pwsh.test.mjs",
  "todo.test.mjs",
  "contract.test.mjs",
  "ask/ui.test.mjs",
  "ask/integration.test.mjs",
  "ask/tool.test.mjs",
  "web/context7-client.test.mjs",
  "web/image-download.test.mjs",
  "web/library-search-docs-tools.test.mjs",
  "web/web-image-search.test.mjs",
  "web/web-search-fetch-tools.test.mjs",
  "anchored-edit/run.mjs",
];

let failures = 0;
for (const suite of suites) {
  console.log(`\n==> ${suite}`);
  const result = spawnSync(process.execPath, [join(testsDir, suite)], {
    cwd: dirname(testsDir),
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) failures += 1;
}

console.log(`\n${suites.length} suites, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
