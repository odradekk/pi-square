import assert from "node:assert/strict";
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
const mod = load(join(packageRoot, "src", "web", "shared", "image-download.ts"));
const {
  ALLOWED_IMAGE_MIME_TYPES,
  IMAGE_DOWNLOAD_MAX_BYTES,
  IMAGE_DOWNLOAD_TIMEOUT_MS,
  IMAGE_DOWNLOAD_MAX_CONCURRENCY,
  IMAGE_DOWNLOAD_MAX_REDIRECTS,
  PREPARED_IMAGE_MAX_BYTES,
  PREPARED_IMAGE_JPEG_QUALITY,
  ImageDownloadError,
  normalizeImageMime,
  detectImageMime,
  magicMatchesMime,
  isForbiddenAddress,
  assertSafeImageUrl,
  resolveSafeImageTarget,
  buildPinnedRequestOptions,
  downloadImage,
  decodeBase64Image,
  bufferFromJsonBuffer,
  parseInlineImageBuffer,
  prepareImageContent,
  supportsVision,
} = mod;

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_BYTES = new Uint8Array(Buffer.from(PNG_B64, "base64"));
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const GIF_BYTES = new Uint8Array(Buffer.from("GIF89a\x01\x00\x01\x00", "binary"));
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function makeResponse({ status = 200, headers = {}, chunks = [] } = {}) {
  const normalized = {};
  for (const [key, value] of Object.entries(headers)) normalized[key.toLowerCase()] = value;
  const byteChunks = chunks.map((chunk) => (typeof chunk === "string" ? Buffer.from(chunk) : chunk));
  let destroyed = false;
  let readStarted = false;
  return {
    response: {
      status,
      headers: {
        get(name) {
          const value = normalized[String(name).toLowerCase()];
          return value === undefined ? null : String(value);
        },
      },
      body: {
        async *[Symbol.asyncIterator]() {
          readStarted = true;
          for (const chunk of byteChunks) {
            if (destroyed) return;
            yield chunk;
          }
        },
      },
      destroy() {
        destroyed = true;
      },
    },
    state: {
      get destroyed() {
        return destroyed;
      },
      get readStarted() {
        return readStarted;
      },
    },
  };
}

function imageResponse(bytes, contentType = "image/png", status = 200, headers = {}) {
  return makeResponse({ status, headers: { "content-type": contentType, ...headers }, chunks: [bytes] }).response;
}

function redirectResponse(location, status = 302) {
  return makeResponse({ status, headers: { location } }).response;
}

let activeRequest = null;

function installMockTransport(handler) {
  const previous = activeRequest;
  const calls = [];
  const impl = async (url, pinned, signal) => {
    const record = {
      url: url.toString(),
      parsedUrl: url,
      pinned: { ...pinned },
      signal,
    };
    calls.push(record);
    return await handler(record.url, pinned, signal, calls.length - 1, record);
  };
  activeRequest = impl;
  return {
    calls,
    request: impl,
    restore() {
      if (activeRequest === impl) activeRequest = previous;
    },
  };
}

function download(url, options = {}) {
  return downloadImage(url, {
    ...(activeRequest ? { request: activeRequest } : {}),
    ...options,
  });
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("image MIME whitelist rejects SVG and accepts supported types with charset parameters", () => {
  assert.deepEqual([...ALLOWED_IMAGE_MIME_TYPES], ["image/jpeg", "image/png", "image/webp", "image/gif"]);
  assert.equal(normalizeImageMime("image/png"), "image/png");
  assert.equal(normalizeImageMime("image/JPEG; charset=binary"), "image/jpeg");
  assert.equal(normalizeImageMime("image/svg+xml"), undefined);
  assert.equal(normalizeImageMime("text/html"), undefined);
  assert.equal(normalizeImageMime(undefined), undefined);
  assert.equal(normalizeImageMime(""), undefined);
});

test("magic detection matches each supported image type and rejects mismatches", () => {
  assert.equal(detectImageMime(PNG_BYTES), "image/png");
  assert.equal(detectImageMime(JPEG_BYTES), "image/jpeg");
  assert.equal(detectImageMime(GIF_BYTES), "image/gif");
  assert.equal(detectImageMime(WEBP_BYTES), "image/webp");
  assert.equal(detectImageMime(new Uint8Array([1, 2, 3])), undefined);
  assert.equal(magicMatchesMime(PNG_BYTES, "image/png"), true);
  assert.equal(magicMatchesMime(PNG_BYTES, "image/jpeg"), false);
  assert.equal(magicMatchesMime(new Uint8Array(), "image/png"), false);
});

test("private, loopback, link-local, CGNAT, multicast, and reserved addresses are forbidden", () => {
  const blocked = [
    "127.0.0.1", "127.255.255.254", "10.0.0.1", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "169.254.1.1", "100.64.0.1", "100.127.255.255", "0.0.0.0",
    "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    "192.0.2.5", "198.18.0.1", "198.51.100.3", "203.0.113.9",
    "::1", "::", "fc00::1", "fdff:ffff::1", "fe80::1", "febf::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:192.168.1.1", "::ffff:7f00:1",
    "::ffff:0:127.0.0.1", "::ffff:0:10.0.0.1", "fec0::1", "fec0:ffff::1",
    "2002:7f00:0001::1", "2002:0808:0808::1", "64:ff9b::127.0.0.1", "64:ff9b::8.8.8.8",
    "64:ff9b:1::1", "2001::1", "2001:0000:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1", "100::1",
  ];
  for (const address of blocked) {
    assert.equal(isForbiddenAddress(address), true, `${address} must be forbidden`);
  }
  const allowed = [
    "8.8.8.8", "93.184.216.34", "172.15.255.255", "172.32.0.1", "100.63.255.255",
    "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "2001:4860:4860::8888",
  ];
  for (const address of allowed) {
    assert.equal(isForbiddenAddress(address), false, `${address} must stay allowed`);
  }
});

test("assertSafeImageUrl rejects non-HTTP schemes and private IP literals", async () => {
  for (const scheme of ["data:text/plain;base64,AAAA", "file:///etc/passwd", "javascript:alert(1)", "ftp://93.184.216.34/a.png"]) {
    await assert.rejects(() => assertSafeImageUrl(scheme), (error) => error instanceof ImageDownloadError && error.code === "unsafe-url");
  }
  await assert.rejects(() => assertSafeImageUrl("http://127.0.0.1/a.png"), (error) => error.code === "forbidden-address");
  await assert.rejects(() => assertSafeImageUrl("http://[::1]/a.png"), (error) => error.code === "forbidden-address");
  await assert.rejects(() => assertSafeImageUrl("http://169.254.169.254/latest/meta-data"), (error) => error.code === "forbidden-address");
  const ok = await assertSafeImageUrl("https://93.184.216.34/picture.png");
  assert.equal(ok.hostname, "93.184.216.34");
  await assert.rejects(() => assertSafeImageUrl("not a url"), (error) => error.code === "unsafe-url");
});

test("hostname validation uses injected DNS lookup and rejects any private answer", async () => {
  let calls = [];
  const lookupPublic = async (hostname, options) => {
    calls.push({ hostname, options });
    return [{ address: "93.184.216.34", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }];
  };
  const ok = await assertSafeImageUrl("https://images.example/a.png", lookupPublic);
  assert.equal(ok.hostname, "images.example");
  assert.deepEqual(calls, [{ hostname: "images.example", options: { all: true } }]);

  const lookupMixed = async () => [{ address: "93.184.216.34" }, { address: "10.1.2.3" }];
  await assert.rejects(
    () => assertSafeImageUrl("https://images.example/a.png", lookupMixed),
    (error) => error.code === "forbidden-address",
  );

  const lookupEmpty = async () => [];
  await assert.rejects(
    () => assertSafeImageUrl("https://images.example/a.png", lookupEmpty),
    (error) => error.code === "dns-error",
  );

  const lookupFail = async () => {
    throw new Error("NXDOMAIN");
  };
  await assert.rejects(
    () => assertSafeImageUrl("https://images.example/a.png", lookupFail),
    (error) => error.code === "dns-error",
  );
});

test("resolveSafeImageTarget pins the validated IP literal or first resolved address", async () => {
  const literal = await resolveSafeImageTarget("https://93.184.216.34/a.png");
  assert.deepEqual(literal.pinned, { address: "93.184.216.34", family: 4 });
  const ipv6Literal = await resolveSafeImageTarget("https://[2606:4700:4700::1111]/a.png");
  assert.deepEqual(ipv6Literal.pinned, { address: "2606:4700:4700::1111", family: 6 });
  const lookups = [];
  const resolved = await resolveSafeImageTarget("https://images.example/a.png", async (hostname, options) => {
    lookups.push({ hostname, options });
    return [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];
  });
  assert.deepEqual(resolved.pinned, { address: "93.184.216.34", family: 4 });
  assert.deepEqual(lookups, [{ hostname: "images.example", options: { all: true } }]);
});

test("pinned request options preserve hostname, Host, TLS servername, and resolve only the checked IP", async () => {
  const pinned = { address: "93.184.216.34", family: 4 };
  const options = buildPinnedRequestOptions(new URL("https://images.example:8443/a/b.png?x=1"), pinned);
  assert.equal(options.protocol, "https:");
  assert.equal(options.hostname, "images.example");
  assert.equal(options.hostHeader, "images.example:8443");
  assert.equal(options.servername, "images.example");
  assert.equal(options.port, 8443);
  assert.equal(options.path, "/a/b.png?x=1");
  assert.deepEqual(options.headers, { Accept: "image/*", Host: "images.example:8443" });
  assert.equal(options.headers.Authorization, undefined);
  assert.equal(options.headers.authorization, undefined);
  const single = await new Promise((resolve, reject) => {
    options.lookup("images.example", { all: false }, (error, address, family) => {
      if (error) reject(error);
      else resolve({ address, family });
    });
  });
  assert.deepEqual(single, pinned);
  const all = await new Promise((resolve, reject) => {
    options.lookup("images.example", { all: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });
  assert.deepEqual(all, [{ address: pinned.address, family: pinned.family }]);

  const ipv6 = buildPinnedRequestOptions(
    new URL("http://[2606:4700:4700::1111]/x.png"),
    { address: "2606:4700:4700::1111", family: 6 },
  );
  assert.equal(ipv6.hostname, "2606:4700:4700::1111");
  assert.equal(ipv6.hostHeader, "[2606:4700:4700::1111]");
  assert.equal(ipv6.servername, undefined);
  assert.deepEqual(ipv6.headers, { Accept: "image/*", Host: "[2606:4700:4700::1111]" });
});

test("downloadImage pins the single checked IP per redirect hop without a second DNS resolution or global fetch", async () => {
  const lookups = [];
  const answers = [
    [{ address: "93.184.216.34", family: 4 }],
    [{ address: "2606:4700:4700::1111", family: 6 }],
  ];
  const lookup = async (hostname, options) => {
    lookups.push({ hostname, options });
    if (lookups.length > answers.length) throw new Error("unexpected second DNS resolution");
    return answers[lookups.length - 1];
  };
  const mock = installMockTransport((url) => {
    if (url === "https://rebind.example/start.png") return redirectResponse("https://next.example/final.png");
    return imageResponse(PNG_BYTES);
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("image downloads must not use global fetch");
  };
  try {
    const result = await download("https://rebind.example/start.png", { lookup });
    assert.equal(result.mimeType, "image/png");
    assert.equal(result.finalUrl, "https://next.example/final.png");
    assert.equal(lookups.length, 2, "exactly one lookup per hop");
    assert.deepEqual(lookups.map((call) => call.hostname), ["rebind.example", "next.example"]);
    assert.ok(lookups.every((call) => call.options?.all === true));
    assert.equal(mock.calls.length, 2);
    assert.deepEqual(mock.calls.map((call) => call.url), [
      "https://rebind.example/start.png",
      "https://next.example/final.png",
    ]);
    assert.deepEqual(mock.calls.map((call) => call.pinned), [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    mock.restore();
  }
});

test("downloadImage enforces the redirect hop limit and revalidates each target", async () => {
  let mock = installMockTransport((url, _init, index) => {
    if (url === "https://93.184.216.34/start.png") return redirectResponse("https://93.184.216.34/one.png");
    if (url === "https://93.184.216.34/one.png") return redirectResponse("/two.png");
    if (url === "https://93.184.216.34/two.png") return redirectResponse("https://93.184.216.34/three.png");
    return imageResponse(PNG_BYTES);
  });
  try {
    const result = await download("https://93.184.216.34/start.png");
    assert.equal(result.finalUrl, "https://93.184.216.34/three.png");
    assert.equal(mock.calls.length, 4);
  } finally {
    mock.restore();
  }

  mock = installMockTransport((url, _init, index) => redirectResponse(`https://93.184.216.34/hop-${index + 1}.png`));
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/hop-0.png"),
      (error) => error.code === "too-many-redirects",
    );
    assert.equal(mock.calls.length, 4, "initial request plus three redirects");
  } finally {
    mock.restore();
  }

  mock = installMockTransport((url) => {
    if (url === "https://93.184.216.34/start.png") return redirectResponse("http://127.0.0.1/internal.png");
    return imageResponse(PNG_BYTES);
  });
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/start.png"),
      (error) => error.code === "forbidden-address",
    );
    assert.equal(mock.calls.length, 1, "redirect target must be rejected before it is fetched");
  } finally {
    mock.restore();
  }

  mock = installMockTransport(() => redirectResponse("file:///etc/passwd"));
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/start.png"),
      (error) => error.code === "unsafe-url",
    );
    assert.equal(mock.calls.length, 1);
  } finally {
    mock.restore();
  }
});

test("downloadImage rejects disallowed MIME types and magic mismatches", async () => {
  let mock = installMockTransport(() => imageResponse(new TextEncoder().encode("<svg></svg>"), "image/svg+xml"));
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/icon.svg"),
      (error) => error.code === "unsupported-type",
    );
  } finally {
    mock.restore();
  }

  mock = installMockTransport(() => imageResponse(JPEG_BYTES, "image/png"));
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/mismatch.png"),
      (error) => error.code === "magic-mismatch",
    );
  } finally {
    mock.restore();
  }

  mock = installMockTransport(() => imageResponse(GIF_BYTES, "image/gif; charset=binary"));
  try {
    const result = await download("https://93.184.216.34/anim.gif");
    assert.equal(result.mimeType, "image/gif");
  } finally {
    mock.restore();
  }
});

test("downloadImage rejects a Content-Length above maxBytes before reading the body", async () => {
  let built;
  const mock = installMockTransport(() => {
    built = makeResponse({
      headers: {
        "content-type": "image/png",
        "content-length": String(IMAGE_DOWNLOAD_MAX_BYTES + 1),
      },
      chunks: [new Uint8Array(16)],
    });
    return built.response;
  });
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/declared-big.png"),
      (error) => error instanceof ImageDownloadError && error.code === "too-large",
    );
    assert.equal(built.state.readStarted, false, "body must not be read after Content-Length rejection");
    assert.equal(built.state.destroyed, true, "response must be destroyed immediately");
  } finally {
    mock.restore();
  }
});

test("downloadImage keeps the streaming byte cap for missing or forged Content-Length", async () => {
  for (const headers of [{ "content-type": "image/png" }, { "content-type": "image/png", "content-length": "16" }]) {
    let built;
    const mock = installMockTransport(() => {
      built = makeResponse({
        headers,
        chunks: [new Uint8Array(16), new Uint8Array(16)],
      });
      return built.response;
    });
    try {
      await assert.rejects(
        () => download("https://93.184.216.34/big.png", { maxBytes: 16 }),
        (error) => error instanceof ImageDownloadError && error.code === "too-large",
      );
      assert.equal(built.state.destroyed, true, "response must be destroyed after exceeding the limit");
    } finally {
      mock.restore();
    }
  }
});

test("downloadImage enforces its timeout independently of the transport", async () => {
  const mock = installMockTransport(() => new Promise(() => {}));
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/slow.png", { timeoutMs: 20 }),
      (error) => error instanceof ImageDownloadError && error.code === "timeout",
    );
  } finally {
    mock.restore();
  }
});

test("downloadImage propagates caller cancellation without starting a request", async () => {
  const pre = new AbortController();
  pre.abort();
  const mock = installMockTransport(() => imageResponse(PNG_BYTES));
  try {
    await assert.rejects(
      () => download("https://93.184.216.34/a.png", { signal: pre.signal }),
      (error) => error.name === "AbortError",
    );
    assert.equal(mock.calls.length, 0);

    const controller = new AbortController();
    let cancelMock;
    cancelMock = installMockTransport((_url, _pinned, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
      setTimeout(() => controller.abort(), 5);
    }));
    try {
      await assert.rejects(
        () => download("https://93.184.216.34/b.png", { signal: controller.signal, timeoutMs: 5_000 }),
        (error) => error.name === "AbortError",
      );
    } finally {
      cancelMock.restore();
    }
  } finally {
    mock.restore();
  }
});

test("downloadImage caps concurrent transfers at three", async () => {
  let active = 0;
  let maxActive = 0;
  const mock = installMockTransport(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 15));
    active -= 1;
    return imageResponse(PNG_BYTES);
  });
  try {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) => download(`https://93.184.216.34/${index}.png`)),
    );
    assert.equal(results.length, 6);
    assert.equal(IMAGE_DOWNLOAD_MAX_CONCURRENCY, 3);
    assert.ok(maxActive <= 3, `concurrent downloads reached ${maxActive}`);
    assert.equal(maxActive, 3, "three slots should run in parallel");
  } finally {
    mock.restore();
  }
});

test("shared image limits keep their documented values", () => {
  assert.equal(IMAGE_DOWNLOAD_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(IMAGE_DOWNLOAD_TIMEOUT_MS, 15_000);
  assert.equal(IMAGE_DOWNLOAD_MAX_REDIRECTS, 3);
  assert.equal(PREPARED_IMAGE_MAX_BYTES, 1_500_000);
  assert.equal(PREPARED_IMAGE_JPEG_QUALITY, 80);
});

test("decodeBase64Image validates base64, magic bytes, declared MIME, and size", () => {
  const decoded = decodeBase64Image(PNG_B64, "image/png");
  assert.equal(decoded.mimeType, "image/png");
  assert.deepEqual([...decoded.bytes], [...PNG_BYTES]);
  assert.equal(decodeBase64Image(PNG_B64)?.mimeType, "image/png");
  assert.equal(decodeBase64Image(PNG_B64, "image/jpeg"), null, "declared MIME must match magic");
  assert.equal(decodeBase64Image(PNG_B64, "image/svg+xml"), null);
  assert.equal(decodeBase64Image("not-base64!!"), null);
  assert.equal(decodeBase64Image(""), null);
  assert.equal(decodeBase64Image(Buffer.from("hello").toString("base64")), null);
  assert.equal(decodeBase64Image(PNG_B64, undefined, 10), null, "oversized payload is rejected");
  const declaredMissing = decodeBase64Image(PNG_B64.replace(/(.{8})/g, "$1 "), undefined, IMAGE_DOWNLOAD_MAX_BYTES);
  assert.equal(declaredMissing?.mimeType, "image/png");
});

test("bufferFromJsonBuffer and parseInlineImageBuffer parse serialized buffers safely", () => {
  const serialized = { type: "Buffer", data: [...PNG_BYTES] };
  const parsed = parseInlineImageBuffer(serialized);
  assert.equal(parsed?.mimeType, "image/png");
  assert.deepEqual([...parsed.bytes], [...PNG_BYTES]);
  assert.equal(parseInlineImageBuffer([...PNG_BYTES])?.mimeType, "image/png");
  assert.equal(parseInlineImageBuffer({ type: "Buffer", data: [999, 1] }), null);
  assert.equal(parseInlineImageBuffer({ type: "Buffer", data: [1.5] }), null);
  assert.equal(parseInlineImageBuffer({ type: "Buffer", data: [] }), null);
  assert.equal(parseInlineImageBuffer({ type: "Buffer", data: [...PNG_BYTES] }, 8), null);
  assert.equal(parseInlineImageBuffer({ type: "Buffer", data: [1, 2, 3, 4] }), null);
  assert.equal(bufferFromJsonBuffer("nope"), null);
});

test("prepareImageContent returns valid Pi image content and degrades gracefully", async () => {
  const prepared = await prepareImageContent(PNG_BYTES, "image/png", { maxWidth: 1024, maxHeight: 1024 });
  assert.ok(prepared, "valid PNG should prepare");
  assert.equal(prepared.content.type, "image");
  assert.equal(prepared.content.mimeType, "image/png");
  assert.ok(prepared.content.data.length > 0);
  assert.equal(prepared.width, 1);
  assert.equal(prepared.height, 1);
  assert.equal(prepared.originalWidth, 1);
  assert.equal(prepared.originalHeight, 1);

  assert.equal(await prepareImageContent(new Uint8Array([1, 2, 3]), "image/png", { maxWidth: 10, maxHeight: 10 }), null);
  assert.equal(await prepareImageContent(PNG_BYTES, "image/jpeg", { maxWidth: 10, maxHeight: 10 }), null);
  assert.equal(await prepareImageContent(PNG_BYTES, "image/svg+xml", { maxWidth: 10, maxHeight: 10 }), null);
});

test("supportsVision mirrors Pi's model input convention", () => {
  assert.equal(supportsVision(undefined), true);
  assert.equal(supportsVision({}), true);
  assert.equal(supportsVision({ model: undefined }), true);
  assert.equal(supportsVision({ model: { input: ["text", "image"] } }), true);
  assert.equal(supportsVision({ model: { input: ["text"] } }), false);
  assert.equal(supportsVision({ model: { input: "image" } }), true);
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
