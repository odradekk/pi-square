import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Module from "node:module";

import jiti from "jiti";

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, "..", "..");
const agentDir = resolve(packageRoot, "..", "..");
const sharedNodeModules = join(packageRoot, "node_modules");

const existingNodePath = process.env.NODE_PATH ? process.env.NODE_PATH.split(":") : [];
if (!existingNodePath.includes(sharedNodeModules)) {
  process.env.NODE_PATH = [sharedNodeModules, ...existingNodePath].filter(Boolean).join(":");
  Module._initPaths();
}

const load = jiti(import.meta.url, { moduleCache: false });

// ---------------------------------------------------------------------------
// Mock fetch
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function installMockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    const callIndex = calls.length;
    const record = { url: urlStr, headers: {}, signal: init?.signal };
    if (init?.headers) {
      const h = init.headers;
      if (h instanceof Headers) {
        for (const [k, v] of h.entries()) record.headers[k] = v;
      } else if (typeof h === "object") {
        for (const [k, v] of Object.entries(h)) record.headers[k] = String(v);
      }
    }
    calls.push(record);
    return await handler(urlStr, init, callIndex, record);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function jsonResponse(status, body, headers = {}) {
  const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(bodyStr, {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function searchOk(results, extra = {}) {
  return jsonResponse(200, { results, searchFilterApplied: false, ...extra });
}

function contextOk(codeSnippets = [], infoSnippets = [], rules = undefined, extra = {}) {
  const body = { codeSnippets, infoSnippets, ...extra };
  if (rules !== undefined) body.rules = rules;
  return jsonResponse(200, body);
}

function pendingResponse(retryAfter = "30") {
  return jsonResponse(202, {}, { "Retry-After": retryAfter });
}

function streamingResponse(status, chunks, headers = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// ---------------------------------------------------------------------------
// Load tool modules
// ---------------------------------------------------------------------------

const librarySearchModule = load(join(packageRoot, "src", "web", "tools", "library-search.ts"));
const libraryDocsModule = load(join(packageRoot, "src", "web", "tools", "library-docs.ts"));

const { createLibrarySearchToolDefinition, registerLibrarySearchTool } = librarySearchModule;
const { createLibraryDocsToolDefinition, registerLibraryDocsTool } = libraryDocsModule;

const CONTEXT7_BASE = "https://context7.com/api/v2";

// ---------------------------------------------------------------------------
// Temp agent dir for missing-key tests
// ---------------------------------------------------------------------------

const tempAgentDir = mkdtempSync(join(tmpdir(), "pi-square-c7-tools-test-"));
writeFileSync(join(tempAgentDir, "settings.json"), "{}");
writeFileSync(join(tempAgentDir, "auth.json"), "{}");

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

// === Schema tests ===

test("library_search schema has libraryName, query, mode, limit", () => {
  const def = createLibrarySearchToolDefinition();
  const props = def.parameters.properties;
  assert.ok(props.libraryName, "libraryName required");
  assert.ok(props.query, "query required");
  assert.ok(props.mode, "mode should exist");
  assert.ok(props.limit, "limit should exist");
  assert.equal(def.parameters.required?.includes("libraryName"), true);
  assert.equal(def.parameters.required?.includes("query"), true);
});

test("library_search limit default is 5, range 1-10", () => {
  const def = createLibrarySearchToolDefinition();
  const limit = def.parameters.properties.limit;
  assert.equal(limit.default, 5);
  assert.equal(limit.minimum, 1);
  assert.equal(limit.maximum, 10);
});

test("library_docs schema has libraryId, query, mode, kind, max_tokens", () => {
  const def = createLibraryDocsToolDefinition();
  const props = def.parameters.properties;
  assert.ok(props.libraryId, "libraryId required");
  assert.ok(props.query, "query required");
  assert.ok(props.mode, "mode should exist");
  assert.ok(props.kind, "kind should exist");
  assert.ok(props.max_tokens, "max_tokens should exist");
  assert.equal(def.parameters.required?.includes("libraryId"), true);
  assert.equal(def.parameters.required?.includes("query"), true);
});

test("library_docs max_tokens default is 12000, range 500-50000", () => {
  const def = createLibraryDocsToolDefinition();
  const mt = def.parameters.properties.max_tokens;
  assert.equal(mt.default, 12000);
  assert.equal(mt.minimum, 500);
  assert.equal(mt.maximum, 50000);
});

test("library_docs libraryId has pattern constraint", () => {
  const def = createLibraryDocsToolDefinition();
  const lid = def.parameters.properties.libraryId;
  assert.ok(lid.pattern, "libraryId should have a pattern");
});

// === Registration wrapper tests ===

test("registerLibrarySearchTool registers tool named library_search", () => {
  const tools = new Map();
  const pi = {
    registerTool(def) {
      tools.set(def.name, def);
    },
  };
  registerLibrarySearchTool(pi);
  assert.ok(tools.has("library_search"), "library_search tool should be registered");
});

test("registerLibraryDocsTool registers tool named library_docs", () => {
  const tools = new Map();
  const pi = {
    registerTool(def) {
      tools.set(def.name, def);
    },
  };
  registerLibraryDocsTool(pi);
  assert.ok(tools.has("library_docs"), "library_docs tool should be registered");
});

// === Anonymous access ===

test("library_search allows anonymous requests when key is missing", async () => {
  const savedKey = process.env.CONTEXT7_API_KEY;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  delete process.env.CONTEXT7_API_KEY;
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  const mock = installMockFetch(() => searchOk([{ id: "/vercel/next.js", title: "Next.js" }]));
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "Next.js", query: "app router" });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.candidates.length, 1);
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].headers["Authorization"], undefined);
    assert.equal(mock.calls[0].headers["Accept"], "application/json");
  } finally {
    mock.restore();
    if (savedKey === undefined) delete process.env.CONTEXT7_API_KEY;
    else process.env.CONTEXT7_API_KEY = savedKey;
    if (savedAgentDir !== undefined) process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    else delete process.env.PI_CODING_AGENT_DIR;
  }
});

test("library_docs allows anonymous requests when key is missing", async () => {
  const savedKey = process.env.CONTEXT7_API_KEY;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  delete process.env.CONTEXT7_API_KEY;
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  const mock = installMockFetch(() => contextOk([{ codeTitle: "Code", codeList: [{ language: "ts", code: "const x = 1;" }] }]));
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "hooks" });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.codeSnippets.length, 1);
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].headers["Authorization"], undefined);
    assert.equal(mock.calls[0].headers["Accept"], "application/json");
  } finally {
    mock.restore();
    if (savedKey === undefined) delete process.env.CONTEXT7_API_KEY;
    else process.env.CONTEXT7_API_KEY = savedKey;
    if (savedAgentDir !== undefined) process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    else delete process.env.PI_CODING_AGENT_DIR;
  }
});

test("library_search propagates a pre-aborted signal", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const controller = new AbortController();
  controller.abort();
  const mock = installMockFetch(() => searchOk([]));
  try {
    const def = createLibrarySearchToolDefinition();
    await assert.rejects(
      def.execute("test", { libraryName: "react", query: "hooks" }, controller.signal),
      (error) => error?.name === "AbortError",
    );
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs propagates a pre-aborted signal", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const controller = new AbortController();
  controller.abort();
  const mock = installMockFetch(() => contextOk());
  try {
    const def = createLibraryDocsToolDefinition();
    await assert.rejects(
      def.execute("test", { libraryId: "/facebook/react", query: "hooks" }, controller.signal),
      (error) => error?.name === "AbortError",
    );
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === library_search normalization and counts ===

test("library_search normalizes valid candidates with all fields", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([
      {
        id: "/facebook/react",
        title: "React",
        description: "UI library",
        branch: "main",
        lastUpdateDate: "2025-01-15T10:30:00.000Z",
        state: "finalized",
        totalTokens: 500000,
        totalSnippets: 2500,
        stars: 220000,
        trustScore: 10,
        benchmarkScore: 95.5,
        versions: ["v18.2.0", "v17.0.2"],
        source: "https://user:secret@example.com/react\u001b[31m",
      },
    ]),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.counts.received, 1);
    assert.equal(result.details.counts.invalid, 0);
    assert.equal(result.details.counts.eligible, 1);
    assert.equal(result.details.counts.returned, 1);
    const c = result.details.candidates[0];
    assert.equal(c.rank, 1);
    assert.equal(c.id, "/facebook/react");
    assert.equal(c.title, "React");
    assert.equal(c.description, "UI library");
    assert.equal(c.branch, "main");
    assert.equal(c.totalTokens, 500000);
    assert.equal(c.totalSnippets, 2500);
    assert.equal(c.stars, 220000);
    assert.deepEqual(c.versions, ["v18.2.0", "v17.0.2"]);
    assert.equal(c.lastUpdateDate, "2025-01-15T10:30:00.000Z");
    assert.equal(c.state, "finalized");
    assert.equal(c.trustScore, 10);
    assert.equal(c.benchmarkScore, 95.5);
    assert.equal(c.source, "https://example.com/react");
    assert.match(result.content[0].text, /Snippets: 2500/);
    assert.match(result.content[0].text, /Reputation: High/);
    assert.match(result.content[0].text, /Benchmark: 95\.5/);
    assert.match(result.content[0].text, /Versions: v18\.2\.0, v17\.0\.2/);
    assert.match(result.content[0].text, /Source: https:\/\/example\.com\/react/);
    assert.doesNotMatch(result.content[0].text, /branch:|updated:|state:|tokens:|stars:|trust:/);
    assert.doesNotMatch(result.content[0].text, /user:secret|\u001b/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search skips candidates missing required id", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([
      { title: "No ID", description: "missing id" },
      { id: "/facebook/react", title: "React" },
    ]),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.counts.received, 2);
    assert.equal(result.details.counts.invalid, 1);
    assert.equal(result.details.counts.eligible, 1);
    assert.equal(result.details.candidates.length, 1);
    assert.equal(result.details.candidates[0].id, "/facebook/react");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search skips candidates missing required title", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([
      { id: "/no/title" },
      { id: "/has/title", title: "Good" },
    ]),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.counts.invalid, 1);
    assert.equal(result.details.candidates.length, 1);
    assert.equal(result.details.candidates[0].title, "Good");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search omits optional fields with wrong types", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([
      {
        id: "/facebook/react",
        title: "React",
        description: 12345, // wrong type
        totalTokens: "not a number", // wrong type
        versions: "not an array", // wrong type
        stars: true, // wrong type
        source: "javascript:alert(1)",
      },
    ]),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    const c = result.details.candidates[0];
    assert.equal(c.description, undefined, "wrong-type description omitted");
    assert.equal(c.totalTokens, undefined, "wrong-type totalTokens omitted");
    assert.equal(c.versions, undefined, "wrong-type versions omitted");
    assert.equal(c.stars, undefined, "wrong-type stars omitted");
    assert.equal(c.source, undefined, "unsafe source scheme omitted");
    // Still valid because id and title are present
    assert.equal(result.details.counts.invalid, 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search valid empty results is ready, not error", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => searchOk([]));
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.candidates.length, 0);
    assert.equal(result.details.counts.received, 0);
    assert.equal(result.details.counts.returned, 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search caps oversized candidates and reports the omission", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([{ id: "/large/library", title: "Large", description: "x".repeat(150_000) }]),
  );
  try {
    const result = await createLibrarySearchToolDefinition().execute(
      "test",
      { libraryName: "large", query: "usage" },
    );
    assert.equal(result.details.counts.oversized, 1);
    assert.equal(result.details.candidates.length, 0);
    assert.match(result.content[0].text, /1 oversized/);
    assert.ok(result.content[0].text.length <= 128_000);
    assert.ok(JSON.stringify(result.details).length <= 128_000);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search reselects later candidates under high-cardinality aggregate pressure", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const candidates = [
    { id: "/large/library", title: "Large", description: "x".repeat(31_940) },
    ...Array.from({ length: 20_000 }, (_, index) => ({ id: `/small/${index}`, title: "Small" })),
  ];
  const mock = installMockFetch(() => searchOk(candidates));
  try {
    const result = await createLibrarySearchToolDefinition().execute(
      "test",
      { libraryName: "many", query: "aggregate cap", limit: 10 },
    );
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.counts.received, 20_001);
    assert.equal(result.details.counts.returned, 10);
    assert.equal(result.details.candidates[0].rank, 2, "later candidates should be reconsidered when the prefix cannot leave room for its summary");
    assert.ok(result.details.counts.omitted > 0);
    assert.ok(result.content[0].text.length <= 32_000);
    assert.ok(JSON.stringify(result.details).length <= 128_000);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search limit caps returned candidates", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const candidates = Array.from({ length: 8 }, (_, i) => ({
    id: `/lib/${i}`,
    title: `Lib ${i}`,
  }));
  const mock = installMockFetch(() => searchOk(candidates));
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks", limit: 3 });
    assert.equal(result.details.candidates.length, 3);
    assert.equal(result.details.counts.returned, 3);
    assert.equal(result.details.counts.eligible, 8);
    assert.equal(result.details.candidates[0].rank, 1);
    assert.equal(result.details.candidates[2].rank, 3);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search preserves provider rank and reports limited candidates in content", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([
      { title: "invalid without id" },
      { id: "/valid/one", title: "One" },
      { id: "/valid/two", title: "Two" },
    ]),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "valid", query: "usage", limit: 1 });
    assert.equal(result.details.candidates[0].rank, 2, "rank must refer to provider position before invalid records are skipped");
    assert.equal(result.details.counts.omitted, 1);
    assert.match(result.content[0].text, /1 candidate omitted/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search preserves searchFilterApplied flag and notes filtering in text", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(200, { results: [{ id: "/x", title: "X" }], searchFilterApplied: true }),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.searchFilterApplied, true);
    assert.ok(
      result.content[0].text.startsWith("Note: results are filtered by your teamspace library policies.\n\n"),
      "filter note must appear at the top of the text",
    );
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search omits the filter note when searchFilterApplied is false", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(200, { results: [{ id: "/x", title: "X" }], searchFilterApplied: false }),
  );
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.searchFilterApplied, false);
    assert.doesNotMatch(result.content[0].text, /teamspace library policies/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search default limit is 5", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const candidates = Array.from({ length: 8 }, (_, i) => ({
    id: `/lib/${i}`,
    title: `Lib ${i}`,
  }));
  const mock = installMockFetch(() => searchOk(candidates));
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.candidates.length, 5, "default limit should be 5");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search output Markdown includes rank, id, title", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    searchOk([{ id: "/facebook/react", title: "React", description: "UI lib" }]),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    const text = result.content[0].text;
    assert.match(text, /\[1\]/);
    assert.match(text, /\/facebook\/react/);
    assert.match(text, /React/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === library_docs normalization ===

test("library_docs parses code snippets with valid codeList items", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      {
        codeTitle: "Example",
        codeDescription: "desc",
        codeLanguage: "typescript",
        codeTokens: 50,
        codeId: "https://github.com/x/y/blob/main/z#_snippet_0",
        pageTitle: "Page",
        codeList: [{ language: "typescript", code: "const x = 1;" }],
      },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.codeSnippets.length, 1);
    const s = result.details.codeSnippets[0];
    assert.equal(s.title, "Example");
    assert.equal(s.language, "typescript");
    assert.equal(s.tokens, 50);
    assert.equal(s.codeList.length, 1);
    assert.equal(s.codeList[0].language, "typescript");
    assert.ok(s.codeList[0].code.includes("const x = 1;"));
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs preserves and renders every valid codeList item", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      {
        codeTitle: "Two variants",
        codeTokens: 20,
        codeList: [
          { language: "ts", code: "const tsValue = 1;" },
          { language: "js", code: "const jsValue = 1;" },
        ],
      },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "variants" });
    assert.equal(result.details.codeSnippets[0].codeList.length, 2);
    assert.match(result.content[0].text, /const tsValue = 1;/);
    assert.match(result.content[0].text, /const jsValue = 1;/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs parses info snippets", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([], [
      { pageId: "https://github.com/x/y", breadcrumb: "A > B", content: "Important info", contentTokens: 30 },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.infoSnippets.length, 1);
    const s = result.details.infoSnippets[0];
    assert.equal(s.content, "Important info");
    assert.equal(s.tokens, 30);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs skips code snippet with no valid codeList items", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      { codeTitle: "Bad", codeList: [{ language: "ts", code: "" }] }, // empty code
      { codeTitle: "Good", codeList: [{ language: "ts", code: "const x = 1;" }] },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.codeCounts.invalid, 1);
    assert.equal(result.details.codeSnippets.length, 1);
    assert.equal(result.details.codeSnippets[0].title, "Good");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs skips code snippet missing title", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      { codeList: [{ language: "ts", code: "const x = 1;" }] }, // no title
      { codeTitle: "Good", codeList: [{ language: "ts", code: "const x = 1;" }] },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.codeCounts.invalid, 1);
    assert.equal(result.details.codeSnippets.length, 1);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs skips info snippet with no string content", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([], [
      { content: 12345 }, // wrong type
      { content: "valid content" },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.infoCounts.invalid, 1);
    assert.equal(result.details.infoSnippets.length, 1);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs valid empty arrays is ready", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk([], []));
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.codeSnippets.length, 0);
    assert.equal(result.details.infoSnippets.length, 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Kind filtering ===

test("library_docs kind=code returns only code snippets", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk(
      [{ codeTitle: "Code", codeList: [{ language: "ts", code: "const x = 1;" }] }],
      [{ content: "Info text" }],
    ),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState", kind: "code" });
    assert.equal(result.details.codeSnippets.length, 1);
    assert.equal(result.details.infoSnippets.length, 0);
    // Info was still received but not returned
    assert.ok(result.details.infoCounts.received >= 1);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs kind=info returns only info snippets", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk(
      [{ codeTitle: "Code", codeList: [{ language: "ts", code: "const x = 1;" }] }],
      [{ content: "Info text" }],
    ),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState", kind: "info" });
    assert.equal(result.details.codeSnippets.length, 0);
    assert.equal(result.details.infoSnippets.length, 1);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs kind=all serializes code before info in Markdown", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk(
      [{ codeTitle: "Code Snippet", codeList: [{ language: "ts", code: "const x = 1;" }] }],
      [{ content: "Info text here" }],
    ),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    const text = result.content[0].text;
    const codeIdx = text.indexOf("Code Snippet");
    const infoIdx = text.indexOf("Info text here");
    assert.ok(codeIdx >= 0 && infoIdx >= 0, "both should appear");
    assert.ok(codeIdx < infoIdx, "code should come before info");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Budget behavior ===

test("library_docs respects max_tokens budget", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  // Create code snippets with known token costs
  const snippets = Array.from({ length: 20 }, (_, i) => ({
    codeTitle: `Snippet ${i}`,
    codeTokens: 1000, // 1000 tokens each
    codeList: [{ language: "ts", code: `const x${i} = ${i};` }],
  }));
  const mock = installMockFetch(() => contextOk(snippets));
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", {
      libraryId: "/facebook/react",
      query: "useState",
      max_tokens: 5000,
    });
    // With 1000-token snippets and 5000 budget, should fit ~5
    assert.ok(result.details.codeSnippets.length <= 5, `should fit at most 5 1000-token snippets in 5000 budget, got ${result.details.codeSnippets.length}`);
    assert.equal(result.details.codeCounts.oversized, 0, "individually valid snippets are not oversized");
    assert.ok(result.details.codeCounts.omitted > 0, "snippets that do not fit the remaining budget are omitted");
    assert.match(result.content[0].text, /snippet.*omitted/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs over-budget snippet is skipped, later ones may fit", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      { codeTitle: "Huge", codeTokens: 100000, codeList: [{ language: "ts", code: "x".repeat(1000) }] },
      { codeTitle: "Small", codeTokens: 100, codeList: [{ language: "ts", code: "const x = 1;" }] },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", {
      libraryId: "/facebook/react",
      query: "useState",
      max_tokens: 1000,
    });
    assert.ok(result.details.codeCounts.oversized >= 1, "huge snippet should be oversized");
    assert.ok(result.details.codeSnippets.some((s) => s.title === "Small"), "small snippet should still be selected");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs missing token count uses ceil(length/4) estimate", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const code = "const x = 1;"; // 13 chars → ceil(13/4) = 4 tokens
  const mock = installMockFetch(() =>
    contextOk([
      { codeTitle: "NoTokens", codeList: [{ language: "ts", code }] },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    const s = result.details.codeSnippets[0];
    // The serialized markdown for this snippet is longer than just the code,
    // so tokens should be at least ceil(code.length / 4) = 4
    assert.ok(s.tokens >= 4, `token estimate should be >= ceil(13/4)=4, got ${s.tokens}`);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs uses serialized size when upstream token metadata is fractional or too low", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([{
      codeTitle: "Undercounted",
      codeTokens: 0.5,
      codeList: [{ language: "ts", code: "x".repeat(3_000) }],
    }]),
  );
  try {
    const result = await createLibraryDocsToolDefinition().execute(
      "test",
      { libraryId: "/facebook/react", query: "tokens", max_tokens: 500 },
    );
    assert.equal(result.details.codeSnippets.length, 0);
    assert.equal(result.details.codeCounts.oversized, 1);
    assert.ok(result.details.estimatedTokens <= 500);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs skips a details-oversized snippet and retains a later small snippet", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk([
    {
      codeTitle: "Details oversized",
      codeDescription: "x".repeat(140_000),
      codeList: [{ language: "ts", code: "const tooLarge = true;" }],
    },
    {
      codeTitle: "Small",
      codeList: [{ language: "ts", code: "const kept = true;" }],
    },
  ]));
  try {
    const result = await createLibraryDocsToolDefinition().execute(
      "test",
      { libraryId: "/facebook/react", query: "details cap", max_tokens: 50_000 },
    );
    assert.equal(result.details.codeCounts.oversized, 1);
    assert.equal(result.details.codeCounts.omitted, 0);
    assert.deepEqual(result.details.codeSnippets.map((snippet) => snippet.title), ["Small"]);
    assert.match(result.content[0].text, /const kept = true/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs handles near-cap high-cardinality arrays without argument expansion", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const records = '{"content":"x"},'.repeat(130_999) + '{"content":"x"}';
  const body = `{"codeSnippets":[],"infoSnippets":[${records}]}`;
  assert.ok(Buffer.byteLength(body) < 2 * 1024 * 1024, "fixture must remain below the raw cap");
  const mock = installMockFetch(() => jsonResponse(200, body));
  try {
    const result = await createLibraryDocsToolDefinition().execute(
      "test",
      { libraryId: "/facebook/react", query: "many records", kind: "info", max_tokens: 500 },
    );
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.infoCounts.received, 131_000);
    assert.ok(result.details.infoCounts.returned > 0);
    assert.ok(result.details.infoCounts.omitted > 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Opaque rules ===

test("library_docs preserves opaque rules when they fit", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk(
      [],
      [],
      { instructions: "Always use TypeScript strict mode", style: "functional" },
    ),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.ok(result.details.rules, "rules should be preserved");
    assert.equal(result.details.rulesOmitted, false);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs omits rules as whole unit when too large", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const hugeRules = { text: "x".repeat(500000) };
  const mock = installMockFetch(() => contextOk([], [], hugeRules));
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", {
      libraryId: "/facebook/react",
      query: "useState",
      max_tokens: 500,
    });
    assert.equal(result.details.rulesOmitted, true, "huge rules should be omitted as a whole");
    assert.equal(result.details.rules, null, "omitted rules should be null");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs applies the details cap to otherwise admissible rules", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk(
    [{ codeTitle: "Retained", codeList: [{ language: "ts", code: "const kept = true;" }] }],
    [],
    { text: "x".repeat(150_000) },
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute(
      "test",
      { libraryId: "/facebook/react", query: "rules", max_tokens: 50_000 },
    );
    assert.equal(result.details.rules, null);
    assert.equal(result.details.rulesOmitted, true);
    assert.match(result.content[0].text, /rules omitted/);
    assert.ok(JSON.stringify(result.details).length <= 128_000);
    assert.equal(result.details.codeSnippets.length, 1, "dropping oversized rules must not discard valid snippets");
    assert.match(result.content[0].text, /const kept = true/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Pending and error results ===

test("library_docs 202 returns pending status", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => pendingResponse("60"));
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.status, "pending");
    assert.equal(result.details.retryAfter, 60);
    assert.match(result.content[0].text, /pending|finalized|processing/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs error returns error status", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => jsonResponse(404, { error: "not_found", message: "Library not found" }));
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.status, "error");
    assert.match(result.content[0].text, /404|not found|error/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search 202 returns pending status", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => pendingResponse("30"));
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.status, "pending");
    assert.equal(result.details.retryAfter, 30);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("in-flight tool updates use pending status", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const updates = [];
  const mock = installMockFetch((url) => url.includes("/libs/search") ? searchOk([]) : contextOk());
  try {
    await createLibrarySearchToolDefinition().execute(
      "library_search",
      { libraryName: "react", query: "hooks" },
      undefined,
      (update) => updates.push(update),
    );
    await createLibraryDocsToolDefinition().execute(
      "library_docs",
      { libraryId: "/facebook/react", query: "hooks" },
      undefined,
      (update) => updates.push(update),
    );
    assert.equal(updates[0].details.status, "pending");
    assert.equal(updates[0].details.phase, "searching");
    assert.equal(updates[1].details.status, "pending");
    assert.equal(updates[1].details.phase, "fetching");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Safe URLs and fences ===

test("library_docs Markdown uses code fences with language", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      { codeTitle: "Test", codeList: [{ language: "python", code: "print('hello')" }] },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    const text = result.content[0].text;
    assert.match(text, /```python/);
    assert.match(text, /print\('hello'\)/);
    assert.match(text, /```$/m);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs handles code with unknown language safely", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      { codeTitle: "Test", codeList: [{ language: "", code: "x = 1" }] },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    const text = result.content[0].text;
    // Should still produce a fenced code block
    assert.match(text, /```/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs chooses a fence longer than embedded backtick runs and sanitizes metadata", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    contextOk([
      {
        codeTitle: "\u001b[31mTitle\nInjected",
        codeDescription: "Description\u0000text",
        codeId: "https://user:secret@example.com/path#source",
        codeList: [{ language: "ts`\nunsafe", code: "before\n```\nafter" }],
      },
    ]),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "fences" });
    const text = result.content[0].text;
    assert.match(text, /````\n(?:before\n```\nafter)\n````/);
    assert.doesNotMatch(text, /\u001b|\u0000|user:secret|unsafe/);
    assert.equal(result.details.codeSnippets[0].source, "https://example.com/path#source");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Malformed provider records ===

test("library_docs rejects a non-array codeSnippets field", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(200, { codeSnippets: "not an array", infoSnippets: [] }),
  );
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.status, "error");
    assert.match(result.details.error, /codeSnippets/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search rejects a non-array results field", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(200, { results: "not an array", searchFilterApplied: false }),
  );
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.status, "error");
    assert.match(result.details.error, /results/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search rejects a missing results field", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => jsonResponse(200, { searchFilterApplied: false }));
  try {
    const def = createLibrarySearchToolDefinition();
    const result = await def.execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(result.details.status, "error");
    assert.match(result.details.error, /results/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs rejects a non-array infoSnippets field", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(200, { codeSnippets: [], infoSnippets: "not an array" }),
  );
  try {
    const result = await createLibraryDocsToolDefinition().execute(
      "test",
      { libraryId: "/facebook/react", query: "useState" },
    );
    assert.equal(result.details.status, "error");
    assert.match(result.details.error, /infoSnippets/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search and library_docs reject non-object top-level responses", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => jsonResponse(200, null));
  try {
    const librarySearch = await createLibrarySearchToolDefinition().execute(
      "library_search",
      { libraryName: "react", query: "hooks" },
    );
    const libraryDocs = await createLibraryDocsToolDefinition().execute(
      "library_docs",
      { libraryId: "/facebook/react", query: "hooks" },
    );
    assert.equal(librarySearch.details.status, "error");
    assert.match(librarySearch.details.error, /expected an object/i);
    assert.equal(libraryDocs.details.status, "error");
    assert.match(libraryDocs.details.error, /expected an object/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Presentation tests ===

for (const [name, createDefinition] of [
  ["library_search", createLibrarySearchToolDefinition],
  ["library_docs", createLibraryDocsToolDefinition],
]) {
  test(`${name} definitions remain headless before parent decoration`, () => {
    const definition = createDefinition();
    assert.equal(definition.renderCall, undefined);
    assert.equal(definition.renderResult, undefined);
    assert.equal(definition.renderShell, undefined);
  });
}

// === Mode mapping (fast=true for fast mode) ===

test("library_search fast mode sends fast=true", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => searchOk([]));
  try {
    const def = createLibrarySearchToolDefinition();
    await def.execute("test", { libraryName: "react", query: "hooks", mode: "fast" });
    const url = new URL(mock.calls[0].url);
    assert.equal(url.searchParams.get("fast"), "true");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search and library_docs details record effective mode and local limits", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch((url) => url.includes("/libs/search") ? searchOk([]) : contextOk());
  try {
    const librarySearch = await createLibrarySearchToolDefinition().execute(
      "library_search",
      { libraryName: "react", query: "hooks", mode: "fast", limit: 3 },
    );
    const libraryDocs = await createLibraryDocsToolDefinition().execute(
      "library_docs",
      { libraryId: "/facebook/react", query: "hooks", mode: "fast", max_tokens: 900 },
    );
    assert.equal(librarySearch.details.mode, "fast");
    assert.equal(librarySearch.details.limit, 3);
    assert.equal(libraryDocs.details.mode, "fast");
    assert.equal(libraryDocs.details.maxTokens, 900);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs fast mode sends fast=true", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk());
  try {
    const def = createLibraryDocsToolDefinition();
    await def.execute("test", { libraryId: "/facebook/react", query: "useState", mode: "fast" });
    const url = new URL(mock.calls[0].url);
    assert.equal(url.searchParams.get("fast"), "true");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs always sends type=json", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk());
  try {
    const def = createLibraryDocsToolDefinition();
    await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    const url = new URL(mock.calls[0].url);
    assert.equal(url.searchParams.get("type"), "json");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs max_tokens is not sent upstream", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk());
  try {
    const def = createLibraryDocsToolDefinition();
    await def.execute("test", { libraryId: "/facebook/react", query: "useState", max_tokens: 5000 });
    const url = new URL(mock.calls[0].url);
    assert.equal(url.searchParams.has("max_tokens"), false, "max_tokens should not be sent upstream");
    assert.equal(url.searchParams.has("maxTokens"), false);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === redirect details ===

test("library_docs details include redirect info when redirected", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch((_url, _init, i) => {
    if (i === 0) {
      return new Response(JSON.stringify({ redirectUrl: "/facebook/react-canonical" }), {
        status: 301,
        headers: { "Content-Type": "application/json", Location: "https://context7.com/facebook/react-canonical" },
      });
    }
    return contextOk();
  });
  try {
    const def = createLibraryDocsToolDefinition();
    const result = await def.execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.redirected, true);
    assert.equal(result.details.finalLibraryId, "/facebook/react-canonical");
    assert.equal(result.details.libraryId, "/facebook/react");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === StringEnum schema shape ===

test("library_search and library_docs enum properties use StringEnum", () => {
  const searchProps = createLibrarySearchToolDefinition().parameters.properties;
  assert.deepEqual(searchProps.mode.enum, ["quality", "fast"]);
  assert.equal(searchProps.mode.anyOf, undefined);

  const docsProps = createLibraryDocsToolDefinition().parameters.properties;
  assert.deepEqual(docsProps.mode.enum, ["quality", "fast"]);
  assert.equal(docsProps.mode.anyOf, undefined);
  assert.deepEqual(docsProps.kind.enum, ["all", "code", "info"]);
  assert.equal(docsProps.kind.anyOf, undefined);
  assert.equal(docsProps.version.maxLength, 100);
  assert.equal(docsProps.language.maxLength, 40);
});

// === Shared rank ordering ===

test("library_docs merges code and info snippets by shared rank", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk(
    [
      { codeTitle: "Code One", codeList: [{ language: "ts", code: "const one = 1;" }], rank: 1 },
      { codeTitle: "Code Two", codeList: [{ language: "ts", code: "const two = 2;" }], rank: 2 },
      { codeTitle: "Code Four", codeList: [{ language: "ts", code: "const four = 4;" }], rank: 4 },
    ],
    [
      { breadcrumb: "Info Three", content: "Info three text", rank: 3 },
      { breadcrumb: "Info Five", content: "Info five text", rank: 5 },
    ],
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/facebook/react", query: "ranks" });
    const text = result.content[0].text;
    const markers = ["Code One", "Code Two", "Info three text", "Code Four", "Info five text"];
    const positions = markers.map((marker) => text.indexOf(marker));
    assert.ok(positions.every((position) => position >= 0), "all snippets should appear");
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, "text follows merged rank order");
    assert.deepEqual(result.details.codeSnippets.map((snippet) => snippet.rank), [1, 2, 4]);
    assert.deepEqual(result.details.infoSnippets.map((snippet) => snippet.rank), [3, 5]);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs budget selection follows merged rank order", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk(
    [{ codeTitle: "Low relevance code", codeTokens: 450, codeList: [{ language: "ts", code: "const low = true;" }], rank: 2 }],
    [{ breadcrumb: "Top info", content: "Top ranked info", contentTokens: 450, rank: 1 }],
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/facebook/react",
      query: "budget",
      max_tokens: 500,
    });
    assert.equal(result.details.infoSnippets.length, 1);
    assert.equal(result.details.codeSnippets.length, 0);
    assert.equal(result.details.codeCounts.omitted, 1);
    assert.match(result.content[0].text, /Top ranked info/);
    assert.doesNotMatch(result.content[0].text, /Low relevance code/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs places ranked snippets first and keeps stable order without rank", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk(
    [
      { codeTitle: "Code A", codeList: [{ language: "ts", code: "const a = 1;" }], rank: 2 },
      { codeTitle: "Code B", codeList: [{ language: "ts", code: "const b = 2;" }], rank: 2 },
      { codeTitle: "Code C", codeList: [{ language: "ts", code: "const c = 3;" }] },
    ],
    [
      { breadcrumb: "Info D", content: "Info D text", rank: 1 },
      { breadcrumb: "Info E", content: "Info E text" },
    ],
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/facebook/react", query: "stable" });
    const text = result.content[0].text;
    const markers = ["Info D text", "Code A", "Code B", "Code C", "Info E text"];
    const positions = markers.map((marker) => text.indexOf(marker));
    assert.ok(positions.every((position) => position >= 0), "all snippets should appear");
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, "ranked snippets first, unranked in provider order");
    assert.equal(result.details.codeSnippets[2].rank, undefined);
    assert.equal(result.details.infoSnippets[1].rank, undefined);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Migration and version semantics ===

test("library_docs reports a 200 library move when the base ID changes", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk(
    [{ codeTitle: "Moved", codeList: [{ language: "ts", code: "const moved = true;" }] }],
    [],
    undefined,
    { libraryId: "/new/lib" },
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/old/lib", query: "move" });
    assert.equal(result.details.redirected, true);
    assert.equal(result.details.finalLibraryId, "/new/lib");
    assert.equal(result.details.libraryId, "/old/lib");
    assert.ok(
      result.content[0].text.startsWith("Context7 moved: /old/lib -> /new/lib. Use /new/lib in later requests.\n\n"),
      "migration notice must lead the text",
    );
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs keeps a clean base finalLibraryId when a moved response echoes @version", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk(
    [{ codeTitle: "Moved", codeList: [{ language: "ts", code: "const moved = true;" }] }],
    [],
    undefined,
    { libraryId: "/new/lib@15" },
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/old/lib",
      query: "move",
      version: "15",
    });
    assert.equal(result.details.redirected, true);
    assert.equal(result.details.finalLibraryId, "/new/lib");
    assert.ok(result.content[0].text.startsWith("Context7 moved: /old/lib -> /new/lib. Use /new/lib in later requests."));
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs treats a libraryId @version echo as the same library, not a move", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const version = {
    libraryId: "/vercel/next.js/v15.5.28",
    requested: "15",
    served: "v15.5.28",
    status: "verified",
  };
  const mock = installMockFetch(() => contextOk(
    [{ codeTitle: "Routing", codeList: [{ language: "typescript", code: "const route = true;" }], rank: 1 }],
    [],
    undefined,
    { libraryId: "/vercel/next.js@15", version },
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/vercel/next.js",
      query: "routing",
      version: "15",
    });
    assert.equal(result.details.redirected, false);
    assert.equal(result.details.finalLibraryId, "/vercel/next.js");
    assert.doesNotMatch(result.content[0].text, /moved/i);
    assert.ok(
      result.content[0].text.startsWith("Version: v15.5.28 (requested 15, verified).\n\n"),
      "verified version note leads the text",
    );
    assert.deepEqual(result.details.version, version);
    assert.equal(result.details.requestedVersion, "15");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs version notes cover unverified fallback, currentVersion, and noMatchIn", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const bodies = [
    {
      codeSnippets: [],
      infoSnippets: [],
      version: { libraryId: "/x/y", requested: "99.99.99", served: null, status: "unverified" },
    },
    {
      codeSnippets: [],
      infoSnippets: [],
      version: { libraryId: "/x/y", requested: "15", served: "v14.3.0", status: "unverified", currentVersion: "v16.0.3" },
    },
    {
      codeSnippets: [],
      infoSnippets: [],
      version: { libraryId: "/x/y", requested: "14", served: "v16.0.3", status: "verified", noMatchIn: "v16.0.3" },
    },
    {
      codeSnippets: [],
      infoSnippets: [],
      version: { libraryId: "/x/y", requested: "14", served: null, status: "unverified", noMatchIn: "v16.0.3" },
    },
  ];
  const mock = installMockFetch((_url, _init, index) => jsonResponse(200, bodies[index]));
  try {
    const def = createLibraryDocsToolDefinition();
    const first = await def.execute("test", { libraryId: "/x/y", query: "versions", version: "99.99.99" });
    assert.ok(first.content[0].text.startsWith(
      "Version note: requested 99.99.99 not indexed; falling back to default docs (unverified).\n\n",
    ));
    assert.equal(first.details.version.served, null);

    const second = await def.execute("test", { libraryId: "/x/y", query: "versions", version: "15" });
    assert.ok(second.content[0].text.startsWith(
      "Version note: requested 15 not indexed; falling back to v14.3.0 (unverified, current v16.0.3).\n\n",
    ));
    assert.equal(second.details.version.currentVersion, "v16.0.3");

    const third = await def.execute("test", { libraryId: "/x/y", query: "versions", version: "14" });
    assert.ok(third.content[0].text.startsWith(
      "Version note: no match in v16.0.3; serving v16.0.3 (requested 14, verified; may include APIs not in v16.0.3).\n\n",
    ));

    const fourth = await def.execute("test", { libraryId: "/x/y", query: "versions", version: "14" });
    assert.ok(fourth.content[0].text.startsWith(
      "Version note: no match in v16.0.3; serving default docs (requested 14, unverified; may include APIs not in v16.0.3).\n\n",
    ));
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === New optional parameters ===

test("library_docs forwards version and language and records them in details", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk());
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/vercel/next.js/v14.2.0",
      query: "routing",
      version: "15",
      language: "TypeScript",
    });
    const url = new URL(mock.calls[0].url);
    assert.equal(url.searchParams.get("libraryId"), "/vercel/next.js/v14.2.0");
    assert.equal(url.searchParams.get("version"), "15");
    assert.equal(url.searchParams.get("language"), "TypeScript");
    assert.equal(result.details.requestedVersion, "15");
    assert.equal(result.details.language, "TypeScript");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs omits version and language query params when absent", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk());
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/facebook/react", query: "useState" });
    const url = new URL(mock.calls[0].url);
    assert.equal(url.searchParams.has("version"), false);
    assert.equal(url.searchParams.has("language"), false);
    assert.equal(result.details.requestedVersion, undefined);
    assert.equal(result.details.language, undefined);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs rejects invalid version and language inputs before networking", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => contextOk());
  try {
    const cases = [
      [{ libraryId: "/facebook/react", query: "x", version: "   " }, "Invalid version"],
      [{ libraryId: "/facebook/react", query: "x", version: "bad version!" }, "Invalid version"],
      [{ libraryId: "/facebook/react", query: "x", version: "v".repeat(101) }, "Invalid version"],
      [{ libraryId: "/facebook/react", query: "x", language: "   " }, "Invalid language"],
      [{ libraryId: "/facebook/react", query: "x", language: "L".repeat(41) }, "Invalid language"],
      [{ libraryId: "/facebook/react", query: "x", language: "Type\u0000Script" }, "Invalid language"],
    ];
    for (const [params, expectedError] of cases) {
      const result = await createLibraryDocsToolDefinition().execute("test", params);
      assert.equal(result.details.status, "error");
      assert.equal(result.details.error, expectedError);
      assert.match(result.content[0].text, /^Error: /);
    }
    assert.equal(mock.calls.length, 0, "invalid inputs must not reach the network");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Pending, error, and anonymous rate limits ===

test("library_docs 202 passes through the provider reason", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(202, { error: "library_not_finalized", message: "Library is still processing" }, { "Retry-After": "60" }),
  );
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(result.details.status, "pending");
    assert.equal(result.details.phase, "done");
    assert.equal(result.details.retryAfter, 60);
    assert.match(
      result.content[0].text,
      /Documentation pending \(library not finalized\)\. Retry in 60s\. Context7 202: library_not_finalized: Library is still processing/,
    );
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search 202 passes through the provider reason", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() =>
    jsonResponse(202, { error: "library_not_finalized", message: "Library is still processing" }, { "Retry-After": "30" }),
  );
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "Next.js", query: "routing" });
    assert.equal(result.details.status, "pending");
    assert.equal(result.details.phase, "done");
    assert.match(result.content[0].text, /Library search pending\. Retry in 30s\. Context7 202: library_not_finalized: Library is still processing/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs 404 preserves provider errors and parses an optional version object", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const version = { requested: "99", served: null, status: "unverified" };
  const mock = installMockFetch(() =>
    jsonResponse(404, { error: "library_not_found", message: "Library not found", version }),
  );
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/missing/lib", query: "useState" });
    assert.equal(result.details.status, "error");
    assert.equal(result.details.phase, "done");
    assert.match(result.content[0].text, /^Error: Context7 404: library_not_found: Library not found/);
    assert.deepEqual(result.details.version, version);
    assert.equal(result.details.libraryId, "/missing/lib");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("anonymous 429 error text includes API key guidance", async () => {
  const savedKey = process.env.CONTEXT7_API_KEY;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  delete process.env.CONTEXT7_API_KEY;
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  const mock = installMockFetch(() =>
    jsonResponse(429, { error: "rate_limited", message: "Rate limited" }, { "Retry-After": "0" }),
  );
  try {
    const searchResult = await createLibrarySearchToolDefinition().execute("test", { libraryName: "Next.js", query: "routing" });
    assert.equal(searchResult.details.status, "error");
    assert.equal(mock.calls.length, 2, "one retry before the final 429 error");
    assert.match(
      searchResult.content[0].text,
      /Context7 429: rate_limited: Rate limited\. Set CONTEXT7_API_KEY \(create a free key at https:\/\/context7\.com\/dashboard\) for higher rate limits\./,
    );

    const docsResult = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/facebook/react", query: "useState" });
    assert.equal(docsResult.details.status, "error");
    assert.match(docsResult.content[0].text, /Set CONTEXT7_API_KEY \(create a free key at https:\/\/context7\.com\/dashboard\) for higher rate limits\./);
  } finally {
    mock.restore();
    if (savedKey === undefined) delete process.env.CONTEXT7_API_KEY;
    else process.env.CONTEXT7_API_KEY = savedKey;
    if (savedAgentDir !== undefined) process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    else delete process.env.PI_CODING_AGENT_DIR;
  }
});

// === Compact library_search output ===

test("library_search renders titles and descriptions on one line", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => searchOk([{
    id: "/facebook/react",
    title: "React\n  Library",
    description: "Line one\nline   two\tline three",
  }]));
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "react", query: "hooks" });
    assert.equal(
      result.content[0].text,
      "[1] React Library\n    ID: /facebook/react\n    Line one line two line three",
    );
    assert.equal(result.details.candidates[0].description, "Line one\nline   two\tline three");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search maps reputation labels and omits zero benchmark", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => searchOk([
    { id: "/t/high", title: "High", trustScore: 7, benchmarkScore: 78.99, totalSnippets: 9167 },
    { id: "/t/medium", title: "Medium", trustScore: 4, benchmarkScore: 0 },
    { id: "/t/low", title: "Low", trustScore: 1 },
    { id: "/t/unknown", title: "Unknown", trustScore: 0 },
    { id: "/t/missing", title: "Missing" },
  ]));
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "labels", query: "labels" });
    const blocksByTitle = Object.fromEntries(result.content[0].text.split("\n\n").map((block) => [
      block.split("\n")[0].replace(/^\[\d+\] /, ""),
      block,
    ]));
    assert.match(blocksByTitle.High, /Snippets: 9167/);
    assert.match(blocksByTitle.High, /Reputation: High/);
    assert.match(blocksByTitle.High, /Benchmark: 78\.99/);
    assert.match(blocksByTitle.Medium, /Reputation: Medium/);
    assert.doesNotMatch(blocksByTitle.Medium, /Benchmark:/);
    assert.match(blocksByTitle.Low, /Reputation: Low/);
    assert.match(blocksByTitle.Unknown, /Reputation: Unknown/);
    assert.doesNotMatch(blocksByTitle.Missing, /Reputation:/);
    assert.deepEqual(result.details.candidates.map((candidate) => candidate.trustScore), [7, 4, 1, 0, undefined]);
    assert.equal(result.details.candidates[1].benchmarkScore, 0);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search limits version display while retaining full details", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const versions = Array.from({ length: 23 }, (_, index) => `v${index + 1}`);
  const mock = installMockFetch(() => searchOk([{ id: "/x/y", title: "X", versions }]));
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "x", query: "versions" });
    assert.match(result.content[0].text, /Versions: v1, v2, v3, v4, v5, v6, v7, v8, v9, v10 \(\+13 more\)/);
    assert.deepEqual(result.details.candidates[0].versions, versions);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search hides redundant metadata from text while details stay complete", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch(() => searchOk([{
    id: "/vercel/next.js",
    title: "Next.js",
    description: "React framework",
    branch: "canary",
    lastUpdateDate: "2026-12-01T00:00:00.000Z",
    state: "finalized",
    totalTokens: 123456,
    totalSnippets: 9167,
    stars: 130000,
    trustScore: 9.7,
    benchmarkScore: 78.99,
    versions: ["v15", "v14"],
  }]));
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "Next.js", query: "routing" });
    const text = result.content[0].text;
    assert.doesNotMatch(text, /branch:|updated:|state:|tokens:|stars:/);
    assert.doesNotMatch(text, /Source:/);
    const candidate = result.details.candidates[0];
    assert.equal(candidate.branch, "canary");
    assert.equal(candidate.lastUpdateDate, "2026-12-01T00:00:00.000Z");
    assert.equal(candidate.state, "finalized");
    assert.equal(candidate.totalTokens, 123456);
    assert.equal(candidate.stars, 130000);
    assert.equal(candidate.source, undefined);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Kind filtering statistics ===

test("library_docs kind filtering does not count the excluded kind's invalid snippets", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const mock = installMockFetch((_url, _init, index) => {
    if (index === 0) {
      return contextOk(
        [{ codeTitle: "Good", codeList: [{ language: "ts", code: "const ok = true;" }] }],
        [{ content: 123 }],
      );
    }
    return contextOk(
      [{ codeTitle: "Bad", codeList: [] }],
      [{ content: "Good info" }],
    );
  });
  try {
    const def = createLibraryDocsToolDefinition();
    const codeOnly = await def.execute("test", { libraryId: "/facebook/react", query: "kind", kind: "code" });
    assert.equal(codeOnly.details.status, "ready");
    assert.equal(codeOnly.details.codeSnippets.length, 1);
    assert.equal(codeOnly.details.infoCounts.received, 1);
    assert.equal(codeOnly.details.infoCounts.invalid, 0);
    assert.doesNotMatch(codeOnly.content[0].text, /invalid/i);

    const infoOnly = await def.execute("test", { libraryId: "/facebook/react", query: "kind", kind: "info" });
    assert.equal(infoOnly.details.status, "ready");
    assert.equal(infoOnly.details.infoSnippets.length, 1);
    assert.equal(infoOnly.details.codeCounts.invalid, 0);
    assert.doesNotMatch(infoOnly.content[0].text, /invalid/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Realistic provider fixtures ===

test("library_docs consumes the live context response shape", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const codeSnippets = [1, 2, 4].map((rank) => ({
    codeTitle: `Code ${rank}`,
    codeDescription: "Example description",
    codeLanguage: "ts",
    codeTokens: 50,
    codeId: "https://github.com/vercel/next.js/blob/v15.5.28/docs/page.mdx",
    pageTitle: "Upgrade to Next.js 16",
    codeList: [{ language: "typescript", code: `const v${rank} = ${rank};` }],
    generationDate: "2026-12-01T00:00:00Z",
    rank,
  }));
  const infoSnippets = [3, 5].map((rank) => ({
    pageId: "https://github.com/vercel/next.js/blob/v15.5.28/docs/info.mdx",
    breadcrumb: `Breadcrumb ${rank}`,
    content: `Info content ${rank}`,
    contentTokens: 30,
    rank,
  }));
  const version = {
    libraryId: "/vercel/next.js/v15.5.28",
    requested: "15",
    served: "v15.5.28",
    status: "verified",
  };
  const mock = installMockFetch(() => jsonResponse(200, {
    libraryId: "/vercel/next.js@15",
    codeSnippets,
    infoSnippets,
    version,
  }));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/vercel/next.js",
      query: "app router middleware",
      version: "15",
      language: "TypeScript",
    });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.redirected, false);
    assert.equal(result.details.finalLibraryId, "/vercel/next.js");
    assert.equal(result.details.rules, null);
    assert.deepEqual(result.details.version, version);
    assert.deepEqual(result.details.codeSnippets.map((snippet) => snippet.rank), [1, 2, 4]);
    assert.deepEqual(result.details.infoSnippets.map((snippet) => snippet.rank), [3, 5]);
    const text = result.content[0].text;
    assert.ok(text.startsWith("Version: v15.5.28 (requested 15, verified).\n\n"));
    const markers = ["Code 1", "Code 2", "Info content 3", "Code 4", "Info content 5"];
    const positions = markers.map((marker) => text.indexOf(marker));
    assert.ok(positions.every((position) => position >= 0));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search consumes the live search response shape without source", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const versions = [
    "v14.3.0-canary.87", "v13.5.11", "v15.4.0-canary.82", "01-02-copy_58398",
    "v16.0.3", "v16.1.6", "15-6-0-canary-57", "v16.2.9", "v15.5.28", "v14.2.0",
    "v13.4.0", "v12.0.0",
  ];
  const mock = installMockFetch(() => jsonResponse(200, {
    results: [{
      id: "/vercel/next.js",
      title: "Next.js",
      description: "Next.js is a React framework for building full-stack web applications, featuring the create-next-app CLI, App Router, and more.",
      branch: "canary",
      lastUpdateDate: "2026-12-01T00:00:00.000Z",
      state: "finalized",
      totalTokens: 123456,
      totalSnippets: 9167,
      stars: 130000,
      trustScore: 9.7,
      benchmarkScore: 78.99,
      versions,
    }],
    searchFilterApplied: false,
  }));
  try {
    const result = await createLibrarySearchToolDefinition().execute("test", { libraryName: "Next.js", query: "app router middleware" });
    const text = result.content[0].text;
    assert.match(text, /^\[1\] Next\.js\n    ID: \/vercel\/next\.js\n    Next\.js is a React framework/);
    assert.match(text, /Snippets: 9167 · Reputation: High · Benchmark: 78\.99/);
    assert.match(text, /Versions: v14\.3\.0-canary\.87, v13\.5\.11, .* \(\+2 more\)/);
    assert.doesNotMatch(text, /Source:/);
    const candidate = result.details.candidates[0];
    assert.equal(candidate.trustScore, 9.7);
    assert.equal(candidate.benchmarkScore, 78.99);
    assert.equal(candidate.source, undefined);
    assert.deepEqual(candidate.versions, versions);
    assert.equal(candidate.branch, "canary");
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Blind-review regression fixes ===

test("library_docs migration notice uses the finalLibraryId for explicit versions", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const responseIds = ["/new/repo/v1", "/new/repo/v1", "/new/repo@15"];
  const mock = installMockFetch((_url, _init, index) => contextOk(
    [{ codeTitle: "Moved", codeList: [{ language: "ts", code: "const moved = true;" }] }],
    [],
    undefined,
    { libraryId: responseIds[index] },
  ));
  try {
    const def = createLibraryDocsToolDefinition();

    const bySuffix = await def.execute("test", { libraryId: "/old/repo/v1", query: "move" });
    assert.equal(bySuffix.details.finalLibraryId, "/new/repo/v1");
    assert.ok(bySuffix.content[0].text.startsWith(
      "Context7 moved: /old/repo/v1 -> /new/repo/v1. Use /new/repo/v1 in later requests.\n\n",
    ));
    assert.ok(bySuffix.content[0].text.includes(
      `-> ${bySuffix.details.finalLibraryId}. Use ${bySuffix.details.finalLibraryId} in later requests.`,
    ));

    const withVersion = await def.execute("test", { libraryId: "/old/repo", query: "move", version: "15" });
    assert.equal(withVersion.details.finalLibraryId, "/new/repo/v1");
    assert.ok(withVersion.content[0].text.startsWith(
      "Context7 moved: /old/repo -> /new/repo/v1. Use /new/repo/v1 in later requests.\n\n",
    ));
    assert.ok(withVersion.content[0].text.includes(
      `-> ${withVersion.details.finalLibraryId}. Use ${withVersion.details.finalLibraryId} in later requests.`,
    ));

    const echoedVersion = await def.execute("test", { libraryId: "/old/repo", query: "move", version: "15" });
    assert.equal(echoedVersion.details.finalLibraryId, "/new/repo");
    assert.ok(echoedVersion.content[0].text.startsWith(
      "Context7 moved: /old/repo -> /new/repo. Use /new/repo in later requests.\n\n",
    ));
    assert.ok(echoedVersion.content[0].text.includes(
      `-> ${echoedVersion.details.finalLibraryId}. Use ${echoedVersion.details.finalLibraryId} in later requests.`,
    ));
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs bounds provider version metadata and respects max_tokens", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const huge = "x".repeat(5000);
  const mock = installMockFetch(() => contextOk(
    [
      { codeTitle: "Small", codeTokens: 20, codeList: [{ language: "ts", code: "const small = true;" }] },
      { codeTitle: "Medium", codeTokens: 150, codeList: [{ language: "ts", code: "const medium = true;" }] },
    ],
    [],
    undefined,
    {
      version: {
        libraryId: "/vercel/next.js/v15.5.28",
        requested: huge,
        served: huge,
        status: "verified",
      },
    },
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/vercel/next.js",
      query: "budget",
      max_tokens: 500,
    });
    assert.equal(result.details.status, "ready");
    assert.ok(result.details.version.requested.length <= 120);
    assert.ok(result.details.version.served.length <= 120);
    assert.equal(result.details.version.libraryId, "/vercel/next.js/v15.5.28");
    assert.ok(result.content[0].text.length <= 200_000);
    assert.ok(result.content[0].text.length <= 500 * 4, "text stays within the 500-token character budget");
    assert.ok(JSON.stringify(result.details).length <= 128_000);
    assert.ok(result.details.estimatedTokens <= 500);
    assert.ok(!result.content[0].text.includes(huge));
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs truncates huge version fields so details stays within the details cap", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const huge = "x".repeat(130_000);
  const mock = installMockFetch(() => contextOk([], [], undefined, {
    version: { libraryId: "/vercel/next.js", requested: huge, served: null, status: "unverified" },
  }));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: "/vercel/next.js",
      query: "cap",
    });
    assert.equal(result.details.status, "ready");
    assert.equal(result.details.version.requested.length, 120);
    assert.equal(result.details.version.served, null);
    assert.ok(JSON.stringify(result.details).length <= 128_000);
    assert.ok(result.content[0].text.length <= 200_000);
    assert.ok(result.details.estimatedTokens <= 12_000);
    assert.ok(!result.content[0].text.includes(huge));
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs rejects malformed library IDs in input and provider metadata", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const oldId = "/old/repo";
  const overlongId = `/new/${"x".repeat(500)}`;
  const bodies = [
    { codeSnippets: [], infoSnippets: [], libraryId: overlongId },
    { codeSnippets: [], infoSnippets: [], libraryId: "/new/re\npo" },
    { codeSnippets: [], infoSnippets: [], libraryId: "/new/re\tpo" },
    { codeSnippets: [], infoSnippets: [], libraryId: "/new/re po" },
    { codeSnippets: [], infoSnippets: [], libraryId: "/new/re\u0000po" },
    {
      codeSnippets: [],
      infoSnippets: [],
      version: { libraryId: overlongId, requested: "15", served: "v15", status: "verified" },
    },
    {
      codeSnippets: [],
      infoSnippets: [],
      version: { libraryId: "/new/re\npo", requested: "15", served: "v15", status: "verified" },
    },
  ];
  const mock = installMockFetch((_url, _init, index) => jsonResponse(200, bodies[index]));
  try {
    const def = createLibraryDocsToolDefinition();
    for (const badId of ["/facebook/re\nact", "/facebook/re act", "/facebook/re\tact", "/facebook/re\u0000act"]) {
      const invalid = await def.execute("test", { libraryId: badId, query: "ids" });
      assert.equal(invalid.details.status, "error");
      assert.equal(invalid.details.error, "Invalid libraryId");
    }
    assert.equal(mock.calls.length, 0, "invalid libraryId inputs must not reach the network");

    for (let index = 0; index < 5; index++) {
      const result = await def.execute("test", { libraryId: oldId, query: "ids" });
      assert.equal(result.details.status, "ready");
      assert.equal(result.details.redirected, false);
      assert.equal(result.details.finalLibraryId, oldId);
      assert.doesNotMatch(result.content[0].text, /Context7 moved/);
    }
    for (let index = 5; index < bodies.length; index++) {
      const result = await def.execute("test", { libraryId: oldId, query: "ids", version: "15" });
      assert.equal(result.details.status, "ready");
      assert.equal(result.details.version.libraryId, undefined);
      assert.ok(result.content[0].text.startsWith("Version: v15 (requested 15, verified).\n\n"));
    }
    assert.equal(mock.calls.length, bodies.length);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs keeps long migration and version notes within all caps at max_tokens 500", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const oldId = `/${"a".repeat(248)}/${"b".repeat(250)}`;
  const newId = `/${"c".repeat(248)}/${"d".repeat(250)}`;
  const noteValue = "v".repeat(120);
  const mock = installMockFetch(() => contextOk(
    [{ codeTitle: "Doc", codeTokens: 40, codeList: [{ language: "ts", code: "const doc = true;" }] }],
    [],
    undefined,
    {
      libraryId: newId,
      version: {
        libraryId: newId,
        requested: noteValue,
        served: noteValue,
        status: "unverified",
        currentVersion: noteValue,
      },
    },
  ));
  try {
    const result = await createLibraryDocsToolDefinition().execute("test", {
      libraryId: oldId,
      query: "pressure",
      max_tokens: 500,
    });
    assert.equal(result.details.status, "ready");
    assert.equal(oldId.length, 500);
    assert.equal(newId.length, 500);
    assert.equal(result.details.libraryId, oldId);
    assert.equal(result.details.finalLibraryId, newId);
    const text = result.content[0].text;
    assert.ok(text.startsWith(`Context7 moved: ${oldId} -> ${newId}. Use ${newId} in later requests.`));
    assert.ok(text.length <= 200_000);
    assert.ok(text.length <= 500 * 4, "header notes and content stay within the max_tokens character budget");
    assert.ok(result.details.estimatedTokens <= 500);
    assert.ok(JSON.stringify(result.details).length <= 128_000);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_docs does not invent version notes from incomplete version objects", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const bodies = [
    { codeSnippets: [], infoSnippets: [], version: { libraryId: "/facebook/react" } },
    { codeSnippets: [], infoSnippets: [], version: { served: null } },
    { codeSnippets: [], infoSnippets: [], version: { requested: "15", served: null } },
    { codeSnippets: [], infoSnippets: [], version: { status: "unverified" } },
    { codeSnippets: [], infoSnippets: [], version: { status: "verified", served: "v15" } },
  ];
  const mock = installMockFetch((_url, _init, index) => jsonResponse(200, bodies[index]));
  try {
    const def = createLibraryDocsToolDefinition();

    const onlyLibraryId = await def.execute("test", { libraryId: "/facebook/react", query: "versions" });
    assert.deepEqual(onlyLibraryId.details.version, { libraryId: "/facebook/react" });
    assert.doesNotMatch(onlyLibraryId.content[0].text, /Version/);

    const onlyServedNull = await def.execute("test", { libraryId: "/facebook/react", query: "versions" });
    assert.deepEqual(onlyServedNull.details.version, { served: null });
    assert.doesNotMatch(onlyServedNull.content[0].text, /Version/);

    const requestedNull = await def.execute("test", { libraryId: "/facebook/react", query: "versions" });
    assert.ok(requestedNull.content[0].text.startsWith(
      "Version note: requested 15 not indexed; falling back to default docs.\n\n",
    ));
    assert.doesNotMatch(requestedNull.content[0].text, /unknown/i);

    const unverified = await def.execute("test", { libraryId: "/facebook/react", query: "versions" });
    assert.ok(unverified.content[0].text.startsWith(
      "Version note: falling back to default docs (unverified).\n\n",
    ));
    assert.doesNotMatch(unverified.content[0].text, /unknown/i);

    const verified = await def.execute("test", { libraryId: "/facebook/react", query: "versions" });
    assert.ok(verified.content[0].text.startsWith("Version: v15 (verified).\n\n"));
    assert.doesNotMatch(verified.content[0].text, /unknown/i);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

test("library_search and library_docs keep multiline 202 provider reasons single-line", async () => {
  process.env.CONTEXT7_API_KEY = "test-key";
  const body = { error: "library_not_finalized", message: "line one\r\nline two\nline three" };
  const mock = installMockFetch((url) => (
    url.includes("/libs/search")
      ? jsonResponse(202, body, { "Retry-After": "30" })
      : jsonResponse(202, body, { "Retry-After": "60" })
  ));
  try {
    const searchResult = await createLibrarySearchToolDefinition().execute("test", { libraryName: "Next.js", query: "routing" });
    assert.equal(searchResult.details.status, "pending");
    assert.match(searchResult.content[0].text, /Library search pending\. Retry in 30s\. Context7 202: library_not_finalized: line one line two line three$/);
    assert.doesNotMatch(searchResult.content[0].text, /[\r\n]/);

    const docsResult = await createLibraryDocsToolDefinition().execute("test", { libraryId: "/facebook/react", query: "hooks" });
    assert.equal(docsResult.details.status, "pending");
    assert.match(docsResult.content[0].text, /Documentation pending \(library not finalized\)\. Retry in 60s\. Context7 202: library_not_finalized: line one line two line three$/);
    assert.doesNotMatch(docsResult.content[0].text, /[\r\n]/);
  } finally {
    mock.restore();
    delete process.env.CONTEXT7_API_KEY;
  }
});

// === Run ===

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL: ${name} — ${error instanceof Error ? error.message : String(error)}`);
  }
}

// === Cleanup ===
rmSync(tempAgentDir, { recursive: true, force: true });

console.log(`\n${tests.length} tests, ${failed} failed`);
if (failed > 0) process.exit(1);
