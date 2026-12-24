import {
  findEventDefinition,
  type EventTargetCount,
} from "../../catalog/definitions/catalog-event-types.js";
import type { TriggerContextNeed } from "../../catalog/definitions/trigger-context-needs.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import {
  triggerPrimaryTargetId,
  type TriggerSkillUseRecord,
} from "../targeting/trigger-primary-target.js";
import { eventUnitIdOf } from "../targeting/trigger-event-payload.js";
import { resolveEventSource } from "./event-source.js";
import { mayHaveUnknownTargets, type TriggerCandidateEvent } from "./trigger-event.js";

/**
 * 候補検出後にどう発動するか。`IMMEDIATE`は検出の直後に発動処理へ進む経路（攻撃前の観測や、
 * 効果処理の外で起きたイベント）、`DEFERRED`は効果処理の終了まで保留する経路（R-ATM-01）。
 */
export type CandidateDispatch = "IMMEDIATE" | "DEFERRED";

/** 必須情報の有無を判定する時点の盤面と実績。検出時と発動直前で、それぞれの最新のものを渡す。 */
export interface TriggerRequirementContext {
  readonly getUnit: (battleUnitId: BattleUnitId) => BattleUnit | undefined;
  readonly triggerSkillUse?: TriggerSkillUseRecord | undefined;
  /** PSの所有者と判定の段階。元の使用の確定合計・先頭の敵はPSだけが参照できる。 */
  readonly passive?: {
    readonly ownerSide: Side;
    readonly stage: CandidateDispatch | "ACTIVATION";
  };
}

/**
 * 決定A7-2・B28: 発動に必須の契機情報のうち、得られない最初の1件。候補検出時と発動直前の両方から呼ぶ
 * — 検出後に盤面が変わるため、検出時の合否は使い回さない。
 *
 * 返した情報は「この経路では仕様上参照できない」ことを表し、呼び出し側はPS・メモリーの効果全体を
 * 不発にする。`undefined`ならすべて得られる。経路上必ず持つはずの情報が欠けている場合は、記録側の不具合を不発として隠さない
 * よう、整合性違反として止める。
 */
export function findMissingTriggerContext(
  needs: ReadonlySet<TriggerContextNeed>,
  event: TriggerCandidateEvent,
  context: TriggerRequirementContext,
): TriggerContextNeed | undefined {
  for (const need of needs) {
    if (!hasContext(need, event, context)) {
      return need;
    }
  }
  return undefined;
}

function hasContext(
  need: TriggerContextNeed,
  event: TriggerCandidateEvent,
  context: TriggerRequirementContext,
): boolean {
  switch (need) {
    case "SOURCE_UNIT":
      return hasSourceUnit(event, context);
    case "TARGETS":
      return hasTargets(event, context);
    case "SINGLE_TARGET":
      return hasSingleTarget(event, context);
    case "PRIMARY_TARGET":
      return hasSkillUse(event, context) && hasPrimaryTarget(context);
    case "SKILL_USE":
      return hasSkillUse(event, context);
    case "SETTLED_SKILL_USE":
      return hasSkillUse(event, context) && isSettledByActivation(context);
    case "TRANSFER_FROM":
      return context.getUnit(eventUnitIdOf(event, need)) !== undefined;
  }
}

/** 戦闘不能のユニットも盤面には残るため、戦闘不能を発生元の不在とは扱わない。 */
function hasSourceUnit(event: TriggerCandidateEvent, context: TriggerRequirementContext): boolean {
  if (event.sourceUnitId === undefined) {
    // 陣営・システムが発生元なら仕様上の不在。どれも無い記録はここで整合性違反になる。
    resolveEventSource(event, new Map());
    return false;
  }
  return context.getUnit(event.sourceUnitId) !== undefined;
}

/**
 * 選出結果が0体（空配列）の契機は対象が確定しているため、対象の概念が無い契機とは区別する。
 * 予備選出で未確定の対象が残る契機は、対象の全員を参照できない（決定B57・B58）。
 */
function hasTargets(event: TriggerCandidateEvent, context: TriggerRequirementContext): boolean {
  if (event.targetUnitIds === undefined) {
    const targets: readonly EventTargetCount[] =
      findEventDefinition(event.eventType)?.targets ?? [];
    if (!targets.includes("NONE")) {
      throw missingContext(event, "targetUnitIds", "a target list");
    }
    return false;
  }
  return (
    !mayHaveUnknownTargets(event) &&
    event.targetUnitIds.every((id) => context.getUnit(id) !== undefined)
  );
}

/** 1体に決まることは読込時に全経路で保証済みのため、複数体の記録は整合性違反とする。 */
function hasSingleTarget(
  event: TriggerCandidateEvent,
  context: TriggerRequirementContext,
): boolean {
  if (!hasTargets(event, context)) {
    return false;
  }
  if (event.targetUnitIds?.length !== 1) {
    throw missingContext(event, "targetUnitIds", "exactly one target");
  }
  return true;
}

function hasSkillUse(event: TriggerCandidateEvent, context: TriggerRequirementContext): boolean {
  if (context.triggerSkillUse?.skillUseId() !== undefined) {
    return true;
  }
  const skillUse = findEventDefinition(event.eventType)?.skillUse;
  if (skillUse !== "NONE" && skillUse !== "SOMETIMES") {
    throw missingContext(event, "skillUseId", "the skill use it belongs to");
  }
  return false;
}

/**
 * R-PS-04: 元の使用が処理した対象は検出時点で固定されるため、先頭の敵が検出時にいなければ
 * 後からも現れない。生存は最新の状態で見るため、発動直前にだけ確認する。
 */
function hasPrimaryTarget({
  getUnit,
  triggerSkillUse,
  passive,
}: TriggerRequirementContext): boolean {
  if (triggerSkillUse === undefined || passive === undefined) {
    return false;
  }
  const id = triggerPrimaryTargetId(
    triggerSkillUse.processedTargetUnitIds(),
    passive.ownerSide,
    getUnit,
  );
  const target = id === undefined ? undefined : getUnit(id);
  return target !== undefined && !(passive.stage === "ACTIVATION" && isDefeated(target));
}

/**
 * R-SKL-08: 元の使用のダメージ合計が、発動までに確定するか。保留する候補は発動までに確定し
 * 得るため、検出時に除くのは直ちに発動する経路だけにする。確定した0は満たしているとみなす。
 */
function isSettledByActivation({ triggerSkillUse, passive }: TriggerRequirementContext): boolean {
  return triggerSkillUse?.isSettled() === true || passive?.stage === "DEFERRED";
}

function missingContext(
  event: TriggerCandidateEvent,
  field: string,
  expected: string,
): DomainValidationError {
  return new DomainValidationError(
    `event.${field}`,
    `"${event.eventType}" must always carry ${expected}, but the recorded event does not`,
  );
}
