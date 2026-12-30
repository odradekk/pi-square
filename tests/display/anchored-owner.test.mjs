import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jiti from "jiti";

const load = jiti(import.meta.url, { moduleCache: false });
const {
  initializeAnchoredReadStore,
  transformAnchoredReadContent,
} = await load("../../src/anchored-edit/read-transform.ts");
const {
  createAnchoredReplaceToolDefinition,
} = await load("../../src/anchored-edit/workspace-replace.ts");
const {
  loadAnchoredHashStore,
  PARENT_OWNER,
} = await load("../../src/anchored-edit/workspace-support.ts");
const { anchoredStoreDir } = await load("../../src/anchored-edit/paths.ts");
const { shutdownHashStore } = await load("../../src/anchored-edit/hash-store.ts");

const OTHER_OWNER = "other-owner";

function textOf(content) {
  return content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function readRows(content) {
  return textOf(content).split("\n").flatMap((line) => {
    const match = /^([A-Za-z0-9]{3})│(.*)$/.exec(line);
    return match ? [{ hash: match[1], text: match[2] }] : [];
  });
}

async function servedFor(store, path, content) {
  const lookup = store.getServedState(path, content);
  return lookup !== undefined && "served" in lookup ? lookup.served : undefined;
}

const root = mkdtempSync(join(tmpdir(), "pi-square-anchored-owner-"));
const workspace = join(root, "workspace");
mkdirSync(workspace, { recursive: true });

const sessionDir = join(workspace, ".test-session");
const storeDir = anchoredStoreDir(sessionDir, realpathSync(workspace));
const openStore = (owner) => loadAnchoredHashStore(storeDir, owner);

try {
  const source = join(workspace, "source.txt");
  writeFileSync(source, "first\nmiddle\nlast\n", { encoding: "utf8", flag: "w" });
  await initializeAnchoredReadStore(workspace, sessionDir);

  // Stores are acquired immediately before each inspection: the module keeps a
  // single cached database, so switching owners closes the previous one and
  // stale store references become invalid.
  assert.equal(
    (await openStore(PARENT_OWNER)).owner,
    PARENT_OWNER,
    "default project store owner is the parent",
  );
  assert.equal(
    (await openStore(OTHER_OWNER)).owner,
    OTHER_OWNER,
    "an explicit project store owner is honored",
  );

  // A read under the parent owner records served rows in the parent partition.
  const parentRead = await transformAnchoredReadContent(
    [{ type: "text", text: "factory content" }],
    { path: "source.txt" },
    workspace,
    undefined,
    { sessionDir },
  );
  assert.ok(readRows(parentRead).length > 0, "parent read serves anchored rows");
  assert.ok(
    await servedFor(await openStore(PARENT_OWNER), source, "first\nmiddle\nlast\n"),
    "parent read records served rows under the parent owner",
  );

  // A read under another owner serves the same anchors and records them
  // separately.
  const otherRead = await transformAnchoredReadContent(
    [{ type: "text", text: "factory content" }],
    { path: "source.txt" },
    workspace,
    OTHER_OWNER,
    { sessionDir },
  );
  const middle = readRows(otherRead).find((row) => row.text === "middle");
  assert.ok(middle, "the other-owner read serves anchored rows");
  assert.ok(
    await servedFor(await openStore(OTHER_OWNER), source, "first\nmiddle\nlast\n"),
    "read transform records served rows under the other owner",
  );

  // A replace under another owner records its post-edit rows only in that
  // owner's partition (#187: replace is the only range-editing path; the undo
  // store is gone, so served rows are the per-owner state).
  const otherReplace = createAnchoredReplaceToolDefinition(workspace, () => true, OTHER_OWNER, undefined, sessionDir);
  const changed = await otherReplace.execute(
    "replace-1",
    {
      path: "source.txt",
      remove_from: middle.hash,
      remove_to: middle.hash,
      replacement_text: "replaced",
    },
    undefined,
    undefined,
    { cwd: workspace },
  );
  assert.equal(readFileSync(source, "utf8"), "first\nreplaced\nlast\n");
  assert.equal(changed.details.status, undefined, "the other-owner replace applies without a warning");
  const otherServed = await servedFor(await openStore(OTHER_OWNER), source, "first\nreplaced\nlast\n");
  assert.ok(otherServed, "the other-owner replace records post-edit rows under that owner");
  const parentServed = await servedFor(await openStore(PARENT_OWNER), source, "first\nreplaced\nlast\n");
  const freshAnchor = changed.details.diff.match(/([A-Za-z0-9]{3})│replaced/)?.[1];
  assert.ok(freshAnchor, "the acting owner's fresh anchor is identified");
  assert.equal(
    parentServed,
    undefined,
    "the parent partition has no served rows for the acting owner's new content version, so it cannot be credited with that owner's fresh anchor",
  );

  console.log("anchored owner partition tests: OK");
} finally {
  shutdownHashStore();
  rmSync(root, { recursive: true, force: true });
}
