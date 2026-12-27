import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "./index.ts";

interface ReceivedRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

const servers: Server[] = [];

/** 本物のHTTPサーバーをAPIの代わりに置き、届いた要求を記録する。 */
async function startApi(
  respond: (response: ServerResponse, request: IncomingMessage) => void = (response) =>
    response.end("{}"),
): Promise<{ readonly origin: string; readonly received: ReceivedRequest[] }> {
  const received: ReceivedRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      respond(response, request);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    received,
  };
}

const EDGE = "https://edge.example";
const UNREACHABLE = "http://127.0.0.1:1";

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
});

/** `_headers`を「パターン → ヘッダー」に読む。 */
function readHeadersFile(): Map<string, Record<string, string>> {
  const text = readFileSync(new URL("../../ui/public/_headers", import.meta.url), "utf8");
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^\S/.test(line)) {
      current = {};
      rules.set(line.trim(), current);
    } else {
      const separator = line.indexOf(":");
      current[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
  }
  return rules;
}

describe("/api/* の転送", () => {
  it("メソッド・パス・クエリ・本文・Authorizationを変えずに送る", async () => {
    const api = await startApi();

    await worker.fetch(
      new Request(`${EDGE}/api/v1/battle-simulations?logLevel=FULL&x=%2F`, {
        method: "POST",
        headers: { Authorization: "Bearer key", "Content-Type": "application/json" },
        body: '{"a":1}',
      }),
      { API_ORIGIN: api.origin },
    );

    expect(api.received).toHaveLength(1);
    expect(api.received[0]).toMatchObject({
      method: "POST",
      url: "/api/v1/battle-simulations?logLevel=FULL&x=%2F",
      body: '{"a":1}',
      headers: { authorization: "Bearer key", "content-type": "application/json" },
    });
    expect(`http://${String(api.received[0]?.headers.host)}`).toBe(api.origin);
  });

  it.each([
    [503, { "Retry-After": "5", "Cache-Control": "no-store" }],
    [401, { "WWW-Authenticate": "Bearer", "X-Request-Id": "r-1" }],
    [200, { ETag: 'W/"abc"', "Cache-Control": "private, max-age=300" }],
  ])("状態コード%iとヘッダーをそのまま返す", async (status, headers) => {
    const api = await startApi((response) => response.writeHead(status, headers).end('{"b":2}'));

    const response = await worker.fetch(new Request(`${EDGE}/api/v1/x`), {
      API_ORIGIN: api.origin,
    });

    expect(response.status).toBe(status);
    for (const [name, value] of Object.entries(headers)) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(await response.text()).toBe('{"b":2}');
  });

  it("If-None-Matchを送り、304をそのまま返す", async () => {
    const api = await startApi((response) => response.writeHead(304, { ETag: '"abc"' }).end());

    const response = await worker.fetch(
      new Request(`${EDGE}/api/v1/x`, { headers: { "If-None-Match": '"abc"' } }),
      { API_ORIGIN: api.origin },
    );

    expect(api.received[0]?.headers["if-none-match"]).toBe('"abc"');
    expect(response.status).toBe(304);
    expect(response.headers.get("ETag")).toBe('"abc"');
  });

  it("リダイレクトを追わず、利用者へそのまま返す", async () => {
    const api = await startApi((response) =>
      response.writeHead(302, { Location: "/api/v1/other" }).end(),
    );

    const response = await worker.fetch(new Request(`${EDGE}/api/v1/x`), {
      API_ORIGIN: api.origin,
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/api/v1/other");
    expect(api.received).toHaveLength(1);
  });

  it("利用者が切断したら、APIへの要求も切る", async () => {
    const closed = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const api = await startApi((response) => {
      response.once("close", () => closed.resolve());
      reached.resolve();
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = new AbortController();

    const pending = worker.fetch(
      new Request(`${EDGE}/api/v1/x`, { method: "POST", body: "{}", signal: client.signal }),
      { API_ORIGIN: api.origin },
    );
    await reached.promise;
    client.abort();

    await closed.promise;
    await pending;
    // 利用者が取り消しただけなので、障害として記録しない。
    expect(log).not.toHaveBeenCalled();
  });
});

describe("Workersの実行環境だけで効く指定", () => {
  it("signalを明示して渡し、応答をcacheさせない", async () => {
    // Nodeの`new Request(url, request)`はsignalも写すが、Workersは写さない。上の切断のテストは
    // 渡し忘れても通るため、渡した引数を直接確かめる。
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const request = new Request(`${EDGE}/api/v1/x`);

    await worker.fetch(request, { API_ORIGIN: "https://api.example" });

    const init = fetchSpy.mock.calls[0]?.[1];
    expect(init?.signal).toBe(request.signal);
    expect(init?.cache).toBe("no-store");
  });
});

describe("APIへ接続できないとき", () => {
  it("APIのエラー応答と同じ形の502を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await worker.fetch(
      new Request(`${EDGE}/api/v1/x`, { headers: { "X-Request-Id": "req-1" } }),
      { API_ORIGIN: UNREACHABLE },
    );

    expect(response.status).toBe(502);
    expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Request-Id")).toBe("req-1");
    expect(await response.json()).toEqual({
      schemaVersion: 1,
      error: {
        code: "UPSTREAM_UNAVAILABLE",
        message: "The API could not be reached.",
        violations: [],
      },
    });
  });

  it("使えないX-Request-Idは返さず、新しく振る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await worker.fetch(
      new Request(`${EDGE}/api/v1/x`, { headers: { "X-Request-Id": "a".repeat(129) } }),
      { API_ORIGIN: UNREACHABLE },
    );

    expect(response.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("接続先が設定されていなければ、同じ502を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await worker.fetch(new Request(`${EDGE}/api/v1/x`), {});

    expect(response.status).toBe(502);
  });

  it("Authorization・クエリ・本文をログに出さない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await worker.fetch(
      new Request(`${EDGE}/api/v1/x?q=secret-query`, {
        method: "POST",
        headers: { Authorization: "Bearer secret-key", "X-Request-Id": "req-1" },
        body: "secret-body",
      }),
      { API_ORIGIN: UNREACHABLE },
    );

    expect(log).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("req-1");
    expect(logged).toContain("/api/v1/x");
    expect(logged).not.toContain("secret");
  });
});

describe("配信するファイルがないパス", () => {
  it.each([
    "/health/live",
    "/openapi.json",
    "/docs",
    "/assets/none.js",
    "/api",
    "/apis/x",
    "/api/../health/live",
    "/api/%2e%2e/openapi.json",
  ])("%sはAPIへ送らず404を返す", async (path) => {
    const api = await startApi();

    const response = await worker.fetch(new Request(`${EDGE}${path}`), {
      API_ORIGIN: api.origin,
    });

    expect(response.status).toBe(404);
    expect(api.received).toHaveLength(0);
  });

  it("_headersの`/*`と同じヘッダーを付け、Cache-Controlは付けない", async () => {
    const response = await worker.fetch(new Request(`${EDGE}/assets/none.js`), {});

    const expected = readHeadersFile().get("/*");
    expect(Object.keys(expected ?? {})).toHaveLength(4);
    for (const [name, value] of Object.entries(expected ?? {})) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(response.headers.get("Cache-Control")).toBeNull();
  });
});

describe("_headers", () => {
  it("全体に埋め込み禁止などを付け、内容が名前に入るファイルだけを長くcacheさせる", () => {
    expect(Object.fromEntries(readHeadersFile())).toEqual({
      "/*": {
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Content-Security-Policy": "frame-ancestors 'none'",
        "X-Frame-Options": "DENY",
      },
      "/assets/*": { "Cache-Control": "public, max-age=31536000, immutable" },
    });
  });
});
