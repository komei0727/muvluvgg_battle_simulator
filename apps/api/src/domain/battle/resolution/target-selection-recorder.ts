import { consumeAttractionSteps } from "../effects/attraction-effect-service.js";
import { driveCascadeSteps, expireEffectsSteps } from "../effects/duration-expiry-service.js";
import type {
  LinkedGroupCascadeContext,
  LinkedGroupCascadeStep,
} from "../effects/linked-group-cascade.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { TargetSelectionOwner } from "../events/domain-event.js";
import type { TargetConfirmation } from "../skill/skill-resolution-service.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";

/** 対象を確定した効果列と、その使用者。メモリーは使用者の代わりに陣営を持つ（R-MEM-04）。 */
export interface TargetSelectionSource {
  readonly owner: TargetSelectionOwner;
  readonly envelope: { readonly sourceUnitId?: BattleUnitId; readonly sourceSide?: Side };
}

export interface TargetSelectionRecord {
  readonly units: readonly BattleUnit[];
  readonly targetsSelectedEventId: DomainEventId;
  /** 誘引の消費とステルスの失効まで含めた最後のイベント。 */
  readonly lastEventId: DomainEventId;
}

/**
 * R-ATM-02 #1: 本確定で新しく決まった対象を`TargetsSelected`へ記録し、続けて選択が消費した
 * 誘引（R-TGT-14）を1回分減らし、ステルス（R-TGT-08）を失効させる。通常・解放・PS・メモリーと、遅れて評価する束縛が共用する。
 *
 * 選択を先に記録するのは、失効に反応するPS・メモリーより前に、その原因をログへ残すため。
 * `TargetsSelected`は観測専用なので通知せず、失効だけを1件ずつ呼び出し側へ渡す。反応を解決した
 * 盤面を`next(units)`で受け取ってから次の失効へ進む。
 */
export function* confirmTargetSelectionSteps(
  context: LinkedGroupCascadeContext,
  { owner, envelope }: TargetSelectionSource,
  units: readonly BattleUnit[],
  confirmation: TargetConfirmation,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, TargetSelectionRecord, readonly BattleUnit[] | undefined> {
  const { bindings, attacks, targetUnitIds, stealthConsumptions, attractionConsumption } =
    confirmation;
  const targetsSelected = context.recorder.record({
    eventType: "TargetsSelected",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    ...envelope,
    targetUnitIds,
    payload: { ...owner, bindings, attacks },
  });
  const attraction = yield* consumeAttractionSteps(
    context,
    units,
    attractionConsumption,
    targetsSelected.eventId,
  );
  const expiry = yield* expireEffectsSteps(
    context,
    attraction.units,
    stealthConsumptions.map((consumption) => ({ ...consumption, reason: "CONSUMPTION" as const })),
    effectActions,
    attraction.lastEventId,
  );
  return { ...expiry, targetsSelectedEventId: targetsSelected.eventId };
}

/** `confirmTargetSelectionSteps`を、失効への反応を`context`のcallbackで解決しながら進める。 */
export function confirmTargetSelection(
  context: LinkedGroupCascadeContext,
  source: TargetSelectionSource,
  units: readonly BattleUnit[],
  confirmation: TargetConfirmation,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): TargetSelectionRecord {
  return driveCascadeSteps(
    context,
    confirmTargetSelectionSteps(context, source, units, confirmation, effectActions, parentEventId),
  );
}
