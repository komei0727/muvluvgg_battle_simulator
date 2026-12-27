import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The Cloud Run scripts talk to Google Cloud only through `gcloud`, so a stub
// on PATH stands in for it: `services describe` returns SERVICE_JSON,
// `revisions describe` returns the serving revision
// (the candidate once a manifest was applied), and `services replace`
// stores the manifest it was given.
const SCRIPTS = fileURLToPath(new URL("../cloud-run/", import.meta.url));
const SERVICE = "muvluvgg-battle-simulator-api";
const SERVING = `${SERVICE}-87c814ce19b2`;
const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const DIGEST = "sha256:" + "a".repeat(64);
const REGISTRY = "asia-northeast1-docker.pkg.dev/test-project/muvluvgg-battle-simulator";

const SERVING_SERVICE = {
  status: {
    url: "https://service.example.test",
    traffic: [
      { revisionName: SERVING, percent: 100, tag: "stable" },
      { revisionName: `${SERVICE}-000000000000`, tag: "stable-previous" },
      {
        revisionName: `${SERVICE}-candidate`,
        tag: "candidate",
        url: "https://candidate.example.test",
      },
    ],
  },
};

const ENGINE_REVISION = "fedcba9876543210fedcba9876543210fedcba98";
const SERVING_REVISION = {
  metadata: {
    labels: { "engine-revision": ENGINE_REVISION },
    annotations: { "autoscaling.knative.dev/maxScale": "1" },
  },
  spec: {
    containerConcurrency: 2,
    timeoutSeconds: 40,
    containers: [
      {
        image: `${REGISTRY}/api@${DIGEST}`,
        env: [{ name: "EVALUATION_ENDPOINT_ENABLED", value: "true" }],
      },
    ],
  },
  status: { imageDigest: `${REGISTRY}/api@${DIGEST}` },
};

// Deployed before the label existed; its image reports no engine revision either.
const UNLABELLED_REVISION = {
  ...SERVING_REVISION,
  metadata: { annotations: SERVING_REVISION.metadata.annotations },
  spec: {
    ...SERVING_REVISION.spec,
    containers: [
      {
        image: `${REGISTRY}/api@${DIGEST}`,
        env: [{ name: "EVALUATION_ENDPOINT_ENABLED", value: "false" }],
      },
    ],
  },
};

function runScript(
  name,
  {
    service = SERVING_SERVICE,
    revision = SERVING_REVISION,
    candidate = revision,
    describeFails = false,
    env = {},
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "cloud-run-scripts-test-"));
  const manifestFile = join(dir, "replaced.json");
  const outputFile = join(dir, "output.txt");
  const serviceFile = join(dir, "service.json");
  writeFileSync(outputFile, "");
  writeFileSync(serviceFile, JSON.stringify(service));
  const revisionFile = join(dir, "revision.json");
  writeFileSync(revisionFile, JSON.stringify(revision));
  const candidateFile = join(dir, "candidate.json");
  writeFileSync(candidateFile, JSON.stringify(candidate));
  const stub = join(dir, "gcloud");
  writeFileSync(
    stub,
    `#!/usr/bin/env bash
case "$1 $2 $3" in
  "run services describe")
    if [ -n "$STUB_DESCRIBE_FAILS" ]; then echo "describe failed" >&2; exit 1; fi
    cat "$STUB_SERVICE_FILE" ;;
  "run revisions describe")
    if [ -e "$STUB_MANIFEST_FILE" ]; then cat "$STUB_CANDIDATE_FILE"; else cat "$STUB_REVISION_FILE"; fi ;;
  "run services replace") cp "$4" "$STUB_MANIFEST_FILE" ;;
  *) echo "unexpected gcloud call: $*" >&2; exit 2 ;;
esac
`,
  );
  chmodSync(stub, 0o755);
  const result = spawnSync("bash", [join(SCRIPTS, name)], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      PROJECT_ID: "test-project",
      GITHUB_OUTPUT: outputFile,
      STUB_SERVICE_FILE: serviceFile,
      STUB_MANIFEST_FILE: manifestFile,
      STUB_DESCRIBE_FAILS: describeFails ? "1" : "",
      STUB_REVISION_FILE: revisionFile,
      STUB_CANDIDATE_FILE: candidateFile,
      GITHUB_RUN_NUMBER: "7",
      GITHUB_RUN_ATTEMPT: "1",
      ...env,
    },
  });
  const outputs = Object.fromEntries(
    readFileSync(outputFile, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : null;
  return { ...result, outputs, manifest };
}

test("the serving revision is resolved to the digest it runs, not to the newest image", () => {
  const { status, outputs, stderr } = runScript("ci-resolve-serving-revision.sh");
  assert.equal(status, 0, stderr);
  assert.deepEqual(outputs, {
    revision_name: SERVING,
    image_digest: DIGEST,
    engine_revision: ENGINE_REVISION,
    evaluation_enabled: "true",
  });
});

test("resolving the serving revision fails when Cloud Run reports no digest or no serving revision", () => {
  const noDigest = runScript("ci-resolve-serving-revision.sh", {
    revision: { metadata: {}, status: {} },
  });
  assert.notEqual(noDigest.status, 0);
  assert.deepEqual(noDigest.outputs, {});

  const noTraffic = runScript("ci-resolve-serving-revision.sh", { service: { status: {} } });
  assert.notEqual(noTraffic.status, 0);
  assert.deepEqual(noTraffic.outputs, {});
});

// The serving instance may still hold the old access keys while GitHub already
// has the new one, so the value comes from the label, never from the serving URL.
test("a serving revision without the engine label is still resolved, so a rollback to it can be redeployed", () => {
  const { status, outputs, stderr } = runScript("ci-resolve-serving-revision.sh", {
    revision: UNLABELLED_REVISION,
  });
  assert.equal(status, 0, stderr);
  assert.equal(outputs.image_digest, DIGEST);
  assert.equal(outputs.engine_revision, "");
  // Its image was deployed with the evaluation API off, so the smoke test must not call it.
  assert.equal(outputs.evaluation_enabled, "false");
});

test("a release stages the pushed digest at 0% and leaves all traffic on the serving revision", () => {
  const { status, outputs, manifest, stderr } = runScript("ci-deploy-candidate.sh", {
    env: { IMAGE_DIGEST: DIGEST, DEPLOY_TRIGGER: "push", COMMIT_SHA, ENGINE_REVISION },
  });
  assert.equal(status, 0, stderr);
  assert.equal(outputs.candidate_url, "https://candidate.example.test");
  assert.equal(outputs.previous_revision_name, SERVING);
  assert.equal(manifest.spec.template.spec.containers[0].image, `${REGISTRY}/api@${DIGEST}`);
  assert.equal(manifest.spec.template.metadata.labels["engine-revision"], ENGINE_REVISION);
  assert.deepEqual(manifest.spec.traffic, [
    { revisionName: SERVING, percent: 100, tag: "stable" },
    { revisionName: `${SERVICE}-000000000000`, percent: 0, tag: "stable-previous" },
    { revisionName: `${SERVICE}-0123456789ab`, percent: 0, tag: "candidate" },
  ]);
});

test("a redeploy works from any serving revision name and is named after the image, not the checked-out commit", () => {
  const { status, outputs, manifest, stderr } = runScript("ci-deploy-candidate.sh", {
    service: {
      status: {
        ...SERVING_SERVICE.status,
        traffic: [
          { revisionName: `${SERVICE}-00001-btn`, percent: 100, tag: "stable" },
          SERVING_SERVICE.status.traffic[2],
        ],
      },
    },
    env: { IMAGE_DIGEST: DIGEST, DEPLOY_TRIGGER: "redeploy", COMMIT_SHA, ENGINE_REVISION },
  });
  assert.equal(status, 0, stderr);
  assert.equal(outputs.revision_name, `${SERVICE}-daaaaaaaaaaaa-r7`);
  // Carried over, so the next redeploy can check it too.
  assert.equal(manifest.spec.template.metadata.labels["engine-revision"], ENGINE_REVISION);
  assert.equal(manifest.spec.template.spec.containerConcurrency, 2);
});

test("a redeploy without the engine label keeps the serving image and settings, and checks the digest instead", () => {
  const env = { IMAGE_DIGEST: DIGEST, DEPLOY_TRIGGER: "redeploy", COMMIT_SHA, ENGINE_REVISION: "" };
  const { status, manifest, stderr } = runScript("ci-deploy-candidate.sh", {
    revision: UNLABELLED_REVISION,
    env,
  });
  assert.equal(status, 0, stderr);
  assert.equal(manifest.spec.template.metadata.labels, undefined);
  assert.deepEqual(manifest.spec.template.spec.containers, UNLABELLED_REVISION.spec.containers);

  const otherImage = runScript("ci-deploy-candidate.sh", {
    revision: UNLABELLED_REVISION,
    candidate: { status: { imageDigest: `${REGISTRY}/api@sha256:${"b".repeat(64)}` } },
    env,
  });
  assert.notEqual(otherImage.status, 0);
  assert.equal(otherImage.outputs.candidate_url, undefined);
});

test("a release without an engine revision is refused, because its value is always known", () => {
  const { status, manifest } = runScript("ci-deploy-candidate.sh", {
    env: { IMAGE_DIGEST: DIGEST, DEPLOY_TRIGGER: "push", COMMIT_SHA, ENGINE_REVISION: "" },
  });
  assert.notEqual(status, 0);
  assert.equal(manifest, null);
});

test("nothing is deployed when the serving revision is unknown or the image is not a digest", () => {
  const unknown = runScript("ci-deploy-candidate.sh", {
    describeFails: true,
    env: { IMAGE_DIGEST: DIGEST, COMMIT_SHA, ENGINE_REVISION },
  });
  assert.notEqual(unknown.status, 0);
  assert.equal(unknown.manifest, null);

  for (const digest of ["", "latest", "sha256:abc"]) {
    const unpinned = runScript("ci-deploy-candidate.sh", {
      env: { IMAGE_DIGEST: digest, COMMIT_SHA, ENGINE_REVISION },
    });
    assert.notEqual(unpinned.status, 0);
    assert.equal(unpinned.manifest, null);
  }
});
