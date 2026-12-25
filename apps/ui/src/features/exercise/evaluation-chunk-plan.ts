// 統計実行を評価APIのリクエストへ割り、応答の試行レコードを1つの標本へ積む純関数。
// 分割規約の正本はこの module と `docs/ui-design/03_API・データ連携設計.md` §2.6 である。
//
// サーバーは試行の乱数列を`(seed, runIndex)`だけから決める（`10_API設計.md`「戦術演習を
// 大量試行する」）。したがって全リクエストが同じseedを送り、リクエストごとに全体の通し試行番号
// の一部を`runIndices`として送る。期限で完了しなかった番号を送り直しても同じ観測値になるため、
// 1リクエストの試行数を実行時の速さで変えても、送り直しても、標本は変わらない。
//
// 戦術演習と複合戦術演習が同じ実装を使う（UI-CMP-061）。応答は両者に共通する部分だけを読む。
import type { TacticalExerciseEvaluationResponse } from "../../shared/api/api-contract.js";
import type { ExerciseStatisticsSample } from "../exercise-stats/types.js";

/** 味方・敵の枠。編成を複数持つ形式だけが`formationNumber`を持つ。 */
interface EvaluationSlotLike {
  readonly formationNumber?: number | undefined;
  readonly unitIndex: number;
}

/** 試行レコードのうち、集約が読む項目。 */
export interface EvaluationRunLike {
  readonly runIndex: number;
  readonly totalScore: number;
  readonly breakCount: number;
  readonly completedTurn: number;
  readonly completionReason: string;
  readonly units: readonly (EvaluationSlotLike & {
    readonly side: string;
    readonly damageDealt: number;
  })[];
  readonly allyUnitBreaks: readonly (EvaluationSlotLike & { readonly breakCount: number })[];
}

/** 大量試行の応答のうち、分割送信と集約が読む項目。 */
export interface EvaluationResponseLike<TRun extends EvaluationRunLike = EvaluationRunLike> {
  readonly seed: string;
  readonly catalogRevision: string;
  readonly engineRevision: string;
  readonly seedDerivationVersion: string;
  readonly completedRuns: number;
  readonly cases: readonly {
    readonly caseId: string;
    readonly runs: readonly TRun[];
    readonly incompleteRunIndices: readonly number[];
  }[];
}

/**
 * 1リクエストへ載せられる試行数の上限。サーバーの `TACTICAL_EXERCISE_EVALUATION_MAX_TOTAL_RUNS`
 * の既定値と同じで、ケースが常に1件なので総試行数の上限がそのまま1リクエストの上限になる。
 */
export const EVALUATION_CHUNK_SIZE = 300;

/** 1リクエストの試行数の決め方。 */
export interface EvaluationChunkPolicy {
  /** 最初のリクエストの試行数。速さを知らない段階で、遅い配備の期限にも収まる数にする。 */
  readonly initialSize: number;
  readonly maxSize: number;
  /** 1リクエストにかける目標時間。サーバーの実行期限（本番30秒）より十分短くする。 */
  readonly targetMs: number;
  /** 1回に増やせる倍率。起動直後の遅さなどで速さを見誤っても、急に大きくしすぎない。 */
  readonly maxGrowthFactor: number;
  /** 進まないリクエスト（完了0試行・混雑・時間切れ）が何回続いたら打ち切るか。 */
  readonly maxStalledAttempts: number;
  /** 混雑・時間切れで`Retry-After`が無いときに、送り直す前に待つ時間。 */
  readonly retryDelayMs: number;
}

/**
 * 既定の決め方。1試行の所要時間は配備のCPUと編成で10倍以上変わる（ローカルの開発機で
 * 0.1〜0.2秒、1 vCPUの本番で約1秒）ため、固定の試行数では片方で期限を超える。最初の10試行は
 * 本番でも約10〜20秒で返り、その実測から以降を10秒前後へ合わせる。
 */
export const DEFAULT_EVALUATION_CHUNK_POLICY: EvaluationChunkPolicy = {
  initialSize: 10,
  maxSize: EVALUATION_CHUNK_SIZE,
  targetMs: 10_000,
  maxGrowthFactor: 4,
  maxStalledAttempts: 3,
  retryDelayMs: 2_000,
};

export interface EvaluationChunkObservation {
  /** 送った試行数。 */
  readonly size: number;
  /** 送信から応答までの時間。サーバーでの順番待ちも含むため、混んでいるほど小さく見積もる。 */
  readonly elapsedMs: number;
  readonly completedRuns: number;
}

export function shrinkChunkSize(size: number): number {
  return Math.max(1, Math.floor(size / 2));
}

/** 直前のリクエストの実測から、次のリクエストの試行数を決める。 */
export function nextChunkSize(
  policy: EvaluationChunkPolicy,
  { size, elapsedMs, completedRuns }: EvaluationChunkObservation,
): number {
  if (completedRuns === 0) {
    return shrinkChunkSize(size);
  }
  const fittingTarget =
    elapsedMs > 0 ? Math.floor((policy.targetMs * completedRuns) / elapsedMs) : Infinity;
  const grown = Math.min(fittingTarget, size * policy.maxGrowthFactor);
  return Math.min(policy.maxSize, Math.max(1, grown));
}

/** 実行回数ぶんの通し試行番号（0..totalRuns-1）。 */
export function allRunIndices(totalRuns: number): readonly number[] {
  if (!Number.isInteger(totalRuns) || totalRuns <= 0) {
    throw new RangeError(`totalRuns must be a positive integer, received ${totalRuns.toString()}.`);
  }
  return Array.from({ length: totalRuns }, (_value, index) => index);
}

/**
 * リクエストを送った後に残る試行番号。送った番号のうち完了しなかったものを、まだ送っていない
 * 番号と合わせて昇順に並べる —— 未完了の番号は送っていない番号より小さいので、次のリクエストの
 * 先頭へ乗る。
 */
export function remainingRunIndices(
  pending: readonly number[],
  sent: readonly number[],
  incomplete: readonly number[],
): readonly number[] {
  const sentSet = new Set(sent);
  return [...incomplete, ...pending.filter((runIndex) => !sentSet.has(runIndex))].toSorted(
    (left, right) => left - right,
  );
}

export interface EvaluationChunkPlan {
  /** 実行の中で何番目のリクエストか。応答の無かったリクエストも数える。 */
  readonly index: number;
  /** このリクエストで送った全体の通し試行番号。 */
  readonly runIndices: readonly number[];
}

/** 自動生成するseedの長さ（16進の桁数）。実行の再現キーとして控えられる長さに留める。 */
const GENERATED_SEED_HEX_DIGITS = 12;

/**
 * seed未入力のときに使う実行seed。評価APIはseedを必須とし、サーバーは生成しない。
 * 全チャンクが同じ値を送る必要があるため、実行の開始時に1度だけ決める。
 */
export function generateEvaluationSeed(): string {
  const bytes = new Uint8Array(GENERATED_SEED_HEX_DIGITS / 2);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface EvaluationChunkResult<
  TResponse extends EvaluationResponseLike = TacticalExerciseEvaluationResponse,
> {
  readonly plan: EvaluationChunkPlan;
  readonly response: TResponse;
}

/**
 * 1試行の出所。生データCSV（`statistics-export.ts`）の`run_index`／`chunk_index`に
 * あたる。`runIndex`はseedと組で試行を再現する鍵であり、標本の位置とは一致しない ——
 * 完了しなかった番号が抜けるためである。`chunkIndex`はその試行を完了させたリクエストの
 * 番号で、1リクエストの試行数が実行時の速さで変わるため再現の鍵ではない。
 */
export interface EvaluationRunProvenance {
  readonly runIndex: number;
  readonly chunkIndex: number;
}

/** 集約が混ぜてはならない実行条件。試行の再現はこの3つとseed・試行番号で決まる。 */
export type EvaluationRunConditionField =
  | "catalogRevision"
  | "engineRevision"
  | "seedDerivationVersion";

export interface EvaluationAggregate {
  /**
   * 送った試行番号の数。送り直した番号は1回だけ数える。中断・打ち切りで送らなかった番号は
   * 数えないため、これは**利用者が入力した実行回数ではない**。要求と実績の差を出す側は、
   * 実行回数を持っている `StatisticsRunProgress.requestedRuns` を使う —— ここを「要求」と
   * して読むと、中断した実行が「要求どおり完走した」ことになる。
   */
  readonly sentRuns: number;
  readonly completedRuns: number;
  readonly catalogRevision: string;
  readonly engineRevision: string;
  readonly seedDerivationVersion: string;
  readonly sample: ExerciseStatisticsSample;
  /** 実際に送ったリクエストの最大試行数。試行番号の割り当ては変えないので再現条件ではない。 */
  readonly chunkSize: number;
  /** 試行ごとの出所。`sample`の各配列と同じ添字で同じ試行を指す。 */
  readonly runs: readonly EvaluationRunProvenance[];
  /**
   * 要求した番号のうち最後まで完了しなかった試行番号（昇順）。中断・打ち切りで送らなかった
   * 番号を含む。同じseedでこの番号だけを送り直せば、欠けた試行を同じ乱数列で補える。
   */
  readonly incompleteRunIndices: readonly number[];
}

export type EvaluationMergeResult<TAggregate extends EvaluationAggregate = EvaluationAggregate> =
  | { readonly ok: true; readonly aggregate: TAggregate }
  | {
      readonly ok: false;
      readonly reason: "RUN_CONDITIONS_CHANGED";
      readonly field: EvaluationRunConditionField;
      readonly expected: string;
      readonly actual: string;
    }
  | {
      readonly ok: false;
      readonly reason: "UNIT_COLUMN_COUNT_CHANGED";
      readonly unitCount: number;
      readonly chunkUnitCount: number;
    };

const RUN_CONDITION_FIELDS: readonly EvaluationRunConditionField[] = [
  "catalogRevision",
  "engineRevision",
  "seedDerivationVersion",
];

function runsOf(response: EvaluationResponseLike): readonly EvaluationRunLike[] {
  return response.cases.flatMap((caseResponse) => caseResponse.runs);
}

/**
 * 枠を編成順・編成内の枠順に並べる。`unitIndex`は編成ごとに0から始まるため、それだけで
 * 並べると別の編成の枠が混ざる。応答検証が編成ごとの0..n-1の連番を保証している。
 */
function inSlotOrder<TSlot extends EvaluationSlotLike>(slots: readonly TSlot[]): readonly TSlot[] {
  return slots.toSorted(
    (left, right) =>
      (left.formationNumber ?? 0) - (right.formationNumber ?? 0) ||
      left.unitIndex - right.unitIndex,
  );
}

function allyDamageOf(run: EvaluationRunLike): readonly number[] {
  return inSlotOrder(run.units.filter((unit) => unit.side === "ALLY")).map(
    (unit) => unit.damageDealt,
  );
}

function allyBreaksOf(run: EvaluationRunLike): readonly number[] {
  return inSlotOrder(run.allyUnitBreaks).map((entry) => entry.breakCount);
}

/**
 * リクエストの応答を集め、試行レコードを試行番号順に統計用の標本へ投影する。
 *
 * 試行番号順に並べるのは、1リクエストの試行数と送り直しが実行時の速さで変わっても、同じ
 * seed・同じ実行回数なら同じ標本にするためである。完了しなかった番号は短い標本のまま残し、
 * 統計は`completedRuns`ではなく配列長から出る（`exercise-stats`）。
 *
 * リクエストの間でCatalog・戦闘エンジン・乱数導出規約のいずれかが切り替わると、前半と後半が
 * 別の条件で回った標本になる。混ぜた平均には意味が無いので集約せず、不一致として返す。
 */
export interface EvaluationMergeContext {
  /** 利用者が入力した実行回数。未完了の番号はこの範囲から完了した番号を除いて出す。 */
  readonly requestedRuns: number;
  /**
   * 送った全リクエスト。混雑・時間切れで応答の無かったものも含む。送った番号の数と最大試行数は
   * これから出す —— 応答の一覧から数えると、応答の無かったリクエストが抜ける。
   */
  readonly sentRequests: readonly EvaluationChunkPlan[];
}

export function mergeEvaluationChunks(
  chunks: readonly EvaluationChunkResult<EvaluationResponseLike>[],
  { requestedRuns, sentRequests }: EvaluationMergeContext,
): EvaluationMergeResult {
  const first = chunks[0];
  if (first === undefined) {
    throw new RangeError("mergeEvaluationChunks requires at least one chunk result.");
  }

  for (const field of RUN_CONDITION_FIELDS) {
    const expected = first.response[field];
    const mismatched = chunks.find((chunk) => chunk.response[field] !== expected);
    if (mismatched !== undefined) {
      return {
        ok: false,
        reason: "RUN_CONDITIONS_CHANGED",
        field,
        expected,
        actual: mismatched.response[field],
      };
    }
  }

  // 1レスポンス内の枠数一致は`response-validator.ts`が見るが、チャンクをまたいだ一致は
  // ここでしか見ていない。崩れたまま連結すると、統計側（`unit-statistics.ts`）が描画の
  // 直前にthrowする——サーバー側の契約違反が、表示の不具合として遅れて出ることになる。
  const unitCounts = chunks.flatMap((chunk) =>
    runsOf(chunk.response)
      .slice(0, 1)
      .map((run) => run.allyUnitBreaks.length),
  );
  const unitCount = unitCounts[0];
  const differing = unitCounts.find((count) => count !== unitCount);
  if (unitCount !== undefined && differing !== undefined) {
    return {
      ok: false,
      reason: "UNIT_COLUMN_COUNT_CHANGED",
      unitCount,
      chunkUnitCount: differing,
    };
  }

  const runs = chunks
    .flatMap((chunk) =>
      runsOf(chunk.response).map((run) => ({ run, chunkIndex: chunk.plan.index })),
    )
    .toSorted((left, right) => left.run.runIndex - right.run.runIndex);
  const completed = new Set(runs.map(({ run }) => run.runIndex));
  const sample: ExerciseStatisticsSample = {
    scores: runs.map(({ run }) => run.totalScore),
    breakCounts: runs.map(({ run }) => run.breakCount),
    completedTurns: runs.map(({ run }) => run.completedTurn),
    completionReasons: runs.map(({ run }) => run.completionReason),
    allyUnitDamageTotals: runs.map(({ run }) => allyDamageOf(run)),
    allyUnitBreakCounts: runs.map(({ run }) => allyBreaksOf(run)),
  };

  return {
    ok: true,
    aggregate: {
      sentRuns: new Set(sentRequests.flatMap((sent) => sent.runIndices)).size,
      completedRuns: sample.scores.length,
      catalogRevision: first.response.catalogRevision,
      engineRevision: first.response.engineRevision,
      seedDerivationVersion: first.response.seedDerivationVersion,
      sample,
      chunkSize: Math.max(...sentRequests.map((sent) => sent.runIndices.length)),
      runs: runs.map(({ run, chunkIndex }) => ({ runIndex: run.runIndex, chunkIndex })),
      incompleteRunIndices: allRunIndices(requestedRuns).filter(
        (runIndex) => !completed.has(runIndex),
      ),
    },
  };
}
