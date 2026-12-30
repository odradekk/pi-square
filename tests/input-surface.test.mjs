import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import jiti from "jiti";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const load = jiti(import.meta.url, { moduleCache: false });
const { withOwnedInputSurface } = await load(
  join(packageRoot, "src", "core", "input-surface.ts"),
);

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test("the bracketed action runs and its value is returned", async () => {
  const value = await withOwnedInputSurface(async () => 42);
  assert.equal(value, 42);
});

test("nested brackets await the inner action before returning", async () => {
  const order = [];
  const value = await withOwnedInputSurface(async () => {
    order.push("outer");
    return await withOwnedInputSurface(async () => {
      order.push("inner");
      return "inner value";
    });
  });
  assert.equal(value, "inner value");
  assert.deepEqual(order, ["outer", "inner"]);
});

test("a rejection propagates to the caller", async () => {
  await assert.rejects(
    withOwnedInputSurface(async () => {
      throw new Error("modal failed");
    }),
    /modal failed/,
  );
});

test("a later bracket still runs after a rejected one", async () => {
  await withOwnedInputSurface(async () => {
    throw new Error("first failed");
  }).catch(() => {});
  assert.equal(await withOwnedInputSurface(async () => "second"), "second");
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL: ${name} — ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
}
console.log(`\n${tests.length} tests, ${failed} failed`);
if (failed > 0) process.exit(1);
