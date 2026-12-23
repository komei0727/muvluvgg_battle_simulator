import type { TriggerSkillUseRecord } from "../targeting/trigger-primary-target.js";
import type {
  EffectActionDefinitionId,
  SkillDefinitionId,
  UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { activationContextNeeds } from "../../catalog/definitions/trigger-context-needs.js";
import type { TriggerContextNeed } from "../../catalog/definitions/trigger-context-needs.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { isCoolingDown } from "../action/action-selection-policy.js";
import { isDefeated, isFrozen, isStunned, type BattleUnit } from "../model/battle-unit.js";
import type {
  CandidateSuppressionReason,
  PassiveIneligibilityReason,
} from "../model/candidate-diagnostics.js";
import { sortPassiveCandidates } from "./passive-candidate-order.js";
import type { PassiveCandidate, PassiveCandidateGroup } from "./passive-candidate.js";
import type { PassiveActivationGuard } from "./passive-activation-guard.js";
import { hasActivated } from "./passive-activation-guard.js";
import { evaluateTriggerCondition } from "./trigger-condition-evaluator.js";
import { evaluateSourceSelector, evaluateTargetSelector } from "./trigger-selector-evaluator.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";
import { matchesTriggerEventType } from "./trigger-event-matching.js";
import { findMissingTriggerContext, type CandidateDispatch } from "./trigger-requirements.js";

/** イベント種別・分類が一致したPSのうち、検出時に候補から外したもの。 */
export interface PassiveDetectionSuppression {
  readonly unit: BattleUnit;
  readonly skillDefinition: SkillDefinition;
  readonly reason: CandidateSuppressionReason;
  /** 除外より前に一致した発動条件。一致を調べる前に外した場合は持たない。 */
  readonly trigger?: TriggerDefinition;
  readonly missingContext?: TriggerContextNeed;
}

export interface PassiveTriggerMatchInput {
  readonly event: TriggerCandidateEvent;
  readonly units: readonly BattleUnit[];
  readonly unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
  readonly skillDefinitions: ReadonlyMap<SkillDefinitionId, SkillDefinition>;
  /** 解決内容が契機に求める情報（決定B27）を、参照先の効果定義までたどって求めるために使う。 */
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
  /** 候補診断が有効な戦闘だけが渡す。判定には関与しない。 */
  readonly onSuppressed?: (suppression: PassiveDetectionSuppression) => void;
}

/** 所有者の状態だけで決まる、PSを一切発動できない理由。 */
function ownerSuspension(owner: BattleUnit): "OWNER_DEFEATED" | "OWNER_CHARGING" | undefined {
  if (isDefeated(owner)) {
    return "OWNER_DEFEATED";
  }
  return owner.charge !== undefined ? "OWNER_CHARGING" : undefined;
}

/**
 * R-PS-03: 今発動できないPSは同時発動制限の選考に加えない。加えると枠を取り、
 * 発動直前確認で破棄されたときに発動できる下位の候補まで巻き添えで除外される。
 */
function ineligibilityOf(
  owner: BattleUnit,
  skill: SkillDefinition,
): PassiveIneligibilityReason | undefined {
  if (isStunned(owner)) {
    return "OWNER_STUNNED";
  }
  if (isFrozen(owner)) {
    return "OWNER_FROZEN";
  }
  if (owner.currentPp < skill.cost.amount) {
    return "INSUFFICIENT_PP";
  }
  return isCoolingDown(owner, skill.skillDefinitionId) ? "COOLING_DOWN" : undefined;
}

function findMatchingTrigger(
  skill: SkillDefinition,
  owner: BattleUnit,
  input: PassiveTriggerMatchInput,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): TriggerDefinition | undefined {
  const { event, units, unitDefinitions, resolutionPhase, turnNumber, triggerSkillUse } = input;
  return skill.triggers.find(
    (trigger) =>
      matchesTriggerEventType(trigger.eventType, event) &&
      trigger.category === event.category &&
      evaluateSourceSelector(trigger.sourceSelector, owner, event, unitsById) &&
      evaluateTargetSelector(trigger.targetSelector, owner, event, unitsById) &&
      evaluateTriggerCondition(trigger.condition, event, {
        owner,
        skillDefinitionId: skill.skillDefinitionId,
        getUnit: (id) => unitsById.get(id),
        units,
        unitDefinitions,
        triggerSkillUse,
        ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
        ...(turnNumber !== undefined ? { turnNumber } : {}),
      }),
  );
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
 * 候補にしない（R-PS-01 #5）。解決に必須の契機情報を得られないPSも、その契機に一致しなかった
 * ものとして候補にしない（決定A7-2）。ただし`firstTriggerOnly`のPSは最初の契機を使い切るため
 * `ineligible`付きで残す（R-PS-07）。返り値は`sortPassiveCandidates`により
 * R-PS-02/R-PS-08で順序付け済みで、入力の`units`配列順には依存しない。
 */
export function detectPassiveCandidates(input: PassiveTriggerMatchInput): PassiveCandidateGroup {
  const {
    event,
    units,
    unitDefinitions,
    skillDefinitions,
    effectActions,
    activationGuard,
    resolutionPhase,
    turnNumber,
    triggerSkillUse,
    dispatch,
    onSuppressed,
  } = input;
  const unitsById = new Map(units.map((unit) => [unit.battleUnitId, unit] as const));
  const candidates: PassiveCandidate[] = [];
  const suppress = (
    unit: BattleUnit,
    skill: SkillDefinition,
    reason: CandidateSuppressionReason,
    detail: Pick<PassiveDetectionSuppression, "trigger" | "missingContext"> = {},
  ): void => {
    if (onSuppressed !== undefined && declaresTriggerFor(skill, event)) {
      onSuppressed({ unit, skillDefinition: skill, reason, ...detail });
    }
  };

  for (const owner of units) {
    const suspension = ownerSuspension(owner);
    if (suspension !== undefined && onSuppressed === undefined) {
      continue;
    }
    const unitDefinition = unitDefinitions.get(owner.unitDefinitionId);
    if (unitDefinition === undefined) {
      if (suspension !== undefined) {
        // 診断が無効なら定義を引かずに飛ばす所有者のため、診断のためだけに止めない。
        continue;
      }
      throw new DomainValidationError(
        "unitDefinitions",
        `no UnitDefinition found for unitDefinitionId "${owner.unitDefinitionId}" (battleUnitId "${owner.battleUnitId}")`,
      );
    }
    unitDefinition.passiveSkillDefinitionIds.forEach((skillDefinitionId, definitionIndex) => {
      const skill = skillDefinitions.get(skillDefinitionId);
      if (suspension !== undefined) {
        if (skill !== undefined) {
          suppress(owner, skill, suspension);
        }
        return;
      }
      if (hasActivated(activationGuard, owner.battleUnitId, skillDefinitionId)) {
        if (skill !== undefined) {
          suppress(owner, skill, "ALREADY_ACTIVATED");
        }
        return;
      }
      if (skill === undefined) {
        throw new DomainValidationError(
          "skillDefinitions",
          `no SkillDefinition found for skillDefinitionId "${skillDefinitionId}"`,
        );
      }
      const ineligible = ineligibilityOf(owner, skill);
      // R-PS-07 `firstTriggerOnly`: 発動できなくても最初の一致は契機を使い切るため候補に残す。
      if (ineligible !== undefined && skill.traits.firstTriggerOnly !== true) {
        suppress(owner, skill, ineligible);
        return;
      }
      const trigger = findMatchingTrigger(skill, owner, input, unitsById);
      if (trigger === undefined) {
        suppress(owner, skill, "TRIGGER_NOT_MET");
        return;
      }
      const requirements = activationContextNeeds(skill.resolution, effectActions);
      const missingContext = findMissingTriggerContext(requirements, event, {
        getUnit: (id) => unitsById.get(id),
        triggerSkillUse,
        passive: { ownerSide: owner.side, stage: dispatch },
      });
      if (missingContext !== undefined) {
        suppress(owner, skill, "REQUIRED_CONTEXT_UNAVAILABLE", { trigger, missingContext });
        return;
      }
      // R-PS-07 `firstTriggerOnly`: 最初に一致した契機を発動判定へかけるため、発動条件は
      // 候補にした後の発動直前確認（R-PS-04）だけで評価し、不成立でもその契機を使い切る。
      if (
        skill.traits.firstTriggerOnly !== true &&
        !evaluateTriggerCondition(skill.activationCondition, event, {
          owner,
          skillDefinitionId: skill.skillDefinitionId,
          getUnit: (id) => unitsById.get(id),
          units,
          unitDefinitions,
          ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
          ...(turnNumber !== undefined ? { turnNumber } : {}),
          triggerSkillUse,
        })
      ) {
        suppress(owner, skill, "ACTIVATION_CONDITION_NOT_MET", { trigger });
        return;
      }
      candidates.push({
        unit: owner,
        skillDefinition: skill,
        trigger,
        definitionIndex,
        requirements,
        triggerSkillUse,
        ...(ineligible !== undefined ? { ineligible } : {}),
      });
    });
  }

  return sortPassiveCandidates(candidates);
}

/** 契機になり得ないイベントの不一致まで診断へ残すと、判断に関係した除外が埋もれるため絞る。 */
function declaresTriggerFor(skill: SkillDefinition, event: TriggerCandidateEvent): boolean {
  return skill.triggers.some(
    (trigger) =>
      trigger.category === event.category && matchesTriggerEventType(trigger.eventType, event),
  );
}
