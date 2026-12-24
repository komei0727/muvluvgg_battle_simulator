import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  BATTLE_EVENT_AUDIT_MODES,
  loadBattleEventAuditPool,
  type BattleEventAuditMode,
} from "./battle-event-audit.js";
import {
  PERFORMANCE_SHAPES,
  countBattleCalls,
  measurePerformance,
  measurementOrder,
  pairedRatio,
  parsePerformanceCliRequest,
  summarizePerformance,
  type PerformanceSample,
  type PerformanceShape,
} from "./battle-performance.js";

/**
 * `pnpm --filter api run audit-battle-performance measure <mode> <shape>`
 *     このcheckoutの1条件を測り、標本をJSONで出す（`compare`が子プロセスとして使う）
 * `pnpm --filter api run audit-battle-performance count <module.ts>...`
 *     指定モジュールの関数の呼び出し回数を、モード別に数える
 * `pnpm --filter api run audit-battle-performance compare <rounds> <ALL|shape> <apps/apiのパス>...`
 *     複数のcheckoutを、回ごとに順番を入れ替えて測る
 *
 * 測るcheckoutには、この計測ファイルと依存パッケージが入っている必要がある。
 */
const API_DIR = fileURLToPath(new URL("../../../", import.meta.url));
const MEASURED_TRIALS = Array.from({ length: 40 }, (_, trial) => trial);
const WARMUP_TRIALS = 20;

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

/** 1モードの全条件を、版の順番を回ごとに入れ替えながら順に測る。 */
async function compareMode(
  mode: BattleEventAuditMode,
  rounds: number,
  shapes: readonly PerformanceShape[],
  checkouts: readonly string[],
): Promise<void> {
  for (const shape of shapes) {
    const samples = new Map(checkouts.map((checkout) => [checkout, [] as PerformanceSample[]]));
    for (let round = 0; round < rounds; round++) {
      for (const checkout of measurementOrder(checkouts, round)) {
        samples.get(checkout)!.push(await measureInChild(checkout, mode, shape));
      }
    }
    for (const [checkout, collected] of samples) {
      const roundMediansMs = collected.map((one) => summarizePerformance([one]).medianMs);
      const summary = summarizePerformance(collected);
      const ratioToFirst = pairedRatio(samples.get(checkouts[0]!)!, collected);
      console.log(
        JSON.stringify({ mode, shape, checkout, ...summary, ratioToFirst, roundMediansMs }),
      );
    }
  }
}

async function main(): Promise<number> {
  const request = parsePerformanceCliRequest(process.argv.slice(2));
  if (request.kind === "usage") {
    console.error(
      [
        `usage: audit-battle-performance measure <${BATTLE_EVENT_AUDIT_MODES.join("|")}> <${PERFORMANCE_SHAPES.join("|")}>`,
        "       audit-battle-performance count <module.ts>...",
        "       audit-battle-performance compare <rounds> <ALL|shape> <apps/api directory>...",
      ].join("\n"),
    );
    return 2;
  }
  if (request.kind === "compare") {
    const checkouts = request.checkouts.map((directory) => resolve(directory));
    // CPU時間で測るため、モード同士は並行に進める。比べる版同士は同時に走らせない。
    await Promise.all(
      BATTLE_EVENT_AUDIT_MODES.map((mode) =>
        compareMode(mode, request.rounds, request.shapes, checkouts),
      ),
    );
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
