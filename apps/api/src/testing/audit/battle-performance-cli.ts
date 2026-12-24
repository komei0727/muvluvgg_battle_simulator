import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { BATTLE_EVENT_AUDIT_MODES, loadBattleEventAuditPool } from "./battle-event-audit.js";
import {
  PERFORMANCE_SHAPES,
  countBattleCalls,
  loadPerformanceVersion,
  measureInterleaved,
  measurePerformance,
  pairedRatio,
  parsePerformanceCliRequest,
  summarizePerformance,
  type PerformanceSample,
  type PerformanceVersion,
} from "./battle-performance.js";

/**
 * `pnpm --filter api run audit-battle-performance measure <mode> <shape>`
 *     このcheckoutの1条件を測り、標本をJSONで出す（`compare`がピークRSSを版ごとに分けて測るために使う）
 * `pnpm --filter api run audit-battle-performance count <module.ts>...`
 *     指定モジュールの関数の呼び出し回数を、モード別に数える
 * `pnpm --filter api run audit-battle-performance compare <mode> <rounds> <ALL|shape> <apps/apiのパス>...`
 *     複数のcheckoutを、試行1件ごとに交互に測る。`ratioToFirst`は先頭の版に対する比
 *
 * 測るcheckoutには、この計測ファイルと依存パッケージが入っている必要がある。
 */
const API_DIR = fileURLToPath(new URL("../../../", import.meta.url));
const MEASURED_TRIALS = Array.from({ length: 30 }, (_, trial) => trial);
const WARMUP_TRIALS = 10;

async function measureInChild(
  checkout: string,
  mode: string,
  shape: string,
): Promise<PerformanceSample> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "src/testing/audit/battle-performance-cli.ts", "measure", mode, shape],
    { cwd: checkout, encoding: "utf8", maxBuffer: 1 << 26 },
  );
  return JSON.parse(stdout) as PerformanceSample;
}

async function main(): Promise<number> {
  const request = parsePerformanceCliRequest(process.argv.slice(2));
  if (request.kind === "usage") {
    console.error(
      [
        `usage: audit-battle-performance measure <${BATTLE_EVENT_AUDIT_MODES.join("|")}> <${PERFORMANCE_SHAPES.join("|")}>`,
        "       audit-battle-performance count <module.ts>...",
        "       audit-battle-performance compare <mode> <rounds> <ALL|shape> <apps/api directory>...",
      ].join("\n"),
    );
    return 2;
  }
  if (request.kind === "compare") {
    const pool = loadBattleEventAuditPool();
    const versions: PerformanceVersion[] = [];
    for (const directory of request.checkouts) {
      versions.push(
        await loadPerformanceVersion(resolve(directory), loadCatalogFromDirectory, pool),
      );
    }
    for (const shape of request.shapes) {
      const measured = measureInterleaved(
        versions,
        request.mode,
        shape,
        MEASURED_TRIALS,
        request.rounds,
      );
      for (const [index, { checkout }] of versions.entries()) {
        const { peakRssKb } = await measureInChild(checkout, request.mode, shape);
        const samples = measured.map((rounds) => rounds.map((cpuMs) => ({ cpuMs, peakRssKb })));
        const summary = summarizePerformance(samples[index]!);
        const ratioToFirst = pairedRatio(samples[0]!, samples[index]!);
        console.log(
          JSON.stringify({ mode: request.mode, shape, checkout, ...summary, ratioToFirst }),
        );
      }
    }
    return 0;
  }
  const target = {
    catalog: loadCatalogFromDirectory(join(API_DIR, "catalog")),
    pool: loadBattleEventAuditPool(),
  };
  if (request.kind === "measure") {
    const sample = measurePerformance(
      target,
      request.mode,
      request.shape,
      MEASURED_TRIALS,
      WARMUP_TRIALS,
    );
    console.log(JSON.stringify(sample));
    return 0;
  }
  for (const mode of BATTLE_EVENT_AUDIT_MODES) {
    const calls = countBattleCalls(target, mode, MEASURED_TRIALS, request.modules);
    console.log(JSON.stringify({ mode, trials: MEASURED_TRIALS.length, calls }));
  }
  return 0;
}

process.exitCode = await main();
