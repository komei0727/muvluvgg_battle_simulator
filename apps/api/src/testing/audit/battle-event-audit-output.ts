import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { CandidateDiagnostics } from "../../domain/battle/model/candidate-diagnostics.js";
import type { RandomSourceFactory } from "../../domain/ports/random-source-factory.js";
import {
  battleEventAuditRandomSourceFactory,
  drawBattleEventAuditInput,
  findFirstDifference,
  runBattleEventAuditInput,
  type AuditExecutionOverrides,
  type AuditTrialOptions,
  type BattleEventAuditMode,
  type FirstDifference,
} from "./battle-event-audit.js";
import { scanAllTriggers } from "./trigger-index-variants.js";

/**
 * 索引化や再計算の省略が結果を変えないことを確かめるための比較基準
 * （`docs/ddd/12_テスト戦略.md`「横断監査」）。詳細実行の全出力（結果・集計・イベント・状態差分・最終状態）と
 * 消費した乱数列を1試行1ファイルで保存し、変更後の同じ試行と照合する。
 */
export interface AuditOutput {
  readonly mode: BattleEventAuditMode;
  readonly trial: number;
  readonly catalogRevision: string;
  readonly input: unknown;
  readonly outcome: unknown;
  readonly randomValues: readonly number[];
}

function recordingFactory(inner: RandomSourceFactory, drawn: number[]): RandomSourceFactory {
  return {
    create: () => {
      const source = inner.create();
      return {
        next: () => {
          const value = source.next();
          drawn.push(value);
          return value;
        },
      };
    },
  };
}

/** 保存形式と同じJSONへ正規化して返す。保存済みの値とそのまま比べられる。 */
export function captureAuditOutput(
  mode: BattleEventAuditMode,
  trial: number,
  options: AuditTrialOptions,
  overrides: Omit<AuditExecutionOverrides, "randomSourceFactory"> = {},
): AuditOutput {
  const input = drawBattleEventAuditInput(mode, trial, options.pool);
  const randomValues: number[] = [];
  const outcome = runBattleEventAuditInput(options.catalog, input, "DETAILED", {
    ...overrides,
    randomSourceFactory: recordingFactory(battleEventAuditRandomSourceFactory(trial), randomValues),
  });
  const { catalogRevision } = options.catalog.loadSnapshot([], []);
  const output: AuditOutput = { mode, trial, catalogRevision, input, outcome, randomValues };
  return JSON.parse(JSON.stringify(output)) as AuditOutput;
}

function outputPath(directory: string, mode: BattleEventAuditMode, trial: number): string {
  return join(directory, `${mode}-${String(trial).padStart(3, "0")}.json.gz`);
}

export function writeAuditOutput(directory: string, output: AuditOutput): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(outputPath(directory, output.mode, output.trial), gzipSync(JSON.stringify(output)));
}

export function readAuditOutput(
  directory: string,
  mode: BattleEventAuditMode,
  trial: number,
): AuditOutput | undefined {
  const path = outputPath(directory, mode, trial);
  return existsSync(path)
    ? (JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as AuditOutput)
    : undefined;
}

export function saveAuditOutputs(
  directory: string,
  modes: readonly BattleEventAuditMode[],
  options: AuditTrialOptions,
  trials: readonly number[],
): void {
  for (const mode of modes) {
    for (const trial of trials) {
      writeAuditOutput(directory, captureAuditOutput(mode, trial, options));
    }
  }
  // 何から得た基準かを残す。実行環境が違えば比較の前提が崩れる。
  writeFileSync(
    join(directory, "environment.json"),
    `${JSON.stringify(options.environment, null, 2)}\n`,
  );
}

export type AuditOutputDifference = {
  readonly mode: BattleEventAuditMode;
  readonly trial: number;
} & (
  | { readonly kind: "MISSING" }
  /** `left`が比較の基準（保存済みの出力・全走査）、`right`が現在の出力。 */
  | { readonly kind: "DIFFERENT"; readonly difference: FirstDifference }
);

export interface AuditOutputComparison {
  readonly compared: number;
  readonly differences: readonly AuditOutputDifference[];
}

/** 基準が無い試行も差分として返し、照合していないものを一致と読ませない。 */
export function compareAuditOutputs(
  directory: string,
  modes: readonly BattleEventAuditMode[],
  options: AuditTrialOptions,
  trials: readonly number[],
): AuditOutputComparison {
  const differences: AuditOutputDifference[] = [];
  let compared = 0;
  for (const mode of modes) {
    for (const trial of trials) {
      const saved = readAuditOutput(directory, mode, trial);
      if (saved === undefined) {
        differences.push({ mode, trial, kind: "MISSING" });
        continue;
      }
      compared += 1;
      const difference = findFirstDifference(saved, captureAuditOutput(mode, trial, options));
      if (difference !== undefined) {
        differences.push({ mode, trial, kind: "DIFFERENT", difference });
      }
    }
  }
  return { compared, differences };
}

/**
 * 照合索引を使う実行と、種別で絞り込まない全走査の実行を照合する。戦闘の出力と乱数列に加え、
 * 候補の採否と並び（候補診断）も比べる。保存した基準が要らないため、差分の原因が索引にあるか
 * どうかを現在のコードだけで切り分けられる。
 */
export function compareTriggerIndexWithScan(
  modes: readonly BattleEventAuditMode[],
  options: AuditTrialOptions,
  trials: readonly number[],
  indexed: Pick<AuditExecutionOverrides, "triggerIndexBuilder"> = {},
): AuditOutputComparison {
  const { catalogRevision } = options.catalog.loadSnapshot([], []);
  const capture = (
    mode: BattleEventAuditMode,
    trial: number,
    overrides: Pick<AuditExecutionOverrides, "triggerIndexBuilder">,
  ) => {
    const candidateDiagnostics = new CandidateDiagnostics({ catalogRevision });
    const output = captureAuditOutput(mode, trial, options, { ...overrides, candidateDiagnostics });
    return { ...output, candidates: candidateDiagnostics.report() };
  };
  const differences: AuditOutputDifference[] = [];
  let compared = 0;
  for (const mode of modes) {
    for (const trial of trials) {
      compared += 1;
      const difference = findFirstDifference(
        capture(mode, trial, { triggerIndexBuilder: scanAllTriggers }),
        capture(mode, trial, indexed),
      );
      if (difference !== undefined) {
        differences.push({ mode, trial, kind: "DIFFERENT", difference });
      }
    }
  }
  return { compared, differences };
}
