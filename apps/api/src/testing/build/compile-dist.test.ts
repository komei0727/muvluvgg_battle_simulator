import { describe, expect, it, vi } from "vitest";
import { prepareDist } from "./compile-dist.js";

function prepare(options: { skipBuild?: string; distExists: boolean }) {
  const compile = vi.fn();
  const run = () =>
    prepareDist({
      skipBuild: options.skipBuild,
      distExists: () => options.distExists,
      compile,
    });
  return { compile, run };
}

describe("prepareDist", () => {
  // 残っているdistがいまのソースのものかは、存在からは分からない。
  it.each([true, false])(
    "UT-DISTBUILD-001: compiles once before the tests, whether or not a dist exists (exists: %s)",
    (distExists) => {
      const { compile, run } = prepare({ distExists });
      run();
      expect(compile).toHaveBeenCalledTimes(1);
    },
  );

  it("UT-DISTBUILD-002: uses the existing dist only when the caller declares it up to date", () => {
    const declared = prepare({ skipBuild: "true", distExists: true });
    declared.run();
    expect(declared.compile).not.toHaveBeenCalled();

    for (const skipBuild of ["", "false", "1"]) {
      const { compile, run } = prepare({ skipBuild, distExists: true });
      run();
      expect(compile, `TEST_SKIP_BUILD=${skipBuild}`).toHaveBeenCalledTimes(1);
    }
  });

  it("UT-DISTBUILD-003: fails when the declared dist does not exist", () => {
    const { compile, run } = prepare({ skipBuild: "true", distExists: false });
    expect(run).toThrow(/TEST_SKIP_BUILD/);
    expect(compile).not.toHaveBeenCalled();
  });

  // `tsc`は型エラーがあってもファイルを書き出すため、失敗を握りつぶすとそのまま検証に使われる。
  it("UT-DISTBUILD-004: passes a failed compile on, so that no test runs", () => {
    const { compile, run } = prepare({ distExists: true });
    compile.mockImplementation(() => {
      throw new Error("tsc failed");
    });
    expect(run).toThrow("tsc failed");
  });
});
