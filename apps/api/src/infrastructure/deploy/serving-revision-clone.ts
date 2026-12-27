import { isDeepStrictEqual } from "node:util";
import {
  DIGEST_PINNED_IMAGE_PATTERN,
  type KnativeServiceManifest,
  type TrafficTarget,
} from "./cloud-run-manifest.js";

/**
 * 手動再deployは、稼働中の版の複製を作る。変えるのはrevision名だけで、`latest`で参照する
 * secretの値はinstanceの起動時に読み直される。
 *
 * mainの`service.json`へ稼働中の版の値を1つずつ差し込む形にはしない。差し込み忘れた項目が
 * mainの値に変わり、rollback中に、古いimageと新しい設定という確かめていない組み合わせが
 * 本番へ出るためである。
 */

interface ResourceMetadata {
  readonly name: string;
  readonly annotations?: Readonly<Record<string, string>>;
  readonly labels?: Readonly<Record<string, string>>;
}

/** `gcloud run services describe --format=json`のうち、複製で使う部分。 */
export interface DescribedService {
  readonly metadata: ResourceMetadata;
}

/** `gcloud run revisions describe --format=json`のうち、複製で使う部分。 */
export interface DescribedRevision {
  readonly metadata: ResourceMetadata;
  readonly spec: KnativeServiceManifest["spec"]["template"]["spec"];
  readonly status?: { readonly imageDigest?: string };
}

// Cloud Runとgcloudが書き込む記録。設定ではないため、複製も比較もしない。
const RECORD_ANNOTATIONS = new Set([
  "client.knative.dev/user-image",
  "run.googleapis.com/client-name",
  "run.googleapis.com/client-version",
  "run.googleapis.com/ingress-status",
  "run.googleapis.com/operation-id",
  "run.googleapis.com/urls",
  "serving.knative.dev/creator",
  "serving.knative.dev/lastModifier",
]);

function settingAnnotations(metadata: ResourceMetadata): Record<string, string> {
  return Object.fromEntries(
    Object.entries(metadata.annotations ?? {}).filter(([key]) => !RECORD_ANNOTATIONS.has(key)),
  );
}

/** `/`を含むラベルはCloud Runが付ける。利用者が付けるラベルには`/`を使えない。 */
function ownLabels(metadata: ResourceMetadata): Record<string, string> {
  return Object.fromEntries(
    Object.entries(metadata.labels ?? {}).filter(([key]) => !key.includes("/")),
  );
}

const ACCESS_KEYS_ENV = "API_ACCESS_KEYS";

/**
 * imageを実際に動いているもので表したspec。設定に書かれたimageはtagのことがあり、tagは後から
 * 別のimageへ動かせるため、`status.imageDigest`を使う。
 */
function runningSpec(revision: DescribedRevision, image: string | undefined) {
  const spec = structuredClone(revision.spec);
  return {
    ...spec,
    containers: spec.containers.map((container, index) =>
      index === 0 ? { ...container, image: image ?? "" } : container,
    ),
  };
}

/** 複製しても目的を果たせない版と、公開serviceで動かしてはいけない版を拒否する。 */
function assertCloneable(revision: DescribedRevision, runtimeServiceAccount: string): void {
  const container = revision.spec.containers[0];
  const image = revision.status?.imageDigest;
  if (container === undefined || image === undefined || !DIGEST_PINNED_IMAGE_PATTERN.test(image)) {
    throw new Error(`Cannot tell the digest of the serving image: ${JSON.stringify(image)}`);
  }
  if (revision.spec.serviceAccountName !== runtimeServiceAccount) {
    throw new Error(
      `The serving revision does not run as the dedicated runtime service account: ${JSON.stringify(revision.spec.serviceAccountName)}`,
    );
  }
  const env = (container["env"] ?? []) as readonly {
    name: string;
    valueFrom?: { secretKeyRef?: { key?: string } };
  }[];
  const accessKeys = env.find((entry) => entry.name === ACCESS_KEYS_ENV);
  if (accessKeys?.valueFrom?.secretKeyRef?.key !== "latest") {
    throw new Error(
      `The serving revision does not read ${ACCESS_KEYS_ENV} from the latest secret version, so a copy would not pick up new keys`,
    );
  }
}

export interface CloneServingRevisionOptions {
  readonly service: DescribedService;
  readonly revision: DescribedRevision;
  readonly revisionName: string;
  readonly traffic: TrafficTarget[];
  /** 上書きには使わない。稼働中の版がこのservice accountで動いていることを確かめる。 */
  readonly runtimeServiceAccount: string;
}

export function cloneServingRevision(options: CloneServingRevisionOptions): KnativeServiceManifest {
  const { service, revision } = options;
  assertCloneable(revision, options.runtimeServiceAccount);
  return {
    apiVersion: "serving.knative.dev/v1",
    kind: "Service",
    metadata: {
      name: service.metadata.name,
      annotations: settingAnnotations(service.metadata),
      labels: ownLabels(service.metadata),
    },
    spec: {
      template: {
        metadata: {
          name: options.revisionName,
          annotations: settingAnnotations(revision.metadata),
          labels: ownLabels(revision.metadata),
        },
        spec: runningSpec(revision, revision.status?.imageDigest),
      },
      traffic: options.traffic,
    },
  };
}

export interface DeployedState {
  readonly service: DescribedService;
  readonly revision: DescribedRevision;
}

/**
 * 複製の前後で値が違う項目の名前を返す。空なら複製できている。
 *
 * `engineRevision`を返さない古いimageでは、これが版の一致を確かめる唯一の手段になる。
 * 値は返さない。環境変数などをCIのログへ出さないためである。
 */
export function differencesFromClone(original: DeployedState, clone: DeployedState): string[] {
  const settings = ({ service, revision }: DeployedState): Record<string, unknown> => ({
    "service annotations": settingAnnotations(service.metadata),
    "service labels": ownLabels(service.metadata),
    "revision annotations": settingAnnotations(revision.metadata),
    "revision labels": ownLabels(revision.metadata),
    imageDigest: revision.status?.imageDigest,
    // imageは上の`imageDigest`で比べる。
    ...Object.fromEntries(
      Object.entries(runningSpec(revision, undefined)).map(([key, value]) => [
        `spec.${key}`,
        value,
      ]),
    ),
  });
  const before = settings(original);
  const after = settings(clone);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !isDeepStrictEqual(before[key], after[key]),
  );
}
