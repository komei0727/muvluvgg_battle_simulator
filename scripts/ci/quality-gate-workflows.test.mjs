import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const readWorkflow = (file) =>
  readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8")
    // A comment may name what the workflow deliberately does not do.
    .replace(/^\s*#.*\n/gm, "");
const pr = readWorkflow("pr.yml");
const release = readWorkflow("release-images.yml");
const changes = readWorkflow("reusable-changes.yml");
const common = readWorkflow("reusable-common-checks.yml");
const quality = readWorkflow("reusable-quality.yml");
const mise = readFileSync(new URL("../../mise.toml", import.meta.url), "utf8");
const apiScripts = JSON.parse(
  readFileSync(new URL("../../apps/api/package.json", import.meta.url), "utf8"),
).scripts;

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

const miseTask = (name) =>
  new RegExp(`^\\[tasks\\."${name}"\\]\\n(?:.+\\n)*?run = "(.+)"$`, "m").exec(mise)?.[1];

// Vitest splits the files by index/count, so a matrix that does not list every
// index of the count it passes leaves tests out without failing.
test("the API test shards cover the whole suite", () => {
  const shards = job(quality, "test");
  const indexes = /^ {8}shard: \[(.+)\]$/m.exec(shards)?.[1].split(",").map(Number);
  assert.deepEqual(
    indexes,
    indexes.map((_, position) => position + 1),
  );
  assert.ok(
    shards.includes(
      "run: mise run test:coverage:shard ${{ matrix.shard }}/${{ strategy.job-total }}\n",
    ),
  );
});

// The coverage of one shard is always partial: only the merged value may be
// compared with the thresholds.
test("only the merged coverage is compared with the thresholds", () => {
  const shard = apiScripts["test:coverage:shard"];
  for (const metric of ["lines", "functions", "branches", "statements"]) {
    assert.ok(shard.includes(`--coverage.thresholds.${metric}=0`), metric);
  }
  const merge = apiScripts["test:coverage:merge"];
  assert.match(merge, /--merge-reports\b/);
  assert.match(merge, /--coverage\b/);
  assert.doesNotMatch(merge, /thresholds|passWithNoTests/);
});

// Vitest merges whatever reports it finds, so a lost one would only show up as
// a lower coverage value.
test("the shard reports are checked for completeness before they are merged", () => {
  assert.match(
    apiScripts["test:coverage:merge"],
    /^node \.\.\/\.\.\/scripts\/ci\/check-test-shards\.mjs \.vitest-reports && vitest run /,
  );
  for (const task of ["test:coverage:shard", "test:coverage:merge"]) {
    assert.equal(miseTask(task), `pnpm --filter api run ${task}`);
  }
});

// A job of the called workflow that fails or is cancelled gives the call that
// result. A skipped one does not, so no job may be skipped by its own condition.
test("no job of the API gate can be skipped while the gate succeeds", () => {
  for (const name of ["quality", "test", "coverage"]) {
    assert.equal(condition(quality, name), undefined, name);
    assert.doesNotMatch(job(quality, name), /continue-on-error/, name);
  }
  assert.deepEqual(needs(quality, "coverage"), ["test"]);
  assert.match(job(quality, "coverage"), /run: mise run test:coverage:merge\n/);
});

// "Re-run failed jobs" does not run a shard that succeeded, so its report has to
// last as long as GitHub allows re-runs: 30 days after the first run.
test("a shard report outlives the re-run window", () => {
  const days = /^ {10}retention-days: (\d+)$/m.exec(job(quality, "test"))?.[1];
  assert.ok(Number(days) > 30, `retention-days: ${days}`);
});

test("the merged coverage report is kept on main", () => {
  assert.match(
    job(quality, "coverage"),
    /if: inputs\.extended\n.*\n {8}with:\n {10}name: coverage-report\n {10}path: apps\/api\/coverage\/\n/,
  );
});

// TEST_SKIP_BUILD declares that dist/ was just built from this checkout, which
// is only true after the build step of the same job.
test("the integration and end-to-end tests reuse the build of their own job", () => {
  const steps = job(quality, "quality").split(/^ {6}- /m);
  const position = (command) => {
    const found = steps.findIndex((step) => step.includes(`run: mise run ${command}\n`));
    assert.notEqual(found, -1, command);
    return found;
  };
  const build = position("build");
  for (const command of ["test:integration", "test:e2e"]) {
    assert.ok(position(command) > build, command);
    assert.match(steps[position(command)], /env:\n {10}TEST_SKIP_BUILD: "true"\n/, command);
  }
  assert.equal(quality.match(/TEST_SKIP_BUILD/g).length, 2);
  assert.doesNotMatch(pr + release, /TEST_SKIP_BUILD/);
});

// A test file that compiles by itself rewrites the dist/ that the others are
// loading at that moment.
test("only the global setup compiles dist/ for the integration and end-to-end tests", () => {
  const api = fileURLToPath(new URL("../../apps/api/", import.meta.url));
  for (const kind of ["integration", "e2e"]) {
    assert.match(
      readFileSync(`${api}vitest.${kind}.config.ts`, "utf8"),
      /globalSetup: \["src\/testing\/build\/compile-dist\.ts"\]/,
      kind,
    );
    const files = globSync(`src/**/*.${kind}.test.ts`, { cwd: api });
    assert.notEqual(files.length, 0, kind);
    for (const file of files) {
      assert.doesNotMatch(readFileSync(`${api}${file}`, "utf8"), /\btsc\b.*tsconfig|tscBin/, file);
    }
  }
});
