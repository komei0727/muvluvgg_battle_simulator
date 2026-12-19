import { describe, expect, it } from "vitest";
import { resolveManualUrl } from "./manual-url.js";

describe("resolveManualUrl", () => {
  it("points at the manual's index.html under the root path", () => {
    expect(resolveManualUrl("/")).toBe("/manual/index.html");
  });

  it("keeps a subpath base", () => {
    expect(resolveManualUrl("/simulator/")).toBe("/simulator/manual/index.html");
  });

  it("adds the missing trailing slash to the base", () => {
    expect(resolveManualUrl("/simulator")).toBe("/simulator/manual/index.html");
  });
});
