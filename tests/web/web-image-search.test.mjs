import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Module from "node:module";
import jiti from "jiti";

const __dirname = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(__dirname, "..", "..");
const sharedNodeModules = join(packageRoot, "node_modules");
const existingNodePath = process.env.NODE_PATH ? process.env.NODE_PATH.split(":") : [];
if (!existingNodePath.includes(sharedNodeModules)) {
  process.env.NODE_PATH = [sharedNodeModules, ...existingNodePath].filter(Boolean).join(":");
  Module._initPaths();
}

const load = jiti(import.meta.url, { moduleCache: false });
const webImageSearchModule = load(join(packageRoot, "src", "web", "tools", "web-image-search.ts"));
const webIndexModule = load(join(packageRoot, "src", "web", "index.ts"));
const { createWebImageSearchToolDefinition, registerWebImageSearchTool } = webImageSearchModule;

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_BYTES = new Uint8Array(Buffer.from(PNG_B64, "base64"));
const VISION_CTX = { model: { input: ["text", "image"] } };
const NON_VISION_CTX = { model: { input: ["text"] } };

function installMockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const record = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: {},
      body: init?.body,
      redirect: init?.redirect,
      signal: init?.signal,
    };
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        for (const [k, v] of init.headers.entries()) record.headers[k] = v;
      } else {
        for (const [k, v] of Object.entries(init.headers)) record.headers[k] = String(v);
      }
    }
    calls.push(record);
    return await handler(record.url, init, calls.length - 1, record);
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
  return new Response(bodyStr, { status, headers: { "Content-Type": "application/json", ...headers } });
}

function svipImageOk(results, extra = {}) {
  return jsonResponse(200, { results, meta: { credits: 1 }, ...extra });
}

function legacyImageOk(data) {
  return jsonResponse(200, { data });
}

function imageBytesResponse() {
  return new Response(PNG_BYTES, { status: 200, headers: { "Content-Type": "image/png" } });
}

function fakeDownload(result = { bytes: PNG_BYTES, mimeType: "image/png" }) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url, signal: options.signal });
    if (result instanceof Error) throw result;
    return { ...result, finalUrl: url };
  };
  fn.calls = calls;
  return fn;
}

const tempAgentDir = mkdtempSync(join(tmpdir(), "pi-square-image-search-test-"));
writeFileSync(join(tempAgentDir, "settings.json"), "{}");
writeFileSync(join(tempAgentDir, "auth.json"), "{}");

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

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("registers web_image_search and keeps the shared web tool list", () => {
  const tools = new Map();
  registerWebImageSearchTool({ registerTool: (def) => tools.set(def.name, def) });
  assert.ok(tools.has("web_image_search"));
  assert.equal(tools.get("web_image_search").label, "Image search");

  const all = new Map();
  webIndexModule.default({ registerTool: (def) => all.set(def.name, def) });
  assert.deepEqual([...all.keys()].sort(), [
    "library_docs", "library_search", "web_fetch", "web_image_search", "web_search",
  ]);
});

test("web_image_search schema is a strict object without top-level unions", () => {
  const def = createWebImageSearchToolDefinition();
  assert.equal(def.parameters.type, "object");
  assert.equal(def.parameters.additionalProperties, false);
  assert.equal(def.parameters.anyOf, undefined);
  assert.equal(def.parameters.oneOf, undefined);
  assert.deepEqual(def.parameters.required, ["query"]);
  assert.deepEqual(def.parameters.properties.recency.enum, ["day", "week", "month", "year"]);
  assert.equal(def.parameters.properties.limit.minimum, 1);
  assert.equal(def.parameters.properties.limit.maximum, 10);
  assert.equal(def.parameters.properties.focus.minItems, 1);
  assert.equal(def.parameters.properties.focus.maxItems, 2);
  assert.equal(def.parameters.properties.query.maxLength, 500);
  assert.match(def.description, /vision/i);
});

test(
  "main path posts to svip.jina.ai with sheets for vision models and formats numbered results",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "Red Panda", imageUrl: "https://images.example/panda.jpg", url: "https://example.com/panda", width: 1600, height: 900, engine: "google" },
        { title: "Sleepy Panda", imageUrl: "https://images.example/sleep.jpg", url: "https://example.com/sleep", width: 800, height: 600, engine: "bing" },
      ]),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "  red panda  " }, undefined, undefined, VISION_CTX);
      assert.equal(mock.calls.length, 1);
      const call = mock.calls[0];
      assert.equal(call.url, "https://svip.jina.ai/");
      assert.equal(call.method, "POST");
      assert.equal(call.headers["Authorization"], "Bearer test-key");
      assert.equal(call.headers["Accept"], "application/json");
      assert.equal(call.headers["Content-Type"], "application/json");
      assert.deepEqual(JSON.parse(call.body), { q: "red panda", type: "images", num: 8, sheets: true });

      assert.equal(result.content.length, 1, "no sheets returned means one text block");
      const text = result.content[0].text;
      assert.match(text, /^\[1\] Red Panda\n    example\.com · 1600×900 · google\n    image: https:\/\/images\.example\/panda\.jpg\n    page: https:\/\/example\.com\/panda/);
      assert.match(text, /\[2\] Sleepy Panda/);
      assert.equal(result.details.endpoint, "svip.jina.ai");
      assert.equal(result.details.count, 2);
      assert.equal(result.details.imagesAttached, 0);
      assert.equal(result.details.omitted, 0);
      assert.equal(result.details.results[0].host, "example.com");
      assert.equal(result.details.results[0].width, 1600);
      assert.equal(result.details.results[1].title, "Sleepy Panda");
    } finally {
      mock.restore();
    }
  }),
);

test(
  "recency, language, country, and limit map to the svip request body",
  withKey(async () => {
    const mock = installMockFetch(() => svipImageOk([]));
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", {
        query: "harbor",
        limit: 3,
        recency: "week",
        language: "EN",
        country: "us",
      }, undefined, undefined, VISION_CTX);
      assert.deepEqual(JSON.parse(mock.calls[0].body), {
        q: "harbor", type: "images", num: 3, sheets: true, tbs: "qdr:w", hl: "en", gl: "US",
      });
      assert.equal(result.details.count, 0);
      assert.equal(result.details.recency, "week");
      assert.match(result.content[0].text, /No images found\./);

      await createWebImageSearchToolDefinition().execute("t", { query: "harbor", limit: 99 }, undefined, undefined, VISION_CTX);
      assert.equal(JSON.parse(mock.calls[1].body).num, 10, "limit clamps to the schema maximum");
    } finally {
      mock.restore();
    }
  }),
);

test(
  "non-vision models receive URLs only with the non-vision note",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([{ title: "Doc", imageUrl: "https://images.example/doc.png", url: "https://example.com/doc", width: 320, height: 200 }]),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "docs" }, undefined, undefined, NON_VISION_CTX);
      assert.deepEqual(JSON.parse(mock.calls[0].body), { q: "docs", type: "images", num: 8 });
      assert.equal(result.content.length, 1);
      assert.match(result.content[0].text, /\[Current model does not support images\. Pictures are given as URLs\.\]/);
      assert.equal(result.details.imagesAttached, 0);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "non-vision note is still included when return_urls is true",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "Doc", imageUrl: "https://images.example/doc.png", url: "https://example.com/doc", width: 320, height: 200 },
      ]),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", {
        query: "docs",
        return_urls: true,
      }, undefined, undefined, NON_VISION_CTX);
      assert.deepEqual(JSON.parse(mock.calls[0].body), { q: "docs", type: "images", num: 8 });
      assert.equal(result.content.length, 1);
      assert.equal(result.content[0].type, "text");
      assert.match(result.content[0].text, /\[Current model does not support images\. Pictures are given as URLs\.\]/);
      assert.match(result.details.note, /\[Current model does not support images\. Pictures are given as URLs\.\]/);
      assert.equal(result.details.returnUrls, true);
      assert.equal(result.details.imagesAttached, 0);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "return_urls skips sheets and focus downloads",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "One", imageUrl: "https://images.example/one.png", url: "https://example.com/one", width: 100, height: 100 },
      ], {
        sheets: [{ mime_type: "image/png", data: PNG_B64, width: 100, height: 100, results: [1] }],
      }),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", {
        query: "one",
        focus: [1],
        return_urls: true,
      }, undefined, undefined, VISION_CTX);
      assert.equal(mock.calls.length, 1, "return_urls never downloads target images");
      assert.deepEqual(JSON.parse(mock.calls[0].body), { q: "one", type: "images", num: 8 });
      assert.equal(result.content.length, 1);
      assert.equal(result.details.returnUrls, true);
      assert.equal(result.details.sheets, 0);
      assert.equal(result.details.focusImages, 0);
      assert.match(result.content[0].text, /image: https:\/\/images\.example\/one\.png/);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "decoded sheets attach as image blocks and keep base64 out of the text output",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "A", imageUrl: "https://images.example/a.png", url: "https://example.com/a", width: 100, height: 100 },
        { title: "B", imageUrl: "https://images.example/b.png", url: "https://example.com/b", width: 100, height: 100 },
        { title: "C", imageUrl: "https://images.example/c.png", url: "https://example.com/c", width: 100, height: 100 },
      ], {
        sheets: [
          { mime_type: "image/png", data: PNG_B64, width: 1200, height: 800, results: [1, 2] },
          { mime_type: "image/png", data: PNG_B64, width: 600, height: 800, results: [3] },
        ],
      }),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "trio" }, undefined, undefined, VISION_CTX);
      assert.equal(result.content[0].type, "text");
      assert.ok(!result.content[0].text.includes(PNG_B64), "text block must never contain base64 data");
      const images = result.content.filter((item) => item.type === "image");
      assert.equal(images.length, 2);
      for (const image of images) {
        assert.equal(image.mimeType, "image/png");
        assert.ok(image.data.length > 0);
      }
      assert.equal(result.details.sheets, 2);
      assert.equal(result.details.imagesAttached, 2);
      assert.equal(result.details.omitted, 0);
      assert.equal(result.details.results[0].tileProblem, undefined);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "a failing sheet is counted as omitted and marks its tiles",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "A", imageUrl: "https://images.example/a.png", url: "https://example.com/a", width: 100, height: 100 },
      ], {
        sheets: [{ mime_type: "image/jpeg", data: PNG_B64, width: 100, height: 100, results: [1] }],
      }),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "mismatch" }, undefined, undefined, VISION_CTX);
      assert.equal(result.content.filter((item) => item.type === "image").length, 0);
      assert.equal(result.details.omitted, 1);
      assert.equal(result.details.results[0].tileProblem, "sheet image omitted");
      assert.match(result.content[0].text, /tile: sheet image omitted/);
      assert.match(result.content[0].text, /1 image could not be attached and was omitted\./);
      assert.match(result.content[0].text, /No sheet image could be attached; 1 result is available as URLs only\./);
      assert.equal(result.details.note.includes("No sheet image could be attached"), true);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "sheet_exceptions are normalized, attached to matching results, and tolerated when absent",
  withKey(async () => {
    const withExceptions = installMockFetch(() =>
      svipImageOk([
        { title: "One", imageUrl: "https://images.example/one.png", url: "https://example.com/one", width: 100, height: 100 },
        { title: "Two", imageUrl: "https://images.example/two.png", url: "https://example.com/two", width: 100, height: 100 },
      ], {
        sheets: [{ mime_type: "image/png", data: PNG_B64, width: 100, height: 100, results: [1, 2] }],
        sheet_exceptions: [
          { result: 1, drawn: true, reason: "tile was blurry\u0007 please retry" },
          { result: 2, drawn: false, reason: "tile omitted from sheet\n" },
          { result: "bad", reason: "ignored" },
        ],
      }),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "exceptions" }, undefined, undefined, VISION_CTX);
      assert.equal(result.content.filter((item) => item.type === "image").length, 1);
      assert.equal(result.details.omitted, 0);
      assert.equal(result.details.results[0].tileProblem, "tile was blurry please retry");
      assert.equal(result.details.results[1].tileProblem, "tile omitted from sheet");
      const text = result.content[0].text;
      assert.match(text, /tile: tile was blurry please retry/);
      assert.match(text, /tile: tile omitted from sheet/);
      assert.ok(!/[\u0007]/.test(text), "exception reason control characters must be normalized");
      assert.equal(result.details.note?.includes("tile was blurry") ?? false, false, "tile problems stay on the result row");
    } finally {
      withExceptions.restore();
    }

    const absent = installMockFetch(() =>
      svipImageOk([
        { title: "One", imageUrl: "https://images.example/one.png", url: "https://example.com/one", width: 100, height: 100 },
      ], {
        sheets: [{ mime_type: "image/png", data: PNG_B64, width: 100, height: 100, results: [1] }],
      }),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "no exceptions" }, undefined, undefined, VISION_CTX);
      assert.equal(result.details.results[0].tileProblem, undefined);
      assert.equal(result.content.filter((item) => item.type === "image").length, 1);
      assert.equal(result.details.omitted, 0);
    } finally {
      absent.restore();
    }
  }),
);

test(
  "requested sheets that are empty clearly report no sheet attachment for every result",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "One", imageUrl: "https://images.example/one.png", url: "https://example.com/one", width: 100, height: 100 },
        { title: "Two", imageUrl: "https://images.example/two.png", url: "https://example.com/two", width: 100, height: 100 },
      ], { sheets: [] }),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "empty sheets" }, undefined, undefined, VISION_CTX);
      assert.equal(JSON.parse(mock.calls[0].body).sheets, true);
      assert.equal(result.content.filter((item) => item.type === "image").length, 0);
      assert.equal(result.details.sheets, 0);
      assert.equal(result.details.imagesAttached, 0);
      assert.match(result.content[0].text, /No sheet image was returned; 2 results are available as URLs only\./);
      assert.match(result.details.note, /No sheet image was returned; 2 results are available as URLs only\./);
      assert.match(result.content[0].text, /image: https:\/\/images\.example\/one\.png/);
      assert.match(result.content[0].text, /image: https:\/\/images\.example\/two\.png/);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "focus images are passed to the injected downloader, resized, and labeled before attachment",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "One", imageUrl: "https://93.184.216.34/one.png", url: "https://example.com/one", width: 100, height: 100 },
        { title: "Two", imageUrl: "https://93.184.216.34/two.png", url: "https://example.com/two", width: 200, height: 120 },
      ]),
    );
    const download = fakeDownload();
    try {
      const result = await createWebImageSearchToolDefinition({ download }).execute("t", {
        query: "focus",
        focus: [2, 2],
      }, undefined, undefined, VISION_CTX);
      assert.equal(mock.calls.length, 1, "search request only uses fetch");
      assert.equal(download.calls.length, 1, "deduplicated focus downloads one image");
      assert.equal(download.calls[0].url, "https://93.184.216.34/two.png");

      const labels = result.content.filter((item) => item.type === "text");
      assert.equal(labels.length, 2);
      assert.ok(labels.some((item) => item.text === "Result 2 at full size:"));
      const images = result.content.filter((item) => item.type === "image");
      assert.equal(images.length, 1);
      assert.equal(images[0].mimeType, "image/png");
      assert.equal(result.details.focusImages, 1);
      assert.equal(result.details.imagesAttached, 1);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "focus download failure counts as omitted without failing the call",
  withKey(async () => {
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: "One", imageUrl: "https://93.184.216.34/one.png", url: "https://example.com/one", width: 100, height: 100 },
      ]),
    );
    const download = fakeDownload(new Error("download down"));
    try {
      const result = await createWebImageSearchToolDefinition({ download }).execute("t", { query: "focus", focus: [1] }, undefined, undefined, VISION_CTX);
      assert.equal(result.content.filter((item) => item.type === "image").length, 0);
      assert.equal(download.calls.length, 1);
      assert.equal(result.details.omitted, 1);
      assert.equal(result.details.imagesAttached, 0);
      assert.match(result.content[0].text, /1 image could not be attached and was omitted\./);
    } finally {
      mock.restore();
    }
  }),
);

test(
  "svip fallback failures fall back to s.jina.ai with legacy field mapping and notes",
  withKey(async () => {
    const triggers = [
      [404, jsonResponse(404, { error: "not found" })],
      [405, jsonResponse(405, { error: "method" })],
      [503, jsonResponse(503, { error: "down" })],
    ];
    for (const [label, failure] of triggers) {
      const mock = installMockFetch((url) => {
        if (url === "https://svip.jina.ai/") return failure;
        return legacyImageOk([{
          title: `Legacy ${label}`,
          url: "https://legacy.example/page",
          imageUrl: "https://legacy.example/image.jpg",
          imageWidth: 640,
          imageHeight: 480,
          source: "Legacy Source",
          content: "",
        }]);
      });
      try {
        const result = await createWebImageSearchToolDefinition().execute("t", {
          query: "fallback",
          recency: "month",
          language: "fr",
          country: "ca",
        }, undefined, undefined, VISION_CTX);
        assert.equal(mock.calls.length, 2, `status ${label} should fall back once`);
        const svipBody = JSON.parse(mock.calls[0].body);
        assert.equal(svipBody.sheets, true);
        assert.equal(svipBody.tbs, "qdr:m");
        const legacyCall = mock.calls[1];
        assert.equal(legacyCall.url, "https://s.jina.ai/");
        assert.equal(legacyCall.method, "POST");
        assert.equal(legacyCall.headers["X-Respond-With"], "no-content");
        assert.equal(legacyCall.headers["Authorization"], "Bearer test-key");
        assert.deepEqual(JSON.parse(legacyCall.body), { q: "fallback", type: "images", num: 8, hl: "fr", gl: "CA" });

        const text = result.content[0].text;
        assert.match(text, new RegExp(`\\[1\\] Legacy ${label}`));
        assert.match(text, /legacy\.example · 640×480 · Legacy Source/);
        assert.match(text, /Sheets are unavailable from the fallback endpoint\./);
        assert.match(text, /The fallback endpoint did not apply the recency filter\./);
        assert.equal(result.details.endpoint, "s.jina.ai");
        assert.equal(result.details.recencyFallback, true);
        assert.equal(result.details.results[0].width, 640);
        assert.equal(result.details.results[0].height, 480);
        assert.equal(result.details.results[0].source, "Legacy Source");
      } finally {
        mock.restore();
      }
    }
  }),
);

test(
  "non-JSON, network errors, and missing results also fall back; missing data fails",
  withKey(async () => {
    for (const response of [
      jsonResponse(200, "not json"),
      jsonResponse(200, { meta: {} }),
    ]) {
      const mock = installMockFetch((url) => {
        if (url === "https://svip.jina.ai/") return response;
        return legacyImageOk([{ title: "Fallback", url: "https://legacy.example/p", imageUrl: "https://legacy.example/i.png", imageWidth: 10, imageHeight: 10 }]);
      });
      try {
        const result = await createWebImageSearchToolDefinition().execute("t", { query: "shape" }, undefined, undefined, VISION_CTX);
        assert.equal(result.details.endpoint, "s.jina.ai");
        assert.equal(result.details.count, 1);
      } finally {
        mock.restore();
      }
    }

    const networkMock = installMockFetch((url) => {
      if (url === "https://svip.jina.ai/") throw new TypeError("fetch failed");
      return legacyImageOk([]);
    });
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "net" }, undefined, undefined, VISION_CTX);
      assert.equal(result.details.endpoint, "s.jina.ai");
      assert.equal(result.details.count, 0);
    } finally {
      networkMock.restore();
    }

    const brokenFallback = installMockFetch((url) => {
      if (url === "https://svip.jina.ai/") return jsonResponse(500, { error: "down" });
      return jsonResponse(200, { unexpected: true });
    });
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "broken" }, undefined, undefined, VISION_CTX);
      assert.match(result.content[0].text, /Search error:/);
      assert.equal(result.details.phase, "done");
    } finally {
      brokenFallback.restore();
    }
  }),
);

test(
  "401, 403, and 429 never fall back and report the provider error",
  withKey(async () => {
    for (const status of [401, 403, 429]) {
      const mock = installMockFetch(() => jsonResponse(status, { error: "denied" }));
      try {
        const result = await createWebImageSearchToolDefinition().execute("t", { query: "denied" }, undefined, undefined, VISION_CTX);
        assert.equal(mock.calls.length, 1, `HTTP ${status} must not fall back`);
        assert.match(result.content[0].text, /Search error:/);
        assert.match(result.details.error, new RegExp(`HTTP ${status}`));
      } finally {
        mock.restore();
      }
    }
  }),
);

test(
  "caller cancellation returns Search cancelled without falling back",
  withKey(async () => {
    const controller = new AbortController();
    controller.abort();
    const mock = installMockFetch(() => svipImageOk([]));
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "cancel" }, controller.signal, undefined, VISION_CTX);
      assert.match(result.content[0].text, /Search cancelled\./);
      assert.ok(mock.calls.every((call) => call.url === "https://svip.jina.ai/"));
    } finally {
      mock.restore();
    }
  }),
);

test(
  "input validation rejects malformed queries, filters, focus, and missing keys before network",
  withKey(async () => {
    const mock = installMockFetch(() => svipImageOk([]));
    try {
      const cases = [
        [{ query: "   " }, /non-empty/],
        [{ query: "x".repeat(501) }, /at most 500/],
        [{ query: "ok", recency: "hour" }, /recency/],
        [{ query: "ok", language: "eng" }, /two-letter/],
        [{ query: "ok", country: "usa" }, /two-letter/],
        [{ query: "ok", focus: [1.5] }, /whole numbers/],
        [{ query: "ok", focus: [0] }, /whole numbers/],
        [{ query: "ok", focus: [1, 2, 3] }, /one or two/],
      ];
      for (const [args, pattern] of cases) {
        const result = await createWebImageSearchToolDefinition().execute("t", args, undefined, undefined, VISION_CTX);
        assert.match(result.content[0].text, /^Error:/, JSON.stringify(args));
        assert.match(result.content[0].text, pattern, JSON.stringify(args));
      }
      assert.equal(mock.calls.length, 0);
    } finally {
      mock.restore();
    }

    const outOfRange = installMockFetch(() =>
      svipImageOk([{ title: "Only", imageUrl: "https://images.example/only.png", url: "https://example.com/only", width: 10, height: 10 }]),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "ok", focus: [2] }, undefined, undefined, VISION_CTX);
      assert.match(result.content[0].text, /^Error:/);
      assert.match(result.content[0].text, /out of range/);
    } finally {
      outOfRange.restore();
    }
  }),
);

test(
  "provider metadata is normalized into single bounded lines and invalid entries are dropped",
  withKey(async () => {
    const longTitle = `Bad\nTitle\x07 ${"x".repeat(300)}`;
    const mock = installMockFetch(() =>
      svipImageOk([
        { title: longTitle, imageUrl: "https://images.example/ok.png", url: "https://example.com/ok", width: 10, height: 20, engine: `eng\nine` },
        { title: "Broken", imageUrl: "data:image/png;base64,AAAA", url: "https://example.com/bad" },
        { title: "", imageUrl: "https://images.example/no-page.png", url: "javascript:alert(1)" },
      ]),
    );
    try {
      const result = await createWebImageSearchToolDefinition().execute("t", { query: "meta" }, undefined, undefined, VISION_CTX);
      assert.equal(result.details.count, 2, "entry with a non-HTTP image URL is dropped");
      const first = result.details.results[0];
      assert.equal(Array.from(first.title).length, 200);
      assert.ok(!/[\r\n\x07]/.test(first.title));
      assert.equal(first.engine, "eng ine");
      assert.equal(result.details.results[1].pageUrl, "");
      assert.equal(result.details.results[1].host, "images.example");
      assert.ok(!/[\r\x07\x00]/.test(result.content[0].text));
      assert.ok(!result.content[0].text.includes("Bad\nTitle"), "title control characters become spaces");
    } finally {
      mock.restore();
    }
  }),
);

test("missing JINA_API_KEY fails before any request", async () => {
  const savedKey = process.env.JINA_API_KEY;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  delete process.env.JINA_API_KEY;
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  const mock = installMockFetch(() => svipImageOk([]));
  try {
    const result = await createWebImageSearchToolDefinition().execute("t", { query: "x" }, undefined, undefined, VISION_CTX);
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
