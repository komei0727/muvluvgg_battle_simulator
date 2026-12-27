/**
 * CIのdeployがCloud Run Knative Service manifestへ
 * imageとdeterministicなrevision nameを差し込み、`spec.traffic`を宣言することで
 * 新revisionを0%traffic・tag付きで作成できることを検証する
 * （`gcloud run services replace`は`--no-traffic`を持たないため、manifestの`spec.traffic`で新revisionへ0%を宣言する）。
 */
import { describe, expect, it } from "vitest";
import {
  buildCandidateTrafficTargets,
  renderCloudRunManifest,
  templateFromServingRevision,
  type KnativeServiceManifest,
} from "./cloud-run-manifest.js";

const IMAGE = `asia-northeast1-docker.pkg.dev/p/r/api@sha256:${"a".repeat(64)}`;

const ENGINE_REVISION = "fedcba9876543210fedcba9876543210fedcba98";

function minimalTemplate(): KnativeServiceManifest {
  return {
    apiVersion: "serving.knative.dev/v1",
    kind: "Service",
    metadata: { name: "muvluvgg-battle-simulator-api", annotations: {} },
    spec: {
      template: {
        metadata: { annotations: {} },
        spec: {
          containerConcurrency: 2,
          timeoutSeconds: 40,
          containers: [{ image: "placeholder:latest" }],
        },
      },
    },
  };
}

describe("renderCloudRunManifest", () => {
  it("IT-INFRA-CICD-001: sets the container image to the given image reference", () => {
    const rendered = renderCloudRunManifest({
      template: minimalTemplate(),
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
      serviceAccountName: "runtime@p.iam.gserviceaccount.com",
      engineRevision: ENGINE_REVISION,
    });
    expect(rendered.spec.template.spec.containers[0]?.image).toBe(IMAGE);
  });

  it("IT-INFRA-CICD-002: sets a deterministic revision name on the template", () => {
    const rendered = renderCloudRunManifest({
      template: minimalTemplate(),
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
      serviceAccountName: "runtime@p.iam.gserviceaccount.com",
      engineRevision: ENGINE_REVISION,
    });
    expect(rendered.spec.template.metadata.name).toBe("muvluvgg-battle-simulator-api-abc123");
  });

  it("IT-INFRA-CICD-003: declares spec.traffic exactly as given", () => {
    const traffic = [
      { revisionName: "muvluvgg-battle-simulator-api-prev", percent: 100 },
      { revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 0, tag: "candidate" },
    ];
    const rendered = renderCloudRunManifest({
      template: minimalTemplate(),
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic,
      serviceAccountName: "runtime@p.iam.gserviceaccount.com",
      engineRevision: ENGINE_REVISION,
    });
    expect(rendered.spec.traffic).toEqual(traffic);
  });

  it("IT-INFRA-CICD-022: sets a dedicated runtime service account, never leaving it unset for the project default Compute Engine SA", () => {
    const rendered = renderCloudRunManifest({
      template: minimalTemplate(),
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
      serviceAccountName: "battle-sim-api-runtime@p.iam.gserviceaccount.com",
      engineRevision: ENGINE_REVISION,
    });
    expect(rendered.spec.template.spec.serviceAccountName).toBe(
      "battle-sim-api-runtime@p.iam.gserviceaccount.com",
    );
  });

  it("IT-INFRA-CICD-023: keeps a secret-backed env entry (valueFrom.secretKeyRef) intact, so CI deploys still inject API_ACCESS_KEYS", () => {
    const template = minimalTemplate();
    const secretEnv = {
      name: "API_ACCESS_KEYS",
      valueFrom: { secretKeyRef: { name: "api-access-keys", key: "latest" } },
    };
    template.spec.template.spec.containers[0] = { image: "placeholder:latest", env: [secretEnv] };

    const rendered = renderCloudRunManifest({
      template,
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
      serviceAccountName: "battle-sim-api-runtime@p.iam.gserviceaccount.com",
      engineRevision: ENGINE_REVISION,
    });

    expect(rendered.spec.template.spec.containers[0]?.["env"]).toEqual([secretEnv]);
  });

  it("IT-INFRA-CICD-032: records the engine revision as a revision label, so a redeploy can read it without calling the serving revision", () => {
    const render = (engineRevision: string) =>
      renderCloudRunManifest({
        template: minimalTemplate(),
        image: IMAGE,
        revisionName: "muvluvgg-battle-simulator-api-abc123",
        traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
        serviceAccountName: "runtime@p.iam.gserviceaccount.com",
        engineRevision,
      });
    const revision = "0123456789abcdef0123456789abcdef01234567";

    expect(render(revision).spec.template.metadata.labels).toEqual({ "engine-revision": revision });
    expect(() => render("")).toThrow(/engine revision/);
    expect(() => render("Not A Label")).toThrow(/engine revision/);
  });

  it("IT-INFRA-CICD-033: rebuilds the template from the serving revision, so a redeploy keeps the settings its image was tested with", () => {
    const servingSpec = {
      containerConcurrency: 2,
      timeoutSeconds: 40,
      containers: [
        { name: "api-1", image: IMAGE, env: [{ name: "WORKER_MAX_THREADS", value: "1" }] },
      ],
    };
    const template = templateFromServingRevision(minimalTemplate(), {
      metadata: {
        annotations: {
          "autoscaling.knative.dev/maxScale": "1",
          "run.googleapis.com/cpu-throttling": "true",
          "run.googleapis.com/operation-id": "792b4c0b",
          "serving.knative.dev/creator": "deployer@example.test",
        },
      },
      spec: servingSpec,
    });

    expect(template.metadata).toEqual(minimalTemplate().metadata);
    expect(template.spec.template.spec).toEqual(servingSpec);
    // Cloud Runが付けた記録は設定ではないので、新しいrevisionへ持ち込まない。
    expect(template.spec.template.metadata.annotations).toEqual({
      "autoscaling.knative.dev/maxScale": "1",
      "run.googleapis.com/cpu-throttling": "true",
    });
  });

  it("IT-INFRA-CICD-034: writes no engine label when the serving revision has none, instead of inventing a value", () => {
    const rendered = renderCloudRunManifest({
      template: minimalTemplate(),
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
      serviceAccountName: "runtime@p.iam.gserviceaccount.com",
      engineRevision: undefined,
    });
    expect(rendered.spec.template.metadata.labels).toBeUndefined();
  });

  it("IT-INFRA-CICD-031: rejects an image that is not pinned by digest, because a tag can be moved to an image that never passed the smoke test", () => {
    for (const image of [
      "asia-northeast1-docker.pkg.dev/p/r/api:abc123",
      "asia-northeast1-docker.pkg.dev/p/r/api",
      "asia-northeast1-docker.pkg.dev/p/r/api@sha256:abc",
      `@sha256:${"a".repeat(64)}`,
    ]) {
      expect(() =>
        renderCloudRunManifest({
          template: minimalTemplate(),
          image,
          revisionName: "muvluvgg-battle-simulator-api-abc123",
          traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
          serviceAccountName: "runtime@p.iam.gserviceaccount.com",
          engineRevision: ENGINE_REVISION,
        }),
      ).toThrow(/digest/);
    }
  });

  it("IT-INFRA-CICD-004: does not mutate the input template", () => {
    const template = minimalTemplate();
    const snapshot = JSON.parse(JSON.stringify(template)) as KnativeServiceManifest;
    renderCloudRunManifest({
      template,
      image: IMAGE,
      revisionName: "muvluvgg-battle-simulator-api-abc123",
      traffic: [{ revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 100 }],
      serviceAccountName: "runtime@p.iam.gserviceaccount.com",
      engineRevision: ENGINE_REVISION,
    });
    expect(template).toEqual(snapshot);
  });
});

describe("buildCandidateTrafficTargets", () => {
  it("IT-INFRA-CICD-005: rejects bootstrap (no known previous revision) rather than granting the new revision 100% traffic immediately", () => {
    // Cloud Runのserviceは作成済みで、CIは更新だけを行う。`describe`の一時的な
    // 失敗を「初回」とみなして未smoke-testの新revisionへ即100% trafficを流さない
    // よう、fail closedで拒否する。
    expect(() =>
      buildCandidateTrafficTargets({
        newRevisionName: "muvluvgg-battle-simulator-api-abc123",
        previousRevisionName: undefined,
        stablePreviousRevisionName: undefined,
        tag: "candidate",
      }),
    ).toThrow(/current production revision/i);
  });

  it("IT-INFRA-CICD-006: keeps 100 percent on the previous revision (tagged stable) and stages the new revision at 0 percent with a tag", () => {
    const traffic = buildCandidateTrafficTargets({
      newRevisionName: "muvluvgg-battle-simulator-api-abc123",
      previousRevisionName: "muvluvgg-battle-simulator-api-prev",
      stablePreviousRevisionName: undefined,
      tag: "candidate",
    });
    expect(traffic).toEqual([
      { revisionName: "muvluvgg-battle-simulator-api-prev", percent: 100, tag: "stable" },
      { revisionName: "muvluvgg-battle-simulator-api-abc123", percent: 0, tag: "candidate" },
    ]);
  });

  it("IT-INFRA-CICD-020: re-declares the stable-previous tag on its own revision so `services replace` does not drop it", () => {
    // `gcloud run services replace`はmanifestのspec.traffic全体を新しいdesired
    // stateとして適用するため、既存のstable-previous tagをmanifestへ含めないと
    // deploy attempt（成功・失敗いずれでも）ごとに消えてしまう。
    const traffic = buildCandidateTrafficTargets({
      newRevisionName: "muvluvgg-battle-simulator-api-c",
      previousRevisionName: "muvluvgg-battle-simulator-api-current",
      stablePreviousRevisionName: "muvluvgg-battle-simulator-api-older",
      tag: "candidate",
    });
    expect(traffic).toEqual([
      { revisionName: "muvluvgg-battle-simulator-api-current", percent: 100, tag: "stable" },
      { revisionName: "muvluvgg-battle-simulator-api-older", percent: 0, tag: "stable-previous" },
      { revisionName: "muvluvgg-battle-simulator-api-c", percent: 0, tag: "candidate" },
    ]);
  });

  it("IT-INFRA-CICD-021: omits the stable-previous entry when it is the same revision as previousRevisionName", () => {
    const traffic = buildCandidateTrafficTargets({
      newRevisionName: "muvluvgg-battle-simulator-api-c",
      previousRevisionName: "muvluvgg-battle-simulator-api-current",
      stablePreviousRevisionName: "muvluvgg-battle-simulator-api-current",
      tag: "candidate",
    });
    expect(traffic).toEqual([
      { revisionName: "muvluvgg-battle-simulator-api-current", percent: 100, tag: "stable" },
      { revisionName: "muvluvgg-battle-simulator-api-c", percent: 0, tag: "candidate" },
    ]);
  });
});
