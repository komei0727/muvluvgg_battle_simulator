// docs/ui-design/03_API・データ連携設計.md §2.8 / 04_コンポーネント・状態管理設計.md §4
// （複合戦術演習の統計実行、UI-CMP-061）。送信順序・送り直し・中断は戦術演習と同じ
// `useStatisticsRun`が持ち、ここはリクエストの組み立てと集約だけを差し替える。
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import {
  buildCombinedExerciseEvaluationRequest,
  COMBINED_EXERCISE_EVALUATION_CASE_ID,
  combinedExerciseSignature,
} from "./combined-exercise-request-mapper.js";
import type { CombinedExerciseConditions } from "./combined-exercise-request-mapper.js";
import {
  DEFAULT_EVALUATION_CHUNK_POLICY,
  mergeEvaluationChunks,
} from "../exercise/evaluation-chunk-plan.js";
import type {
  EvaluationAggregate,
  EvaluationChunkPolicy,
  EvaluationChunkResult,
  EvaluationMergeContext,
  EvaluationMergeResult,
} from "../exercise/evaluation-chunk-plan.js";
import { useStatisticsRun } from "../exercise/use-exercise-statistics-run.js";
import type {
  CompletedStatisticsRun,
  StatisticsRunDefinition,
  UseStatisticsRunOptions,
  UseStatisticsRunResult,
} from "../exercise/use-exercise-statistics-run.js";
import type { FormationSlotMap } from "../total-war/total-war-request-mapper.js";
import { evaluateCombinedExercise } from "../../shared/api/api-client.js";
import type {
  CombinedExerciseEvaluationRequest,
  CombinedExerciseEvaluationResponse,
  CombinedExerciseEvaluationRunResponse,
} from "../../shared/api/api-contract.js";

/**
 * 複合戦術演習の1試行は最大構成で約0.4秒（ローカルの実測）と、戦術演習の数倍かかる。最初の
 * 5試行は、本番がローカルの10倍遅くてもサーバーの実行期限（30秒）に収まる。上限はサーバーの
 * `COMBINED_EXERCISE_EVALUATION_MAX_TOTAL_RUNS`の既定値と同じにする。
 */
export const COMBINED_EXERCISE_CHUNK_POLICY: EvaluationChunkPolicy = {
  ...DEFAULT_EVALUATION_CHUNK_POLICY,
  initialSize: 5,
  maxSize: 40,
};

/**
 * 送信した内容の写し。422の対応づけ（`formationSlotMaps`）と再生（編成・固定編成のID）は、
 * 実行後に編集され得る現在のdraftではなくここから引く。
 */
export interface CombinedExerciseStatisticsSubmission extends CombinedExerciseConditions {
  readonly formationSlotMaps: readonly FormationSlotMap[];
  readonly formationSignature: string;
}

export type CombinedExerciseRunStage = CombinedExerciseEvaluationRunResponse["stages"][number];

export interface CombinedExerciseAggregate extends EvaluationAggregate {
  /** 試行ごとの編成別の成績。`sample`の各配列と同じ添字で同じ試行を指す。 */
  readonly stages: readonly (readonly CombinedExerciseRunStage[])[];
}

export type CompletedCombinedExerciseStatisticsRun = CompletedStatisticsRun<
  CombinedExerciseStatisticsSubmission,
  CombinedExerciseAggregate
>;

function mergeCombinedExerciseChunks(
  chunks: readonly EvaluationChunkResult<CombinedExerciseEvaluationResponse>[],
  context: EvaluationMergeContext,
): EvaluationMergeResult<CombinedExerciseAggregate> {
  const merged = mergeEvaluationChunks(chunks, context);
  if (!merged.ok) {
    return merged;
  }
  const stagesByRunIndex = new Map(
    chunks.flatMap((chunk) =>
      chunk.response.cases.flatMap((caseResponse) =>
        caseResponse.runs.map((run) => [run.runIndex, run.stages] as const),
      ),
    ),
  );
  return {
    ok: true,
    aggregate: {
      ...merged.aggregate,
      stages: merged.aggregate.runs.map((run) => stagesByRunIndex.get(run.runIndex) ?? []),
    },
  };
}

const COMBINED_EXERCISE_STATISTICS_RUN: StatisticsRunDefinition<
  CombinedExerciseDraft,
  CombinedExerciseEvaluationRequest,
  CombinedExerciseEvaluationResponse,
  CombinedExerciseStatisticsSubmission,
  CombinedExerciseAggregate
> = {
  caseId: COMBINED_EXERCISE_EVALUATION_CASE_ID,
  chunkPolicy: COMBINED_EXERCISE_CHUNK_POLICY,
  evaluate: evaluateCombinedExercise,
  build: (draft, seed) => {
    const build = buildCombinedExerciseEvaluationRequest(draft, { seed, runIndices: [] });
    const conditions = build.ok ? build.request.cases[0] : undefined;
    if (!build.ok || conditions === undefined) {
      return undefined;
    }
    const { allyFormations, encounterId } = conditions;
    return {
      submission: {
        allyFormations,
        encounterId,
        formationSlotMaps: build.formationSlotMaps,
        formationSignature: combinedExerciseSignature(conditions),
      },
      requestFor: (runIndices) => ({ seed, cases: [{ ...conditions, runIndices }] }),
    };
  },
  emptySubmission: {
    allyFormations: [],
    encounterId: "",
    formationSlotMaps: [],
    formationSignature: "",
  },
  merge: mergeCombinedExerciseChunks,
};

export type UseCombinedExerciseStatisticsRunOptions = UseStatisticsRunOptions<
  CombinedExerciseEvaluationRequest,
  CombinedExerciseEvaluationResponse
>;

export function useCombinedExerciseStatisticsRun(
  baseUrl: string,
  options: UseCombinedExerciseStatisticsRunOptions = {},
): UseStatisticsRunResult<
  CombinedExerciseDraft,
  CombinedExerciseStatisticsSubmission,
  CombinedExerciseAggregate
> {
  return useStatisticsRun(baseUrl, COMBINED_EXERCISE_STATISTICS_RUN, options);
}
