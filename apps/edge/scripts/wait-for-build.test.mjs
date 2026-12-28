import { describe, expect, it } from "vitest";
import { waitForBuild } from "./wait-for-build.mjs";

const page = (hash, extra = "") =>
  `<html><script type="module" src="/assets/index-${hash}.js"></script>` +
  `<link rel="stylesheet" href="/assets/index-${hash}.css">${extra}</html>`;
const NEW = { status: 200, html: page("new") };
const OLD = { status: 200, html: page("old") };
const NOT_FOUND = { status: 404, html: "" };

/** 応答を順に返し、尽きたら最後のものを返し続ける。時計は待った分だけ進む。 */
function deployment(...answers) {
  let calls = 0;
  let clock = 0;
  return {
    get calls() {
      return calls;
    },
    run: (options = {}) =>
      waitForBuild({
        expectedHtml: page("new"),
        load: async () => {
          const answer = answers[Math.min(calls++, answers.length - 1)];
          if (answer instanceof Error) throw answer;
          return answer;
        },
        inARow: 3,
        intervalMs: 1000,
        timeoutMs: 20_000,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        ...options,
      }),
  };
}

describe("waitForBuild", () => {
  it("returns once the new build has answered several times in a row", async () => {
    const site = deployment(NEW);
    await site.run();
    expect(site.calls).toBe(3);
  });

  // 行き渡る途中は、場所によって答えが違う。
  it.each([
    ["a 404", NOT_FOUND],
    ["the previous build", OLD],
    ["a connection error", new Error("getaddrinfo ENOTFOUND")],
  ])("starts counting again after %s", async (_, interruption) => {
    const site = deployment(NEW, NEW, interruption, NEW);
    await site.run();
    expect(site.calls).toBe(6);
  });

  // Cloudflareの設定によっては、HTMLへscriptが足されて届く。
  it("recognises the build by its bundles, not by the whole page", async () => {
    const site = deployment({ status: 200, html: page("new", "<script>added()</script>") });
    await site.run();
    expect(site.calls).toBe(3);
  });

  it.each([
    ["the previous build", OLD, /previous build/],
    ["a 404", NOT_FOUND, /404/],
    ["a connection error", new Error("getaddrinfo ENOTFOUND"), /ENOTFOUND/],
  ])("gives up on %s and says what it last saw", async (_, answer, message) => {
    await expect(deployment(answer).run()).rejects.toThrow(message);
  });

  it("refuses an expected page without bundles, which any page would match", async () => {
    const site = deployment(NOT_FOUND);
    await expect(site.run({ expectedHtml: "<html></html>" })).rejects.toThrow(/no bundles/);
    expect(site.calls).toBe(0);
  });
});
