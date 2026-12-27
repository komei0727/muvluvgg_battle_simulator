import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// check-newer-release.sh reads GitHub only through `gh api`, so a stub on PATH
// answers with the two lists it asks for: the workflow's runs and a run's jobs.
const SCRIPT = fileURLToPath(new URL("./check-newer-release.sh", import.meta.url));
const PROMOTE = "Promote candidate revision to 100% traffic";
const DEPLOY_UI = "Deploy UI and Worker to Cloudflare";

const run = (number) => ({ id: 1000 + number, run_number: number });
const jobs = (...steps) => ({ total_count: 1, jobs: [{ steps }] });
const step = (name, conclusion, status = "completed") => ({ name, status, conclusion });

function check({ current = 10, runs = [run(current)], jobsOf = {}, failOn = "" }) {
  const dir = mkdtempSync(join(tmpdir(), "check-newer-release-test-"));
  writeFileSync(join(dir, "runs.json"), JSON.stringify({ workflow_runs: runs }));
  for (const { id, run_number } of runs) {
    writeFileSync(
      join(dir, `jobs-${id}.json`),
      JSON.stringify(jobsOf[run_number] ?? { total_count: 0, jobs: [] }),
    );
  }
  const stub = join(dir, "gh");
  writeFileSync(
    stub,
    `#!/usr/bin/env bash
path="$2"
if [ -n "${failOn}" ] && [[ "$path" == *"${failOn}"* ]]; then echo "HTTP 502" >&2; exit 1; fi
case "$path" in
  */workflows/release-images.yml/runs*) cat "${dir}/runs.json" ;;
  */runs/*/jobs*) id="\${path#*/runs/}"; cat "${dir}/jobs-\${id%%/*}.json" ;;
  *) echo "unexpected: $path" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(stub, 0o755);
  return spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      GH_TOKEN: "token",
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_RUN_NUMBER: String(current),
    },
  });
}

test("the newest release may deploy, whatever older releases did", () => {
  const result = check({
    runs: [run(10), run(9)],
    jobsOf: { 9: jobs(step(PROMOTE, "success")) },
  });
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, steps] of [
  ["switched the API", [step(PROMOTE, "success")]],
  // The traffic may already have moved when the step fails afterwards.
  ["failed while switching the API", [step(PROMOTE, "failure")]],
  ["is switching the API now", [step(PROMOTE, null, "in_progress")]],
  ["deployed the UI", [step(DEPLOY_UI, "success")]],
]) {
  test(`an older release is refused once a newer one ${name}`, () => {
    const result = check({ runs: [run(12), run(10)], jobsOf: { 12: jobs(...steps) } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /12/);
  });
}

// Refusing here would leave a good release undeployed because of a newer
// commit that never reached production.
for (const [name, steps] of [
  ["released nothing", []],
  ["stopped before the switch", [step(PROMOTE, "skipped")]],
  ["is still waiting", [step(PROMOTE, null, "queued")]],
  ["was cancelled before the step had a result", [step(PROMOTE, null)]],
]) {
  test(`a release may deploy when the newer one ${name}`, () => {
    const result = check({ runs: [run(12), run(10)], jobsOf: { 12: jobs(...steps) } });
    assert.equal(result.status, 0, result.stderr);
  });
}

test("every newer release is checked, not only the latest", () => {
  const result = check({
    runs: [run(13), run(12), run(11), run(10)],
    jobsOf: { 11: jobs(step(PROMOTE, "success")) },
  });
  assert.equal(result.status, 1);
});

test("a release so old that the list does not reach it is refused", () => {
  assert.equal(check({ runs: [run(200), run(101)] }).status, 1);
});

for (const failOn of ["/workflows/", "/jobs"]) {
  test(`nothing is deployed when GitHub cannot be asked (${failOn})`, () => {
    const result = check({ runs: [run(12), run(10)], failOn });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /HTTP 502/);
  });
}

// The script finds a deployment by step name. Renaming a step without this
// would silently switch the check off.
test("the step names match the workflows", () => {
  const read = (file) =>
    readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8");
  const script = readFileSync(SCRIPT, "utf8");
  for (const [file, name] of [
    ["reusable-deploy-api.yml", PROMOTE],
    ["reusable-deploy-release.yml", DEPLOY_UI],
  ]) {
    assert.ok(script.includes(`"${name}"`), name);
    assert.ok(read(file).includes(`- name: ${name}\n`), `${file}: ${name}`);
  }
});
