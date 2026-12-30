import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

const apiPackageRoot = fileURLToPath(new URL("../../../", import.meta.url));

interface PrepareDistOptions {
  /** 環境変数`TEST_SKIP_BUILD`。 */
  readonly skipBuild: string | undefined;
  readonly distExists: () => boolean;
  readonly compile: () => void;
}

/**
 * コンパイル済み`dist/`を、いまのソースのものにする。
 *
 * `dist/`があるだけでは、古いソースのものかどうかが分からない。省くのは、直前にビルドした
 * ことを呼び出し側が`TEST_SKIP_BUILD=true`で宣言したときだけにする。
 */
export function prepareDist({ skipBuild, distExists, compile }: PrepareDistOptions): void {
  if (skipBuild !== "true") {
    compile();
    return;
  }
  if (!distExists()) {
    throw new Error("TEST_SKIP_BUILD=true, but dist/ is missing; run `mise run build` first");
  }
}

/**
 * 統合テスト・E2EのglobalSetup。テストファイルはそれぞれ別のworkerで同時に動くため、
 * 各ファイルではなく全体の開始前に1回だけビルドする。ビルドに失敗すると、テストは
 * 1件も始まらない。
 */
export default function setup(project: TestProject): void {
  const prepare = (skipBuild: string | undefined) => {
    prepareDist({
      skipBuild,
      distExists: () => existsSync(`${apiPackageRoot}dist/main.js`),
      compile: () => {
        execFileSync(`${apiPackageRoot}node_modules/.bin/tsc`, ["-p", "tsconfig.json"], {
          cwd: apiPackageRoot,
          stdio: "inherit",
        });
      },
    });
  };
  prepare(process.env["TEST_SKIP_BUILD"]);
  // watchでの再実行はソースが変わった後なので、宣言があってもビルドし直す。
  project.onTestsRerun(() => {
    prepare(undefined);
  });
}
