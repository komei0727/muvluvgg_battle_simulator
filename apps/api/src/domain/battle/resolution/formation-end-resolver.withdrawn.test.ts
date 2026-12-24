import { describe, expect, it } from "vitest";
import { findEffectsMatchingExpirationCondition } from "./effect-expiration-condition-service.js";
import {
  findEffectsRemovedOnSourceDefeat,
  findMarkersRemovedOnSourceDefeat,
} from "./marker-source-defeat-service.js";
import { createActionQueue } from "../action/action-queue.js";
import { shieldDecayHolders } from "../combat/shield-policy.js";
import {
  isDefeated,
  isDefeatedOrBreakPending,
  isWithdrawn,
  withdrawUnit,
  type BattleUnit,
} from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import {
  decrementActionEffectDurations,
  decrementTurnEffectDurations,
} from "../model/applied-effect-duration.js";
import {
  decrementActionMarkerDurations,
  decrementTurnMarkerDurations,
  planMarkerStackDecay,
} from "../model/marker-duration.js";
import { markerHoldingsOf } from "../model/marker-holdings.js";
import type { MarkerState } from "../model/marker-state.js";
import { resolveTargets } from "../targeting/target-selection-policy.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { linkedGroupIdsOf, effectSeeds } from "../../../testing/fixtures/linked-group.js";
import { testMarker } from "../../../testing/fixtures/markers.js";

const ENEMY = testBattleUnit({
  battleUnitId: "enemy:1",
  unitDefinitionId: "UNIT_E",
  side: "ENEMY",
});
const ALLY = testBattleUnit({ battleUnitId: "ally:1", unitDefinitionId: "UNIT_A" });
const ACTION = createActionId("ACTION_9");

function effectOn(
  holder: BattleUnit,
  id: string,
  definition: Partial<DurationDefinition>,
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  const effectActionDefinitionId = createEffectActionDefinitionId(`ACT_${id}`);
  const full: DurationDefinition = { dispellable: true, linkedEffectGroupId: null, ...definition };
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId,
    sourceUnitId: ENEMY.battleUnitId,
    targetUnitId: holder.battleUnitId,
    kindKey: effectKindKeyFromDefinitionId(effectActionDefinitionId),
    duplicate: true,
    magnitude: 1,
    categories: [],
    duration: {
      definition: full,
      ...(full.timeLimit !== undefined ? { timeLimitRemaining: full.timeLimit.count } : {}),
    },
    appliedTurnNumber: 1,
    ...overrides,
  };
}

function markerOn(
  holder: BattleUnit,
  id: string,
  definition: Partial<DurationDefinition>,
  overrides: Partial<MarkerState> = {},
): MarkerState {
  const full: DurationDefinition = { dispellable: true, linkedEffectGroupId: null, ...definition };
  return {
    ...testMarker(holder, `MARKER_${id}`, { markerInstanceId: id }),
    sourceUnitId: ENEMY.battleUnitId,
    duration: {
      definition: full,
      ...(full.timeLimit !== undefined ? { timeLimitRemaining: full.timeLimit.count } : {}),
    },
    ...overrides,
  };
}

/** 同じ保持内容で、盤面に立つ場合と撤退した場合の2通りを比べる。前者は処理の対象になる前提の確認。 */
function bothStates<T>(holder: BattleUnit, run: (units: readonly BattleUnit[]) => T): [T, T] {
  return [run([holder, ENEMY]), run([withdrawUnit(holder), ENEMY])];
}

describe("withdrawn units (R-CEX-04 #5)", () => {
  it("UT-R-CEX-04-001: a withdrawn unit is off the board without counting as defeated", () => {
    const withdrawn = withdrawUnit(ALLY);

    expect(isWithdrawn(ALLY)).toBe(false);
    expect(isWithdrawn(withdrawn)).toBe(true);
    // 生存判定では盤面から外れ、「倒した場合」の判定では倒したことにならない。
    expect(isDefeated(withdrawn)).toBe(true);
    expect(isDefeatedOrBreakPending(withdrawn)).toBe(false);
    expect(withdrawn.currentHp).toBe(ALLY.currentHp);
  });

  it("UT-R-CEX-04-002: a withdrawn unit is neither targeted, even with includeDefeated, nor queued", () => {
    const next = testBattleUnit({ battleUnitId: "ally:2", unitDefinitionId: "UNIT_A" });
    const board = [withdrawUnit(ALLY), next, ENEMY];

    for (const includeDefeated of [false, true]) {
      const targets = resolveTargets(
        {
          kind: "SELECT",
          side: "ENEMY",
          count: "ALL",
          filters: [],
          order: ["DEFAULT"],
          includeDefeated,
        },
        ENEMY,
        board,
      );
      expect(targets.map((unit) => unit.battleUnitId)).toEqual([next.battleUnitId]);
    }
    expect(createActionQueue(board).entries.map((entry) => entry.battleUnitId)).not.toContain(
      ALLY.battleUnitId,
    );
  });

  it("UT-R-CEX-04-003: effect and marker durations held by a withdrawn unit stop counting", () => {
    const turn = { timeLimit: { unit: "TURN", count: 2 } } as const;
    const action = {
      timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_SOURCE" },
    } as const;
    const holder: BattleUnit = {
      ...ALLY,
      appliedEffects: [effectOn(ALLY, "E_TURN", turn), effectOn(ALLY, "E_ACTION", action)],
      markers: markerHoldingsOf([
        markerOn(ALLY, "M_TURN", turn),
        markerOn(ALLY, "M_ACTION", action),
      ]),
    };

    for (const decrement of [
      (units: readonly BattleUnit[]) => decrementTurnEffectDurations(units, 5),
      (units: readonly BattleUnit[]) =>
        decrementActionEffectDurations(units, ENEMY.battleUnitId, ACTION),
      (units: readonly BattleUnit[]) => decrementTurnMarkerDurations(units, 5),
      (units: readonly BattleUnit[]) =>
        decrementActionMarkerDurations(units, ENEMY.battleUnitId, ACTION),
    ]) {
      const [onBoard, withdrawn] = bothStates(holder, (units) => decrement(units).changes.length);
      expect([onBoard, withdrawn]).toEqual([1, 0]);
    }
  });

  it("UT-R-CEX-04-004: decay, special expiration, and source-defeat removal skip a withdrawn holder", () => {
    const removeOnDefeat = { removeOnSourceDefeated: true } as const;
    const holder: BattleUnit = {
      ...ALLY,
      appliedEffects: [
        effectOn(ALLY, "E_DEFEAT", removeOnDefeat),
        effectOn(ALLY, "E_EXPIRE", { expiration: { conditions: [{ kind: "TRUE" }] } }),
        effectOn(
          ALLY,
          "E_SHIELD",
          {},
          {
            magnitude: 100,
            shield: {
              shieldType: null,
              remaining: 100,
              decay: { unit: "ACTION", ratio: 0.25, owner: "EFFECT_SOURCE" },
            },
          },
        ),
      ],
      markers: markerHoldingsOf([
        markerOn(ALLY, "M_DEFEAT", removeOnDefeat),
        markerOn(
          ALLY,
          "M_DECAY",
          {},
          {
            stackCount: 3,
            decayingStackCount: 3,
            decay: { unit: "ACTION", amount: 1, owner: "EFFECT_SOURCE" },
          },
        ),
      ]),
    };
    const defeat = { eventType: "UnitDefeated", payload: { unitId: ENEMY.battleUnitId } };

    for (const find of [
      (units: readonly BattleUnit[]) => findEffectsRemovedOnSourceDefeat(units, defeat),
      (units: readonly BattleUnit[]) => findMarkersRemovedOnSourceDefeat(units, defeat),
      (units: readonly BattleUnit[]) => findEffectsMatchingExpirationCondition(units, defeat),
      (units: readonly BattleUnit[]) => planMarkerStackDecay(units, ENEMY.battleUnitId),
      (units: readonly BattleUnit[]) => shieldDecayHolders(units, ENEMY.battleUnitId, ACTION),
    ]) {
      expect(bothStates(holder, (units) => find(units).length)).toEqual([1, 0]);
    }
  });

  it("UT-R-CEX-04-005: a later linked removal does not reach the effects a withdrawn unit held", () => {
    const parent = effectOn(ENEMY, "E_PARENT", { linkedEffectGroupId: "GROUP_1" });
    const child = effectOn(ALLY, "E_CHILD", { linkedEffectGroupId: "GROUP_1" });
    const enemy: BattleUnit = { ...ENEMY, appliedEffects: [parent] };
    const holder: BattleUnit = { ...ALLY, appliedEffects: [child] };

    const reached = (ally: BattleUnit) =>
      linkedGroupIdsOf([ally, enemy], effectSeeds(parent)).effectInstanceIds;

    expect(reached(holder)).toEqual(new Set([parent.effectInstanceId, child.effectInstanceId]));
    expect(reached(withdrawUnit(holder))).toEqual(new Set([parent.effectInstanceId]));
  });

  it("UT-R-CEX-04-006: withdrawing leaves an already defeated unit as it was", () => {
    const defeated: BattleUnit = { ...ALLY, currentHp: 0 };

    expect(withdrawUnit(defeated)).toBe(defeated);
    expect(isDefeatedOrBreakPending(withdrawUnit(defeated))).toBe(true);
  });
});
