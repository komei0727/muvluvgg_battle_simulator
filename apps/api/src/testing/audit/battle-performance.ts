import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import type {
  FormationInput,
  LogLevel,
} from "../../application/simulation/simulate-battle-command.js";
import { createUnitDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import { Mulberry32RandomSource } from "../../infrastructure/random/seeded-random-source.js";
import { ManualClock } from "../clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../id/fixed-battle-id-generator.js";
import {
  BATTLE_EVENT_AUDIT_MODES,
  drawBattleEventAuditInput,
  loadBattleEventAuditPool,
  runBattleEventAuditInput,
  type AuditExecutionOverrides,
  type BattleEventAuditMode,
} from "./battle-event-audit.js";

/**
 * 戦闘の実行時間を、同じ入力・乱数で比べるための負荷。3モードは監査と同じ編成・乱数を使い、
 * `LONG_BATTLE`は編成変更の無い膠着戦（効果が積み上がり、連鎖も長い）を1戦実行する。
 */
export const PERFORMANCE_WORKLOADS = [...BATTLE_EVENT_AUDIT_MODES, "LONG_BATTLE"] as const;
export type PerformanceWorkload = (typeof PERFORMANCE_WORKLOADS)[number];

export function isPerformanceWorkload(value: string | undefined): value is PerformanceWorkload {
  return (PERFORMANCE_WORKLOADS as readonly (string | undefined)[]).includes(value);
}

/** 5対5・メモリーあり（試行1・2）となし（3）、少人数（0・4）を含む連続した試行。 */
const SWEEP_TRIALS = Array.from({ length: 12 }, (_, trial) => trial);
/** 単発の代表。5体・メモリー6枚で、通常戦闘は最大10ターン。 */
const SINGLE_TRIAL = 2;

const LONG_BATTLE_UNITS = [
  ["UNIT_SUIRAN_CASINO", 0, "FRONT"],
  ["UNIT_NANAE_SOVEREIGN", 1, "FRONT"],
  ["UNIT_LYDIA_SUMMER", 2, "FRONT"],
  ["UNIT_STELLA_STATUE", 1, "REAR"],
  ["UNIT_CHIYURU_MAZE", 0, "REAR"],
] as const;
const LONG_BATTLE_RANDOM_SEED = 119_075;
const LONG_BATTLE_TURN_LIMIT = 10;

function runLongBattle(
  battleCatalog: BattleCatalog,
  logLevel: LogLevel,
  overrides: AuditExecutionOverrides,
): void {
  const formation: FormationInput = {
    slots: LONG_BATTLE_UNITS.map(([id, column, row]) => ({
      unitDefinitionId: createUnitDefinitionId(id),
      position: { column, row },
      enhancement: { level: 300 },
    })),
    memoryDefinitionIds: [],
    enhancement: {},
  };
  new SimulateBattleUseCase({
    battleCatalog,
    battleIdGenerator: new FixedBattleIdGenerator(["B_LONG"]),
    randomSourceFactory: { create: () => new Mulberry32RandomSource(LONG_BATTLE_RANDOM_SEED) },
    clock: new ManualClock(0),
    ...overrides,
  }).execute(
    {
      allyFormation: formation,
      enemyFormation: formation,
      turnLimit: LONG_BATTLE_TURN_LIMIT,
      logLevel,
    },
    { requestId: "battle-performance-long", deadlineEpochMs: Number.MAX_SAFE_INTEGER },
  );
}

/** 負荷を構成する戦闘を、1戦ずつ実行できる関数にして返す。入力の抽選は計測に含めない。 */
export interface PreparedWorkload {
  readonly single: () => void;
  readonly sweep: readonly (() => void)[];
}

export function prepareWorkload(
  catalog: BattleCatalog,
  workload: PerformanceWorkload,
  logLevel: LogLevel,
  overrides: AuditExecutionOverrides = {},
): PreparedWorkload {
  if (workload === "LONG_BATTLE") {
    const run = () => runLongBattle(catalog, logLevel, overrides);
    return { single: run, sweep: [run] };
  }
  const pool = loadBattleEventAuditPool();
  const trialOf = (mode: BattleEventAuditMode, trial: number) => {
    const input = drawBattleEventAuditInput(mode, trial, pool);
    return () => {
      const outcome = runBattleEventAuditInput(catalog, input, logLevel, overrides);
      if (outcome.kind === "STOPPED") {
        throw new Error(`${mode} trial ${trial} stopped: ${outcome.code} ${outcome.message}`);
      }
    };
  };
  return {
    single: trialOf(workload, SINGLE_TRIAL),
    sweep: SWEEP_TRIALS.map((trial) => trialOf(workload, trial)),
  };
}

export interface TimingSummary {
  readonly samples: number;
  readonly medianMs: number;
  readonly p95Ms: number;
}

/** 最近傍順位法の百分位。標本の無い集計は呼び出しの誤りとして拒否する。 */
export function percentile(samples: readonly number[], ratio: number): number {
  if (samples.length === 0) {
    throw new RangeError("percentile requires at least one sample");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)]!;
}

export function summarizeTimings(samples: readonly number[]): TimingSummary {
  return {
    samples: samples.length,
    medianMs: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
  };
}

export interface WorkloadTimings {
  /** 同じ1戦を繰り返した、1戦あたりの時間。 */
  readonly single: TimingSummary;
  /** 続けて実行した一連の試行の、1周あたりの時間。 */
  readonly sweep: TimingSummary & {
    readonly battlesPerSweep: number;
    readonly battlesPerSecond: number;
  };
}

/**
 * 条件ごとの同じ負荷を1周ずつ交互に測る。他のプロセスの負荷や周波数の変化が片方の条件へ偏ると、
 * 条件の差より大きなずれになるため、同じ周の中で並べ、始める条件も周ごとにずらす。
 * 最初の1周はウォームアップとして捨てる。カタログの読込と入力の抽選は含まない。
 */
export function measureInterleaved<Condition extends string>(
  workloads: Readonly<Record<Condition, PreparedWorkload>>,
  rounds: number,
  now: () => number = () => performance.now(),
): Record<Condition, WorkloadTimings> {
  const conditions = Object.keys(workloads) as Condition[];
  const samples = new Map(
    conditions.map((condition) => [condition, { singles: [] as number[], sweeps: [] as number[] }]),
  );
  const timed = (run: () => void): number => {
    const start = now();
    run();
    return now() - start;
  };
  for (let round = 0; round <= rounds; round++) {
    for (let offset = 0; offset < conditions.length; offset++) {
      const condition = conditions[(round + offset) % conditions.length]!;
      const { single, sweep } = workloads[condition];
      const sweepMs = timed(() => sweep.forEach((run) => run()));
      const singleMs = timed(single);
      if (round > 0) {
        samples.get(condition)!.sweeps.push(sweepMs);
        samples.get(condition)!.singles.push(singleMs);
      }
    }
  }
  const timingsOf = (condition: Condition): WorkloadTimings => {
    const { singles, sweeps } = samples.get(condition)!;
    const sweep = summarizeTimings(sweeps);
    const battlesPerSweep = workloads[condition].sweep.length;
    return {
      single: summarizeTimings(singles),
      sweep: {
        ...sweep,
        battlesPerSweep,
        battlesPerSecond: (battlesPerSweep * 1000) / sweep.medianMs,
      },
    };
  };
  return Object.fromEntries(
    conditions.map((condition) => [condition, timingsOf(condition)]),
  ) as Record<Condition, WorkloadTimings>;
}
