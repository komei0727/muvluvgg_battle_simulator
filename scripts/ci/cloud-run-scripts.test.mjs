import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The Cloud Run scripts talk to Google Cloud only through `gcloud`, so a stub
// on PATH stands in for it. The stub keeps the service, its revisions and the
// stored images in one state file, so a test can run the scripts one after
// another the way the workflows do and look at what production would serve.
const SCRIPTS = fileURLToPath(new URL("../cloud-run/", import.meta.url));
const DEPLOY_WORKFLOW = fileURLToPath(
  new URL("../../.github/workflows/reusable-deploy-api.yml", import.meta.url),
);
const SERVICE = "muvluvgg-battle-simulator-api";
const REGISTRY = "asia-northeast1-docker.pkg.dev/test-project/muvluvgg-battle-simulator";
const RUNTIME_ACCOUNT = "battle-sim-api-runtime@test-project.iam.gserviceaccount.com";
const COMMIT_SHA = "0123456789abcdef0123456789abcdef01234567";
const ENGINE_REVISION = "fedcba9876543210fedcba9876543210fedcba98";
const OLD_DIGEST = "sha256:" + "a".repeat(64);
const NEW_DIGEST = "sha256:" + "b".repeat(64);
const OLD = `${SERVICE}-87c814ce19b2`;
const NEW = `${SERVICE}-${COMMIT_SHA.slice(0, 12)}`;

const RELEASE_ENV = {
  DEPLOY_TRIGGER: "push",
  IMAGE_DIGEST: NEW_DIGEST,
  COMMIT_SHA,
  ENGINE_REVISION,
};
const REDEPLOY_ENV = { DEPLOY_TRIGGER: "redeploy", COMMIT_SHA };

const GCLOUD_STUB = `
const fs = require("node:fs");
const file = process.env.STUB_STATE_FILE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const option = (name) => args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
const fail = (message) => { console.error("ERROR: " + message); process.exit(1); };
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const command = args.slice(0, 3).join(" ");
if (command === "run services describe") {
  if (state.describeFails) fail("describe failed");
  console.log(JSON.stringify(state.service));
} else if (command === "run revisions describe") {
  const revision = state.revisions[args[3]];
  if (!revision) fail("revision not found: " + args[3]);
  console.log(JSON.stringify(revision));
} else if (command === "artifacts docker images") {
  if (!state.images.includes(args[4].split("@")[1])) fail("Image not found.");
} else if (command === "run services replace") {
  const { metadata, spec } = JSON.parse(fs.readFileSync(args[3], "utf8"));
  const { template } = spec;
  const name = template.metadata.name;
  if (state.revisions[name]) fail("revision already exists: " + name);
  const image = template.spec.containers[0].image;
  if (!state.images.includes(image.split("@")[1])) fail("Image not found.");
  // Cloud Run adds its own records and defaults to what the manifest declares.
  state.revisions[name] = {
    metadata: {
      name,
      annotations: {
        ...template.metadata.annotations,
        "run.googleapis.com/operation-id": "operation-of-" + name,
        "serving.knative.dev/creator": "deployer@example.test",
      },
      labels: {
        ...template.metadata.labels,
        "serving.knative.dev/service": metadata.name,
        "serving.knative.dev/configurationGeneration": String(Object.keys(state.revisions).length),
      },
    },
    spec: {
      ...template.spec,
      containers: template.spec.containers.map((c) => ({ name: "api-1", ...c })),
      ...state.alteredSpec,
    },
    status: { imageDigest: image },
  };
  state.service.metadata = {
    name: metadata.name,
    annotations: {
      ...metadata.annotations,
      "run.googleapis.com/ingress-status": metadata.annotations["run.googleapis.com/ingress"],
      "run.googleapis.com/operation-id": "operation-of-" + name,
    },
    labels: { ...metadata.labels, "cloud.googleapis.com/location": "asia-northeast1" },
  };
  state.service.status.traffic = spec.traffic.map((t) =>
    t.tag ? { ...t, url: "https://" + t.tag + ".example.test" } : t,
  );
  save();
} else if (command === "run services update-traffic") {
  const tags = Object.fromEntries(
    state.service.status.traffic.filter((t) => t.tag).map((t) => [t.tag, t.revisionName]),
  );
  for (const pair of (option("--update-tags") ?? "").split(",").filter(Boolean)) {
    const [tag, revision] = pair.split("=");
    tags[tag] = revision;
  }
  delete tags[option("--remove-tags")];
  const [serving, percent] = option("--to-revisions").split("=");
  if (!state.revisions[serving]) fail("revision not found: " + serving);
  state.service.status.traffic = [
    { revisionName: serving, percent: Number(percent) },
    ...Object.entries(tags).map(([tag, revisionName]) => ({
      revisionName,
      tag,
      url: "https://" + tag + ".example.test",
    })),
  ];
  save();
} else {
  fail("unexpected gcloud call: " + args.join(" "));
}
`;

/** Like the revision in production before automatic deploys: no engine label, older settings. */
function oldRevision(name = OLD) {
  return {
    metadata: {
      name,
      annotations: {
        "autoscaling.knative.dev/maxScale": "1",
        "run.googleapis.com/cpu-throttling": "true",
        "run.googleapis.com/operation-id": "operation-of-old",
        "serving.knative.dev/creator": "deployer@example.test",
      },
      labels: {
        "serving.knative.dev/service": SERVICE,
        "serving.knative.dev/configurationGeneration": "0",
      },
    },
    spec: {
      containerConcurrency: 2,
      timeoutSeconds: 35,
      serviceAccountName: RUNTIME_ACCOUNT,
      containers: [
        {
          name: "api-1",
          image: `${REGISTRY}/api@${OLD_DIGEST}`,
          resources: { limits: { cpu: "1", memory: "2Gi" } },
          env: [
            { name: "WORKER_MAX_THREADS", value: "1" },
            { name: "EVALUATION_ENDPOINT_ENABLED", value: "false" },
            {
              name: "API_ACCESS_KEYS",
              valueFrom: { secretKeyRef: { name: "api-access-keys", key: "latest" } },
            },
          ],
        },
      ],
    },
    status: { imageDigest: `${REGISTRY}/api@${OLD_DIGEST}` },
  };
}

function createCloud({
  revision = oldRevision(),
  images = [OLD_DIGEST, NEW_DIGEST],
  ...rest
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cloud-run-scripts-test-"));
  const stateFile = join(dir, "state.json");
  const serving = revision.metadata.name;
  writeFileSync(
    stateFile,
    JSON.stringify({
      service: {
        metadata: {
          name: SERVICE,
          // Differs from service.json, so a redeploy that falls back to it is noticed.
          annotations: {
            "run.googleapis.com/ingress": "internal-and-cloud-load-balancing",
            "run.googleapis.com/ingress-status": "internal-and-cloud-load-balancing",
            "run.googleapis.com/operation-id": "operation-of-old",
          },
          labels: { team: "simulator", "cloud.googleapis.com/location": "asia-northeast1" },
        },
        status: {
          url: "https://service.example.test",
          traffic: [
            { revisionName: serving, percent: 100 },
            { revisionName: serving, tag: "stable", url: "https://stable.example.test" },
          ],
        },
      },
      revisions: { [serving]: revision },
      images,
      ...rest,
    }),
  );
  const command = (name, body) => {
    writeFileSync(join(dir, name), body);
    chmodSync(join(dir, name), 0o755);
  };
  command("gcloud", `#!${process.execPath}\n${GCLOUD_STUB}`);
  // Every smoke test in these scenarios fails: nothing answers the candidate URL.
  command("curl", "#!/usr/bin/env bash\necho 'curl: (22) candidate returned 500' >&2\nexit 22\n");

  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return {
    run(script, env = {}) {
      const outputFile = join(mkdtempSync(join(dir, "run-")), "output.txt");
      writeFileSync(outputFile, "");
      const result = spawnSync("bash", [join(SCRIPTS, script)], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}:${process.env["PATH"] ?? ""}`,
          PROJECT_ID: "test-project",
          GITHUB_OUTPUT: outputFile,
          STUB_STATE_FILE: stateFile,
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
      return { ...result, outputs };
    },
    ok(script, env) {
      const result = this.run(script, env);
      assert.equal(result.status, 0, result.stderr);
      return result.outputs;
    },
    revision: (name) => state().revisions[name],
    revisionNames: () => Object.keys(state().revisions),
    serviceSettings() {
      const { annotations, labels } = state().service.metadata;
      return { ingress: annotations["run.googleapis.com/ingress"], team: labels.team };
    },
    serving() {
      const targets = state().service.status.traffic.filter((t) => t.percent > 0);
      assert.deepEqual(
        targets.map((t) => t.percent),
        [100],
      );
      return targets[0].revisionName;
    },
    tagged: (tag) => state().service.status.traffic.find((t) => t.tag === tag)?.revisionName,
  };
}

/** Everything of a revision except its name and what Cloud Run records per revision. */
function contentOf(revision) {
  const { metadata, spec, status } = structuredClone(revision);
  delete metadata.name;
  delete metadata.annotations["run.googleapis.com/operation-id"];
  delete metadata.labels["serving.knative.dev/configurationGeneration"];
  return { metadata, spec, status };
}

test("scenario: a release goes out at 0% first and takes all traffic only when promoted", () => {
  const cloud = createCloud();
  const outputs = cloud.ok("ci-deploy-candidate.sh", RELEASE_ENV);
  assert.deepEqual(outputs, {
    revision_name: NEW,
    previous_revision_name: OLD,
    candidate_url: "https://candidate.example.test",
    image_digest: NEW_DIGEST,
    engine_revision: ENGINE_REVISION,
    evaluation_enabled: "true",
  });
  assert.equal(cloud.serving(), OLD);
  assert.equal(cloud.tagged("candidate"), NEW);

  // The release takes its settings from service.json, not from the serving revision.
  const { spec, metadata } = cloud.revision(NEW);
  assert.equal(spec.containers[0].image, `${REGISTRY}/api@${NEW_DIGEST}`);
  assert.equal(spec.containers[0].resources.limits.cpu, "4");
  assert.equal(spec.serviceAccountName, RUNTIME_ACCOUNT);
  assert.equal(metadata.labels["engine-revision"], ENGINE_REVISION);

  cloud.ok("ci-promote-traffic.sh", { REVISION_NAME: NEW });
  assert.equal(cloud.serving(), NEW);
  assert.equal(cloud.tagged("stable"), NEW);
  assert.equal(cloud.tagged("stable-previous"), OLD);
});

test("scenario: updating the access keys replaces the serving revision with a copy that differs only in name", () => {
  const cloud = createCloud();
  cloud.ok("ci-deploy-candidate.sh", RELEASE_ENV);
  cloud.ok("ci-promote-traffic.sh", { REVISION_NAME: NEW });
  const service = cloud.serviceSettings();

  const outputs = cloud.ok("ci-deploy-candidate.sh", REDEPLOY_ENV);
  assert.equal(outputs.revision_name, `${SERVICE}-dbbbbbbbbbbbb-r7`);
  assert.equal(outputs.previous_revision_name, NEW);
  assert.equal(outputs.engine_revision, ENGINE_REVISION);
  assert.equal(outputs.evaluation_enabled, "true");
  assert.equal(cloud.serving(), NEW);
  assert.deepEqual(
    contentOf(cloud.revision(outputs.revision_name)),
    contentOf(cloud.revision(NEW)),
  );
  assert.deepEqual(cloud.serviceSettings(), service);

  cloud.ok("ci-promote-traffic.sh", { REVISION_NAME: outputs.revision_name });
  assert.equal(cloud.serving(), outputs.revision_name);
});

test("scenario: after the first release is rolled back, updating the access keys copies the old revision and does not bring the release back", () => {
  const cloud = createCloud();
  cloud.ok("ci-deploy-candidate.sh", RELEASE_ENV);
  cloud.ok("ci-promote-traffic.sh", { REVISION_NAME: NEW });
  cloud.ok("ci-rollback-traffic.sh");
  assert.equal(cloud.serving(), OLD);

  const outputs = cloud.ok("ci-deploy-candidate.sh", REDEPLOY_ENV);
  // The old image reports no engine revision and was deployed with the evaluation
  // API off, so the smoke test must be told to check neither.
  assert.equal(outputs.engine_revision, "");
  assert.equal(outputs.evaluation_enabled, "false");
  assert.equal(outputs.image_digest, OLD_DIGEST);
  assert.deepEqual(
    contentOf(cloud.revision(outputs.revision_name)),
    contentOf(cloud.revision(OLD)),
  );

  cloud.ok("ci-promote-traffic.sh", { REVISION_NAME: outputs.revision_name });
  assert.equal(cloud.serving(), outputs.revision_name);
});

test("scenario: a redeploy keeps the service-level settings instead of taking them from service.json", () => {
  const cloud = createCloud();
  const before = cloud.serviceSettings();
  cloud.ok("ci-deploy-candidate.sh", REDEPLOY_ENV);
  assert.deepEqual(cloud.serviceSettings(), before);
});

test("scenario: a failed smoke test leaves all traffic where it was, and the next attempt still starts from there", () => {
  for (const env of [RELEASE_ENV, REDEPLOY_ENV]) {
    const cloud = createCloud();
    const { candidate_url: SERVICE_URL, revision_name: failed } = cloud.ok(
      "ci-deploy-candidate.sh",
      env,
    );
    assert.notEqual(cloud.run("ci-smoke-test.sh", { SERVICE_URL, API_ACCESS_KEY: "k" }).status, 0);
    assert.equal(cloud.serving(), OLD);
    assert.equal(cloud.tagged("stable"), OLD);

    const retry = cloud.ok("ci-deploy-candidate.sh", { ...env, GITHUB_RUN_ATTEMPT: "2" });
    assert.notEqual(retry.revision_name, failed);
    assert.equal(retry.previous_revision_name, OLD);
  }

  // The workflow must stop at the failed smoke test instead of going on to promote.
  const workflow = readFileSync(DEPLOY_WORKFLOW, "utf8");
  const order = ["ci-deploy-candidate.sh", "ci-smoke-test.sh", "ci-promote-traffic.sh"].map((s) =>
    workflow.indexOf(`run: scripts/cloud-run/${s}`),
  );
  assert.ok(order.every((at) => at > 0));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.doesNotMatch(workflow, /continue-on-error|always\(\)|!cancelled\(\)|failure\(\)/);
});

test("a redeploy does not depend on how the serving revision is named", () => {
  const cloud = createCloud({ revision: oldRevision(`${SERVICE}-00001-btn`) });
  const { revision_name: name } = cloud.ok("ci-deploy-candidate.sh", REDEPLOY_ENV);
  assert.equal(name, `${SERVICE}-daaaaaaaaaaaa-r7`);
});

test("a serving revision that names its image by tag is copied by the digest it actually runs, even after the tag has moved", () => {
  const revision = oldRevision();
  revision.spec.containers[0].image = `${REGISTRY}/api:latest`;
  const cloud = createCloud({ revision });
  const outputs = cloud.ok("ci-deploy-candidate.sh", REDEPLOY_ENV);
  const copy = cloud.revision(outputs.revision_name);
  assert.equal(outputs.image_digest, OLD_DIGEST);
  assert.deepEqual(contentOf(copy), contentOf(oldRevision()));
});

test("a redeploy is refused before creating a revision when a copy could not work or would not be safe", () => {
  const otherAccount = oldRevision();
  otherAccount.spec.serviceAccountName = "1-compute@developer.gserviceaccount.com";
  const pinnedKeys = oldRevision();
  pinnedKeys.spec.containers[0].env.at(-1).valueFrom.secretKeyRef.key = "3";
  const noKeys = oldRevision();
  noKeys.spec.containers[0].env.pop();
  const unresolvedImage = oldRevision();
  delete unresolvedImage.status.imageDigest;

  for (const [options, reason] of [
    [{ revision: otherAccount }, /service account/],
    [{ revision: pinnedKeys }, /API_ACCESS_KEYS/],
    [{ revision: noKeys }, /API_ACCESS_KEYS/],
    [{ revision: unresolvedImage }, /digest/],
    [{ images: [NEW_DIGEST] }, /Image not found/],
  ]) {
    const cloud = createCloud(options);
    const { status, stderr } = cloud.run("ci-deploy-candidate.sh", REDEPLOY_ENV);
    assert.notEqual(status, 0);
    assert.match(stderr, reason);
    assert.deepEqual(cloud.revisionNames(), [OLD]);
  }
});

test("a redeployed revision that is not an exact copy never reaches the smoke test", () => {
  for (const alteredSpec of [
    { serviceAccountName: "1-compute@developer.gserviceaccount.com" },
    { containerConcurrency: 80 },
  ]) {
    const cloud = createCloud({ alteredSpec });
    const { status, outputs, stderr } = cloud.run("ci-deploy-candidate.sh", REDEPLOY_ENV);
    assert.notEqual(status, 0);
    assert.match(stderr, new RegExp(Object.keys(alteredSpec)[0]));
    assert.deepEqual(outputs, {});
    assert.equal(cloud.serving(), OLD);
  }
});

test("nothing is deployed when the serving revision is unknown or the input is incomplete", () => {
  for (const [options, env] of [
    [{ describeFails: true }, RELEASE_ENV],
    [{ describeFails: true }, REDEPLOY_ENV],
    [{}, { ...RELEASE_ENV, IMAGE_DIGEST: "" }],
    [{}, { ...RELEASE_ENV, IMAGE_DIGEST: "latest" }],
    [{}, { ...RELEASE_ENV, IMAGE_DIGEST: "sha256:abc" }],
    [{}, { ...RELEASE_ENV, ENGINE_REVISION: "" }],
    [{}, { ...RELEASE_ENV, DEPLOY_TRIGGER: "other" }],
  ]) {
    const cloud = createCloud(options);
    assert.notEqual(cloud.run("ci-deploy-candidate.sh", env).status, 0);
    assert.deepEqual(cloud.revisionNames(), [OLD]);
  }
});
