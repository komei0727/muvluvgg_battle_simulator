import { describe, expect, it } from "vitest";
import { readyUrl, wranglerDevArgs } from "./wrangler-dev.mjs";

describe("wranglerDevArgs", () => {
  it("lets wrangler choose every port it listens on", () => {
    const args = wranglerDevArgs({ apiOrigin: "http://127.0.0.1:9" });
    for (const option of ["--port", "--inspector-port"]) {
      expect(args[args.indexOf(option) + 1], option).toBe("0");
    }
    expect(args).toContain("API_ORIGIN:http://127.0.0.1:9");
  });
});

describe("readyUrl", () => {
  const starting = "⎔ Starting local server...\n[wrangler:info] ✨ Parsed 2 valid header rules.\n";

  it("reads the address wrangler listens on", () => {
    expect(readyUrl(`${starting}[wrangler:info] Ready on http://127.0.0.1:52901\n`)).toBe(
      "http://127.0.0.1:52901",
    );
  });

  it("ignores terminal colors around the address", () => {
    expect(
      readyUrl("\u001b[32mReady on \u001b[4mhttp://127.0.0.1:52901\u001b[24m\u001b[39m\n"),
    ).toBe("http://127.0.0.1:52901");
  });

  // 出力は任意の位置で区切られて届く。途中の番号へ接続すると、別の処理に当たる。
  it("waits for the whole line", () => {
    expect(readyUrl(`${starting}[wrangler:info] Ready on http://127.0.0.1:52`)).toBeUndefined();
  });

  it("is undefined before wrangler is ready, and when it failed to start", () => {
    expect(readyUrl("")).toBeUndefined();
    expect(
      readyUrl(`${starting}✘ [ERROR] Address already in use (127.0.0.1:52901).\n`),
    ).toBeUndefined();
  });
});
