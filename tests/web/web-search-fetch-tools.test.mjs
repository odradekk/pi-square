import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Module from "node:module";

import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import jiti from "jiti";

// Initialize the global theme so getMarkdownTheme()/keyHint() produce
// deterministic styled output for the render assertions below.
initTheme();

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, "..", "..");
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

function installMockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    const record = { url: urlStr, headers: {}, method: init?.method ?? "GET", body: init?.body, signal: init?.signal };
    if (init?.headers) {
      const h = init.headers;
      if (h instanceof Headers) {
        for (const [k, v] of h.entries()) record.headers[k] = v;
      } else if (typeof h === "object") {
        for (const [k, v] of Object.entries(h)) record.headers[k] = String(v);
      }
    }
    calls.push(record);
    return await handler(urlStr, init, calls.length - 1, record);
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

function searchOk(entries, extra = {}) {
  return jsonResponse(200, { data: entries, ...extra });
}

function readerOk({ title = "", url, finalUrl, description = "", content, usage, links, images, warning, publishedTime }) {
  const data = { title, url, description, content };
  if (finalUrl) data.url = finalUrl;
  if (usage) data.usage = usage;
  if (links) data.links = links;
  if (images) data.images = images;
  if (warning !== undefined) data.warning = warning;
  if (publishedTime !== undefined) data.publishedTime = publishedTime;
  return jsonResponse(200, { data });
}

// ---------------------------------------------------------------------------
// Load tool modules
// ---------------------------------------------------------------------------

const webSearchModule = load(join(packageRoot, "src", "web", "tools", "web-search.ts"));
const webFetchModule = load(join(packageRoot, "src", "web", "tools", "web-fetch.ts"));
const renderModule = load(join(packageRoot, "src", "web", "shared", "render.ts"));

const { createWebSearchToolDefinition, registerWebSearchTool } = webSearchModule;
const { createWebFetchToolDefinition, registerWebFetchTool } = webFetchModule;
const { formatMarkdownLink, formatMarkdownUrl, sanitizeMarkdownForTerminal } = renderModule;

// ---------------------------------------------------------------------------
// Render helpers
// ---------------------------------------------------------------------------

// Passthrough theme for the `theme` render argument. keyHint() and the
// Markdown component use the real global theme; we strip ANSI before asserting.
const plainTheme = {
  fg(_color, text) {
    return String(text);
  },
  bold(text) {
    return String(text);
  },
  bg(_color, text) {
    return String(text);
  },
};

const NO_CONTEXT = { lastComponent: undefined };

function render(component, width) {
  return component.render(width).map((line) => stripVTControlCharacters(line));
}

function assertMaxWidth(renderedLines, width) {
  for (const line of renderedLines) {
    assert.ok(
      visibleWidth(line) <= width,
      `rendered line exceeds width ${width} (${visibleWidth(line)}): ${JSON.stringify(line)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Temp agent dir for missing-key tests
// ---------------------------------------------------------------------------

const tempAgentDir = mkdtempSync(join(tmpdir(), "pi-square-web-tools-test-"));
writeFileSync(join(tempAgentDir, "settings.json"), "{}");
writeFileSync(join(tempAgentDir, "auth.json"), "{}");

// Bodies with >= 200 non-whitespace characters so the web_fetch thin-content
// retry threshold is NOT triggered by default.
const LONG_BODY = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(6);
const LONG_BODY_B = "Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris. ".repeat(6);
const UNICODE_BODY = `😀 café é ${LONG_BODY}`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function withKey(fn) {
  return async () => {
    const saved = process.env.JINA_API_KEY;
    process.env.JINA_API_KEY = "test-key";
    try {
      await fn();
    } finally {
      if (saved === undefined) delete process.env.JINA_API_KEY;
      else process.env.JINA_API_KEY = saved;
    }
  };
}

// === Registration & shell ===

test("Markdown display sanitization removes terminal controls and neutralizes source-authored links", () => {
  assert.equal(
    formatMarkdownLink("A [remote] *title*", "https://example.com/a b"),
    "[A \\[remote\\] \\*title\\*](<https://example.com/a%20b>)",
  );
  assert.equal(formatMarkdownUrl("javascript:alert(1)"), "javascript:alert(1)");
  assert.equal(formatMarkdownLink("Unsafe", "javascript:alert(1)"), "Unsafe (javascript:alert(1))");

  const safe = sanitizeMarkdownForTerminal([
    "\x1b]0;owned\x07[x](javascript:alert(1))",
    "[x][bad]",
    "[bad]: javascript:alert(1)",
    "[remote](https://evil.example/path)",
    "www.evil.example user@evil.example",
    "<javascript:alert(1)>",
    "> [shortcut]",
    ">",
    "> [shortcut]: javascript:alert(1)",
    "`[inline](javascript:literal)`",
    "```md",
    "[code](javascript:literal)",
    "```",
  ].join("\n"));
  assert.equal(safe.includes("\x1b"), false);
  assert.ok(safe.includes("\\[x](javascript\\:alert(1))"));
  assert.ok(safe.includes("\\[x]\\[bad]"));
  assert.ok(safe.includes("\\[bad]: javascript\\:alert(1)"));
  assert.ok(safe.includes("\\[remote](https\\://evil.example/path)"));
  assert.ok(safe.includes("www\\.evil.example user\\@evil.example"));
  assert.ok(safe.includes("\\<javascript\\:alert(1)>"));
  assert.ok(safe.includes("> \\[shortcut]"));
  assert.ok(safe.includes("> \\[shortcut]: javascript\\:alert(1)"));
  assert.ok(safe.includes("`[inline](javascript:literal)`"), "inline code stays exact");
  assert.ok(safe.includes("```md\n[code](javascript:literal)\n```"), "fenced code stays exact");
});

test("registerWebSearchTool registers tool named web_search", () => {
  const tools = new Map();
  registerWebSearchTool({ registerTool: (def) => tools.set(def.name, def) });
  assert.ok(tools.has("web_search"));
});

test("registerWebFetchTool registers tool named web_fetch", () => {
  const tools = new Map();
  registerWebFetchTool({ registerTool: (def) => tools.set(def.name, def) });
  assert.ok(tools.has("web_fetch"));
});

// === Web search: content regression + details ===

test(
  "web_search content is the stable ranked text and details.results carries provenance",
  withKey(async () => {
    const mock = installMockFetch(() =>
      searchOk([
        { title: "Alpha Result", url: "https://alpha.example/x", description: "First match" },
        { title: "Beta Site", url: "https://beta.example/y", description: "Second match" },
      ]),
    );
    try {
      const result = await createWebSearchToolDefinition().execute("t", { queries: ["alpha"] });
      const expected = [
        "[1] Alpha Result",
        "    https://alpha.example/x",
        "    First match",
        "    [q1#1]",
        "",
        "[2] Beta Site",
        "    https://beta.example/y",
        "    Second match",
        "    [q1#2]",
      ].join("\n");
      assert.equal(result.content[0].text, expected);

      assert.equal(result.details.totalBeforeDedup, 2);
      assert.equal(result.details.totalAfterDedup, 2);
      assert.equal(result.details.results.length, 2);
      assert.equal(result.details.results[0].title, "Alpha Result");
      assert.equal(result.details.results[0].url, "https://alpha.example/x");
      assert.equal(result.details.results[0].provenance, "[q1#1]");
      assert.equal(result.details.results[1].provenance, "[q1#2]");
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_search merges and de-duplicates across queries, reporting before/after counts",
  withKey(async () => {
    // Both queries return the same URL -> one merged result with two matches.
    const mock = installMockFetch(() =>
      searchOk([{ title: "Shared", url: "https://shared.example", description: "d" }]),
    );
    try {
      const result = await createWebSearchToolDefinition().execute("t", {
        queries: ["a", "b"],
      });
      assert.equal(result.details.totalBeforeDedup, 2);
      assert.equal(result.details.totalAfterDedup, 1);
      assert.equal(result.details.results.length, 1);
      assert.equal(result.details.results[0].provenance, "[q1#1, q2#1]");
    } finally {
      mock.restore();
    }
  }),
);

test("web_search fails before network when key missing", async () => {
  const savedKey = process.env.JINA_API_KEY;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  delete process.env.JINA_API_KEY;
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  const mock = installMockFetch(() => searchOk([]));
  try {
    const result = await createWebSearchToolDefinition().execute("t", { queries: ["x"] });
    assert.match(result.content[0].text, /JINA_API_KEY|Missing.*key/i);
    assert.equal(result.details.error, "Missing JINA_API_KEY");
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
    if (savedKey !== undefined) process.env.JINA_API_KEY = savedKey;
    if (savedAgentDir !== undefined) process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    else delete process.env.PI_CODING_AGENT_DIR;
  }
});

// === Web fetch: content regression + offset details ===

test(
  "web_search partial failure with no results preserves the per-query error details",
  withKey(async () => {
    const mock = installMockFetch((_url, _init, i) =>
      i === 0 ? jsonResponse(500, { error: "down" }) : searchOk([]),
    );
    try {
      const result = await createWebSearchToolDefinition().execute("t", { queries: ["bad", "empty"] });
      assert.equal(result.details.results.length, 0);
      assert.equal(result.details.failedQueries.length, 1);
      assert.equal(result.details.failedQueries[0].query, "bad");
      assert.match(result.details.failedQueries[0].error, /HTTP 500/);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch single-page content is stable and page offsets slice the section and body",
  withKey(async () => {
    const mock = installMockFetch(() =>
      readerOk({ title: "Example Page", url: "https://example.com/page", description: "An example page.", content: LONG_BODY }),
    );
    try {
      const result = await createWebFetchToolDefinition().execute("t", { urls: ["https://example.com/page"] });
      const expected =
        "## Example Page\nURL: https://example.com/page\nDescription: An example page.\n\n" + LONG_BODY;
      assert.equal(result.content[0].text, expected);

      const page = result.details.pages[0];
      assert.equal(page.url, "https://example.com/page");
      assert.equal(page.title, "Example Page");
      assert.equal(page.retried, false);
      assert.equal(result.content[0].text.slice(page.start, page.end), expected);
      assert.equal(result.content[0].text.slice(page.bodyStart, page.end), LONG_BODY);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch multi-page content joins sections with the separator and preserves order",
  withKey(async () => {
    const mock = installMockFetch((_url, init) => {
      const targetUrl = JSON.parse(String(init?.body)).url;
      if (targetUrl.includes("first.example")) {
        return readerOk({ title: "First 😀", url: "https://first.example", content: UNICODE_BODY });
      }
      return readerOk({ title: "Second", url: "https://second.example", content: LONG_BODY_B });
    });
    try {
      const result = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://first.example", "https://second.example"],
      });
      const text = result.content[0].text;
      assert.ok(text.includes("\n\n---\n\n"), "sections separated by horizontal rule");
      assert.equal(result.details.pages.length, 2);
      assert.equal(result.details.pages[0].title, "First 😀");
      assert.equal(result.details.pages[1].title, "Second");
      // Each page's section and body slice out of the joined content exactly.
      for (const page of result.details.pages) {
        const section = text.slice(page.start, page.end);
        assert.ok(section.startsWith("## "), "section starts with its heading");
        assert.ok(!section.includes("\n\n---\n\n"), "section does not contain the separator");
      }
      assert.equal(text.slice(result.details.pages[0].bodyStart, result.details.pages[0].end), UNICODE_BODY);
      assert.equal(text.slice(result.details.pages[1].bodyStart, result.details.pages[1].end), LONG_BODY_B);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch keeps links and image summaries in both model content and the display body slice",
  withKey(async () => {
    const mock = installMockFetch(() =>
      readerOk({
        title: "Rich Page",
        url: "https://example.com/rich",
        content: LONG_BODY,
        links: [{ text: "Docs", url: "https://docs.example/guide" }],
        images: [{ alt: "Logo", url: "https://images.example/logo.png" }],
      }),
    );
    try {
      const result = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/rich"],
        include_links: true,
        describe_images: true,
      });
      const expected = [
        "## Rich Page",
        "URL: https://example.com/rich",
        "",
        LONG_BODY,
        "",
        "### Links",
        "- [Docs](https://docs.example/guide)",
        "",
        "### Images",
        "- Logo: https://images.example/logo.png",
      ].join("\n");
      assert.equal(result.content[0].text, expected);
      const page = result.details.pages[0];
      assert.equal(result.content[0].text.slice(page.bodyStart, page.end), expected.slice(expected.indexOf(LONG_BODY)));
    } finally {
      mock.restore();
    }
  }),
);

test("web_fetch fails before network when key missing", async () => {
  const savedKey = process.env.JINA_API_KEY;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  delete process.env.JINA_API_KEY;
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  const mock = installMockFetch(() => readerOk({ url: "https://x.example", content: LONG_BODY }));
  try {
    const result = await createWebFetchToolDefinition().execute("t", { urls: ["https://x.example"] });
    assert.match(result.content[0].text, /JINA_API_KEY|Missing.*key/i);
    assert.equal(result.details.error, "Missing JINA_API_KEY");
    assert.equal(mock.calls.length, 0);
  } finally {
    mock.restore();
    if (savedKey !== undefined) process.env.JINA_API_KEY = savedKey;
    if (savedAgentDir !== undefined) process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    else delete process.env.PI_CODING_AGENT_DIR;
  }
});

// === P0: Jina POST body, selector headers, metadata, news kind ===

test(
  "web_fetch posts the target URL to the reader endpoint so hash routes survive",
  withKey(async () => {
    const target = "https://example.com/app/#/route?tab=2";
    const mock = installMockFetch(() => readerOk({ title: "SPA", url: target, content: LONG_BODY }));
    try {
      const result = await createWebFetchToolDefinition().execute("t", { urls: [target] });
      assert.equal(result.details.succeeded, 1);
      assert.equal(mock.calls.length, 1);
      const call = mock.calls[0];
      assert.equal(call.url, "https://r.jina.ai/");
      assert.equal(call.method, "POST");
      assert.equal(call.headers["Content-Type"], "application/json");
      assert.deepEqual(JSON.parse(call.body), { url: target });
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch sends normalized selector headers and omits optional link/image headers by default",
  withKey(async () => {
    const mock = installMockFetch(() => readerOk({ title: "Page", url: "https://example.com/page", content: LONG_BODY }));
    try {
      await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/page"],
        target_selector: " main, article ,, .content ",
        remove_selector: ".ads, footer",
        wait_for_selector: "#app",
        retain_links: "text",
        strip_images: true,
      });
      const call = mock.calls[0];
      assert.equal(call.headers["X-Target-Selector"], "main, article, .content");
      assert.equal(call.headers["X-Remove-Selector"], ".ads, footer");
      assert.equal(call.headers["X-Wait-For-Selector"], "#app");
      assert.equal(call.headers["X-Retain-Links"], "text");
      assert.equal(call.headers["X-Retain-Images"], "none");
    } finally {
      mock.restore();
    }

    const defaultMock = installMockFetch(() => readerOk({ title: "Page", url: "https://example.com/page", content: LONG_BODY }));
    try {
      await createWebFetchToolDefinition().execute("t", { urls: ["https://example.com/page"] });
      const defaultCall = defaultMock.calls[0];
      assert.equal(defaultCall.headers["X-Target-Selector"], undefined);
      assert.equal(defaultCall.headers["X-Remove-Selector"], undefined);
      assert.equal(defaultCall.headers["X-Wait-For-Selector"], undefined);
      assert.equal(defaultCall.headers["X-Retain-Links"], undefined);
      assert.equal(defaultCall.headers["X-Retain-Images"], undefined);
    } finally {
      defaultMock.restore();
    }
  }),
);

test(
  "web_fetch thin-content retry preserves selector and media headers",
  withKey(async () => {
    let calls = 0;
    const mock = installMockFetch(() => {
      calls += 1;
      return readerOk({
        title: "Thin",
        url: "https://example.com/thin",
        content: calls === 1 ? "tiny" : LONG_BODY,
      });
    });
    try {
      const result = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/thin"],
        target_selector: "main",
        remove_selector: ".ads",
        wait_for_selector: "#app",
        retain_links: "all",
        strip_images: true,
      });
      assert.equal(result.details.pages[0].retried, true);
      assert.equal(mock.calls.length, 2);
      for (const call of mock.calls) {
        assert.equal(call.url, "https://r.jina.ai/");
        assert.equal(call.method, "POST");
        assert.equal(call.headers["Content-Type"], "application/json");
        assert.deepEqual(JSON.parse(String(call.body)), { url: "https://example.com/thin" });
        assert.equal(call.headers["X-Target-Selector"], "main");
        assert.equal(call.headers["X-Remove-Selector"], ".ads");
        assert.equal(call.headers["X-Wait-For-Selector"], "#app");
        assert.equal(call.headers["X-Retain-Links"], "all");
        assert.equal(call.headers["X-Retain-Images"], "none");
      }
      assert.equal(mock.calls[1].headers["X-Engine"], "browser");
      assert.equal(mock.calls[1].headers["X-Timeout"], "30");
      assert.equal(mock.calls[1].headers["X-Respond-Timing"], "network-idle");
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch rejects control characters, blank selectors, and conflicting image options before network",
  withKey(async () => {
    const mock = installMockFetch(() => readerOk({ url: "https://example.com/page", content: LONG_BODY }));
    try {
      const cases = [
        { args: { urls: ["https://example.com/page"], target_selector: "main\n.x" }, match: /control characters/i },
        { args: { urls: ["https://example.com/page"], remove_selector: " , , " }, match: /at least one selector/i },
        { args: { urls: ["https://example.com/page"], describe_images: true, strip_images: true }, match: /cannot both be true/i },
        { args: { urls: ["https://example.com/page"], retain_links: "bogus" }, match: /retain_links/ },
      ];
      for (const { args, match } of cases) {
        const result = await createWebFetchToolDefinition().execute("t", args);
        assert.match(result.content[0].text, /^Error:/);
        assert.match(result.content[0].text, match);
        assert.equal(result.details.phase, "done");
      }
      assert.equal(mock.calls.length, 0);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch surfaces reader warning and published time additively",
  withKey(async () => {
    const longWarning = `Warning one\n\nwith   whitespace ${"x".repeat(400)}`;
    const mock = installMockFetch(() => readerOk({
      title: "Meta",
      url: "https://example.com/meta",
      content: LONG_BODY,
      publishedTime: "2024-05-06T10:00:00Z",
      warning: longWarning,
    }));
    try {
      const result = await createWebFetchToolDefinition().execute("t", { urls: ["https://example.com/meta"] });
      const text = result.content[0].text;
      assert.match(text, /^## Meta\nURL: https:\/\/example\.com\/meta\nPublished: 2024-05-06T10:00:00Z\nWarning: /);
      const warningLine = text.split("\n").find((line) => line.startsWith("Warning: "));
      assert.ok(warningLine, "model text includes the Warning line");
      const warningText = warningLine.slice("Warning: ".length);
      assert.ok(warningText.startsWith("Warning one with whitespace"));
      assert.equal(warningText.length, 300);
      assert.equal(result.details.pages[0].publishedTime, "2024-05-06T10:00:00Z");
      assert.equal(result.details.pages[0].warning, warningText);
      assert.equal(result.details.warningCount, 1);
    } finally {
      mock.restore();
    }

    const plainMock = installMockFetch(() => readerOk({ title: "Plain", url: "https://example.com/plain", content: LONG_BODY }));
    try {
      const result = await createWebFetchToolDefinition().execute("t", { urls: ["https://example.com/plain"] });
      assert.equal(result.content[0].text, "## Plain\nURL: https://example.com/plain\n\n" + LONG_BODY);
      assert.equal("publishedTime" in result.details.pages[0], false);
      assert.equal("warning" in result.details.pages[0], false);
      assert.equal("warningCount" in result.details, false);
    } finally {
      plainMock.restore();
    }
  }),
);

test(
  "web_search includes entry date and source additively while preserving plain output",
  withKey(async () => {
    const mock = installMockFetch(() => searchOk([
      { title: "Dated", url: "https://dated.example/a", description: "Desc", date: "2024-01-02", publishedTime: "2020-01-01", source: "Dated Source" },
      { title: "Published", url: "https://published.example/b", description: "Second", publishedTime: "2024-02-03" },
      { title: "Plain", url: "https://plain.example/c", description: "Third" },
    ]));
    try {
      const result = await createWebSearchToolDefinition().execute("t", { queries: ["news"] });
      const text = result.content[0].text;
      assert.match(text, /\[1\] Dated\n    https:\/\/dated\.example\/a\n    Desc\n    Date: 2024-01-02 · Source: Dated Source\n    \[q1#1\]/);
      assert.match(text, /\[2\] Published\n    https:\/\/published\.example\/b\n    Second\n    Date: 2024-02-03\n    \[q1#2\]/);
      assert.match(text, /\[3\] Plain\n    https:\/\/plain\.example\/c\n    Third\n    \[q1#3\]/);
      assert.equal(result.details.results[0].date, "2024-01-02");
      assert.equal(result.details.results[0].source, "Dated Source");
      assert.equal(result.details.results[1].date, "2024-02-03");
      assert.equal("source" in result.details.results[1], false);
      assert.equal("date" in result.details.results[2], false);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_search sends type news only when kind is news",
  withKey(async () => {
    const mock = installMockFetch(() => searchOk([]));
    try {
      await createWebSearchToolDefinition().execute("t", { queries: ["q"] });
      assert.deepEqual(JSON.parse(mock.calls[0].body), { q: "q", num: 10 });
      await createWebSearchToolDefinition().execute("t", { queries: ["q"], kind: "news" });
      assert.deepEqual(JSON.parse(mock.calls[1].body), { q: "q", num: 10, type: "news" });
      assert.equal(mock.calls[1].url, "https://s.jina.ai/");
      assert.match(createWebSearchToolDefinition().description, /5×/);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch issues separate POST requests for distinct hash routes",
  withKey(async () => {
    const urls = ["https://example.com/app/#/routeA", "https://example.com/app/#/routeB"];
    const mock = installMockFetch((_url, init) => {
      const targetUrl = JSON.parse(String(init?.body)).url;
      return readerOk({ title: targetUrl.includes("routeA") ? "Route A" : "Route B", url: targetUrl, content: LONG_BODY });
    });
    try {
      const result = await createWebFetchToolDefinition().execute("t", { urls });
      assert.deepEqual(result.details.urls, urls);
      assert.equal(mock.calls.length, 2);
      assert.deepEqual(mock.calls.map((call) => JSON.parse(String(call.body)).url), urls);
      assert.equal(result.details.succeeded, 2);
    } finally {
      mock.restore();
    }

    const emptyHashMock = installMockFetch(() => readerOk({ title: "Empty", url: "https://example.com/app/", content: LONG_BODY }));
    try {
      const result = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/app/", "https://example.com/app/#"],
      });
      assert.equal(emptyHashMock.calls.length, 1);
      assert.deepEqual(result.details.urls, ["https://example.com/app/"]);
    } finally {
      emptyHashMock.restore();
    }
  }),
);

test(
  "web_fetch preserves commas inside quoted and parenthesized selectors",
  withKey(async () => {
    const mock = installMockFetch(() => readerOk({ url: "https://example.com/page", content: LONG_BODY }));
    try {
      await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/page"],
        target_selector: ' [data-label="a,b"] , :is(.x, .y), main ',
        remove_selector: "[data-label='c,d'], .ads",
        wait_for_selector: '[data-label="e\\",f"], #app',
      });
      const headers = mock.calls[0].headers;
      assert.equal(headers["X-Target-Selector"], '[data-label="a,b"], :is(.x, .y), main');
      assert.equal(headers["X-Remove-Selector"], "[data-label='c,d'], .ads");
      assert.equal(headers["X-Wait-For-Selector"], '[data-label="e\\",f"], #app');
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch rejects non-Latin-1 selector text before any request or retry",
  withKey(async () => {
    const mock = installMockFetch(() => readerOk({ url: "https://example.com/page", content: LONG_BODY }));
    try {
      for (const field of ["target_selector", "remove_selector", "wait_for_selector"]) {
        const result = await createWebFetchToolDefinition().execute("t", {
          urls: ["https://example.com/page"],
          [field]: '[data-label="中文"]',
        });
        assert.match(result.content[0].text, /^Error:/);
        assert.match(result.content[0].text, /Latin-1/);
      }
      assert.equal(mock.calls.length, 0);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch rejects selectors longer than 500 characters before network",
  withKey(async () => {
    const mock = installMockFetch(() => readerOk({ url: "https://example.com/page", content: LONG_BODY }));
    try {
      const rejected = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/page"],
        wait_for_selector: "a".repeat(501),
      });
      assert.match(rejected.content[0].text, /^Error:/);
      assert.match(rejected.content[0].text, /at most 500 characters/);
      assert.equal(mock.calls.length, 0);

      const accepted = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/page"],
        wait_for_selector: "a".repeat(500),
      });
      assert.equal(accepted.details.succeeded, 1);
      assert.equal(mock.calls.length, 1);
      assert.equal(mock.calls[0].headers["X-Wait-For-Selector"], "a".repeat(500));
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch allows strip_images false with describe_images true",
  withKey(async () => {
    const mock = installMockFetch(() =>
      readerOk({
        url: "https://example.com/page",
        content: LONG_BODY,
        images: [{ alt: "Logo", url: "https://images.example/logo.png" }],
      }),
    );
    try {
      const result = await createWebFetchToolDefinition().execute("t", {
        urls: ["https://example.com/page"],
        describe_images: true,
        strip_images: false,
      });
      assert.equal(result.details.succeeded, 1);
      assert.equal(mock.calls.length, 1);
      assert.equal(mock.calls[0].headers["X-With-Generated-Alt"], "true");
      assert.equal(mock.calls[0].headers["X-With-Images-Summary"], "true");
      assert.equal(mock.calls[0].headers["X-Retain-Images"], undefined);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_fetch sanitizes and bounds published times and warnings by code point",
  withKey(async () => {
    const emojiWarning = `${"a".repeat(298)}😀😀tail`;
    const rawPublished = `2024-05-06\nT00:00:00Z\x07${"z".repeat(100)}`;
    const mock = installMockFetch(() =>
      readerOk({
        title: "Meta",
        url: "https://example.com/meta",
        content: LONG_BODY,
        publishedTime: rawPublished,
        warning: `\x01${emojiWarning}`,
      }),
    );
    try {
      const result = await createWebFetchToolDefinition().execute("t", { urls: ["https://example.com/meta"] });
      const text = result.content[0].text;
      const publishedLine = text.split("\n").find((line) => line.startsWith("Published: "));
      assert.ok(publishedLine, "model text includes the Published line");
      const published = publishedLine.slice("Published: ".length);
      assert.ok(!/[\r\n\0-\x1f\x7f-\x9f]/.test(published));
      assert.equal(Array.from(published).length, 80);
      assert.ok(published.startsWith("2024-05-06 T00:00:00Z "));
      assert.equal(result.details.pages[0].publishedTime, published);
      const warningLine = text.split("\n").find((line) => line.startsWith("Warning: "));
      assert.ok(warningLine, "model text includes the Warning line");
      const warning = warningLine.slice("Warning: ".length);
      assert.ok(!/[\r\n\0-\x1f\x7f-\x9f]/.test(warning));
      assert.equal(Array.from(warning).length, 300);
      assert.equal(warning, "a".repeat(298) + "😀😀");
      assert.equal(result.details.pages[0].warning, warning);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_search normalizes and bounds dates and sources and falls back from invalid dates",
  withKey(async () => {
    const rawDate = ` \n2024-03-04\x07 ${"d".repeat(100)}`;
    const rawSource = `Source\nName\x01 ${"s".repeat(200)}`;
    const mock = installMockFetch(() => searchOk([
      { title: "Sanitized", url: "https://sanitized.example/a", description: "d", date: rawDate, source: rawSource },
      { title: "Blank", url: "https://blank.example/b", description: "d", date: "   \n", publishedTime: "2023-07-08" },
      { title: "NonString", url: "https://nonstring.example/c", description: "d", date: 123, publishedTime: "2023-09-10" },
    ]));
    try {
      const result = await createWebSearchToolDefinition().execute("t", { queries: ["metadata"] });
      const text = result.content[0].text;
      const first = result.details.results[0];
      assert.equal(Array.from(first.date).length, 80);
      assert.ok(first.date.startsWith("2024-03-04 "));
      assert.ok(!/[\r\n\0-\x1f\x7f-\x9f]/.test(first.date));
      assert.equal(Array.from(first.source).length, 120);
      assert.ok(first.source.startsWith("Source Name "));
      assert.ok(!/[\r\n\0-\x1f\x7f-\x9f]/.test(first.source));
      assert.ok(text.includes(`Date: ${first.date} · Source: ${first.source}`));
      assert.equal(result.details.results[1].date, "2023-07-08");
      assert.equal(result.details.results[2].date, "2023-09-10");
    } finally {
      mock.restore();
    }
  }),
);

test(
  "web_search merge fills missing date and source from a later query hit",
  withKey(async () => {
    const mock = installMockFetch((_url, init) => {
      const { q } = JSON.parse(String(init.body));
      if (q === "first") {
        return searchOk([{ title: "Shared", url: "https://shared.example/story", description: "First" }]);
      }
      return searchOk([{
        title: "Shared",
        url: "https://shared.example/story",
        description: "Second description",
        date: "2024-06-07",
        source: "Later Source",
      }]);
    });
    try {
      const result = await createWebSearchToolDefinition().execute("t", { queries: ["first", "second"] });
      assert.equal(result.details.results.length, 1);
      assert.equal(result.details.results[0].date, "2024-06-07");
      assert.equal(result.details.results[0].source, "Later Source");
      assert.equal(result.details.results[0].provenance, "[q1#1, q2#1]");
      assert.match(result.content[0].text, /Date: 2024-06-07 · Source: Later Source/);
    } finally {
      mock.restore();
    }
  }),
);

// === Run ===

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

rmSync(tempAgentDir, { recursive: true, force: true });

console.log(`\n${tests.length} tests, ${failed} failed`);
if (failed > 0) process.exit(1);
