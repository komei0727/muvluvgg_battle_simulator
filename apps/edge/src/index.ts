export interface Env {
  /** APIの接続先（末尾の`/`なし）。公開リポジトリに書かず、デプロイ時に渡す。 */
  readonly API_ORIGIN?: string;
}

const API_PATH_PREFIX = "/api/";

// `apps/ui/public/_headers`は静的ファイルの応答にしか付かないため、Workerが返す404には
// 同じ値をここで付ける。両者がそろっていることは`index.test.ts`が確かめる。
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
} as const;

/** APIが受け付ける`X-Request-Id`と同じ範囲（`10_API設計.md`）。 */
const REQUEST_ID_PATTERN = /^[\x20-\x7E]{1,128}$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(API_PATH_PREFIX)) {
      return notFound();
    }
    return forwardToApi(request, url, env);
  },
};

async function forwardToApi(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (env.API_ORIGIN === undefined) {
      throw new Error("API_ORIGIN is not set");
    }
    // 応答は読まずに返す。圧縮されたまま、溜めずに利用者へ流れる。
    return await fetch(
      new Request(`${env.API_ORIGIN}${url.pathname}${url.search}`, request),
      // signalは自動では引き継がれない。渡さないと、利用者が取り消してもAPIが計算を続ける。
      { redirect: "manual", cache: "no-store", signal: request.signal },
    );
  } catch (error) {
    return badGateway(request, url, error);
  }
}

function badGateway(request: Request, url: URL, error: unknown): Response {
  const received = request.headers.get("X-Request-Id");
  const requestId =
    received !== null && REQUEST_ID_PATTERN.test(received) ? received : crypto.randomUUID();
  if (!request.signal.aborted) {
    // Authorization・クエリ・本文は出さない。
    console.error(
      JSON.stringify({
        message: "API request failed",
        requestId,
        method: request.method,
        path: url.pathname,
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  }
  return Response.json(
    {
      schemaVersion: 1,
      error: {
        code: "UPSTREAM_UNAVAILABLE",
        message: "The API could not be reached.",
        violations: [],
      },
    },
    {
      status: 502,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    },
  );
}

function notFound(): Response {
  return new Response("Not Found\n", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS },
  });
}
