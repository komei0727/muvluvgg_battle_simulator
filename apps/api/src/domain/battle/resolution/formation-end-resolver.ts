import { withExerciseResolution } from "../effects/break-resolution-service.js";
import { driveCascadeSteps } from "../effects/duration-expiry-service.js";
import {
  formationEndRemovalSeeds,
  wipedFormationMemorySeeds,
} from "../effects/formation-end-removal.js";
import { planGroupRemovals, removeGroupMembersSteps } from "../effects/linked-group-cascade.js";
import type { EventRecorder } from "../events/event-recorder.js";
import { isDefeated, withdrawUnit, type BattleUnit } from "../model/battle-unit.js";
import type { CombinedExerciseStage } from "../model/combined-exercise-stages.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { DomainEventId, ResolutionScopeId } from "../../shared/event-ids.js";
import type { Side } from "../../shared/side.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";

export interface FormationEndContext {
  readonly recorder: EventRecorder;
  readonly exercise: ExerciseRuntime;
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
}

/**
 * R-CEX-04 #3・R-CEX-05: 味方の編成の終了処理。ターン終了処理とは別の解決スコープで
 * `FormationEnded`を発行し、生存者を撤退させ、その編成が敵へ付けた効果・Markerを解除して敵の
 * 能力値を再計算する。
 *
 * ここで記録するイベントには、PS・メモリーもカウンターも反応しない（R-CEX-05 #9）。そのため
 * 連鎖へ渡す先を持たせず、マーカー減少の通知も作らない。
 */
export function resolveFormationEnd(
  context: FormationEndContext,
  units: readonly BattleUnit[],
  stage: CombinedExerciseStage,
): readonly BattleUnit[] {
  const { recorder, exercise, effectActions } = context;
  const isMember = (unit: BattleUnit): boolean =>
    unit.side === "ALLY" && unit.formationNumber === stage.formationNumber;
  const members = units.filter(isMember);
  const withdrawnUnitIds = members
    .filter((unit) => !isDefeated(unit))
    .map((unit) => unit.battleUnitId);

  const resolutionScopeId = recorder.nextResolutionScopeId();
  const ended = recorder.record({
    eventType: "FormationEnded",
    category: "FACT",
    turnNumber: stage.endTurn,
    cycleNumber: 0,
    resolutionScopeId,
    payload: {
      formationNumber: stage.formationNumber,
      endReason: stage.endReason,
      startTurn: stage.startTurn,
      endTurn: stage.endTurn,
      score: stage.score,
      withdrawnUnitIds,
    },
    ...(withdrawnUnitIds.length > 0
      ? {
          stateDelta: {
            units: Object.fromEntries(
              withdrawnUnitIds.map((id) => [
                id,
                { combatStatus: { before: "ACTIVE" as const, after: "WITHDRAWN" as const } },
              ]),
            ),
          },
        }
      : {}),
  });

  // 連動する相手は撤退を反映する前の盤面で集める — 撤退したユニットは以後の連動から外れるため、
  // 先に反映すると、解除した親に連動する子だけが撤退した側へ取り残される（R-CEX-05 #5）。
  const removals = planGroupRemovals(
    units,
    formationEndRemovalSeeds(units, new Set(members.map((unit) => unit.battleUnitId))),
  );
  const removalContext = withExerciseResolution(
    {
      recorder,
      turnNumber: stage.endTurn,
      cycleNumber: 0,
      resolutionScopeId,
      rootEventId: ended.eventId,
    },
    exercise,
    effectActions,
  );
  return driveCascadeSteps(
    removalContext,
    removeGroupMembersSteps(
      removalContext,
      units.map((unit) => (isMember(unit) ? withdrawUnit(unit) : unit)),
      removals,
      effectActions,
      ended.eventId,
      "EffectExpired",
    ),
  ).units;
}

/** 総力戦で編成の全滅を確定させた、ターン終了処理の解決スコープ。 */
export interface WipedFormationContext {
  readonly recorder: EventRecorder;
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  readonly turnNumber: number;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly turnCompletedEventId: DomainEventId;
}

/**
 * R-TWR-05 #5: 総力戦で全滅した編成のメモリーが相手陣営へ付けた効果・Markerを、次の編成が
 * 出撃する前に解除し、相手の能力値を再計算する。総力戦には`FormationEnded`が無いため、
 * ターン終了処理のスコープに`TurnCompleted`の子として続ける。
 *
 * `resolveFormationEnd`と同じく観測専用とし、連鎖へ渡す先を持たせない。
 */
export function removeWipedFormationMemoryEffects(
  context: WipedFormationContext,
  units: readonly BattleUnit[],
  wipedSides: readonly Side[],
): readonly BattleUnit[] {
  const { recorder, effectActions, turnNumber, resolutionScopeId, rootEventId } = context;
  const removalContext = withExerciseResolution(
    { recorder, turnNumber, cycleNumber: 0, resolutionScopeId, rootEventId },
    undefined,
    effectActions,
  );
  return driveCascadeSteps(
    removalContext,
    removeGroupMembersSteps(
      removalContext,
      units,
      planGroupRemovals(units, wipedFormationMemorySeeds(units, wipedSides)),
      effectActions,
      context.turnCompletedEventId,
      "EffectExpired",
    ),
  ).units;
}
