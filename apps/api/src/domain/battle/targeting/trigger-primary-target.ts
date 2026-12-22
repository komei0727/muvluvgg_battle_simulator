import type { BattleUnit } from "../model/battle-unit.js";
import type { Side } from "../../shared/side.js";
import type { SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

/** PSの契機イベントが属するスキル使用の実績。 */
export interface TriggerSkillUseRecord {
  /** 契機が属するスキル使用。スキル使用に属さない契機では`undefined`。 */
  skillUseId(): SkillUseId | undefined;
  /** 1ヒット以上命中させた対象（全ヒット回避だけが含まれない、`hitCondition`と同じ単位）。 */
  hitUnitIds(): ReadonlySet<BattleUnitId>;
  /**
   * 実際にEffectActionを処理した対象を、処理した順（＝対象優先度順）に重複なく並べたもの。
   * 実行されなかった分岐の候補は含まない。契機がスキル使用に属さなければ`undefined`。
   */
  processedTargetUnitIds(): readonly BattleUnitId[] | undefined;
  /** 効果処理が完了または中断し、ダメージの合計が確定したか。スキル使用に属さなければ`false`。 */
  isSettled(): boolean;
}

/** 契機がスキル使用に属さない（使用IDを持たない）場合の実績。 */
export const NO_TRIGGER_SKILL_USE: TriggerSkillUseRecord = {
  skillUseId: () => undefined,
  hitUnitIds: () => new Set(),
  processedTargetUnitIds: () => undefined,
  isSettled: () => false,
};

/**
 * `TRIGGER_PRIMARY_TARGET`: 元スキルが実際に処理した対象（対象優先度順）のうち、
 * `ownerSide`から見た敵の先頭1体。元スキルが自身や味方を
 * 先に対象へ含んでいても、追撃が向かうのは元の攻撃対象の先頭である。戦闘不能かどうかは
 * 問わない — 先頭が倒れていることを、後続の敵への繰り上げではなく不在として扱うため。
 * 盤面に見つからない対象も、敵かどうかを判断できないまま後続へ進めず不在とする。
 */
export function triggerPrimaryTargetId(
  processedTargetUnitIds: readonly BattleUnitId[] | undefined,
  ownerSide: Side,
  findUnit: (battleUnitId: BattleUnitId) => BattleUnit | undefined,
): BattleUnitId | undefined {
  for (const id of processedTargetUnitIds ?? []) {
    const unit = findUnit(id);
    if (unit === undefined) {
      return undefined;
    }
    if (unit.side !== ownerSide) {
      return id;
    }
  }
  return undefined;
}
