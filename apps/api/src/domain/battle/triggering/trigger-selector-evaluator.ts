import {
  allowsSelfWithoutUnit,
  type TriggerOwnerKind,
} from "../../catalog/definitions/catalog-event-types.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { opponentOf, type Side } from "../../shared/side.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { resolveEventSource, type EventSource } from "./event-source.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";

export type EventSelector = TriggerDefinition["sourceSelector"];

function rejectEffectOwner(
  selector: EventSelector,
  path: string,
): asserts selector is Exclude<EventSelector, "EFFECT_OWNER"> {
  if (selector === "EFFECT_OWNER") {
    throw new DomainValidationError(
      path,
      'selector "EFFECT_OWNER" is not supported by this basic PassiveTriggerMatcher (requires AppliedEffect ownership, M7 scope)',
    );
  }
}

/**
 * `OTHER_ALLY`は「所有者自身を除く味方」であり、所有ユニットを持たないMemory
 * （R-MEM-04）からは意味を持たない。`ALLY`へ暗黙に丸めると原文が除いた自己発動を
 * 静かに復活させるため、`EFFECT_OWNER`と同じく明示的に隔離する。
 */
function rejectOtherAllyForMemory(
  selector: Exclude<EventSelector, "EFFECT_OWNER">,
  path: string,
): asserts selector is Exclude<EventSelector, "EFFECT_OWNER" | "OTHER_ALLY"> {
  if (selector === "OTHER_ALLY") {
    throw new DomainValidationError(
      path,
      'selector "OTHER_ALLY" is not supported for Memory triggers (a Memory has no owner BattleUnit to exclude, R-MEM-04)',
    );
  }
}

/**
 * 対象の概念が無いイベントで、`targetSelector: SELF`を成立させるか。「自身のターン開始時」
 * 「味方のPS解決後、自身に」のように書かれる契機だけを、イベント定義表が契機の種類別に許す。
 * 選出の結果0体だったイベント（空配列）は対象が確定しているため、`SELF`も成立しない。
 */
function isSelfWithoutTarget(event: TriggerCandidateEvent, owner: TriggerOwnerKind): boolean {
  return (
    event.targetUnitIds === undefined && allowsSelfWithoutUnit(event.eventType, "TARGET", owner)
  );
}

function subjectOf(source: EventSource): RelationSubject {
  return source.kind === "UNIT"
    ? source
    : { side: source.kind === "SIDE" ? source.side : undefined };
}

/** 契機に関わるユニット（または陣営だけの発生源）と、判定の基準になる所有者。 */
export interface RelationSubject {
  readonly unitId?: BattleUnitId | undefined;
  readonly side: Side | undefined;
}

/**
 * 所有者から見た関係。`ALLY`は本人を含み、`OTHER_ALLY`は本人以外のユニットを必須とする
 * （陣営だけの発生源は「他の味方」のユニットではない）。所有ユニットを持たないメモリーの
 * `SELF`・`OTHER_ALLY`は、呼び出し側と読込時の検査が除く。
 */
export function matchesRelation(
  relation: "SELF" | "ALLY" | "OTHER_ALLY" | "ENEMY",
  subject: RelationSubject,
  owner: RelationSubject,
): boolean {
  switch (relation) {
    case "SELF":
      return subject.unitId !== undefined && subject.unitId === owner.unitId;
    case "ALLY":
      return subject.side === owner.side;
    case "OTHER_ALLY":
      return (
        subject.unitId !== undefined &&
        subject.unitId !== owner.unitId &&
        subject.side === owner.side
      );
    case "ENEMY":
      return subject.side !== undefined && subject.side !== owner.side;
  }
}

/**
 * R-PS-01「発生源...をConditionDefinitionで評価する」のうち`sourceSelector`部分。
 * `ALLY`/`ENEMY`はPS所有者自身を含む・含まないの区別を持たず、`resolveEventSource`
 * が確定した発生源の陣営と所有者の`side`を比較する（自分自身か否かは`SELF`が担う）。
 *
 * `OTHER_ALLY`は`ALLY`から所有者自身を除く。「他の味方が〜した際に発動」を`ALLY`で
 * 表すと、所有者自身の行動が自分のPSを呼んでしまい、原文が明示的に除いている
 * 自己発動が起きる。`ALLY`と違い**解決可能な`sourceUnitId`を必須**にする —
 * 「他の味方」は所有者以外の味方BattleUnitを指す語彙であり、`sourceSide`だけを持つ
 * Memory由来イベントのように発生源のBattleUnitが存在しないものは、陣営が一致しても
 * 「他の味方が」した事象ではない（`sourceSide`側だけで判定すると
 * `undefined !== owner.battleUnitId`が常に成立し、そのまま誤発動する）。
 */
export function evaluateSourceSelector(
  selector: EventSelector,
  owner: BattleUnit,
  event: TriggerCandidateEvent,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): boolean {
  rejectEffectOwner(selector, "trigger.sourceSelector");
  if (selector === "ANY") {
    return true;
  }
  const source = resolveEventSource(event, unitsById);
  if (selector === "SELF" && source.kind === "SYSTEM") {
    return allowsSelfWithoutUnit(event.eventType, "SOURCE", "UNIT");
  }
  if (selector === "OTHER_ALLY" && source.kind === "UNIT" && !unitsById.has(source.unitId)) {
    return false;
  }
  return matchesRelation(selector, subjectOf(source), {
    unitId: owner.battleUnitId,
    side: owner.side,
  });
}

/**
 * R-MEM-01 #3の`sourceSelector`部分（`evaluateSourceSelector`のMemory版）。
 * Memoryは所有ユニットを持たず、R-MEM-04「使用者はMemoryを指定した陣営を
 * source side とする」ため、視点は`memorySide`（そのMemoryを編成に指定した陣営）
 * になる。
 *
 * - `SELF`: 「自身」に相当するBattleUnitが存在しないため、`BattleStarted`/
 *   `TurnStarted`のようにシステム発生で、イベント定義表がメモリーの`SELF`を許す
 *   イベントのときだけ成立させる。production
 *   Catalogの戦闘開始時Memoryはこの著者慣習（`sourceSelector: SELF`）で書かれて
 *   いる。特定ユニット起因のイベントに対しては「自身」が存在しないため不成立。
 * - `ALLY`/`ENEMY`: 発生源の陣営を`memorySide`と比較する（PS側の`owner.side`が
 *   `memorySide`へ置き換わるだけ）。
 */
export function evaluateMemorySourceSelector(
  selector: EventSelector,
  memorySide: Side,
  event: TriggerCandidateEvent,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): boolean {
  rejectEffectOwner(selector, "trigger.sourceSelector");
  rejectOtherAllyForMemory(selector, "trigger.sourceSelector");
  if (selector === "ANY") {
    return true;
  }
  const source = resolveEventSource(event, unitsById);
  if (selector === "SELF") {
    return source.kind === "SYSTEM" && allowsSelfWithoutUnit(event.eventType, "SOURCE", "MEMORY");
  }
  return matchesRelation(selector, subjectOf(source), { side: memorySide });
}

/**
 * 予備選出で未確定の指定のうち、`side`のユニットを`count`体以上対象にすると確実に言えるものが
 * あるか。別々の指定は同じユニットを選び得るため、指定をまたいで体数を足さない（決定B60）。
 */
function certainlyTargets(event: TriggerCandidateEvent, side: Side, count: number): boolean {
  return (event.undeterminedTargets ?? []).some(
    ({ allyCount, enemyCount }) => (side === "ALLY" ? allyCount : enemyCount).minimum >= count,
  );
}

function matchesSideSelector(
  selector: "ALLY" | "ENEMY",
  viewpoint: Side,
  event: TriggerCandidateEvent,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): boolean {
  const side = selector === "ALLY" ? viewpoint : opponentOf(viewpoint);
  return (
    (event.targetUnitIds ?? []).some((id) => unitsById.get(id)?.side === side) ||
    certainlyTargets(event, side, 1)
  );
}

/** 上記`evaluateMemorySourceSelector`と対になる`targetSelector`版。 */
export function evaluateMemoryTargetSelector(
  selector: EventSelector,
  memorySide: Side,
  event: TriggerCandidateEvent,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): boolean {
  rejectEffectOwner(selector, "trigger.targetSelector");
  rejectOtherAllyForMemory(selector, "trigger.targetSelector");
  if (selector === "ANY") {
    return true;
  }
  if (selector === "SELF") {
    return isSelfWithoutTarget(event, "MEMORY");
  }
  return matchesSideSelector(selector, memorySide, event, unitsById);
}

/**
 * R-PS-01「...対象...をConditionDefinitionで評価する」のうち`targetSelector`部分。
 * 対象は複数持ちうるため、いずれか1件が条件を満たせば候補にする。
 * `OTHER_ALLY`は`sourceSelector`側と同じく、味方のうち所有者自身を除く。
 */
export function evaluateTargetSelector(
  selector: EventSelector,
  owner: BattleUnit,
  event: TriggerCandidateEvent,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): boolean {
  rejectEffectOwner(selector, "trigger.targetSelector");
  if (selector === "ANY") {
    return true;
  }
  const targetUnitIds = event.targetUnitIds ?? [];
  switch (selector) {
    case "SELF":
      // 未確定の対象が所有者自身かは、体数だけでは言えない。
      return isSelfWithoutTarget(event, "UNIT") || targetUnitIds.includes(owner.battleUnitId);
    case "OTHER_ALLY":
      return (
        targetUnitIds.some(
          (id) => id !== owner.battleUnitId && unitsById.get(id)?.side === owner.side,
        ) || certainlyTargets(event, owner.side, 2)
      );
    case "ALLY":
    case "ENEMY":
      return matchesSideSelector(selector, owner.side, event, unitsById);
  }
}
