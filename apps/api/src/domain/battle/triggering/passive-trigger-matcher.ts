import type { TriggerSkillUseRecord } from "../targeting/trigger-primary-target.js";
import type {
  EffectActionDefinitionId,
  SkillDefinitionId,
  UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { isCoolingDown } from "../action/action-selection-policy.js";
import { isDefeated, isFrozen, isStunned, type BattleUnit } from "../model/battle-unit.js";
import { sortPassiveCandidates } from "./passive-candidate-order.js";
import type { PassiveCandidate, PassiveCandidateGroup } from "./passive-candidate.js";
import type { PassiveActivationGuard } from "./passive-activation-guard.js";
import { hasActivated } from "./passive-activation-guard.js";
import {
  triggerContextNeedsOf,
  unmetTriggerRequirement,
  type CandidateDispatch,
  type TriggerContextNeeds,
} from "./passive-trigger-requirements.js";
import { evaluateTriggerCondition } from "./trigger-condition-evaluator.js";
import { evaluateSourceSelector, evaluateTargetSelector } from "./trigger-selector-evaluator.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";
import { matchesTriggerEventType } from "./trigger-event-matching.js";

export interface PassiveTriggerMatchInput {
  readonly event: TriggerCandidateEvent;
  readonly units: readonly BattleUnit[];
  readonly unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
  readonly skillDefinitions: ReadonlyMap<SkillDefinitionId, SkillDefinition>;
  /** PSの解決内容が契機のどの情報を参照するかを、参照先の効果まで含めて求めるために使う。 */
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  readonly activationGuard: PassiveActivationGuard;
  /** R-PS-04: `event`が属するスキル使用の、検出時点までの実績。候補がそのまま引き継ぐ。 */
  readonly triggerSkillUse: TriggerSkillUseRecord;
  readonly dispatch: CandidateDispatch;
  /**
   * `RESOLUTION_PHASE`（Issue #144、TRIGGER_EXCLUSION_TIMING）が参照する、
   * 現在の解決スコープのroot/ancestorイベントが属するBattle/Turn phase。
   * 呼び出し側（`PassiveActivationRuntime`等）が1解決スコープにつき1回だけ
   * 決める。行動中など通常の解決スコープでは`undefined`。
   */
  readonly resolutionPhase?: ResolutionPhase;
  /**
   * `TURN_NUMBER`（RES-004、Issue #171）が参照する現在のターン番号。省略時は
   * `TURN_NUMBER`を参照するtrigger/activationConditionの評価が明確なエラーに
   * なる（`evaluateTriggerCondition`の既存契約と同じ）。`units`（`ALIVE_UNIT_COUNT`
   * が生存数を数える母集団）は本関数の引数`units`をそのまま`evaluateTriggerCondition`
   * へ渡すため、専用フィールドを持たない。
   */
  readonly turnNumber?: number;
}

interface MatchedTrigger {
  readonly trigger: TriggerDefinition;
  readonly contextNeeds: TriggerContextNeeds;
}

/**
 * 必要な契機情報が欠ける契機は、条件の成否に関わらず候補にしない（一致した契機として扱わない
 * ため、`firstTriggerOnly`の最初の一致も使い切らない）。
 */
function findMatchingTrigger(
  skill: SkillDefinition,
  owner: BattleUnit,
  input: PassiveTriggerMatchInput,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): MatchedTrigger | undefined {
  const {
    event,
    units,
    unitDefinitions,
    effectActions,
    resolutionPhase,
    turnNumber,
    triggerSkillUse,
    dispatch,
  } = input;
  const getUnit = (id: BattleUnitId) => unitsById.get(id);
  for (const trigger of skill.triggers) {
    if (
      !matchesTriggerEventType(trigger.eventType, event.eventType) ||
      trigger.category !== event.category ||
      !evaluateSourceSelector(trigger.sourceSelector, owner, event, unitsById) ||
      !evaluateTargetSelector(trigger.targetSelector, owner, event, unitsById)
    ) {
      continue;
    }
    const contextNeeds = triggerContextNeedsOf(skill, trigger, effectActions);
    if (
      unmetTriggerRequirement(contextNeeds, triggerSkillUse, owner.side, getUnit, dispatch) ===
        undefined &&
      evaluateTriggerCondition(trigger.condition, event, {
        owner,
        skillDefinitionId: skill.skillDefinitionId,
        getUnit,
        units,
        unitDefinitions,
        triggerSkillUse,
        ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
        ...(turnNumber !== undefined ? { turnNumber } : {}),
      })
    ) {
      return { trigger, contextNeeds };
    }
  }
  return undefined;
}

/**
 * R-PS-01「発動タイミング照合」: Domain Eventへ、戦闘可能な全ユニットが持つPSの
 * `TriggerDefinition`を照合し、条件を満たしたものを同じイベントの候補グループに
 * する。`eventType`ごとの分岐を持たず、`TriggerDefinition`が宣言する値と
 * `event.eventType`/`category`の一致だけで判定する。
 *
 * `08_ドメインイベント.md`「候補抽出」#1・#2・#4を実装する（#5「同時発動制限」は
 * #21のスコープ）。`SkillDefinition.activationCondition`（「Skill使用可否」、
 * `05_ドメインモデル.md`のSkillDefinition表）も`trigger.condition`と同じ評価器で
 * 満たされている場合だけ候補にする。クールタイム中・PP不足・気絶／凍結中のPSも
 * 候補にしない（R-PS-01 #5）。ただし`firstTriggerOnly`のPSは最初の契機を使い切るため
 * `ineligible`付きで残す（R-PS-07）。返り値は`sortPassiveCandidates`により
 * R-PS-02/R-PS-08で順序付け済みで、入力の`units`配列順には依存しない。
 */
export function detectPassiveCandidates(input: PassiveTriggerMatchInput): PassiveCandidateGroup {
  const {
    event,
    units,
    unitDefinitions,
    skillDefinitions,
    activationGuard,
    resolutionPhase,
    turnNumber,
    triggerSkillUse,
  } = input;
  const unitsById = new Map(units.map((unit) => [unit.battleUnitId, unit] as const));
  const candidates: PassiveCandidate[] = [];

  for (const owner of units) {
    if (isDefeated(owner) || owner.charge !== undefined) {
      continue;
    }
    // R-PS-03: 今発動できないPSは同時発動制限の選考に加えない。加えると枠を取り、
    // 発動直前確認で破棄されたときに発動できる下位の候補まで巻き添えで除外される。
    const ownerIncapacitated = isStunned(owner) || isFrozen(owner);
    const unitDefinition = unitDefinitions.get(owner.unitDefinitionId);
    if (unitDefinition === undefined) {
      throw new DomainValidationError(
        "unitDefinitions",
        `no UnitDefinition found for unitDefinitionId "${owner.unitDefinitionId}" (battleUnitId "${owner.battleUnitId}")`,
      );
    }
    unitDefinition.passiveSkillDefinitionIds.forEach((skillDefinitionId, definitionIndex) => {
      if (hasActivated(activationGuard, owner.battleUnitId, skillDefinitionId)) {
        return;
      }
      const skill = skillDefinitions.get(skillDefinitionId);
      if (skill === undefined) {
        throw new DomainValidationError(
          "skillDefinitions",
          `no SkillDefinition found for skillDefinitionId "${skillDefinitionId}"`,
        );
      }
      const ineligible =
        ownerIncapacitated ||
        owner.currentPp < skill.cost.amount ||
        isCoolingDown(owner, skillDefinitionId);
      // R-PS-07 `firstTriggerOnly`: 発動できなくても最初の一致は契機を使い切るため候補に残す。
      if (ineligible && skill.traits.firstTriggerOnly !== true) {
        return;
      }
      const matched = findMatchingTrigger(skill, owner, input, unitsById);
      // R-PS-07 `firstTriggerOnly`: 最初に一致した契機を発動判定へかけるため、発動条件は
      // 候補にした後の発動直前確認（R-PS-04）だけで評価し、不成立でもその契機を使い切る。
      if (
        matched !== undefined &&
        (skill.traits.firstTriggerOnly === true ||
          evaluateTriggerCondition(skill.activationCondition, event, {
            owner,
            skillDefinitionId: skill.skillDefinitionId,
            getUnit: (id) => unitsById.get(id),
            units,
            unitDefinitions,
            ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
            ...(turnNumber !== undefined ? { turnNumber } : {}),
            triggerSkillUse,
          }))
      ) {
        candidates.push({
          unit: owner,
          skillDefinition: skill,
          trigger: matched.trigger,
          definitionIndex,
          triggerSkillUse,
          contextNeeds: matched.contextNeeds,
          ...(ineligible ? { ineligible: true as const } : {}),
        });
      }
    });
  }

  return sortPassiveCandidates(candidates);
}
