import { readFileSync } from "node:fs";
import {
  differencesFromClone,
  type DeployedState,
  type DescribedRevision,
  type DescribedService,
} from "./serving-revision-clone.js";

/**
 * `scripts/cloud-run/ci-deploy-candidate.sh`から手動再deployのときに呼ばれ、できたrevisionが
 * 稼働中の版の複製であることを確かめる。違いがあれば項目名をstderrへ書き、失敗する。
 *
 * 引数: `<元のservice> <元のrevision> <複製後のservice> <複製後のrevision>`
 * （いずれも`gcloud run ... describe --format=json`のファイル）
 */
function read<T>(index: number): T {
  const path = process.argv[index + 2];
  if (path === undefined) {
    throw new Error("Expected four file paths");
  }
  return JSON.parse(readFileSync(path, "utf-8")) as T;
}

const state = (first: number): DeployedState => ({
  service: read<DescribedService>(first),
  revision: read<DescribedRevision>(first + 1),
});

const differences = differencesFromClone(state(0), state(2));
if (differences.length > 0) {
  process.stderr.write(`ERROR: 稼働中の版と違う項目があります: ${differences.join(", ")}\n`);
  process.exitCode = 1;
}
