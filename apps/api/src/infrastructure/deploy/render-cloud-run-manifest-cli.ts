import { readFileSync } from "node:fs";
import {
  buildCandidateTrafficTargets,
  renderCloudRunManifest,
  type KnativeServiceManifest,
} from "./cloud-run-manifest.js";

/**
 * `MANIFEST_TEMPLATE_PATH`・`IMAGE`・`REVISION_NAME`・`PREVIOUS_REVISION_NAME`・
 * `RUNTIME_SERVICE_ACCOUNT_EMAIL`（必須）、`STABLE_PREVIOUS_REVISION_NAME`・
 * `TRAFFIC_TAG`・`ENGINE_REVISION`（省略可）を環境変数から読み、描画したCloud Run Knative Service
 * manifestをJSONでstdoutへ書く。`scripts/cloud-run/ci-deploy-candidate.sh`から
 * 呼ばれる。
 *
 * `PREVIOUS_REVISION_NAME`は必須——serviceは作成済みで、CIは更新だけを行うため、
 * 現在100% trafficを受けているrevisionを特定できない状態で呼ぶこと自体を
 * 早期に拒否する。
 *
 * `RUNTIME_SERVICE_ACCOUNT_EMAIL`も必須——未指定のまま`renderCloudRunManifest`
 * を呼ぶと、`spec.template.spec.serviceAccountName`が空になりCloud Runは
 * project既定のCompute Engine SA（既定でroles/editor）をruntime identityに
 * 使ってしまう。本serviceはallUsersへ公開されているため、専用の最小権限
 * runtime SAを明示するfail-fastな契約にする。
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

const manifestTemplatePath = requireEnv("MANIFEST_TEMPLATE_PATH");
const image = requireEnv("IMAGE");
const revisionName = requireEnv("REVISION_NAME");
const previousRevisionName = requireEnv("PREVIOUS_REVISION_NAME");
const stablePreviousRevisionName = optionalEnv("STABLE_PREVIOUS_REVISION_NAME");
const trafficTag = process.env["TRAFFIC_TAG"] ?? "candidate";
const serviceAccountName = requireEnv("RUNTIME_SERVICE_ACCOUNT_EMAIL");

const engineRevision = optionalEnv("ENGINE_REVISION");

const template = JSON.parse(readFileSync(manifestTemplatePath, "utf-8")) as KnativeServiceManifest;

const traffic = buildCandidateTrafficTargets({
  newRevisionName: revisionName,
  previousRevisionName,
  stablePreviousRevisionName,
  tag: trafficTag,
});

const rendered = renderCloudRunManifest({
  template,
  image,
  revisionName,
  traffic,
  serviceAccountName,
  ...(engineRevision !== undefined ? { engineRevision } : {}),
});
process.stdout.write(`${JSON.stringify(rendered, null, 2)}\n`);
