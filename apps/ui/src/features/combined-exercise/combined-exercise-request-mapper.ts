// docs/ui-design/03_API・データ連携設計.md §5.3（複合戦術演習のリクエスト生成、UI-API-058）。
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import type { EvaluationAggregate } from "../exercise/evaluation-chunk-plan.js";
import { isRunPlanPath, withoutCasePrefix } from "../exercise/evaluation-violation-mapper.js";
import { RUN_COUNT_VIOLATION_PATH } from "../exercise/exercise-draft-validation.js";
import { buildSideFormations } from "../total-war/total-war-request-mapper.js";
import type { FormationSlotMap } from "../total-war/total-war-request-mapper.js";
import { mapTotalWarServerViolations } from "../total-war/total-war-violation-mapper.js";
import type { UiViolation } from "../../entities/violation.js";
import type {
  CombinedExerciseEvaluationRequest,
  CombinedExerciseRequest,
  UiApiError,
  ViolationResponseBody,
} from "../../shared/api/api-contract.js";

export type CombinedExerciseRequestBuildResult =
  | {
      readonly ok: true;
      readonly request: CombinedExerciseRequest;
      /** 出撃順。i番目が`allyFormations[i]`の対応表。 */
      readonly formationSlotMaps: readonly FormationSlotMap[];
    }
  | { readonly ok: false };

/**
 * 敵の編成・ターン数・再登場の補正はサーバーが持つため出力しない（APIは未定義プロパティ
 * として拒否する）。単一実行は1回の経過を読むための実行なので、常に`DETAILED`で送る。
 */
export function buildCombinedExerciseRequest(
  draft: CombinedExerciseDraft,
): CombinedExerciseRequestBuildResult {
  const ally = buildSideFormations(draft.formations, draft.formationCount, "ally");
  if (ally === undefined || draft.encounterId === undefined) {
    return { ok: false };
  }
  return {
    ok: true,
    request: {
      allyFormations: ally.requests,
      encounterId: draft.encounterId,
      options: { logLevel: "DETAILED" },
    },
    formationSlotMaps: ally.slotMaps,
  };
}

/**
 * 味方の`/allyFormations/{i}/...`は総力戦と同じ規則で編成と枠へ写す（UI-API-061）。
 * `/encounterId`は枠を持たない違反のまま返し、固定編成の選択欄が拾う。
 */
export function mapCombinedExerciseServerViolations(
  violations: readonly ViolationResponseBody[],
  formationSlotMaps: readonly FormationSlotMap[],
): readonly UiViolation[] {
  return mapTotalWarServerViolations(violations, { ally: formationSlotMaps, enemy: [] });
}

/** 統計実行が送る唯一のケース。応答の`caseId`との突き合わせにも使う。 */
export const COMBINED_EXERCISE_EVALUATION_CASE_ID = "combined-exercise";

export type CombinedExerciseEvaluationRequestBuildResult =
  | {
      readonly ok: true;
      readonly request: CombinedExerciseEvaluationRequest;
      readonly formationSlotMaps: readonly FormationSlotMap[];
    }
  | { readonly ok: false };

/** 編成部分は単一実行と同じ変換を通す。両者の解釈が分かれると、統計の試行を再生できない。 */
export function buildCombinedExerciseEvaluationRequest(
  draft: CombinedExerciseDraft,
  { seed, runIndices }: { readonly seed: string; readonly runIndices: readonly number[] },
): CombinedExerciseEvaluationRequestBuildResult {
  const single = buildCombinedExerciseRequest(draft);
  if (!single.ok) {
    return { ok: false };
  }
  const { allyFormations, encounterId } = single.request;
  return {
    ok: true,
    request: {
      seed,
      cases: [
        { caseId: COMBINED_EXERCISE_EVALUATION_CASE_ID, allyFormations, encounterId, runIndices },
      ],
    },
    formationSlotMaps: single.formationSlotMaps,
  };
}

/** 実行条件のうち編成部分。単一実行・統計・再生のどれで送ったものでも同じ形で比べられる。 */
export type CombinedExerciseConditions = Pick<
  CombinedExerciseRequest,
  "allyFormations" | "encounterId"
>;

/**
 * 編成部分のJSON表現。同じdraftからは同じキー順で組み立つため、文字列の比較がそのまま
 * 構造の比較になる（`evaluationFormationSignature`と同じ考え）。
 */
export function combinedExerciseSignature({
  allyFormations,
  encounterId,
}: CombinedExerciseConditions): string {
  return JSON.stringify({ allyFormations, encounterId });
}

/** 再生が読む統計実行の部分。実行後に編集できるdraftは受け取らない（UI-API-062）。 */
export interface ReplayableStatisticsRun {
  readonly seed: string;
  readonly submission: CombinedExerciseConditions;
  readonly aggregate: Pick<
    EvaluationAggregate,
    "catalogRevision" | "engineRevision" | "seedDerivationVersion"
  >;
}

/** 統計実行の1試行を単一実行のAPIで再生するリクエスト。 */
export function buildCombinedExerciseReplay(
  { seed, submission, aggregate }: ReplayableStatisticsRun,
  runIndex: number,
): CombinedExerciseRequest {
  return {
    allyFormations: submission.allyFormations,
    encounterId: submission.encounterId,
    options: { logLevel: "DETAILED" },
    replay: {
      seed,
      runIndex,
      expectedCatalogRevision: aggregate.catalogRevision,
      expectedEngineRevision: aggregate.engineRevision,
      expectedSeedDerivationVersion: aggregate.seedDerivationVersion,
    },
  };
}

/**
 * 大量試行の422。ケースは常に1件なので`/cases/0`を落とせば単一実行と同じ対応づけになる。
 * 編成タブ・枠・固定編成の選択欄は単一実行の形のpathで違反を引くため、落としたまま返す。
 * 試行の計画（件数・試行番号）への違反は、画面で直せる唯一の入力である実行回数へ寄せる。
 */
export function mapCombinedExerciseEvaluationViolations(
  violations: readonly ViolationResponseBody[],
  formationSlotMaps: readonly FormationSlotMap[],
): readonly UiViolation[] {
  return mapCombinedExerciseServerViolations(
    violations.map((violation) =>
      violation.path === undefined
        ? violation
        : {
            ...violation,
            path: isRunPlanPath(violation.path)
              ? RUN_COUNT_VIOLATION_PATH
              : withoutCasePrefix(violation.path),
          },
    ),
    formationSlotMaps,
  );
}

/**
 * 再生の識別情報（Catalog・戦闘エンジン・乱数導出規約）が、統計を実行したときと食い違う失敗。
 * サーバーは別の結果を返す代わりに422で拒否する。編成の入力を直しても解決しない。
 */
export function isReplayRevisionMismatch(error: UiApiError): boolean {
  return (error.violations ?? []).some((violation) => violation.path?.startsWith("/replay/"));
}
