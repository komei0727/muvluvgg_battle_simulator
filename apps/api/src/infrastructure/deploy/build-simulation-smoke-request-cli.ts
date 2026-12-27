import {
  buildEvaluationSmokeRequest,
  buildSimulationSmokeRequest,
  type SmokeCatalog,
} from "./simulation-smoke-request.js";

/**
 * `GET /api/v1/battle-simulation-catalog`のresponse bodyをstdinから読み、smoke test用の
 * リクエストをstdoutへJSONで書く。引数なしは単発の戦闘、`--evaluation`は統計実行。
 * Unitが無い場合は例外で終了コードが非0になり、呼び出し元のworkflowを失敗させる
 * （smoke testを黙ってskipしない）。
 */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const buildRequest = process.argv.includes("--evaluation")
  ? buildEvaluationSmokeRequest
  : buildSimulationSmokeRequest;
const catalog = JSON.parse(await readStdin()) as SmokeCatalog;
process.stdout.write(`${JSON.stringify(buildRequest(catalog))}\n`);
