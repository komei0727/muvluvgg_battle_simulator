/**
 * 手動再deployが、稼働中の版をrevision名だけ変えて複製すること、複製できない版を拒否することを
 * 検証する。取得から昇格までを通した確認は`scripts/ci/cloud-run-scripts.test.mjs`で行う。
 */
import { describe, expect, it } from "vitest";
import {
  cloneServingRevision,
  differencesFromClone,
  type DescribedRevision,
  type DescribedService,
} from "./serving-revision-clone.js";

const RUNTIME = "runtime@p.iam.gserviceaccount.com";
const IMAGE = `asia-northeast1-docker.pkg.dev/p/r/api@sha256:${"a".repeat(64)}`;

const service: DescribedService = {
  metadata: {
    name: "api",
    annotations: {
      "run.googleapis.com/ingress": "internal",
      "run.googleapis.com/ingress-status": "internal",
      "serving.knative.dev/creator": "someone@example.test",
    },
    labels: { team: "simulator", "cloud.googleapis.com/location": "asia-northeast1" },
  },
};

function serving(overrides: Partial<DescribedRevision["spec"]> = {}): DescribedRevision {
  return {
    metadata: {
      name: "api-old",
      annotations: {
        "autoscaling.knative.dev/maxScale": "1",
        "run.googleapis.com/operation-id": "operation-1",
      },
      labels: { "engine-revision": "abc", "serving.knative.dev/service": "api" },
    },
    spec: {
      containerConcurrency: 2,
      timeoutSeconds: 40,
      serviceAccountName: RUNTIME,
      containers: [
        {
          image: IMAGE,
          env: [
            {
              name: "API_ACCESS_KEYS",
              valueFrom: { secretKeyRef: { name: "api-access-keys", key: "latest" } },
            },
          ],
        },
      ],
      ...overrides,
    },
    status: { imageDigest: IMAGE },
  };
}

const clone = (revision: DescribedRevision) =>
  cloneServingRevision({
    service,
    revision,
    revisionName: "api-new",
    traffic: [{ revisionName: "api-old", percent: 100 }],
    runtimeServiceAccount: RUNTIME,
  });

describe("cloneServingRevision", () => {
  it("IT-INFRA-CICD-033: copies every setting of the service and the revision, and changes only the revision name", () => {
    const revision = serving();
    const manifest = clone(revision);

    expect(manifest.metadata).toEqual({
      name: "api",
      annotations: { "run.googleapis.com/ingress": "internal" },
      labels: { team: "simulator" },
    });
    expect(manifest.spec.template).toEqual({
      metadata: {
        name: "api-new",
        annotations: { "autoscaling.knative.dev/maxScale": "1" },
        labels: { "engine-revision": "abc" },
      },
      spec: revision.spec,
    });
    expect(manifest.spec.traffic).toEqual([{ revisionName: "api-old", percent: 100 }]);
  });

  it("IT-INFRA-CICD-034: refuses a revision whose copy would not pick up new keys, could move to another image, or runs as another account", () => {
    expect(() => clone(serving({ serviceAccountName: "1-compute@example.test" }))).toThrow(
      /service account/,
    );
    expect(() => clone({ ...serving(), status: {} })).toThrow(/digest/);
    expect(() => clone(serving({ containers: [] }))).toThrow(/digest/);
    // 認証を導入する前の版と、secretのversionを固定した版。
    expect(() => clone(serving({ containers: [{ image: IMAGE }] }))).toThrow(/API_ACCESS_KEYS/);
    const pinned = { name: "API_ACCESS_KEYS", valueFrom: { secretKeyRef: { key: "3" } } };
    expect(() => clone(serving({ containers: [{ image: IMAGE, env: [pinned] }] }))).toThrow(
      /API_ACCESS_KEYS/,
    );
  });
});

describe("differencesFromClone", () => {
  it("IT-INFRA-CICD-037: takes the image from what the revision runs, so a tag in its settings is copied as a digest and is not a difference", () => {
    const pinned = serving();
    const tagged = serving({ containers: [{ ...pinned.spec.containers[0], image: "api:latest" }] });

    expect(clone(tagged).spec.template.spec).toEqual(pinned.spec);
    expect(
      differencesFromClone({ service, revision: tagged }, { service, revision: pinned }),
    ).toEqual([]);

    const otherImage = { imageDigest: IMAGE.replace(/a{64}$/, "b".repeat(64)) };
    expect(
      differencesFromClone(
        { service, revision: tagged },
        { service, revision: { ...pinned, status: otherImage } },
      ),
    ).toEqual(["imageDigest"]);
  });

  it("IT-INFRA-CICD-036: ignores the name and what Cloud Run records, and names every setting that differs without showing its value", () => {
    const original = { service, revision: serving() };
    const copied = serving();
    const revision = {
      ...copied,
      metadata: {
        ...copied.metadata,
        name: "api-new",
        annotations: {
          ...copied.metadata.annotations,
          "run.googleapis.com/operation-id": "operation-2",
        },
      },
    };
    expect(differencesFromClone(original, { service, revision })).toEqual([]);

    expect(
      differencesFromClone(original, {
        service: { metadata: { name: "api" } },
        revision: {
          metadata: { name: "api-new" },
          spec: { ...revision.spec, serviceAccountName: "other", timeoutSeconds: 60 },
        },
      }),
    ).toEqual([
      "service annotations",
      "service labels",
      "revision annotations",
      "revision labels",
      "imageDigest",
      "spec.timeoutSeconds",
      "spec.serviceAccountName",
    ]);
  });
});
