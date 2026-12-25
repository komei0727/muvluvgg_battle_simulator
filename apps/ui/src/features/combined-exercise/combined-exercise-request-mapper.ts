// docs/ui-design/03_API・データ連携設計.md §5.3（複合戦術演習のリクエスト生成、UI-API-058）。
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import { buildSideFormations } from "../total-war/total-war-request-mapper.js";
import type { FormationSlotMap } from "../total-war/total-war-request-mapper.js";
import { mapTotalWarServerViolations } from "../total-war/total-war-violation-mapper.js";
import type { UiViolation } from "../../entities/violation.js";
import type {
  CombinedExerciseRequest,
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
