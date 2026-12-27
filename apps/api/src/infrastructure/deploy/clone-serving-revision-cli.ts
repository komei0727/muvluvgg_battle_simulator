import { readFileSync } from "node:fs";
import { buildCandidateTrafficTargets } from "./cloud-run-manifest.js";
import {
  cloneServingRevision,
  type DescribedRevision,
  type DescribedService,
} from "./serving-revision-clone.js";

/**
 * `scripts/cloud-run/ci-deploy-candidate.sh`から手動再deployのときに呼ばれ、稼働中の版を
 * 複製するmanifestをstdoutへ書く。
 *
 * - `SERVICE_PATH`・`REVISION_PATH`（必須。`gcloud run ... describe --format=json`のファイル）
 * - `REVISION_NAME`・`PREVIOUS_REVISION_NAME`・`RUNTIME_SERVICE_ACCOUNT_EMAIL`（必須）
 * - `STABLE_PREVIOUS_REVISION_NAME`・`TRAFFIC_TAG`（省略可）
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const revisionName = requireEnv("REVISION_NAME");
const manifest = cloneServingRevision({
  service: JSON.parse(readFileSync(requireEnv("SERVICE_PATH"), "utf-8")) as DescribedService,
  revision: JSON.parse(readFileSync(requireEnv("REVISION_PATH"), "utf-8")) as DescribedRevision,
  revisionName,
  traffic: buildCandidateTrafficTargets({
    newRevisionName: revisionName,
    previousRevisionName: requireEnv("PREVIOUS_REVISION_NAME"),
    stablePreviousRevisionName: process.env["STABLE_PREVIOUS_REVISION_NAME"] || undefined,
    tag: process.env["TRAFFIC_TAG"] || "candidate",
  }),
  runtimeServiceAccount: requireEnv("RUNTIME_SERVICE_ACCOUNT_EMAIL"),
});
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
