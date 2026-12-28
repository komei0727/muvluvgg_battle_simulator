import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/release-images.yml", import.meta.url),
  "utf8",
);

// Artifact Registry's keepCount counts versions, not releases. With the default
// provenance attestation one release is three versions (index, image,
// attestation), so the revision a rollback goes back to would lose its image
// after one or two releases, and could no longer be redeployed.
test("the API image is built without a provenance attestation, so one release is one version in Artifact Registry", () => {
  const start = workflow.indexOf("- name: Build API image");
  const step = workflow.slice(start, workflow.indexOf("- name:", start + 1));
  assert.match(step, /docker build [^#]*--provenance=false/);
});

// Cloud Run runs the pushed image as it is. Pushing it untested, or building it
// again after the test, would deploy something nobody checked.
test("the API image is smoke-tested before it is pushed, and is pushed without a rebuild", () => {
  assert.equal(workflow.match(/docker build /g)?.length, 1);
  const order = [
    "docker build ",
    "bash scripts/container-smoke-test.sh",
    "bash scripts/ci/push-image.sh",
  ];
  const positions = order.map((step) => workflow.indexOf(step));
  assert.ok(positions.every((position) => position !== -1));
  assert.deepEqual(
    positions,
    positions.toSorted((a, b) => a - b),
  );
});

// Artifact Registry is reached through Workload Identity Federation, so the
// workflow token never needs to write packages.
test("the release cannot write GitHub packages", () => {
  assert.doesNotMatch(workflow, /packages: write|ghcr\.io/);
});

const readWorkflow = (file) =>
  readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8");
const deployRelease = readWorkflow("reusable-deploy-release.yml");
const deployApi = readWorkflow("reusable-deploy-api.yml");

function job(source, name) {
  const start = source.search(new RegExp(`^  ${name}:$`, "m"));
  assert.notEqual(start, -1, `no ${name} job`);
  const rest = source.slice(start + 1);
  const end = rest.search(/^ {2}\S/m);
  return end === -1 ? rest : rest.slice(0, end);
}

// The UI may rely on what the API of the same commit returns, so it must never
// go out before, or without, that API.
test("the UI is deployed only after the API of the same release", () => {
  assert.match(job(deployRelease, "deploy-ui"), /needs: deploy-api\n/);
});

// One group around both deploys: with a group per job, the next release could
// switch the API while this one is still deploying its UI. `queue: max`,
// because by default a waiting deploy is cancelled by the next one to arrive,
// which is not always the newer release.
test("everything that changes production waits in one queue, and nothing in it is cancelled", () => {
  for (const [source, name] of [
    [workflow, "deploy"],
    [readWorkflow("redeploy-cloud-run.yml"), "redeploy"],
    [readWorkflow("rollback-cloud-run.yml"), "rollback"],
  ]) {
    assert.match(job(source, name), /concurrency:\n {6}group: production-deploy\n {6}queue: max\n/);
  }
  // A group inside would let the jobs of two releases interleave again.
  assert.doesNotMatch(deployRelease, /concurrency:/);
  assert.doesNotMatch(deployApi, /concurrency:/);
  assert.match(
    job(workflow, "deploy"),
    /uses: \.\/\.github\/workflows\/reusable-deploy-release\.yml/,
  );
});

// The queue is ordered by arrival, not by commit, and a failed job of an old
// release can be re-run at any time. Each job checks for itself: re-running
// one job does not run the others again.
test("each deploy checks for a newer release right before it changes anything", () => {
  const steps = (source) => [...source.matchAll(/^ {6}- (?:name|uses): (.+)$/gm)].map((m) => m[1]);
  for (const [source, change] of [
    [deployApi, "Deploy candidate revision (0% traffic)"],
    [job(deployRelease, "deploy-ui"), "Deploy UI and Worker to Cloudflare"],
  ]) {
    const names = steps(source);
    assert.notEqual(names.indexOf(change), -1);
    assert.equal(names[names.indexOf(change) - 1], "Check that no newer release is deployed");
  }
});

// `vars` are not masked in the log, and the log of a public repository is public.
test("the API origin and the Cloudflare token are read as secrets", () => {
  const deployUi = job(deployRelease, "deploy-ui");
  assert.match(deployUi, /API_ORIGIN: \$\{\{ secrets\.API_ORIGIN \}\}/);
  assert.match(deployUi, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  assert.doesNotMatch(deployUi, /vars\.(API_ORIGIN|CLOUDFLARE_API_TOKEN)/);
});

// What was tested must be what is deployed: one build, no rebuild in between.
test("the deployed UI is the one the smoke test ran against", () => {
  const deployUi = job(deployRelease, "deploy-ui");
  assert.equal(deployUi.match(/run: mise run ui:build/g)?.length, 1);
  assert.match(deployUi, /SMOKE_SKIP_BUILD: "true"/);
  const order = ["run: mise run ui:build", "run: mise run edge:smoke", "scripts/ci/deploy-edge.sh"];
  const positions = order.map((step) => deployUi.indexOf(step));
  assert.ok(positions.every((position) => position !== -1));
  assert.deepEqual(
    positions,
    positions.toSorted((a, b) => a - b),
  );
});
