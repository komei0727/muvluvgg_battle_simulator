import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { TriggerSkillUseRecord } from "../targeting/trigger-primary-target.js";
import type { TriggerContextNeeds } from "./passive-trigger-requirements.js";

/**
 * `05_ドメインモデル.md`「PassiveCandidateStack」が保持する候補1件分。
 * `unit`/`skillDefinition`は発動処理（#21以降）がそのまま使えるよう、IDではなく
 * 解決済みの参照を持つ。`trigger`は`skillDefinition.triggers`のうち実際に
 * マッチした1件（R-PS-04の再確認が同じ条件を再評価できるようにするため）。
 * `definitionIndex`はR-PS-02 #5「同じユニットではPS定義順」の比較キー
 * （`UnitDefinition.passiveSkillDefinitionIds`内の位置）。
 */
export interface PassiveCandidate {
  readonly unit: BattleUnit;
  readonly skillDefinition: SkillDefinition;
  readonly trigger: TriggerDefinition;
  readonly definitionIndex: number;
  /**
   * 契機のスキル使用の実績。処理済み対象と命中は候補検出時点までの記録に固定され、保留中に
   * 同じ使用が処理した対象を含まない（R-PS-04）。発動直前の再確認と対象解決もこれを読む。
   */
  readonly triggerSkillUse: TriggerSkillUseRecord;
  /** 発動までに満たす必要のある契機情報（`unmetTriggerRequirement`）。 */
  readonly contextNeeds: TriggerContextNeeds;
  /**
   * R-PS-07 `firstTriggerOnly`: 検出時点で発動できない状態（クールタイム中・PP不足・
   * 気絶／凍結中）だったが、最初に一致した契機を使い切るためだけに検出結果へ残した候補。
   * 連鎖側（`consumeFirstTriggers`）が発動済みとして記録し、候補グループからは外す。
   */
  readonly ineligible?: true;
}

/** R-PS-01 #4「条件を満たしたPSを同じイベントの候補グループにする」の結果。 */
export type PassiveCandidateGroup = readonly PassiveCandidate[];
