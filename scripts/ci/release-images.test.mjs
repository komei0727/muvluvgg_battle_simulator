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

function job(name) {
  const start = workflow.search(new RegExp(`^  ${name}:$`, "m"));
  assert.notEqual(start, -1, `no ${name} job`);
  const rest = workflow.slice(start + 1);
  const end = rest.search(/^ {2}\S/m);
  return end === -1 ? rest : rest.slice(0, end);
}

// The UI may rely on what the API of the same commit returns, so it must never
// go out before, or without, that API.
test("the UI is deployed only after the API of the same release", () => {
  assert.match(job("deploy-ui"), /needs: deploy-api\n/);
});

// `vars` are not masked in the log, and the log of a public repository is public.
test("the API origin and the Cloudflare token are read as secrets", () => {
  const deployUi = job("deploy-ui");
  assert.match(deployUi, /API_ORIGIN: \$\{\{ secrets\.API_ORIGIN \}\}/);
  assert.match(deployUi, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  assert.doesNotMatch(deployUi, /vars\.(API_ORIGIN|CLOUDFLARE_API_TOKEN)/);
});

// What was tested must be what is deployed: one build, no rebuild in between.
test("the deployed UI is the one the smoke test ran against", () => {
  const deployUi = job("deploy-ui");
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
