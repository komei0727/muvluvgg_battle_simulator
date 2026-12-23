import type { AttackType } from "../../catalog/definitions/attack-definition.js";
import type { AttackKey } from "../../catalog/definitions/catalog-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

/** 本確定した束縛1件。`selectedTargetUnitIds`は選択順。 */
export interface ConfirmedTargetBinding {
  readonly targetBindingId: string;
  readonly selectedTargetUnitIds: readonly BattleUnitId[];
  /** 元の指定では対象が決まらず、代替の指定で決めた場合だけ、たどった段数を持つ。 */
  readonly fallbackDepth?: number;
}

/** 本確定した攻撃1つの、起点と参照ごとの適用対象。どちらも新しく確定した分だけを持つ。 */
export interface ConfirmedAttackTargets {
  readonly attackKey: AttackKey;
  readonly attackType: AttackType;
  /** 起点の対象が0体、または起点がこの確定では決まらなかった場合は省略する。 */
  readonly originUnitId?: BattleUnitId;
  readonly references: readonly {
    readonly path: string;
    readonly targetUnitIds: readonly BattleUnitId[];
  }[];
}
