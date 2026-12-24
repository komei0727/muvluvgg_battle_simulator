import type { BattleDefinitions } from "../../domain/battle/model/battle-definitions.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import * as charge from "../../domain/battle/resolution/action-charge-resolver.js";
import * as phase from "../../domain/battle/resolution/action-phase-resolver.js";
import * as removal from "../../domain/battle/resolution/action-reservation-removal-resolver.js";
import * as skillUse from "../../domain/battle/resolution/action-skill-use-resolver.js";
import * as wait from "../../domain/battle/resolution/action-wait-resolver.js";
import * as passive from "../../domain/battle/resolution/passive-activation-service.js";
import {
  createBattleResolutionInputs,
  type BattleResolutionInputs,
} from "../../domain/battle/triggering/battle-resolution-inputs.js";
import * as sequenceCounter from "../../domain/battle/triggering/effect-sequence-runtime-counter-matcher.js";
import * as memoryMatcher from "../../domain/battle/triggering/memory-trigger-matcher.js";
import * as passiveMatcher from "../../domain/battle/triggering/passive-trigger-matcher.js";
import * as effectCounter from "../../domain/battle/triggering/runtime-counter-effect-matcher.js";
import * as skillCounter from "../../domain/battle/triggering/runtime-counter-matcher.js";
import { createUnitBoard } from "../../domain/battle/triggering/unit-board.js";

/**
 * 集約を通さずに解決・照合を直接呼ぶテスト用の、本番と同名の入口。渡した盤面の全ユニットを
 * 出撃中の編成とみなして照合索引を組み立て、残りは本番の関数へそのまま渡す。
 */
export function indexedInputs(
  definitions: BattleDefinitions,
  units: readonly BattleUnit[],
): BattleResolutionInputs {
  return createBattleResolutionInputs(definitions, {
    ALLY: units.filter(({ side }) => side === "ALLY"),
    ENEMY: units.filter(({ side }) => side === "ENEMY"),
  });
}

/** 引数の`BattleResolutionInputs`を、索引の無い定義で渡せるようにする。 */
type WithPlainDefinitions<Args extends readonly unknown[]> = {
  [K in keyof Args]: Args[K] extends BattleResolutionInputs ? BattleDefinitions : Args[K];
};

export const resolveSkillUse = (
  ...[actor, skill, effective, reserved, units, definitions, ...rest]: WithPlainDefinitions<
    Parameters<typeof skillUse.resolveSkillUse>
  >
) =>
  skillUse.resolveSkillUse(
    actor,
    skill,
    effective,
    reserved,
    units,
    indexedInputs(definitions, units),
    ...rest,
  );

export const resolveChargeStart = (
  ...[actor, skill, effective, reserved, units, definitions, ...rest]: WithPlainDefinitions<
    Parameters<typeof charge.resolveChargeStart>
  >
) =>
  charge.resolveChargeStart(
    actor,
    skill,
    effective,
    reserved,
    units,
    indexedInputs(definitions, units),
    ...rest,
  );

export const resolveChargeRelease = (
  ...[actor, reserved, units, definitions, ...rest]: WithPlainDefinitions<
    Parameters<typeof charge.resolveChargeRelease>
  >
) =>
  charge.resolveChargeRelease(actor, reserved, units, indexedInputs(definitions, units), ...rest);

export const resolveWait = (
  ...[actor, reserved, reason, cost, units, definitions, ...rest]: WithPlainDefinitions<
    Parameters<typeof wait.resolveWait>
  >
) =>
  wait.resolveWait(
    actor,
    reserved,
    reason,
    cost,
    units,
    indexedInputs(definitions, units),
    ...rest,
  );

export const resolveActionPhase = (
  ...[allyUnits, enemyUnits, definitions, ...rest]: WithPlainDefinitions<
    Parameters<typeof phase.resolveActionPhase>
  >
) =>
  phase.resolveActionPhase(
    allyUnits,
    enemyUnits,
    indexedInputs(definitions, [...allyUnits, ...enemyUnits]),
    ...rest,
  );

type WithPlainContext<Context extends { readonly definitions: BattleResolutionInputs }> = Omit<
  Context,
  "definitions"
> & { readonly definitions: BattleDefinitions };

export const resolveReservationRemovals = (
  remaining: Parameters<typeof removal.resolveReservationRemovals>[0],
  units: readonly BattleUnit[],
  context: WithPlainContext<removal.ReservationRemovalContext>,
) =>
  removal.resolveReservationRemovals(remaining, units, {
    ...context,
    definitions: indexedInputs(context.definitions, units),
  });

export type PassiveActivationRuntimeContext =
  WithPlainContext<passive.PassiveActivationRuntimeContext>;

export class PassiveActivationRuntime extends passive.PassiveActivationRuntime {
  constructor(context: PassiveActivationRuntimeContext, initialUnits: readonly BattleUnit[]) {
    super(
      { ...context, definitions: indexedInputs(context.definitions, initialUnits) },
      initialUnits,
    );
  }
}

type UnindexedDefinitions = Pick<
  BattleDefinitions,
  "unitDefinitions" | "skillDefinitions" | "memoriesBySide"
>;

function inputsOf(
  definitions: Partial<UnindexedDefinitions>,
  units: readonly BattleUnit[],
): BattleResolutionInputs {
  return indexedInputs(
    {
      activeSkillsByUnit: new Map(),
      exSkillByUnit: new Map(),
      effectActions: new Map(),
      unitDefinitions: new Map(),
      skillDefinitions: new Map(),
      ...definitions,
    },
    units,
  );
}

export type PassiveTriggerMatchInput = Omit<
  passiveMatcher.PassiveTriggerMatchInput,
  "board" | "triggerIndexes"
> &
  Pick<BattleDefinitions, "skillDefinitions"> & { readonly units: readonly BattleUnit[] };

export const detectPassiveCandidates = ({
  units,
  skillDefinitions,
  ...input
}: PassiveTriggerMatchInput) =>
  passiveMatcher.detectPassiveCandidates({
    ...input,
    board: createUnitBoard(units),
    triggerIndexes: inputsOf({ unitDefinitions: input.unitDefinitions, skillDefinitions }, units)
      .triggerIndexes,
  });

export const detectMemoryCandidates = ({
  units,
  memoriesBySide,
  ...input
}: Omit<memoryMatcher.MemoryTriggerMatchInput, "board" | "triggerIndexes"> & {
  readonly units: readonly BattleUnit[];
  readonly memoriesBySide: BattleResolutionInputs["memoriesBySide"];
}) =>
  memoryMatcher.detectMemoryCandidates({
    ...input,
    board: createUnitBoard(units),
    // ユニットの定義はメモリーの照合に使わないため、盤面のユニットは索引へ渡さない。
    triggerIndexes: inputsOf({ memoriesBySide }, []).triggerIndexes,
  });

export const detectRuntimeCounterUpdates = ({
  event,
  units,
  ...definitions
}: Pick<skillCounter.RuntimeCounterMatchInput, "event"> &
  UnindexedDefinitions & { readonly units: readonly BattleUnit[] }) =>
  skillCounter.detectRuntimeCounterUpdates({
    event,
    board: createUnitBoard(units),
    inputs: inputsOf(definitions, units),
  });

export const matchEffectRuntimeCounterUpdates = (
  units: readonly BattleUnit[],
  event: Parameters<typeof effectCounter.matchEffectRuntimeCounterUpdates>[1],
) => effectCounter.matchEffectRuntimeCounterUpdates(createUnitBoard(units), event);

export const matchEffectSequenceRuntimeCounterUpdates = (
  active: Parameters<typeof sequenceCounter.matchEffectSequenceRuntimeCounterUpdates>[0],
  units: readonly BattleUnit[],
  event: Parameters<typeof sequenceCounter.matchEffectSequenceRuntimeCounterUpdates>[2],
) =>
  sequenceCounter.matchEffectSequenceRuntimeCounterUpdates(active, createUnitBoard(units), event);
