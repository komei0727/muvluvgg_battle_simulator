import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const readWorkflow = (file) =>
  readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8")
    // A comment may name what the workflow deliberately does not do.
    .replace(/^\s*#.*\n/gm, "");
const pr = readWorkflow("pr.yml");
const release = readWorkflow("release-images.yml");
const changes = readWorkflow("reusable-changes.yml");
const common = readWorkflow("reusable-common-checks.yml");

function job(source, name) {
  const start = source.search(new RegExp(`^  ${name}:$`, "m"));
  assert.notEqual(start, -1, `no ${name} job`);
  const rest = source.slice(start + 1);
  const end = rest.search(/^ {2}\S/m);
  return end === -1 ? rest : rest.slice(0, end);
}

/** The jobs a job waits for, from `needs: a` or `needs: [a, b]`. */
function needs(source, name) {
  const value = /^ {4}needs: (.+)$/m.exec(job(source, name))?.[1] ?? "";
  return value
    .replace(/[[\]]/g, "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
}

const condition = (source, name) => /^ {4}if: (.+)$/m.exec(job(source, name))?.[1];

// Every other job waits for the classification, so whatever is added to it
// delays all of them.
test("the classification only reads the diff", () => {
  assert.doesNotMatch(changes, /mise run|pnpm/);
  assert.match(changes, /scripts\/ci\/detect-changed-workspaces\.sh/);
});

test("the common checks cover formatting and the CI scripts", () => {
  assert.match(common, /run: mise run format:check\n/);
  assert.match(common, /run: mise run ci:test\n/);
});

// A documentation-only change runs no other gate, so these checks may not
// depend on the classification either.
test("the common checks start with the classification, on every pull request and push", () => {
  for (const source of [pr, release]) {
    assert.match(
      job(source, "common"),
      /uses: \.\/\.github\/workflows\/reusable-common-checks\.yml/,
    );
    for (const name of ["changes", "common"]) {
      assert.deepEqual(needs(source, name), []);
      assert.equal(condition(source, name), undefined);
    }
  }
});

test("the workspace gates wait only for the classification", () => {
  for (const [source, names] of [
    [pr, ["quality", "container", "ui"]],
    [release, ["quality", "ui"]],
  ]) {
    for (const name of names) {
      assert.deepEqual(needs(source, name), ["changes"], name);
    }
  }
});

test("the required check always runs and evaluates every other job", () => {
  const jobIds = [...pr.slice(pr.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)]
    .map((match) => match[1])
    .filter((id) => id !== "gate");
  assert.deepEqual(needs(pr, "gate").toSorted(), jobIds.toSorted());
  const gate = job(pr, "gate");
  assert.match(gate, /name: Quality Gate Result\n/);
  assert.equal(condition(pr, "gate"), "always()");
  for (const id of jobIds) {
    assert.ok(
      gate.includes(`${id.toUpperCase()}_RESULT: \${{ needs.${id}.result }}`),
      `the result of ${id} is not passed on`,
    );
  }
});

// Without always(), one job that failed, was cancelled or was skipped is enough
// to skip the release.
test("an image is released only after the common checks and both workspace gates", () => {
  assert.deepEqual(needs(release, "release").toSorted(), ["common", "quality", "ui"]);
  assert.equal(condition(release, "release"), "github.ref == 'refs/heads/main'");
});

test("a releasable change to either workspace runs both gates on main", () => {
  for (const name of ["quality", "ui"]) {
    assert.equal(
      condition(release, name),
      "needs.changes.outputs.run_api == 'true' || needs.changes.outputs.run_ui == 'true'",
    );
  }
});
