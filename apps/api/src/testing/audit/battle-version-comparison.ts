import { Session } from "node:inspector";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { SimulationExecutionContext } from "../../application/simulation/simulation-execution-context.js";
import type { EvaluateBattlesUseCase } from "../../application/simulation/evaluate-battles-use-case.js";
import type { EvaluateTacticalExercisesUseCase } from "../../application/simulation/evaluate-tactical-exercises-use-case.js";
import type { EvaluateTotalWarsUseCase } from "../../application/simulation/evaluate-total-wars-use-case.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import { createBattleId } from "../../domain/shared/ids.js";
import type { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import type { Mulberry32SeededRandomSourceProvider } from "../../infrastructure/random/seeded-random-source.js";
import { ManualClock } from "../clock/manual-clock.js";
import {
  BATTLE_EVENT_AUDIT_BASELINE,
  BATTLE_EVENT_AUDIT_MODES,
  drawBattleEventAuditInput,
  toFormationInput,
  type BattleEventAuditInput,
  type BattleEventAuditMode,
  type BattleEventAuditPool,
  type runBattleEventAuditInput,
} from "./battle-event-audit.js";

/**
 * 最適化の前後を同じ監査入力で比べる性能計測（`docs/戦闘イベント実装計画.md`「性能計測と
 * 切り戻し」）。時間は1試行ごとのCPU時間で測る。経過時間は同じ機械で動く他の処理の影響を
 * 受けやすいためである。呼び出し回数は計測自体が実行を遅くするので、必ず別実行で数える。
 */
export const PERFORMANCE_SHAPES = ["SINGLE_DETAILED", "SINGLE_SUMMARY", "SERIES"] as const;
export type PerformanceShape = (typeof PERFORMANCE_SHAPES)[number];

/** 連続試行の1標本で、同じ編成を続けて実行する回数。 */
const SERIES_RUNS = 3;

export interface PerformanceSample {
  /** 1試行あたりのCPU時間（ミリ秒）。 */
  readonly cpuMs: readonly number[];
  readonly peakRssKb: number;
}

export interface PerformanceSummary {
  readonly trials: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly trialsPerCpuSecond: number;
  readonly peakRssMb: number;
}

/** 昇順に並べた標本の、順位が`ratio`以上になる最小の値（最近順位法）。 */
export function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) {
    throw new RangeError("percentile requires at least one value");
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)]!;
}

export function summarizePerformance(samples: readonly PerformanceSample[]): PerformanceSummary {
  const values = samples.flatMap((sample) => sample.cpuMs);
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    trials: values.length,
    medianMs: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
    trialsPerCpuSecond: (values.length / total) * 1000,
    peakRssMb: Math.max(...samples.map((sample) => sample.peakRssKb)) / 1024,
  };
}

/**
 * 同じ試行同士を対にした、比較元に対するCPU時間の比の中央値（1未満なら短い）。試行ごとに
 * 回の最小値を使い、他の処理に割り込まれた回を除く。編成による時間差が比に混ざらない。
 */
export function pairedRatio(
  baseline: readonly PerformanceSample[],
  candidate: readonly PerformanceSample[],
): number {
  const fastest = (samples: readonly PerformanceSample[], trial: number): number =>
    Math.min(...samples.map((sample) => sample.cpuMs[trial]!));
  const trials = baseline[0]?.cpuMs.length ?? 0;
  return percentile(
    Array.from(
      { length: trials },
      (_, trial) => fastest(candidate, trial) / fastest(baseline, trial),
    ),
    0.5,
  );
}

/** 計測ごとに版の順番を入れ替える。後に測る版だけが有利・不利にならないようにする。 */
export function measurementOrder<T>(versions: readonly T[], round: number): readonly T[] {
  return round % 2 === 0 ? versions : [...versions].reverse();
}

/** 測る版のcheckoutから読み込む、エンジンの入口。計測コード自身は含めない。 */
interface BattleEngine {
  readonly EvaluateBattlesUseCase: typeof EvaluateBattlesUseCase;
  readonly EvaluateTacticalExercisesUseCase: typeof EvaluateTacticalExercisesUseCase;
  readonly EvaluateTotalWarsUseCase: typeof EvaluateTotalWarsUseCase;
  readonly Mulberry32SeededRandomSourceProvider: typeof Mulberry32SeededRandomSourceProvider;
  readonly loadCatalogFromDirectory: typeof loadCatalogFromDirectory;
  readonly runBattleEventAuditInput: typeof runBattleEventAuditInput;
}

const ENGINE_MODULES = [
  "application/simulation/evaluate-battles-use-case.ts",
  "application/simulation/evaluate-tactical-exercises-use-case.ts",
  "application/simulation/evaluate-total-wars-use-case.ts",
  "infrastructure/random/seeded-random-source.ts",
  "infrastructure/catalog/runtime/catalog-file-loader.ts",
  "testing/audit/battle-event-audit.ts",
] as const;

function runSeries(
  engine: BattleEngine,
  catalog: BattleCatalog,
  input: BattleEventAuditInput,
): void {
  let battleNumber = 0;
  const dependencies = {
    battleCatalog: catalog,
    battleIdGenerator: { next: () => createBattleId(`B_PERFORMANCE_${battleNumber++}`) },
    clock: new ManualClock(BATTLE_EVENT_AUDIT_BASELINE.clockStartMs),
    seededRandomSourceProvider: new engine.Mulberry32SeededRandomSourceProvider(),
    runtimeInfo: { engineRevision: "performance" },
    limits: { maxCases: 1, maxTotalRuns: SERIES_RUNS },
  };
  const context: SimulationExecutionContext = {
    requestId: `battle-performance-${input.mode}-${input.trial}`,
    deadlineEpochMs: Number.MAX_SAFE_INTEGER,
  };
  const plan = {
    caseId: "CASE",
    runIndices: Array.from({ length: SERIES_RUNS }, (_, index) => index),
  };
  const seed = BATTLE_EVENT_AUDIT_BASELINE.battleSeed;
  switch (input.mode) {
    case "BATTLE":
      new engine.EvaluateBattlesUseCase(dependencies).execute(
        {
          seed,
          cases: [
            {
              ...plan,
              allyFormation: toFormationInput(input.ally),
              enemyFormation: toFormationInput(input.enemy),
              turnLimit: input.turnLimit,
            },
          ],
        },
        context,
      );
      return;
    case "TACTICAL_EXERCISE":
      new engine.EvaluateTacticalExercisesUseCase(dependencies).execute(
        {
          seed,
          cases: [
            {
              ...plan,
              allyFormation: toFormationInput(input.ally),
              enemyFormation: toFormationInput({
                unitDefinitionIds: [input.enemyUnitDefinitionId],
                memoryDefinitionIds: [],
              }),
            },
          ],
        },
        context,
      );
      return;
    case "TOTAL_WAR":
      new engine.EvaluateTotalWarsUseCase(dependencies).execute(
        {
          seed,
          cases: [
            {
              ...plan,
              allyFormations: input.allies.map(toFormationInput),
              enemyFormations: input.enemies.map(toFormationInput),
            },
          ],
        },
        context,
      );
  }
}

/** 比べる1つの版。`runTrial`はその版のコードを実行し、試行した回数を返す。 */
export interface BattleVersion {
  readonly checkout: string;
  readonly runTrial: (mode: BattleEventAuditMode, shape: PerformanceShape, trial: number) => number;
}

/**
 * `checkout`（`apps/api`のパス）のエンジンとカタログを、独立したモジュールとして読み込む。
 * 計測コードはこのファイルのものを全ての版に使う。最適化前の版は計測コードを持たず、版ごとに
 * 計測コードが違えば、その差が時間へ混ざるためである。
 */
export async function loadBattleVersion(
  checkout: string,
  pool: BattleEventAuditPool,
): Promise<BattleVersion> {
  const modules = await Promise.all(
    ENGINE_MODULES.map(
      (path) => import(pathToFileURL(join(checkout, "src", path)).href) as Promise<object>,
    ),
  );
  const engine = Object.assign({}, ...modules) as BattleEngine;
  const catalog = engine.loadCatalogFromDirectory(join(checkout, "catalog"));
  return {
    checkout,
    runTrial: (mode, shape, trial) => {
      const input = drawBattleEventAuditInput(mode, trial, pool);
      if (shape === "SERIES") {
        runSeries(engine, catalog, input);
        return SERIES_RUNS;
      }
      const outcome = engine.runBattleEventAuditInput(
        catalog,
        input,
        shape === "SINGLE_DETAILED" ? "DETAILED" : "SUMMARY",
      );
      if (outcome.kind === "STOPPED") {
        throw new Error(`${mode} trial ${trial} stopped: ${outcome.code} ${outcome.message}`);
      }
      return 1;
    },
  };
}

function measureTrial(run: () => number): number {
  const started = process.cpuUsage();
  const runs = run();
  const used = process.cpuUsage(started);
  return (used.user + used.system) / 1000 / runs;
}

/** 先頭`warmupTrials`件を捨て実行してから、`trials`を1件ずつ測る。 */
export function measurePerformance(
  version: BattleVersion,
  mode: BattleEventAuditMode,
  shape: PerformanceShape,
  trials: readonly number[],
  warmupTrials: number,
): PerformanceSample {
  for (const trial of trials.slice(0, warmupTrials)) {
    version.runTrial(mode, shape, trial);
  }
  const cpuMs = trials.map((trial) => measureTrial(() => version.runTrial(mode, shape, trial)));
  return { cpuMs, peakRssKb: process.resourceUsage().maxRSS };
}

/**
 * 全ての版を試行1件ごとに続けて測る。版ごとにまとめて測ると、計測中に機械の負荷が変わった
 * 時に、その間に測った版だけが有利・不利になる。
 *
 * @returns 版ごとの、回×試行のCPU時間（ミリ秒）。
 */
export function measureInterleaved(
  versions: readonly BattleVersion[],
  mode: BattleEventAuditMode,
  shape: PerformanceShape,
  trials: readonly number[],
  rounds: number,
): readonly (readonly (readonly number[])[])[] {
  for (const trial of trials) {
    for (const version of versions) {
      version.runTrial(mode, shape, trial);
    }
  }
  const measured = versions.map(() => Array.from({ length: rounds }, () => [] as number[]));
  const indices = versions.map((_, index) => index);
  for (let round = 0; round < rounds; round++) {
    trials.forEach((trial, position) => {
      for (const index of measurementOrder(indices, round + position)) {
        measured[index]![round]!.push(
          measureTrial(() => versions[index]!.runTrial(mode, shape, trial)),
        );
      }
    });
  }
  return measured;
}

interface PreciseCoverage {
  readonly result: readonly {
    readonly url: string;
    readonly functions: readonly {
      readonly functionName: string;
      readonly ranges: readonly { readonly count: number }[];
    }[];
  }[];
}

/**
 * `modules`（ファイル名）で定義された名前付き関数の呼び出し回数を、V8の計数機能で数える。
 * 戦闘のコードへ計測用の処理を入れないので、計測していない時の実行には影響しない。
 */
export function countFunctionCalls(
  modules: readonly string[],
  run: () => void,
): Readonly<Record<string, number>> {
  const session = new Session();
  session.connect();
  let coverage: PreciseCoverage | undefined;
  try {
    session.post("Profiler.enable");
    session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
    run();
    session.post("Profiler.takePreciseCoverage", (error, result) => {
      if (error !== null) {
        throw error;
      }
      coverage = result;
    });
    session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
  const counts: Record<string, number> = {};
  for (const script of coverage?.result ?? []) {
    if (!script.url.startsWith("file:")) {
      continue;
    }
    const module = basename(fileURLToPath(script.url));
    if (!modules.includes(module)) {
      continue;
    }
    for (const { functionName, ranges } of script.functions) {
      const count = ranges[0]?.count ?? 0;
      if (functionName !== "" && count > 0) {
        counts[functionName] = (counts[functionName] ?? 0) + count;
      }
    }
  }
  return counts;
}

export function countBattleCalls(
  version: BattleVersion,
  mode: BattleEventAuditMode,
  trials: readonly number[],
  modules: readonly string[],
): Readonly<Record<string, number>> {
  return countFunctionCalls(modules, () => {
    for (const trial of trials) {
      version.runTrial(mode, "SINGLE_SUMMARY", trial);
    }
  });
}

export type PerformanceCliRequest =
  | {
      readonly kind: "measure";
      readonly mode: BattleEventAuditMode;
      readonly shape: PerformanceShape;
      readonly checkout: string;
    }
  | { readonly kind: "count"; readonly checkout: string; readonly modules: readonly string[] }
  | {
      readonly kind: "compare";
      readonly mode: BattleEventAuditMode;
      readonly rounds: number;
      readonly shapes: readonly PerformanceShape[];
      readonly checkouts: readonly string[];
    }
  | { readonly kind: "usage" };

export function parsePerformanceCliRequest(args: readonly string[]): PerformanceCliRequest {
  const [kind, ...rest] = args;
  if (kind === "measure" && rest.length === 3) {
    const mode = BATTLE_EVENT_AUDIT_MODES.find((candidate) => candidate === rest[0]);
    const shape = PERFORMANCE_SHAPES.find((candidate) => candidate === rest[1]);
    return mode !== undefined && shape !== undefined
      ? { kind, mode, shape, checkout: rest[2]! }
      : { kind: "usage" };
  }
  if (kind === "count" && rest.length >= 2) {
    return { kind, checkout: rest[0]!, modules: rest.slice(1) };
  }
  if (kind === "compare" && rest.length >= 5) {
    const mode = BATTLE_EVENT_AUDIT_MODES.find((candidate) => candidate === rest[0]);
    const rounds = Number(rest[1]);
    const shapes = PERFORMANCE_SHAPES.filter((shape) => rest[2] === "ALL" || rest[2] === shape);
    return mode !== undefined && Number.isInteger(rounds) && rounds > 0 && shapes.length > 0
      ? { kind, mode, rounds, shapes, checkouts: rest.slice(3) }
      : { kind: "usage" };
  }
  return { kind: "usage" };
}
