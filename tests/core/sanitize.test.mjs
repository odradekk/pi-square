import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import jiti from "jiti";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const load = jiti(import.meta.url, { moduleCache: false });
const sanitize = await load(join(packageRoot, "src", "core", "sanitize.ts"));
const { sanitizeDisplayLine, sanitizeDisplayText, truncateCodePoints } = sanitize;

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test("core sanitize exports only the three production primitives", () => {
  assert.deepEqual(Object.keys(sanitize).sort(), [
    "sanitizeDisplayLine",
    "sanitizeDisplayText",
    "truncateCodePoints",
  ]);
});

test("sanitizeDisplayLine strips ANSI, escapes controls, and redacts credentials", () => {
  assert.equal(sanitizeDisplayLine("\x1b[31mred\x1b[0m\x00\tnext"), "red\\x00\\tnext");
  assert.equal(sanitizeDisplayLine("Authorization: Bearer top-secret"), "Authorization: [REDACTED]");
  assert.equal(sanitizeDisplayLine('api_key="hidden-value"'), "api_key=[REDACTED]");
  assert.equal(sanitizeDisplayLine("ghp_1234567890abcdef"), "[REDACTED]");
  assert.equal(sanitizeDisplayLine("--token flag-secret"), "--token [REDACTED]");
  assert.equal(sanitizeDisplayLine("-u user:pass"), "-u [REDACTED]");
  assert.equal(sanitizeDisplayLine("exact another-exact-secret here", ["another-exact-secret"]), "exact [REDACTED] here");
});

test("sanitizeDisplayText preserves multiline text, normalizes newlines, and expands tabs", () => {
  assert.equal(sanitizeDisplayText("a\r\nb\rc\td\x01"), "a\nb\nc   d\\x01");
  assert.equal(sanitizeDisplayText("line1\nline2\tend", { multiline: false, tabs: "escape" }), "line1\\nline2\\tend");
  assert.equal(sanitizeDisplayText("\"quoted\" token=abc"), "\"quoted\" token=[REDACTED]");
});

test("truncateCodePoints respects Unicode code points, surrogate pairs, and suffix bounds", () => {
  assert.equal(truncateCodePoints("abc", 10), "abc");
  assert.equal(truncateCodePoints("abcde", 4), "abc\u2026");
  assert.equal(truncateCodePoints("\u{1F600}ab", 2), "\u{1F600}\u2026");
  assert.equal(truncateCodePoints("\u{1F600}\u{1F600}\u{1F600}", 2), "\u{1F600}\u2026");
  assert.equal(truncateCodePoints("abcdef", 4, "..."), "a...");
  assert.equal(truncateCodePoints("abc", 1, "..."), ".");
  assert.equal(Array.from(truncateCodePoints("\u{1F600}abc", 4)).length, 4);
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL: ${name} - ${error instanceof Error ? error.stack : String(error)}`);
  }
}
console.log(`\n${tests.length} tests, ${failed} failed`);
if (failed) process.exit(1);
