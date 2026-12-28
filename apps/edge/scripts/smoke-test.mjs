// UIの配信と`/api/*`の転送を、実際の実行環境で確かめる。
//
//   node scripts/smoke-test.mjs
//     UIをbuildし、`wrangler dev`とAPIの代役を起動して確かめる。
//     SMOKE_SKIP_BUILD=true  今ある apps/ui/dist をそのまま使う（デプロイするものを検証するため）
//
//     利用者の切断がAPIへ伝わることは確かめない。`wrangler dev`の中継が切断を伝えないため
//     （`src/index.test.ts`で確かめる）。
//
//   EDGE_URL=… API_ORIGIN=… API_ACCESS_KEY=… node scripts/smoke-test.mjs
//     デプロイ済みのWorkerを、APIを直接呼んだ結果と比べる。デプロイした apps/ui/dist が要る
//     （同じbuildが返るまで待ってから確かめるため）。
//
// APIの接続先とキーは表示しない（公開リポジトリのActionsのログは誰でも読めるため）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { fileURLToPath } from "node:url";
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  gunzipSync,
  gzipSync,
} from "node:zlib";
import { waitForBuild } from "./wait-for-build.mjs";

const EDGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const DIST_DIR = fileURLToPath(new URL("../../ui/dist", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
};
const REVALIDATE = "public, max-age=0, must-revalidate";
const IMMUTABLE = "public, max-age=31536000, immutable";
/** 分割送信でないCloud Runの応答の上限（32 MiB）に近い大きさ。 */
const LARGE_BODY_BYTES = 30 * 1024 * 1024;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function check(label, run) {
  try {
    await run();
  } catch (error) {
    throw new Error(`${label}: ${error.message}`, { cause: error });
  }
  console.log(`OK: ${label}`);
}

/** 圧縮を解かず、リダイレクトも追わずに応答を受け取る（`fetch`は自動で解凍するため使わない）。 */
function send(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const start = url.startsWith("https:") ? httpsRequest : httpRequest;
    const request = start(url, { method, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        if (!response.complete) {
          reject(new Error("the response was cut off"));
          return;
        }
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

function decode(response) {
  const encoding = response.headers["content-encoding"];
  if (encoding === "br") return brotliDecompressSync(response.body);
  if (encoding === "gzip") return gunzipSync(response.body);
  assert.equal(encoding, undefined, `unexpected content-encoding: ${encoding}`);
  return response.body;
}

function assertSecurityHeaders(response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(response.headers[name], value, name);
  }
}

/** コメントを除いたHTMLから、CSPの<meta>をdirectiveの一覧にする。 */
function metaCsp(html) {
  const metas = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi);
  assert.equal(metas?.length, 1, "expected exactly one Content-Security-Policy <meta>");
  const content = /\bcontent="([^"]*)"/i.exec(metas[0])?.[1] ?? "";
  return content
    .split(";")
    .map((directive) => directive.trim().split(/\s+/).join(" "))
    .filter((directive) => directive !== "");
}

async function checkStaticAssets(edge) {
  let html = "";
  await check("GET / serves the UI, revalidated on every load", async () => {
    const response = await send(`${edge}/`);
    assert.equal(response.status, 200);
    assertSecurityHeaders(response);
    assert.equal(response.headers["cache-control"], REVALIDATE);
    html = decode(response).toString("utf8");
    const csp = metaCsp(html);
    // APIは同じオリジンで呼ぶ。
    assert.ok(csp.includes("connect-src 'self'"), `connect-src must be 'self' only: ${csp}`);
    assert.ok(!csp.some((directive) => directive.startsWith("frame-ancestors")));
  });

  await check("hashed bundles are cached as immutable", async () => {
    const path = /\/assets\/[^"]*\.js/.exec(html)?.[0];
    assert.ok(path, "index.html references no /assets/*.js");
    const response = await send(`${edge}${path}`);
    assert.equal(response.status, 200);
    assertSecurityHeaders(response);
    assert.equal(response.headers["cache-control"], IMMUTABLE);
  });

  // 画面遷移の要求はファイルがなくてもWorkerを呼ばずに返る設定があり得るため、両方の形で確かめる。
  for (const path of ["/assets/none.js", "/health/live", "/openapi.json", "/docs", "/_headers"]) {
    for (const headers of [{}, { "Sec-Fetch-Mode": "navigate", Accept: "text/html" }]) {
      const kind = Object.keys(headers).length === 0 ? "" : " (navigation)";
      await check(`GET ${path}${kind} -> 404, not cached`, async () => {
        const response = await send(`${edge}${path}`, { headers });
        assert.equal(response.status, 404);
        assertSecurityHeaders(response);
        assert.equal(response.headers["cache-control"], undefined);
      });
    }
  }

  await check("the user manual opens from its link, with its screenshots", async () => {
    const link = await send(`${edge}/manual/index.html`);
    assert.equal(link.status, 307);
    assert.equal(link.headers.location, "/manual/");
    const page = await send(`${edge}/manual/`);
    assert.equal(page.status, 200);
    assertSecurityHeaders(page);
    const manual = decode(page).toString("utf8");
    assert.match(manual, /利用マニュアル/);
    assert.ok(metaCsp(manual).includes("default-src 'none'"));
    const image = await send(`${edge}/manual/images/02-overview.png`);
    assert.equal(image.status, 200);
    assertSecurityHeaders(image);
  });
}

function webpPaths() {
  return readdirSync(DIST_DIR, { recursive: true })
    .filter((path) => path.toLowerCase().endsWith(".webp"))
    .map((path) => `/${path.replaceAll("\\", "/")}`);
}

async function checkNoCharacterImages(edge) {
  await check("unit/memory images are not served", async () => {
    const paths = webpPaths();
    // CIのcheckoutに画像の原本はない。あれば、画像がリポジトリへ入っている。
    if (process.env["CI"]) assert.deepEqual(paths, []);
    for (const path of paths.slice(0, 5)) {
      assert.equal((await send(`${edge}${encodeURI(path)}`)).status, 404, path);
    }
  });
}

const plain = Buffer.from(JSON.stringify({ text: "戦闘".repeat(2000) }));
const large = Buffer.alloc(LARGE_BODY_BYTES, "0123456789abcdef");
const fastBrotli = { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } };

/** APIの代役。転送で変わりやすいものだけを返す。 */
async function startFakeApi() {
  const received = [];
  const replies = {
    "/api/busy": [503, { "retry-after": "5", "cache-control": "no-store" }, "{}"],
    "/api/unauthorized": [401, { "www-authenticate": "Bearer", "x-request-id": "r-1" }, "{}"],
    "/api/tagged": [200, { etag: 'W/"abc"', "cache-control": "private, max-age=300" }, "{}"],
    "/api/not-modified": [304, { etag: 'W/"abc"' }, undefined],
    "/api/redirect": [302, { location: "/api/tagged" }, undefined],
    "/api/large": [200, { "content-type": "application/json" }, large],
    "/api/br": [
      200,
      { "content-type": "application/json", "content-encoding": "br", vary: "accept-encoding" },
      brotliCompressSync(plain, fastBrotli),
    ],
    "/api/gzip": [
      200,
      { "content-type": "application/json", "content-encoding": "gzip", vary: "accept-encoding" },
      gzipSync(plain),
    ],
  };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { pathname } = new URL(request.url, "http://api");
    received.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    });
    const [status, headers, body] = replies[pathname] ?? [200, {}, "{}"];
    response.writeHead(status, headers).end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, received, origin: `http://127.0.0.1:${server.address().port}` };
}

async function checkForwarding(edge, api) {
  await check("method, path, query, body and Authorization reach the API unchanged", async () => {
    await send(`${edge}/api/v1/echo?a=%2F&b=1`, {
      method: "POST",
      headers: { Authorization: "Bearer smoke", "Content-Type": "application/json" },
      body: '{"a":1}',
    });
    const last = api.received.at(-1);
    assert.equal(last.method, "POST");
    assert.equal(last.url, "/api/v1/echo?a=%2F&b=1");
    assert.equal(last.headers.authorization, "Bearer smoke");
    assert.equal(last.headers["content-type"], "application/json");
    assert.equal(last.body, '{"a":1}');
  });

  for (const [path, status, headers] of [
    ["/api/busy", 503, { "retry-after": "5", "cache-control": "no-store" }],
    ["/api/unauthorized", 401, { "www-authenticate": "Bearer", "x-request-id": "r-1" }],
    ["/api/tagged", 200, { etag: 'W/"abc"', "cache-control": "private, max-age=300" }],
    ["/api/redirect", 302, { location: "/api/tagged" }],
  ]) {
    await check(`${path} keeps status ${status} and its headers`, async () => {
      const response = await send(`${edge}${path}`);
      assert.equal(response.status, status);
      for (const [name, value] of Object.entries(headers)) {
        assert.equal(response.headers[name], value, name);
      }
    });
  }

  await check("a conditional request gets the API's 304", async () => {
    const response = await send(`${edge}/api/not-modified`, {
      headers: { "If-None-Match": 'W/"abc"' },
    });
    assert.equal(api.received.at(-1).headers["if-none-match"], 'W/"abc"');
    assert.equal(response.status, 304);
    assert.equal(response.headers.etag, 'W/"abc"');
  });

  for (const encoding of ["br", "gzip"]) {
    await check(`a client that accepts ${encoding} gets a ${encoding} response`, async () => {
      const response = await send(`${edge}/api/${encoding}`, {
        headers: { "Accept-Encoding": encoding },
      });
      // APIに圧縮を求めないと、Cloud Runからの応答が非圧縮の上限（32 MiB）に達する。
      assert.match(api.received.at(-1).headers["accept-encoding"] ?? "", /gzip|br/);
      assert.equal(response.headers["content-encoding"], encoding);
      assert.ok(decode(response).equals(plain));
    });
  }

  await check("a 30 MiB response arrives whole", async () => {
    const response = await send(`${edge}/api/large`);
    assert.equal(response.status, 200);
    assert.ok(decode(response).equals(large));
  });
}

async function waitUntil(what, condition) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function run(command, args, env) {
  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, `${command} ${args.join(" ")} exited with ${code}`);
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

async function smokeTestLocally() {
  if (process.env["SMOKE_SKIP_BUILD"] === "true") {
    assert.ok(existsSync(`${DIST_DIR}/index.html`), "apps/ui/dist is missing; build the UI first");
  } else {
    // 手元の`.env.local`のAPIのURLをbuildへ持ち込まない。
    await run("pnpm", ["--filter", "ui", "run", "build"], {
      VITE_BASE_PATH: "/",
      VITE_API_BASE_URL: "",
      VITE_BUILD_REVISION: "edge-smoke-test",
    });
  }

  const api = await startFakeApi();
  const port = await freePort();
  const inspectorPort = await freePort();
  let log = "";
  const wrangler = spawn(
    "pnpm",
    // prettier-ignore
    ["exec", "wrangler", "dev", "--ip", "127.0.0.1", "--port", `${port}`,
      "--inspector-port", `${inspectorPort}`, "--var", `API_ORIGIN:${api.origin}`],
    {
      cwd: EDGE_DIR,
      // 子のworkerdまでまとめて止められるよう、独立したprocess groupにする。
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
    },
  );
  for (const stream of [wrangler.stdout, wrangler.stderr]) {
    stream.on("data", (chunk) => (log += chunk));
  }
  const edge = `http://127.0.0.1:${port}`;
  try {
    await waitUntil("wrangler dev", async () => {
      if (wrangler.exitCode !== null) throw new Error("wrangler dev exited");
      return send(`${edge}/`).then(
        (response) => response.status === 200,
        () => false,
      );
    });
    // 日付が手元の実行環境より新しいと、本番と違う動作で試すことになる。
    assert.doesNotMatch(log, /compatibility date/i, "wrangler dev fell back to another date");
    await checkStaticAssets(edge);
    await checkNoCharacterImages(edge);
    await checkForwarding(edge, api);

    api.server.closeAllConnections();
    api.server.close();
    await once(api.server, "close");
    await check("an unreachable API gives a 502 in the API's error format", async () => {
      const response = await send(`${edge}/api/v1/x`, { headers: { "X-Request-Id": "smoke-1" } });
      assert.equal(response.status, 502);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.headers["x-request-id"], "smoke-1");
      assert.equal(JSON.parse(decode(response)).error.code, "UPSTREAM_UNAVAILABLE");
    });
  } catch (error) {
    console.error(`--- wrangler dev ---\n${log}\n--------------------`);
    throw error;
  } finally {
    if (wrangler.exitCode === null) {
      process.kill(-wrangler.pid, "SIGTERM");
      await once(wrangler, "exit");
    }
    api.server.closeAllConnections();
    api.server.close();
  }
}

async function smokeTestDeployed(edge) {
  const { API_ORIGIN: origin, API_ACCESS_KEY: key } = process.env;
  assert.ok(origin, "API_ORIGIN is required with EDGE_URL");
  assert.ok(key, "API_ACCESS_KEY is required with EDGE_URL");

  await check("the deployed build is served consistently", () =>
    waitForBuild({
      expectedHtml: readFileSync(`${DIST_DIR}/index.html`, "utf8"),
      load: async () => {
        const response = await send(`${edge}/`);
        return { status: response.status, html: decode(response).toString("utf8") };
      },
    }),
  );
  await checkStaticAssets(edge);

  const catalog = "/api/v1/battle-simulation-catalog";
  const authorized = { Authorization: `Bearer ${key}`, "Accept-Encoding": "br, gzip" };
  for (const [label, headers, status] of [
    ["the Catalog without an access key", {}, 401],
    ["the Catalog", authorized, 200],
  ]) {
    await check(`${label} -> ${status}, same as calling the API directly`, async () => {
      const [viaEdge, direct] = await Promise.all([
        send(`${edge}${catalog}`, { headers }),
        send(`${origin}${catalog}`, { headers }),
      ]);
      assert.equal(viaEdge.status, status);
      assert.equal(direct.status, status);
      for (const name of ["cache-control", "content-type", "etag", "www-authenticate"]) {
        assert.equal(viaEdge.headers[name], direct.headers[name], name);
      }
      const body = decode(viaEdge);
      if (status === 200) {
        assert.ok(viaEdge.headers["content-encoding"], "the Catalog must arrive compressed");
        assert.ok(body.equals(decode(direct)), "the bodies differ");
      }
    });
  }
}

const deployedUrl = process.env["EDGE_URL"];
try {
  await (deployedUrl ? smokeTestDeployed(deployedUrl) : smokeTestLocally());
  console.log("== all edge smoke checks passed ==");
} catch (error) {
  console.error(`FAILED: ${error.message}`);
  process.exitCode = 1;
}
