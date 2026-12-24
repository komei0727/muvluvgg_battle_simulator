import { applyMarker } from "../../domain/battle/effects/marker-apply-service.js";
import type { BattleDomainEvent } from "../../domain/battle/events/domain-event.js";
import type { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import {
  effectKindKeyFromDefinitionId,
  type AppliedEffect,
} from "../../domain/battle/model/applied-effect.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { markerHoldingsOf } from "../../domain/battle/model/marker-holdings.js";
import { applyEffectActionGroups } from "../../domain/battle/resolution/effect-action-group-resolver.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition.js";
import { createEffectInstanceId } from "../../domain/shared/event-ids.js";
import { contextFor, seedRecorder, singleActionStep, unit } from "./effect-sequence-plan.js";
import { testMarker } from "./markers.js";

/**
 * 解除・付与成功・付与拒否の公開契約（決定一覧 B177・B181・B182）が3モードで共用する
 * イベント列。手書きのpayloadではなく実際の付与・解除処理に記録させるため、記録側の
 * 転記漏れも公開schemaとの照合で見つかる。
 */
const TARGET_ID = "enemy:1";
const MARKER_ID = "MARKER_LOG";

/** 解除の途中で割り込むPSの代わり。除去の記録ごとに1回呼ばれる。 */
type Reaction = (
  removed: Extract<BattleDomainEvent, { eventType: "MarkerRemoved" }>,
  units: readonly BattleUnit[],
  recorder: EventRecorder,
) => readonly BattleUnit[];

function runOnTarget(
  definition: EffectActionDefinition,
  target: BattleUnit,
  react?: Reaction,
): readonly BattleDomainEvent[] {
  const actor = unit("ally:1", "ALLY");
  const { recorder, rootEventId } = seedRecorder();
  applyEffectActionGroups(
    {
      stealthConsumptions: [],
      steps: [singleActionStep(0, true, target.battleUnitId, definition.effectActionDefinitionId)],
      targetUnitIds: [target.battleUnitId],
      resolvedBindings: new Map(),
    },
    [actor, target],
    contextFor(
      actor,
      new Map([[definition.effectActionDefinitionId, definition]]),
      recorder,
      rootEventId,
      react !== undefined
        ? (event, units) =>
            event.eventType === "MarkerRemoved" ? react(event, units, recorder) : units
        : undefined,
    ),
  );
  return recorder.getEvents();
}

const CONTINUOUS_DAMAGE_KINDS = ["BURN", "POISON", "FIXED"] as const;
type LoggedContinuousDamageKind = (typeof CONTINUOUS_DAMAGE_KINDS)[number];

function continuousDamage(kind: LoggedContinuousDamageKind): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: `ACT_LOG_${kind}`,
      kind: "APPLY_CONTINUOUS_DAMAGE",
      payload: {
        continuousDamageKind: kind,
        damageType: "PHYSICAL",
        formula:
          kind === "POISON"
            ? { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 }
            : {
                kind: "STAT_RATIO",
                source: { kind: "SKILL_SOURCE" },
                stat: "ATTACK",
                ratio: 0.1,
              },
        timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
        duration: { dispellable: true, timeLimit: { unit: "ACTION", count: 2 } },
      },
    },
    "effectAction",
  );
}

function debuffImmunity(owner: BattleUnit): AppliedEffect {
  const effectActionDefinitionId = createEffectActionDefinitionId("ACT_LOG_IMMUNITY");
  return {
    effectInstanceId: createEffectInstanceId("B_1:effect:immunity"),
    effectActionDefinitionId,
    kindKey: effectKindKeyFromDefinitionId(effectActionDefinitionId),
    categories: ["BUFF"],
    duplicate: true,
    sourceUnitId: owner.battleUnitId,
    targetUnitId: owner.battleUnitId,
    magnitude: 0,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 0,
    immunity: { categories: ["DEBUFF"], maxBlocks: null, blockedCount: 0 },
  };
}

export interface EffectLogCase {
  readonly name: string;
  /** 検証対象の公開イベント種別。1つのイベント列にちょうど1件ある。 */
  readonly type: "EFFECT_APPLIED" | "EFFECT_APPLICATION_REJECTED" | "EFFECT_ACTION_COMPLETED";
  readonly events: readonly BattleDomainEvent[];
  /** 対象イベントの`details`が必ず持つ値。 */
  readonly expected: Readonly<Record<string, unknown>>;
}

/** 炎上・毒・固定継続ダメージの付与成功と、免疫による拒否の6例。 */
export function continuousDamageLogCases(): readonly EffectLogCase[] {
  return CONTINUOUS_DAMAGE_KINDS.flatMap((kind) => {
    const target = unit(TARGET_ID, "ENEMY");
    const expected = {
      effectKind: "APPLY_CONTINUOUS_DAMAGE",
      // 炎上・毒は状態異常でもある。固定継続ダメージは弱体だけ（R-STS-01）。
      categories: kind === "FIXED" ? ["DEBUFF"] : ["DEBUFF", "STATUS"],
      continuousDamageKind: kind,
    };
    return [
      {
        name: `${kind} applied`,
        type: "EFFECT_APPLIED",
        events: runOnTarget(continuousDamage(kind), target),
        expected,
      },
      {
        name: `${kind} rejected`,
        type: "EFFECT_APPLICATION_REJECTED",
        events: runOnTarget(continuousDamage(kind), {
          ...target,
          appliedEffects: [debuffImmunity(target)],
        }),
        expected,
      },
    ] satisfies EffectLogCase[];
  });
}

/** 通常解除・途中の再付与・未所持・所持したままの戦闘不能の4例。 */
export function markerRemovalLogCases(): readonly EffectLogCase[] {
  const markerId = createMarkerId(MARKER_ID);
  const base = unit(TARGET_ID, "ENEMY");
  const holding: BattleUnit = {
    ...base,
    markers: markerHoldingsOf([
      testMarker(base, MARKER_ID, { markerInstanceId: "MI_1" }),
      testMarker(base, MARKER_ID, { markerInstanceId: "MI_2" }),
    ]),
  };
  const removal = (count?: number): EffectActionDefinition =>
    createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_LOG_REMOVE",
        kind: "REMOVE_MARKER",
        payload: { markerId: MARKER_ID, ...(count !== undefined ? { count } : {}) },
      },
      "effectAction",
    );
  const regrant: Reaction = (event, units, recorder) =>
    applyMarker(
      {
        recorder,
        turnNumber: event.turnNumber,
        cycleNumber: event.cycleNumber,
        resolutionScopeId: event.resolutionScopeId,
        rootEventId: event.rootEventId,
      },
      units,
      {
        markerId,
        sourceUnitId: base.battleUnitId,
        targetUnitId: base.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: { dispellable: true, linkedEffectGroupId: null },
      },
      event.eventId,
    ).units;
  const totals = (before: number, after: number, removedStackCount: number) => ({
    effectActionKind: "REMOVE_MARKER",
    markerId: MARKER_ID,
    totalStackBefore: before,
    totalStackAfter: after,
    stackDelta: after - before,
    removedStackCount,
  });
  const type = "EFFECT_ACTION_COMPLETED";
  return [
    {
      name: "marker removed",
      type,
      events: runOnTarget(removal(), holding),
      expected: { resultKind: "APPLIED", ...totals(2, 0, 2) },
    },
    {
      name: "marker granted again during the removal",
      type,
      events: runOnTarget(removal(1), holding, regrant),
      expected: { resultKind: "APPLIED", ...totals(2, 2, 1) },
    },
    {
      name: "marker not held",
      type,
      events: runOnTarget(removal(), base),
      expected: { resultKind: "SKIPPED", ...totals(0, 0, 0) },
    },
    {
      name: "defeated target still holding the marker",
      type,
      events: runOnTarget(removal(), { ...holding, currentHp: 0 }),
      expected: { resultKind: "SKIPPED", ...totals(2, 2, 0) },
    },
  ];
}
