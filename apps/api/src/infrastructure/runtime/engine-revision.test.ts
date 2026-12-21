import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFileReader,
  createGitRunner,
  defaultEngineSourceDirectory,
  resolveEngineRevision,
  type GitRunner,
} from "./engine-revision.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";

/** 引数列ごとの応答を返す偽のgit。登録のない呼び出しは失敗（`undefined`）として扱う。 */
function fakeGit(responses: Record<string, string>): GitRunner {
  return (args) => responses[args.join(" ")];
}

const CLEAN: Record<string, string> = {
  "log -1 --format=%H -- .": `${HEAD}\n`,
  "ls-files -- .": "a.ts\n",
  "status --porcelain --untracked-files=all -- .": "",
};

function resolve(git: GitRunner, configured?: string): string {
  return resolveEngineRevision({
    ...(configured !== undefined ? { configured } : {}),
    git,
    readFile: (path) => Buffer.from(`contents of ${path}`),
    bootId: "boot-1",
  });
}

describe("resolveEngineRevision", () => {
  it("UT-ENGREV-001: a configured revision wins without consulting git", () => {
    expect(
      resolve(() => {
        throw new Error("must not run git");
      }, "image-abc"),
    ).toBe("image-abc");
  });

  it("UT-ENGREV-002: a clean checkout is identified by the last commit that changed the sources", () => {
    expect(resolve(fakeGit(CLEAN))).toBe(HEAD);
  });

  it("UT-ENGREV-003: uncommitted changes add a digest of the diff and the untracked files", () => {
    const dirty = (diff: string, untracked: string) =>
      resolve(
        fakeGit({
          ...CLEAN,
          "status --porcelain --untracked-files=all -- .": " M a.ts\n",
          "diff HEAD --binary -- .": diff,
          "ls-files --others --exclude-standard -z -- .": untracked,
        }),
      );

    const first = dirty("diff-1", "");
    expect(first).toMatch(new RegExp(`^${HEAD}\\+dirty\\.[0-9a-f]{12}$`));
    expect(dirty("diff-1", "")).toBe(first);
    expect(dirty("diff-2", "")).not.toBe(first);
    expect(dirty("diff-1", "new.ts\0")).not.toBe(first);
  });

  it("UT-ENGREV-004: without git or tracked sources the revision is unique to this boot rather than a fixed placeholder", () => {
    expect(resolve(fakeGit({}))).toBe("unresolved+boot.boot-1");
    expect(resolve(fakeGit({ ...CLEAN, "ls-files -- .": "" }))).toBe("unresolved+boot.boot-1");
    expect(resolve(fakeGit({ ...CLEAN, "log -1 --format=%H -- .": "" }))).toBe(
      "unresolved+boot.boot-1",
    );
  });

  it("UT-ENGREV-005: the real repository resolves to a commit, optionally marked dirty", () => {
    const revision = resolveEngineRevision({
      git: createGitRunner(defaultEngineSourceDirectory()),
      bootId: "boot-real",
    });

    // CIのcheckoutにも`.git`があるため、ここで`unresolved`になるのは配線の誤りである。
    expect(revision).toMatch(/^[0-9a-f]{40}(\+dirty\.[0-9a-f]{12})?$/);
  });
});

describe("resolveEngineRevision against a real git repository", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /** `<root>/src`を戦闘実装のソース、`<root>/docs`をソース外とする使い捨てのリポジトリ。 */
  function createRepository(): { root: string; source: string; commit: (path: string) => string } {
    const root = mkdtempSync(join(tmpdir(), "engine-revision-"));
    roots.push(root);
    const source = join(root, "src");
    mkdirSync(source);
    mkdirSync(join(root, "docs"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    git("init", "-q");
    let sequence = 0;
    const commit = (path: string) => {
      sequence += 1;
      writeFileSync(join(root, path), `change ${String(sequence)}\n`);
      git("add", "--", path);
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        `change ${String(sequence)}`,
      );
      return git("rev-parse", "HEAD");
    };
    return { root, source, commit };
  }

  function resolveIn(directory: string, bootId = "boot-real"): string {
    return resolveEngineRevision({
      git: createGitRunner(directory),
      readFile: createFileReader(directory),
      bootId,
    });
  }

  it("UT-ENGREV-006: a commit outside the sources keeps the revision, a commit to the sources changes it", () => {
    const { source, commit } = createRepository();
    const sourceCommit = commit("src/engine.ts");

    commit("docs/readme.md");
    expect(resolveIn(source)).toBe(sourceCommit);

    const nextSourceCommit = commit("src/engine.ts");
    expect(nextSourceCommit).not.toBe(sourceCommit);
    expect(resolveIn(source)).toBe(nextSourceCommit);
  });

  it("UT-ENGREV-007: uncommitted source changes mark the last source commit dirty, changes outside do not", () => {
    const { root, source, commit } = createRepository();
    const sourceCommit = commit("src/engine.ts");
    commit("docs/readme.md");

    writeFileSync(join(root, "docs/readme.md"), "edited\n");
    expect(resolveIn(source)).toBe(sourceCommit);

    writeFileSync(join(source, "engine.ts"), "edited\n");
    expect(resolveIn(source)).toMatch(new RegExp(`^${sourceCommit}\\+dirty\\.[0-9a-f]{12}$`));
  });

  it("UT-ENGREV-008: outside any git repository the revision is unique to this boot", () => {
    const directory = mkdtempSync(join(tmpdir(), "engine-revision-nogit-"));
    roots.push(directory);

    expect(resolveIn(directory, "boot-2")).toBe("unresolved+boot.boot-2");
  });
});
