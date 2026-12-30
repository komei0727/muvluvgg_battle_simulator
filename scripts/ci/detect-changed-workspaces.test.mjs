import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// The script reads real git history, so each case is a commit in a throwaway
// repository: `base` is what main had, `head` is the change under test.
const SCRIPT = fileURLToPath(new URL("./detect-changed-workspaces.sh", import.meta.url));
const ZERO_SHA = "0".repeat(40);
const UNKNOWN_SHA = "1234567890".repeat(4);

let repo;
let base;

const git = (...args) =>
  execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      // The developer's own git config must not decide the result.
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  }).trim();

function write(path, content) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function commit(message) {
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}

/** Commits a change to each path on top of `from` and returns the commit. */
function commitChange(paths, from = base) {
  git("checkout", "-q", "--detach", from);
  for (const path of paths) {
    write(path, `changed ${path}\n`);
  }
  return commit("change");
}

function detect({ baseSha = base, headSha, mergeBaseDiff = "true" }) {
  return spawnSync("bash", [SCRIPT], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      BASE_SHA: baseSha,
      HEAD_SHA: headSha,
      MERGE_BASE_DIFF: mergeBaseDiff,
    },
  });
}

function assertDetected(result, { api, ui }) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `run_api=${api}\nrun_ui=${ui}\n`);
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), "detect-changed-workspaces-test-"));
  git("init", "-q");
  write("apps/api/src/moved.ts", "export const moved = 1;\n");
  write("README.md", "base\n");
  base = commit("base");
});

after(() => {
  rmSync(repo, { recursive: true, force: true });
});

for (const [name, paths, expected] of [
  ["an API change runs both gates", ["apps/api/src/x.ts"], { api: true, ui: true }],
  ["a UI change runs only the UI gate", ["apps/ui/src/x.tsx"], { api: false, ui: true }],
  ["an Edge change runs only the UI gate", ["apps/edge/src/x.ts"], { api: false, ui: true }],
  ["a docs change runs neither gate", ["docs/x.md"], { api: false, ui: false }],
  ["a shared config change runs both gates", ["mise.toml"], { api: true, ui: true }],
  // git quotes such a path by default (`"apps/api/\346..."`), which would no
  // longer start with `apps/api/`.
  ["a non-ASCII API path runs both gates", ["apps/api/src/戦闘.ts"], { api: true, ui: true }],
]) {
  test(name, () => {
    const headSha = commitChange(paths);
    assertDetected(detect({ headSha }), expected);
    assertDetected(detect({ headSha, mergeBaseDiff: "false" }), expected);
  });
}

// Rename detection would list only the new path.
test("moving a file out of the API runs both gates", () => {
  git("checkout", "-q", "--detach", base);
  mkdirSync(join(repo, "docs"), { recursive: true });
  git("mv", "apps/api/src/moved.ts", "docs/moved.ts");
  assertDetected(detect({ headSha: commit("move") }), { api: true, ui: true });
});

for (const [name, baseSha] of [
  ["empty", ""],
  ["all-zero", ZERO_SHA],
  ["unresolvable", UNKNOWN_SHA],
]) {
  test(`an ${name} base SHA runs both gates`, () => {
    assertDetected(detect({ baseSha, headSha: commitChange(["docs/x.md"]) }), {
      api: true,
      ui: true,
    });
  });
}

test("a pull request is compared with its merge base, a push with the previous tip", () => {
  const headSha = commitChange(["docs/x.md"]);
  const baseSha = commitChange(["apps/api/src/on-main.ts"]);
  assertDetected(detect({ baseSha, headSha }), { api: false, ui: false });
  assertDetected(detect({ baseSha, headSha, mergeBaseDiff: "false" }), { api: true, ui: true });
});

// An empty diff means "run nothing", so a diff that could not be read must
// never look like one.
test("a diff that cannot be read fails instead of running neither gate", () => {
  for (const mergeBaseDiff of ["true", "false"]) {
    const result = detect({ headSha: UNKNOWN_SHA, mergeBaseDiff });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /run_/);
  }
});
