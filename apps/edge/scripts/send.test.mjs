import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { send } from "./send.mjs";
import { waitForBuild } from "./wait-for-build.mjs";

let server;

async function listen(respond) {
  server = createServer(respond);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}/`;
}

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

const neverAnswers = () => {};
const stallsMidBody = (_, response) => {
  response.writeHead(200, { "Content-Length": "100" });
  response.write("<html>");
};
/** 少しずつ届き続け、無通信の時間だけを見る制限では止まらない応答。 */
const neverEnds = (_, response) => {
  response.writeHead(200);
  const timer = setInterval(() => response.write("."), 10);
  response.on("close", () => clearInterval(timer));
};

describe("send", () => {
  it("returns the whole response", async () => {
    const url = await listen((_, response) => response.writeHead(201, { "x-a": "b" }).end("body"));
    const response = await send(url);
    expect(response.status).toBe(201);
    expect(response.headers["x-a"]).toBe("b");
    expect(response.body.toString()).toBe("body");
  });

  it.each([
    ["never answers", neverAnswers],
    ["stalls in the middle of the body", stallsMidBody],
    ["never ends", neverEnds],
  ])(
    "gives up on a server that %s, and closes the connection",
    async (_, respond) => {
      let closed;
      const url = await listen((request, response) => {
        closed = once(response, "close");
        respond(request, response);
      });
      await expect(send(url, { timeoutMs: 100 })).rejects.toThrow(
        /no complete response within 100 ms/,
      );
      await closed;
    },
    2_000,
  );

  // 応答が止まると、期限の判定へ戻れなくなる。
  it("lets waitForBuild reach its deadline when every response stalls", async () => {
    const url = await listen(stallsMidBody);
    const waiting = waitForBuild({
      expectedHtml: '<script src="/assets/index-new.js"></script>',
      load: async () => {
        const response = await send(url, { timeoutMs: 50 });
        return { status: response.status, html: response.body.toString() };
      },
      intervalMs: 10,
      timeoutMs: 200,
    });
    await expect(waiting).rejects.toThrow(/did not settle.*no complete response/);
  }, 2_000);
});
