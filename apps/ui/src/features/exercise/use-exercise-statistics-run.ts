import { useCallback, useReducer } from "react";
import {
  buildTacticalExerciseEvaluationRequest,
  evaluationFormationSignature,
  STATISTICS_EVALUATION_CASE_ID,
} from "./exercise-request-mapper.js";
import { useAbortableRequest } from "../../shared/async/abortable-request.js";
import { useAbortOnUnload } from "../../shared/async/abort-on-unload.js";
import { useApiAccess } from "../../shared/api/access-key.js";
import type { BattleDraft } from "../../entities/battle-draft.js";
import type {
  ExecutionApiResult,
  TacticalExerciseEvaluationRequest,
  TacticalExerciseEvaluationResponse,
  UiApiError,
  ViolationResponseBody,
} from "../../shared/api/api-contract.js";
import {
  allRunIndices,
  DEFAULT_EVALUATION_CHUNK_POLICY,
  generateEvaluationSeed,
  mergeEvaluationChunks,
  nextChunkSize,
  remainingRunIndices,
  shrinkChunkSize,
} from "./evaluation-chunk-plan.js";
import type {
  EvaluationAggregate,
  EvaluationChunkPlan,
  EvaluationChunkPolicy,
  EvaluationChunkResult,
  EvaluationMergeContext,
  EvaluationMergeResult,
  EvaluationResponseLike,
  EvaluationRunConditionField,
} from "./evaluation-chunk-plan.js";
import { evaluateTacticalExercise as defaultEvaluate } from "../../shared/api/api-client.js";
import type { SimulateOptions } from "../../shared/api/api-client.js";
import { ERROR_KIND_GUIDANCE } from "../simulation/error-guidance.js";

// 統計実行の実行経路。指定回数を評価APIのリクエストへ割り、1リクエストずつ直列に送る。
// 同時に複数投げないのは、配備のWorkerを統計実行が埋めると単一実行が混雑で断られるためである。
//
// 1リクエストの試行数は、直前の応答の1試行あたりの所要時間から目標時間に収まる数にする
// （`nextChunkSize`）。1試行の所要時間は配備のCPUと編成で10倍以上変わり、固定の数では
// サーバーの実行期限（Q-TEX-18）を超えて部分結果になるためである。期限で完了しなかった
// 試行番号は次のリクエストの先頭へ戻して送り直す。全リクエストが同じseedを送り、乱数列は
// `(seed, runIndex)`だけで決まるため、送り直しても同じ観測値になる。
//
// 送信順序・送り直し・中断は`useStatisticsRun`だけが持ち、戦術演習と複合戦術演習の違い
// （リクエストの組み立て・集約・試行数の決め方）は{@link StatisticsRunDefinition}で渡す
// （UI-CMP-061）。

export interface StatisticsRunProgress {
  /** 利用者が指定した総試行数。 */
  readonly requestedRuns: number;
  readonly completedRuns: number;
}

/**
 * 実行を止めた理由。`UiApiError`をそのまま出さないのは、統計実行だけが持つ止まり方
 * （設定で閉じている・チャンク間のCatalog切替・1試行も完了しない）が、単発の
 * HTTP失敗とは別の案内を要するためである。
 */
export type ExerciseStatisticsRunError =
  | { readonly kind: "ENDPOINT_DISABLED" }
  | { readonly kind: "RATE_LIMITED"; readonly retryAfterSeconds?: number }
  | {
      readonly kind: "RUN_CONDITIONS_CHANGED";
      readonly field: EvaluationRunConditionField;
      readonly expected: string;
      readonly actual: string;
    }
  | {
      readonly kind: "UNIT_COLUMN_COUNT_CHANGED";
      readonly unitCount: number;
      readonly chunkUnitCount: number;
    }
  | {
      readonly kind: "SEED_NOT_ECHOED";
      readonly requestedSeed: string;
      readonly respondedSeed: string;
    }
  | { readonly kind: "NO_COMPLETED_RUNS" }
  | { readonly kind: "REQUEST_NOT_BUILDABLE" }
  | { readonly kind: "API"; readonly error: UiApiError };

/**
 * 送信時のslot対応表と編成の署名。422 violationsのJSON Pointerを送信後に編集され得る
 * 現在のdraftではなく送信時のslotへ対応づけ（`UI-API-004`）、実行後に編成が変わったことを
 * 結果表示へ伝えるために持つ。全チャンクが同じ編成を送るので実行ごとに1つでよい。
 */
export interface StatisticsRunSubmission {
  readonly allyUnitSlotKeys: readonly string[];
  readonly enemyUnitSlotKeys: readonly string[];
  readonly allyMemorySlotKeys: readonly string[];
  readonly enemyMemorySlotKeys: readonly string[];
  readonly allyGearSlotIndices: readonly (readonly number[])[];
  readonly enemyGearSlotIndices: readonly (readonly number[])[];
  /**
   * 送信した味方編成のユニット定義ID。応答の`allyUnit*`の列と同じ並びであり、列に
   * 名前を付けられる唯一の材料である。実行後もdraftは編集できるので、表示のたびに
   * 現在の編成から引くと別のユニット名が列へ付く。
   */
  readonly allyUnitDefinitionIds: readonly string[];
  /**
   * 送信した編成部分のJSON表現。実行回数とシードは結果表示に出ているため含めない ——
   * 画面から読み取れない編成の変化だけをここで見る。
   */
  readonly formationSignature: string;
}

/** 送信した編成の写し（`TSubmission`）と確定した集約（`TAggregate`）だけが形式ごとに異なる。 */
export type StatisticsRunState<TSubmission, TAggregate> =
  | { readonly status: "idle" }
  | {
      readonly status: "running";
      readonly runId: string;
      readonly seed: string;
      readonly progress: StatisticsRunProgress;
      readonly submission: TSubmission;
    }
  | CompletedStatisticsRun<TSubmission, TAggregate>
  | {
      readonly status: "failed";
      readonly runId: string;
      readonly seed: string;
      readonly progress: StatisticsRunProgress;
      readonly submission: TSubmission;
      readonly error: ExerciseStatisticsRunError;
    };

/** 集約が確定した実行。中断は「完了済みチャンクまでで確定した結果」であり、失敗ではない。 */
export interface CompletedStatisticsRun<TSubmission, TAggregate> {
  readonly status: "succeeded" | "cancelled";
  readonly runId: string;
  readonly seed: string;
  readonly progress: StatisticsRunProgress;
  readonly submission: TSubmission;
  readonly aggregate: TAggregate;
}

export type ExerciseStatisticsRunState = StatisticsRunState<
  StatisticsRunSubmission,
  EvaluationAggregate
>;

type StatisticsRunAction<TSubmission, TAggregate> =
  | {
      readonly type: "runStarted";
      readonly runId: string;
      readonly seed: string;
      readonly progress: StatisticsRunProgress;
      readonly submission: TSubmission;
    }
  | {
      readonly type: "chunkCompleted";
      readonly runId: string;
      readonly progress: StatisticsRunProgress;
    }
  | {
      readonly type: "runFinished";
      readonly runId: string;
      readonly status: "succeeded" | "cancelled";
      readonly aggregate: TAggregate;
    }
  | {
      readonly type: "runFailed";
      readonly runId: string;
      readonly error: ExerciseStatisticsRunError;
    };

function createInitialState<TSubmission, TAggregate>(): StatisticsRunState<
  TSubmission,
  TAggregate
> {
  return { status: "idle" };
}

// 実行中のrunIdと一致しないactionは捨てる。中断・再実行の直後に前の実行の応答が
// 届いても、最新の実行のstateを上書きさせない（`execution-reducer.ts`と同じ規約）。
function statisticsRunReducer<TSubmission, TAggregate>(
  state: StatisticsRunState<TSubmission, TAggregate>,
  action: StatisticsRunAction<TSubmission, TAggregate>,
): StatisticsRunState<TSubmission, TAggregate> {
  if (action.type === "runStarted") {
    return {
      status: "running",
      runId: action.runId,
      seed: action.seed,
      progress: action.progress,
      submission: action.submission,
    };
  }
  if (state.status !== "running" || state.runId !== action.runId) {
    return state;
  }
  switch (action.type) {
    case "chunkCompleted":
      return { ...state, progress: action.progress };
    case "runFinished":
      return {
        status: action.status,
        runId: state.runId,
        seed: state.seed,
        progress: state.progress,
        submission: state.submission,
        aggregate: action.aggregate,
      };
    case "runFailed":
      return {
        status: "failed",
        runId: state.runId,
        seed: state.seed,
        progress: state.progress,
        submission: state.submission,
        error: action.error,
      };
  }
}

export type EvaluateFn<
  TRequest = TacticalExerciseEvaluationRequest,
  TResponse = TacticalExerciseEvaluationResponse,
> = (request: TRequest, options: SimulateOptions) => Promise<ExecutionApiResult<TResponse>>;

/** 送り直す前に待つ。中断されたら待ちを打ち切って解決する。 */
export type SleepFn = (ms: number, signal: AbortSignal) => Promise<void>;

export interface UseStatisticsRunOptions<TRequest, TResponse> {
  readonly evaluateImpl?: EvaluateFn<TRequest, TResponse>;
  readonly timeoutMs?: number;
  /** 1リクエストの試行数の決め方。省略した項目は形式ごとの既定（`chunkPolicy`）を使う。 */
  readonly chunkPolicy?: Partial<EvaluationChunkPolicy>;
  /** 1試行の所要時間を測る時計（ミリ秒）。 */
  readonly now?: () => number;
  readonly sleep?: SleepFn;
}

export type UseExerciseStatisticsRunOptions = UseStatisticsRunOptions<
  TacticalExerciseEvaluationRequest,
  TacticalExerciseEvaluationResponse
>;

export interface StatisticsRunInput<TDraft = BattleDraft> {
  readonly draft: TDraft;
  readonly runCount: number;
  /** 空白のみは未入力として扱い、自動生成した実行seedを使う。 */
  readonly seed: string;
}

export interface UseStatisticsRunResult<TDraft, TSubmission, TAggregate> {
  readonly state: StatisticsRunState<TSubmission, TAggregate>;
  readonly start: (input: StatisticsRunInput<TDraft>) => void;
  readonly cancel: () => void;
}

export type UseExerciseStatisticsRunResult = UseStatisticsRunResult<
  BattleDraft,
  StatisticsRunSubmission,
  EvaluationAggregate
>;

/** 実行の開始時に1度だけ組み立てる送信内容。 */
export interface StatisticsRunBuild<TRequest, TSubmission> {
  readonly submission: TSubmission;
  /**
   * 編成部分とseedは全リクエストで同一である。試行番号だけを受け取ることで、リクエスト
   * ごとに違う編成・seedが送られる余地を残さない。
   */
  readonly requestFor: (runIndices: readonly number[]) => TRequest;
}

/** 統計実行の形式ごとの違い。再描画のたびに作り直さないよう、moduleの定数として持つ。 */
export interface StatisticsRunDefinition<
  TDraft,
  TRequest,
  TResponse extends EvaluationResponseLike,
  TSubmission,
  TAggregate extends EvaluationAggregate,
> {
  /** 送る唯一のケースのID。応答がこのケースへ答えているかの突き合わせに使う。 */
  readonly caseId: string;
  readonly chunkPolicy: EvaluationChunkPolicy;
  readonly evaluate: EvaluateFn<TRequest, TResponse>;
  /** 編成から組み立てられなければ`undefined`。 */
  readonly build: (
    draft: TDraft,
    seed: string,
  ) => StatisticsRunBuild<TRequest, TSubmission> | undefined;
  /** 組み立てられなかった実行の`submission`。対応づける送信そのものが無い。 */
  readonly emptySubmission: TSubmission;
  readonly merge: (
    chunks: readonly EvaluationChunkResult<TResponse>[],
    context: EvaluationMergeContext,
  ) => EvaluationMergeResult<TAggregate>;
}

/** 編成からリクエストを組み立てられなかった実行。対応づける送信そのものが無い。 */
const EMPTY_SUBMISSION: StatisticsRunSubmission = {
  allyUnitSlotKeys: [],
  enemyUnitSlotKeys: [],
  allyMemorySlotKeys: [],
  enemyMemorySlotKeys: [],
  allyGearSlotIndices: [],
  enemyGearSlotIndices: [],
  allyUnitDefinitionIds: [],
  formationSignature: "",
};

const defaultNow = (): number => performance.now();

const defaultSleep: SleepFn = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

/**
 * 送り直せば通る見込みのある失敗。混雑（503）はWorkerの空き待ち、時間切れはリクエストの
 * 試行数が多すぎたことによる。どちらも試行数を減らして待てば進む。
 */
function isRetryableFailure(error: UiApiError): boolean {
  return error.kind === "CAPACITY" || error.kind === "TIMEOUT";
}

let runCounter = 0;
function generateRunId(): string {
  runCounter += 1;
  return `stats-${Date.now().toString()}-${runCounter.toString()}`;
}

function generateRequestId(): string | undefined {
  try {
    return `ui-${crypto.randomUUID()}`;
  } catch {
    return undefined;
  }
}

// 404 `ENDPOINT_DISABLED` は実装が無いのではなく配備の設定で閉じている（Q-TEX-19）。
// 汎用のサーバーエラーとして出すと、パスやバージョンの取り違えを疑わせてしまう。
//
// 判定に使うのは`code`だけである。statusで判定すると、`VITE_API_BASE_URL`の設定ミスや
// プロキシのパス取り違えによる404まで「この環境では統計実行を利用できません（単一実行は
// 使えます）」と案内してしまう——単一実行も同じ理由で動かない状況である。
function classifyFailure(result: {
  readonly error: UiApiError;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
}): ExerciseStatisticsRunError {
  if (result.error.code === "ENDPOINT_DISABLED") {
    return { kind: "ENDPOINT_DISABLED" };
  }
  if (result.error.kind === "RATE_LIMIT") {
    const retryAfterSeconds = result.retryAfterSeconds ?? result.error.retryAfterSeconds;
    return {
      kind: "RATE_LIMITED",
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }
  return { kind: "API", error: result.error };
}

const RUN_CONDITION_LABELS: Readonly<Record<EvaluationRunConditionField, string>> = {
  catalogRevision: "Catalog",
  engineRevision: "戦闘エンジン",
  seedDerivationVersion: "乱数の導出規約",
};

/**
 * 応答が要求したケース・試行番号をちょうど1回ずつ報告しているか。応答検証は要求を
 * 知らないため、番号の集合の一致はここで見る —— 別の番号の試行を混ぜると、通し試行番号と
 * 観測値の対応（再現の鍵）が崩れる。
 */
function runIndexMismatch(
  response: EvaluationResponseLike,
  chunk: EvaluationChunkPlan,
  caseId: string,
): string | undefined {
  const caseResponse = response.cases[0];
  if (caseResponse?.caseId !== caseId) {
    return "Evaluation response does not answer the requested case.";
  }
  const reported = [
    ...caseResponse.runs.map((run) => run.runIndex),
    ...caseResponse.incompleteRunIndices,
  ].toSorted((left, right) => left - right);
  const requested = chunk.runIndices;
  return reported.length === requested.length &&
    reported.every((runIndex, position) => runIndex === requested[position])
    ? undefined
    : "Evaluation response does not report exactly the requested run indices.";
}

export interface StatisticsRunErrorView {
  /** 種別ごとの案内。`03_API・データ連携設計.md` §13。 */
  readonly guidance: string;
  /** サーバー・クライアントの生message。案内の下へそのままtextとして出す。 */
  readonly detail?: string;
  readonly violations?: readonly ViolationResponseBody[];
  readonly diagnosticId?: string;
}

export function describeStatisticsRunError(
  error: ExerciseStatisticsRunError,
): StatisticsRunErrorView {
  switch (error.kind) {
    case "ENDPOINT_DISABLED":
      return { guidance: "この環境では統計実行を利用できません。単一実行はそのまま使えます。" };
    case "RATE_LIMITED":
      return {
        guidance:
          error.retryAfterSeconds === undefined
            ? "実行が制限されました。時間をおいて再実行してください。"
            : `実行が制限されました。約${error.retryAfterSeconds.toString()}秒おいて再実行してください。`,
      };
    case "RUN_CONDITIONS_CHANGED":
      return {
        guidance: `実行中に${RUN_CONDITION_LABELS[error.field]}が${error.expected}から${error.actual}へ切り替わりました。同じ条件で実行し直してください。`,
      };
    case "UNIT_COLUMN_COUNT_CHANGED":
      return {
        guidance: `実行中にユニット別集計の列数が${error.unitCount.toString()}から${error.chunkUnitCount.toString()}へ変わりました。結果を集計できません。`,
      };
    case "SEED_NOT_ECHOED":
      return {
        guidance: `サーバーが要求したseed（${error.requestedSeed}）ではなく${error.respondedSeed}で実行しました。試行番号と乱数列が対応しないため結果を集計できません。`,
      };
    case "NO_COMPLETED_RUNS":
      return { guidance: "1試行も完了しなかったため、統計を出せません。" };
    case "REQUEST_NOT_BUILDABLE":
      return { guidance: "編成からリクエストを組み立てられませんでした。編成を確認してください。" };
    case "API":
      // 種別ごとの案内は単一実行（`SubmissionFeedback`）と同じ表から採り、サーバーの生
      // messageは案内の下へ添える。生messageだけだと英文が1行出るだけになる。
      return {
        guidance: ERROR_KIND_GUIDANCE[error.error.kind],
        detail: error.error.message,
        ...(error.error.violations !== undefined ? { violations: error.error.violations } : {}),
        ...(error.error.diagnosticId !== undefined
          ? { diagnosticId: error.error.diagnosticId }
          : {}),
      };
  }
}

/**
 * 完了した統計実行の集約。成功と中断で表示するものは変わらない（中断は「完了済み
 * チャンクまでで確定した結果」であり、失敗ではない）ため、両方から同じ形で取り出す。
 */
export function selectStatisticsAggregate<TSubmission, TAggregate>(
  state: StatisticsRunState<TSubmission, TAggregate>,
): TAggregate | undefined {
  return state.status === "succeeded" || state.status === "cancelled" ? state.aggregate : undefined;
}

const EXERCISE_STATISTICS_RUN: StatisticsRunDefinition<
  BattleDraft,
  TacticalExerciseEvaluationRequest,
  TacticalExerciseEvaluationResponse,
  StatisticsRunSubmission,
  EvaluationAggregate
> = {
  caseId: STATISTICS_EVALUATION_CASE_ID,
  chunkPolicy: DEFAULT_EVALUATION_CHUNK_POLICY,
  evaluate: defaultEvaluate,
  build: (draft, seed) => {
    const build = buildTacticalExerciseEvaluationRequest(draft, { seed, runIndices: [] });
    if (!build.ok) {
      return undefined;
    }
    const { request } = build;
    return {
      submission: {
        allyUnitSlotKeys: build.allyUnitSlotKeys,
        enemyUnitSlotKeys: build.enemyUnitSlotKeys,
        allyMemorySlotKeys: build.allyMemorySlotKeys,
        enemyMemorySlotKeys: build.enemyMemorySlotKeys,
        allyGearSlotIndices: build.allyGearSlotIndices,
        enemyGearSlotIndices: build.enemyGearSlotIndices,
        allyUnitDefinitionIds: (request.cases[0]?.allyFormation.units ?? []).map(
          (unit) => unit.unitDefinitionId,
        ),
        formationSignature: evaluationFormationSignature(request),
      },
      requestFor: (runIndices) => ({
        ...request,
        cases: request.cases.map((caseRequest) => ({ ...caseRequest, runIndices })),
      }),
    };
  },
  emptySubmission: EMPTY_SUBMISSION,
  merge: mergeEvaluationChunks,
};

export function useExerciseStatisticsRun(
  baseUrl: string,
  options: UseExerciseStatisticsRunOptions = {},
): UseExerciseStatisticsRunResult {
  return useStatisticsRun(baseUrl, EXERCISE_STATISTICS_RUN, options);
}

export function useStatisticsRun<
  TDraft,
  TRequest,
  TResponse extends EvaluationResponseLike,
  TSubmission,
  TAggregate extends EvaluationAggregate,
>(
  baseUrl: string,
  definition: StatisticsRunDefinition<TDraft, TRequest, TResponse, TSubmission, TAggregate>,
  options: UseStatisticsRunOptions<TRequest, TResponse> = {},
): UseStatisticsRunResult<TDraft, TSubmission, TAggregate> {
  const {
    evaluateImpl = definition.evaluate,
    timeoutMs,
    chunkPolicy,
    now = defaultNow,
    sleep = defaultSleep,
  } = options;
  const [state, dispatch] = useReducer(
    statisticsRunReducer<TSubmission, TAggregate>,
    undefined,
    createInitialState<TSubmission, TAggregate>,
  );
  const asyncRequest = useAbortableRequest<string>();
  const { accessKey, generation, onUnauthorized } = useApiAccess();

  const start = useCallback(
    (input: StatisticsRunInput<TDraft>) => {
      const runId = generateRunId();
      const signal = asyncRequest.start(runId);
      const policy: EvaluationChunkPolicy = { ...definition.chunkPolicy, ...chunkPolicy };

      const trimmedSeed = input.seed.trim();
      const seed = trimmedSeed === "" ? generateEvaluationSeed() : trimmedSeed;
      let pending = allRunIndices(input.runCount);
      const build = definition.build(input.draft, seed);
      const submission = build?.submission ?? definition.emptySubmission;
      let progress: StatisticsRunProgress = {
        requestedRuns: input.runCount,
        completedRuns: 0,
      };
      dispatch({ type: "runStarted", runId, seed, progress, submission });

      if (build === undefined) {
        dispatch({ type: "runFailed", runId, error: { kind: "REQUEST_NOT_BUILDABLE" } });
        return;
      }

      const isCurrent = () => asyncRequest.isCurrent(runId);

      // 送った全リクエスト。応答の無かったもの（混雑・時間切れ・中断）も送った実績として残し、
      // 送った番号の数・最大試行数・試行の出所（リクエスト番号）を応答の一覧から切り離す。
      const sentRequests: EvaluationChunkPlan[] = [];
      const mergeResults = (results: readonly EvaluationChunkResult<TResponse>[]) =>
        definition.merge(results, { requestedRuns: input.runCount, sentRequests });

      const failWithMerge = (merged: EvaluationMergeResult<TAggregate> & { ok: false }): void => {
        dispatch({
          type: "runFailed",
          runId,
          error:
            merged.reason === "RUN_CONDITIONS_CHANGED"
              ? {
                  kind: "RUN_CONDITIONS_CHANGED",
                  field: merged.field,
                  expected: merged.expected,
                  actual: merged.actual,
                }
              : {
                  kind: "UNIT_COLUMN_COUNT_CHANGED",
                  unitCount: merged.unitCount,
                  chunkUnitCount: merged.chunkUnitCount,
                },
        });
      };

      /**
       * 完了した試行までで確定する。1試行も完了していなければ結果なしとする —— 最後の失敗が
       * 混雑・時間切れなら、その失敗のほうが「なぜ完了しなかったか」を伝えるので、それを出す。
       */
      const finish = (
        results: readonly EvaluationChunkResult<TResponse>[],
        cancelled: boolean,
        lastFailure?: ExerciseStatisticsRunError,
      ): void => {
        if (!isCurrent()) {
          return;
        }
        const noRuns: ExerciseStatisticsRunError = lastFailure ?? { kind: "NO_COMPLETED_RUNS" };
        if (results.length === 0) {
          dispatch({ type: "runFailed", runId, error: noRuns });
          return;
        }
        const merged = mergeResults(results);
        if (!merged.ok) {
          failWithMerge(merged);
          return;
        }
        if (merged.aggregate.completedRuns === 0) {
          dispatch({ type: "runFailed", runId, error: noRuns });
          return;
        }
        dispatch({
          type: "runFinished",
          runId,
          status: cancelled ? "cancelled" : "succeeded",
          aggregate: merged.aggregate,
        });
      };

      void (async () => {
        const results: EvaluationChunkResult<TResponse>[] = [];
        let size = policy.initialSize;
        let stalled = 0;
        while (pending.length > 0) {
          // 中断がリクエストの切れ目（送り直しの待ちを含む）に入った場合、次を送らず確定する。
          if (signal.aborted) {
            finish(results, true);
            return;
          }
          const chunk: EvaluationChunkPlan = {
            index: sentRequests.length,
            runIndices: pending.slice(0, size),
          };
          sentRequests.push(chunk);
          const requestId = generateRequestId();
          const startedAt = now();
          const result = await evaluateImpl(build.requestFor(chunk.runIndices), {
            baseUrl,
            signal,
            ...(accessKey !== undefined ? { accessKey } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          });
          const elapsedMs = now() - startedAt;
          if (!isCurrent()) {
            return;
          }
          if (!result.ok) {
            if (result.error.kind === "CANCELLED") {
              finish(results, true);
              return;
            }
            if (isRetryableFailure(result.error)) {
              stalled += 1;
              if (stalled >= policy.maxStalledAttempts) {
                finish(results, false, classifyFailure(result));
                return;
              }
              size = shrinkChunkSize(chunk.runIndices.length);
              const retryAfterSeconds = result.retryAfterSeconds ?? result.error.retryAfterSeconds;
              await sleep(
                retryAfterSeconds !== undefined ? retryAfterSeconds * 1000 : policy.retryDelayMs,
                signal,
              );
              if (!isCurrent()) {
                return;
              }
              continue;
            }
            if (result.error.kind === "UNAUTHORIZED") {
              onUnauthorized(generation);
            }
            dispatch({ type: "runFailed", runId, error: classifyFailure(result) });
            return;
          }
          // 応答の`seed`は「実際に使われたseed」（`10_API設計.md`）である。食い違いを通すと、
          // 別の乱数列で回った試行を同じ試行番号として集計してしまう。
          if (result.response.seed !== seed) {
            dispatch({
              type: "runFailed",
              runId,
              error: {
                kind: "SEED_NOT_ECHOED",
                requestedSeed: seed,
                respondedSeed: result.response.seed,
              },
            });
            return;
          }
          const mismatch = runIndexMismatch(result.response, chunk, definition.caseId);
          if (mismatch !== undefined) {
            dispatch({
              type: "runFailed",
              runId,
              error: {
                kind: "API",
                error: { kind: "RESPONSE_CONTRACT_MISMATCH", message: mismatch },
              },
            });
            return;
          }
          results.push({ plan: chunk, response: result.response });
          const merged = mergeResults(results);
          if (!merged.ok) {
            failWithMerge(merged);
            return;
          }
          pending = remainingRunIndices(
            pending,
            chunk.runIndices,
            result.response.cases.flatMap((caseResponse) => caseResponse.incompleteRunIndices),
          );
          const completedRuns = result.response.completedRuns;
          if (completedRuns === 0) {
            stalled += 1;
            if (stalled >= policy.maxStalledAttempts) {
              finish(results, false);
              return;
            }
          } else {
            stalled = 0;
          }
          size = nextChunkSize(policy, { size: chunk.runIndices.length, elapsedMs, completedRuns });
          progress = { ...progress, completedRuns: merged.aggregate.completedRuns };
          dispatch({ type: "chunkCompleted", runId, progress });
        }
        finish(results, false);
      })();
    },
    [
      baseUrl,
      definition,
      evaluateImpl,
      timeoutMs,
      chunkPolicy,
      now,
      sleep,
      asyncRequest,
      accessKey,
      generation,
      onUnauthorized,
    ],
  );

  const cancel = useCallback(() => {
    // 単一実行（`use-simulation-execution.ts`）と違い、ここでは同期的に`cancelled`へ
    // 遷移させない。中断の結果は「完了済みチャンクまでの集約」であり、それを確定できるのは
    // チャンクを積んでいる実行ループだけである。ループはabortで解決した応答（CANCELLED）と
    // チャンクの切れ目の`signal.aborted`の両方で確定へ入り、待ち時間は`api-client`の
    // 待機上限（55秒）で頭打ちになる。
    asyncRequest.abort();
  }, [asyncRequest]);

  // 実行中のチャンクをタブを閉じた後まで走らせない（03_API・データ連携設計.md §7）。
  useAbortOnUnload(asyncRequest.abort);

  return { state, start, cancel };
}
