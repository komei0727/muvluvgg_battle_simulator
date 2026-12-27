/**
 * `gcloud run services replace`が読むKnative Service manifestへ、CIが決定した
 * imageとdeterministicなrevision nameを差し込み、`spec.traffic`を宣言する。
 *
 * `gcloud run services replace`は`--no-traffic`フラグを持たないため、
 * 新revisionをtraffic 0%・tag付きで作成するには、manifest自体の`spec.traffic`で
 * 既存revisionへ100%を明示的に固定する。
 */

export interface TrafficTarget {
  revisionName?: string;
  percent: number;
  tag?: string;
  latestRevision?: boolean;
}

export interface KnativeContainer {
  image: string;
  [key: string]: unknown;
}

export interface KnativeServiceManifest {
  apiVersion: string;
  kind: string;
  metadata: { name: string; annotations: Record<string, string> };
  spec: {
    template: {
      metadata: {
        name?: string;
        annotations: Record<string, string>;
        labels?: Record<string, string>;
      };
      spec: {
        containerConcurrency: number;
        timeoutSeconds: number;
        containers: KnativeContainer[];
        serviceAccountName?: string;
      };
    };
    traffic?: TrafficTarget[];
  };
}

export interface RenderCloudRunManifestOptions {
  template: KnativeServiceManifest;
  /** `<registry>/<name>@sha256:<64桁>`。tagは後から別のimageへ動かせるため受け付けない。 */
  image: string;
  revisionName: string;
  traffic: TrafficTarget[];
  // 専用runtime service account(project IAM roleなし)を明示する。
  // 未指定のまま`gcloud run services replace`すると、Cloud Runはproject既定の
  // Compute Engine SA(既定でroles/editorを持つ)をruntime identityとして使う。
  // 本serviceはallUsersへ公開されているため、指定を必須にする。
  serviceAccountName: string;
  /**
   * imageの`engineRevision`。次の再deployのsmoke testもこの値と比べる。ラベルのない版から
   * 再deployするときだけ`undefined`になる。書き忘れと区別するため、省略は許さない。
   */
  engineRevision: string | undefined;
}

/**
 * revisionへ`engineRevision`を記録するラベル。手動再deployは、smoke testの期待値を
 * ここから読む。稼働中の版へ問い合わせると、アクセスキーの更新中は起動済みのinstanceが
 * 古いキーを持ったままなので、新しいキーでは401になる。
 */
export const ENGINE_REVISION_LABEL = "engine-revision";
// Google Cloudのラベル値の制約。
const LABEL_VALUE_PATTERN = /^[a-z0-9_-]{1,63}$/;

const DIGEST_PINNED_IMAGE_PATTERN = /^[^@\s]+@sha256:[0-9a-f]{64}$/;

export function renderCloudRunManifest(
  options: RenderCloudRunManifestOptions,
): KnativeServiceManifest {
  if (!DIGEST_PINNED_IMAGE_PATTERN.test(options.image)) {
    throw new Error(`The image must be pinned by digest: ${JSON.stringify(options.image)}`);
  }
  if (options.engineRevision !== undefined && !LABEL_VALUE_PATTERN.test(options.engineRevision)) {
    throw new Error(
      `The engine revision cannot be a label value: ${JSON.stringify(options.engineRevision)}`,
    );
  }
  const rendered = structuredClone(options.template);
  const container = rendered.spec.template.spec.containers[0];
  if (container === undefined) {
    throw new Error("Cloud Run manifest template must declare at least one container");
  }
  container.image = options.image;
  rendered.spec.template.metadata.name = options.revisionName;
  if (options.engineRevision !== undefined) {
    rendered.spec.template.metadata.labels = {
      ...rendered.spec.template.metadata.labels,
      [ENGINE_REVISION_LABEL]: options.engineRevision,
    };
  }
  rendered.spec.template.spec.serviceAccountName = options.serviceAccountName;
  rendered.spec.traffic = options.traffic;
  return rendered;
}

/** `gcloud run revisions describe --format=json`のうち、再deployで引き継ぐ部分。 */
export interface ServingRevision {
  metadata: { annotations?: Record<string, string> };
  spec: KnativeServiceManifest["spec"]["template"]["spec"];
}

// Cloud Runとgcloudがrevisionへ書き込む記録。設定ではないため引き継がない。
const RECORD_ANNOTATIONS = new Set([
  "client.knative.dev/user-image",
  "run.googleapis.com/client-name",
  "run.googleapis.com/client-version",
  "run.googleapis.com/operation-id",
  "serving.knative.dev/creator",
  "serving.knative.dev/lastModifier",
]);

/**
 * 稼働中の版の設定（CPU・同時実行数・環境変数など）で、manifestの雛形を作る。
 *
 * 手動再deployがmainの雛形を使うと、rollback中は古いimageへ新しい設定を当てることになり、
 * 一度も確かめていない組み合わせが本番へ出る。
 */
export function templateFromServingRevision(
  template: KnativeServiceManifest,
  revision: ServingRevision,
): KnativeServiceManifest {
  return {
    ...structuredClone(template),
    spec: {
      template: {
        metadata: {
          annotations: Object.fromEntries(
            Object.entries(revision.metadata.annotations ?? {}).filter(
              ([key]) => !RECORD_ANNOTATIONS.has(key),
            ),
          ),
        },
        spec: structuredClone(revision.spec),
      },
    },
  };
}

/** promote成功時にだけ更新される、rollback先を永続的に識別するためのtag名。 */
export const STABLE_TAG = "stable";
export const STABLE_PREVIOUS_TAG = "stable-previous";

export interface BuildCandidateTrafficTargetsOptions {
  newRevisionName: string;
  previousRevisionName: string | undefined;
  /** 現在Serviceの`stable-previous` tagが指すrevision（無ければundefined）。 */
  stablePreviousRevisionName: string | undefined;
  tag: string;
}

/**
 * 既存revisionへ100%を固定したまま、新revisionをtag付き0%で追加する。
 *
 * `previousRevisionName`が無い場合（=現在100% trafficを受けている既存
 * revisionを特定できない）はbootstrapとして新revisionへ即100%を割り当てず、
 * 例外を投げてfail closedする——serviceは作成済みで、CIは更新だけを行う。
 * `gcloud run services describe`の一時的な失敗をbootstrapと誤認すると、
 * smoke testを通っていない新revisionへtrafficを流してしまう。
 *
 * `previousRevisionName`には常に`STABLE_TAG`を、`stablePreviousRevisionName`
 * （既存revisionと異なる場合のみ）には常に`STABLE_PREVIOUS_TAG`を明示的に
 * 再宣言する。`gcloud run services replace`は`spec.traffic`をそのdeployの
 * 新しいdesired stateとして丸ごと適用するため、ここで明示しないtagはdeploy
 * attempt（成功・失敗いずれでも）ごとに失われ得る。rotation自体（stable→stable-previousへ進める処理）は
 * `scripts/cloud-run/ci-promote-traffic.sh`がpromote成功時にだけ行う。
 */
export function buildCandidateTrafficTargets(
  options: BuildCandidateTrafficTargetsOptions,
): TrafficTarget[] {
  if (options.previousRevisionName === undefined) {
    throw new Error(
      "Cannot resolve the current production revision (no revision at 100% traffic). " +
        "Refusing to deploy a candidate with immediate 100% traffic — CI only updates an existing " +
        "service and never performs its first deploy.",
    );
  }
  const targets: TrafficTarget[] = [
    { revisionName: options.previousRevisionName, percent: 100, tag: STABLE_TAG },
  ];
  if (
    options.stablePreviousRevisionName !== undefined &&
    options.stablePreviousRevisionName !== options.previousRevisionName
  ) {
    targets.push({
      revisionName: options.stablePreviousRevisionName,
      percent: 0,
      tag: STABLE_PREVIOUS_TAG,
    });
  }
  targets.push({ revisionName: options.newRevisionName, percent: 0, tag: options.tag });
  return targets;
}
