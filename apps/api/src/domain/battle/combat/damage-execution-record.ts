import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { AttackId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import { hitPointRatio, type BattleUnit } from "../model/battle-unit.js";
import type { AttackDeathSurvivalLedger } from "./defensive-intervention-policy.js";

/** 発生元のDAMAGE参照。値が欠けたときに、どの参照の記録かを診断へ残すために持つ。 */
export interface DamageReferenceOrigin {
  readonly skillUseId: SkillUseId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly attackId?: AttackId;
}

/**
 * R-DMG-04: ヒットが属する攻撃の開始時点のHP割合の扱い。記録の有無から攻撃に属するかを
 * 推定させないため、記録しない理由を区別して必ず渡す。
 *
 * - `OUTSIDE_ATTACK`: 攻撃単位を持たない。`ATTACK_START`も現在のHP割合で比べる
 * - `NOT_REQUIRED`: この戦闘では`ATTACK_START`が使われないため記録を省いた
 * - `RECORDED`: 開始時の値を記録した
 */
export type AttackStartHitPoints =
  | { readonly kind: "OUTSIDE_ATTACK" }
  | { readonly kind: "NOT_REQUIRED"; readonly origin: DamageReferenceOrigin }
  | {
      readonly kind: "RECORDED";
      readonly origin: DamageReferenceOrigin;
      readonly ratios: ReadonlyMap<BattleUnitId, number>;
    };

export const OUTSIDE_ATTACK: AttackStartHitPoints = { kind: "OUTSIDE_ATTACK" };

/**
 * 1回のDAMAGE参照の実行が、保留した追加ヒットへ引き継ぐ記録。追加ヒットは写しではなく
 * この参照そのものを持ち、同じ参照の複数対象で共有する。比較は参照の同一性で行う。
 */
export interface DamageExecutionRecord {
  readonly attackStartHitPoints: AttackStartHitPoints;
  /** R-INT-01 #5: この参照で致死を耐えたユニットと、その耐え。 */
  readonly deathSurvivals: AttackDeathSurvivalLedger;
}

/** 攻撃開始時点の盤面から記録を作る。`required`が偽なら、参照されない値の計算を省く。 */
export function captureAttackStartHitPoints(
  origin: DamageReferenceOrigin,
  unitsAtStart: readonly BattleUnit[],
  required: boolean,
): AttackStartHitPoints {
  return required
    ? {
        kind: "RECORDED",
        origin,
        ratios: new Map(unitsAtStart.map((unit) => [unit.battleUnitId, hitPointRatio(unit)])),
      }
    : { kind: "NOT_REQUIRED", origin };
}

/**
 * `ATTACK_START`で比べるHP割合。攻撃に属するヒットで値が欠けているときは、現在値で代用すると
 * 誤った補正が静かに掛かるため、整合性違反として戦闘を止める。
 */
export function attackStartHitPointRatioOf(
  unit: BattleUnit,
  attackStartHitPoints: AttackStartHitPoints,
): number {
  if (attackStartHitPoints.kind === "OUTSIDE_ATTACK") {
    return hitPointRatio(unit);
  }
  const ratio =
    attackStartHitPoints.kind === "RECORDED"
      ? attackStartHitPoints.ratios.get(unit.battleUnitId)
      : undefined;
  if (ratio === undefined) {
    const { skillUseId, effectActionDefinitionId, attackId } = attackStartHitPoints.origin;
    throw new DomainValidationError(
      "attackStartHitPoints",
      `ATTACK_START needs the attack-start HP ratio of "${unit.battleUnitId}", but the ${attackStartHitPoints.kind} record of the DAMAGE reference (skillUseId "${skillUseId}", effectActionDefinitionId "${effectActionDefinitionId}"${attackId === undefined ? "" : `, attackId "${attackId}"`}) does not have it`,
    );
  }
  return ratio;
}
