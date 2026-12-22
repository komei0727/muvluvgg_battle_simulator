import type {
  EffectActionDefinitionId,
  SkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import {
  passiveContextNeeds,
  type TriggerContextNeed,
} from "../../catalog/integrity/trigger-context-integrity.js";
import type { Side } from "../../shared/side.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import {
  triggerPrimaryTargetId,
  type TriggerSkillUseRecord,
} from "../targeting/trigger-primary-target.js";

export type TriggerContextNeeds = ReadonlySet<TriggerContextNeed>;
type EffectActions = ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;

/** 定義は不変なので、候補検出のたびに定義木をたどらないよう結果を保持する。 */
const NEEDS_CACHE = new WeakMap<
  EffectActions,
  Map<SkillDefinitionId, ReadonlyMap<TriggerDefinition, TriggerContextNeeds>>
>();

/** `trigger`で発動する`skill`が、契機から得る必要のある情報。Catalog読込時と同じ規則で求める。 */
export function triggerContextNeedsOf(
  skill: SkillDefinition,
  trigger: TriggerDefinition,
  effectActions: EffectActions,
): TriggerContextNeeds {
  let bySkill = NEEDS_CACHE.get(effectActions);
  if (bySkill === undefined) {
    bySkill = new Map();
    NEEDS_CACHE.set(effectActions, bySkill);
  }
  const cached = bySkill.get(skill.skillDefinitionId)?.get(trigger);
  if (cached !== undefined) {
    return cached;
  }
  const byTrigger = passiveContextNeeds(skill, effectActions);
  bySkill.set(skill.skillDefinitionId, byTrigger);
  return byTrigger.get(trigger) ?? new Set();
}

/**
 * 候補検出後にどう発動するか。`IMMEDIATE`は検出の直後に発動処理へ進む経路（攻撃前の観測や、
 * 効果処理の外で起きたイベント）、`DEFERRED`は効果処理の終了まで保留する経路（R-ATM-01）。
 */
export type CandidateDispatch = "IMMEDIATE" | "DEFERRED";

export type UnmetTriggerRequirement =
  | "TRIGGER_SKILL_USE_MISSING"
  | "TRIGGER_SKILL_USE_UNSETTLED"
  | "TRIGGER_PRIMARY_TARGET_UNAVAILABLE";

/**
 * 発動に必要な契機情報のうち欠けているもの（R-PS-04、R-SKL-08）。欠ければPS全体を発動させず、
 * PP・EX・クールタイム・同時発動枠・発動済みの記録を動かさない。
 *
 * - 確定ダメージ: 使用IDの欠落と未確定を区別し、確定した0は満たしているとみなす。保留する候補は
 *   発動までに確定し得るため、検出時に除くのは直ちに発動する経路だけにする。
 * - 先頭の敵: 元の使用が処理した対象は検出時点で固定されるため、検出時にいなければ除く。生存は
 *   最新の状態で見るため、発動直前にだけ確認する。
 */
export function unmetTriggerRequirement(
  needs: TriggerContextNeeds,
  triggerSkillUse: TriggerSkillUseRecord,
  ownerSide: Side,
  findUnit: (battleUnitId: BattleUnitId) => BattleUnit | undefined,
  checkpoint: CandidateDispatch | "ACTIVATION",
): UnmetTriggerRequirement | undefined {
  if (needs.has("SETTLED_SKILL_USE")) {
    const settlement = triggerSkillUse.settlement();
    if (settlement === "NONE") {
      return "TRIGGER_SKILL_USE_MISSING";
    }
    if (settlement === "UNSETTLED" && checkpoint !== "DEFERRED") {
      return "TRIGGER_SKILL_USE_UNSETTLED";
    }
  }
  if (needs.has("PRIMARY_TARGET")) {
    const id = triggerPrimaryTargetId(
      triggerSkillUse.processedTargetUnitIds(),
      ownerSide,
      findUnit,
    );
    const target = id === undefined ? undefined : findUnit(id);
    if (target === undefined || (checkpoint === "ACTIVATION" && isDefeated(target))) {
      return "TRIGGER_PRIMARY_TARGET_UNAVAILABLE";
    }
  }
  return undefined;
}
