// docs/ui-design/03_API・データ連携設計.md §5.2（総力戦のリクエスト生成、UI-API-046）。
import type { FormationCount, TotalWarDraft, TotalWarFormations } from "./total-war-draft.js";
import { buildFormation } from "../formation/request-mapper.js";
import { enhancementForSide, memorySlotsForSide, slotsForSide } from "../formation/types.js";
import type { Side } from "../../entities/battle-draft.js";
import type { FormationRequest, TotalWarRequest } from "../../shared/api/api-contract.js";

/**
 * 送信配列の`units[n]`・`memoryDefinitionIds[n]`・`gears[m]`から元の枠への対応表を
 * 1編成ぶん持つ。送信DTOは空枠を圧縮するため、サーバー422のindexを枠番号として
 * そのまま使えない（§13）。
 */
export interface FormationSlotMap {
  readonly unitSlotKeys: readonly string[];
  readonly memorySlotKeys: readonly string[];
  readonly gearSlotIndices: readonly (readonly number[])[];
}

/** 陣営ごとに出撃順。i番目が`{side}Formations[i]`の対応表。 */
export interface TotalWarFormationSlotMaps {
  readonly ally: readonly FormationSlotMap[];
  readonly enemy: readonly FormationSlotMap[];
}

export type TotalWarRequestBuildResult =
  | {
      readonly ok: true;
      readonly request: TotalWarRequest;
      readonly formationSlotMaps: TotalWarFormationSlotMaps;
    }
  | { readonly ok: false };

export interface BuiltSideFormations {
  readonly requests: readonly FormationRequest[];
  readonly slotMaps: readonly FormationSlotMap[];
}

/**
 * 1陣営の使う編成（先頭から`count`件）を出撃順に1編成ぶんの既存変換へ通す。1つでも
 * 組み立てられなければ`undefined`。複合戦術演習の味方も同じ変換を使う。
 */
export function buildSideFormations(
  formations: TotalWarFormations,
  count: FormationCount,
  side: Side,
): BuiltSideFormations | undefined {
  const requests: FormationRequest[] = [];
  const slotMaps: FormationSlotMap[] = [];
  for (const formation of formations.slice(0, count)) {
    // 陣営の強化入力は3組で等しい（reducerの不変条件）ため、各組の値をそのまま読む。
    const built = buildFormation(
      side,
      slotsForSide(formation, side),
      memorySlotsForSide(formation, side),
      enhancementForSide(formation, side),
    );
    if (built === undefined) {
      return undefined;
    }
    const { unitSlotKeys, memorySlotKeys, gearSlotIndices } = built;
    requests.push(built.formation);
    slotMaps.push({ unitSlotKeys, memorySlotKeys, gearSlotIndices });
  }
  return { requests, slotMaps };
}

/**
 * 呼び出し側は味方の各組へ`withPlayerEnhancement`で手持ちデータを重ねてから渡す。
 * `turnLimit`はAPIが未定義プロパティとして拒否するため出力しない。再登場の補正は
 * サーバーが自動で適用する（R-TWR-02）ため、リクエストには何も足さない。
 */
export function buildTotalWarRequest(draft: TotalWarDraft): TotalWarRequestBuildResult {
  const ally = buildSideFormations(draft.formations, draft.formationCounts.ally, "ally");
  const enemy = buildSideFormations(draft.formations, draft.formationCounts.enemy, "enemy");
  if (ally === undefined || enemy === undefined) {
    return { ok: false };
  }
  return {
    ok: true,
    request: {
      allyFormations: ally.requests,
      enemyFormations: enemy.requests,
      options: { logLevel: draft.logLevel },
    },
    formationSlotMaps: { ally: ally.slotMaps, enemy: enemy.slotMaps },
  };
}
