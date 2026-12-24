import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BATTLE_EVENT_AUDIT_MODES, loadBattleEventAuditPool } from "./battle-event-audit.js";
import {
  PERFORMANCE_SHAPES,
  countBattleCalls,
  loadBattleVersion,
  measureInterleaved,
  measurePerformance,
  pairedRatio,
  parsePerformanceCliRequest,
  summarizePerformance,
  type PerformanceSample,
  type BattleVersion,
} from "./battle-version-comparison.js";

/**
 * `pnpm --filter api run compare-battle-versions compare <mode> <rounds> <ALL|shape> <checkout>...`
 *     複数の版を、試行1件ごとに交互に測る。`ratioToFirst`は先頭の版に対する比
 * `pnpm --filter api run compare-battle-versions count <checkout> <module.ts>...`
 *     指定した版の、指定モジュールの関数の呼び出し回数を、モード別に数える
 * `pnpm --filter api run compare-battle-versions measure <mode> <shape> <checkout>`
 *     1つの版の1条件を測り、標本をJSONで出す（`compare`がピークRSSを版ごとに分けて測るために使う）
 *
 * `<checkout>`は測る版の`apps/api`のパス（相対パスは`apps/api/`から解決する）。計測コードは
 * 実行中のcheckoutのものを使うので、測る版には依存パッケージだけが入っていればよい。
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
    ["--import", "tsx", fileURLToPath(import.meta.url), "measure", mode, shape, checkout],
    { cwd: API_DIR, encoding: "utf8", maxBuffer: 1 << 26 },
  );
  return JSON.parse(stdout) as PerformanceSample;
}

async function main(): Promise<number> {
  const request = parsePerformanceCliRequest(process.argv.slice(2));
  if (request.kind === "usage") {
    console.error(
      [
        "usage: compare-battle-versions compare <mode> <rounds> <ALL|shape> <checkout> <checkout>...",
        "       compare-battle-versions count <checkout> <module.ts>...",
        "       compare-battle-versions measure <mode> <shape> <checkout>",
        `  mode: ${BATTLE_EVENT_AUDIT_MODES.join("|")}  shape: ${PERFORMANCE_SHAPES.join("|")}`,
        "  checkout: apps/api directory of the version to run",
      ].join("\n"),
    );
    return 2;
  }
  const pool = loadBattleEventAuditPool();
  if (request.kind === "compare") {
    const versions: BattleVersion[] = [];
    for (const directory of request.checkouts) {
      versions.push(await loadBattleVersion(resolve(API_DIR, directory), pool));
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
  const version = await loadBattleVersion(resolve(API_DIR, request.checkout), pool);
  if (request.kind === "measure") {
    const sample = measurePerformance(
      version,
      request.mode,
      request.shape,
      MEASURED_TRIALS,
      WARMUP_TRIALS,
    );
    console.log(JSON.stringify(sample));
    return 0;
  }
  for (const mode of BATTLE_EVENT_AUDIT_MODES) {
    const calls = countBattleCalls(version, mode, MEASURED_TRIALS, request.modules);
    console.log(JSON.stringify({ mode, trials: MEASURED_TRIALS.length, calls }));
  }
  return 0;
}

process.exitCode = await main();
