import { NO_MARKERS, markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import { evaluateTriggerCondition } from "./trigger-condition-evaluator.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import type { MarkerState } from "../model/marker-state.js";
import { createBattleUnitId, type BattleUnitId } from "../../shared/ids.js";
import { createEffectInstanceId, createMarkerInstanceId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createMemoryDefinitionId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { Side } from "../../shared/side.js";
import type {
  EffectImmunityCategory,
  PositionColumn,
  PositionRow,
} from "../../catalog/definitions/catalog-enums.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const SKILL_ID = createSkillDefinitionId("SKL_PS1");
const COUNTER_ID = createRuntimeCounterId("RUNTIME_COUNTER_CRIT");

function memoryDefinition(id: string): MemoryDefinition {
  return {
    memoryDefinitionId: createMemoryDefinitionId(id, "memoryDefinitionId"),
    triggeredEffects: [],
    metadata: { displayName: id, tags: [] },
  };
}

function ownerWithCounter(value?: number): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId("U1"),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position: { row: "FRONT", column: "LEFT" },
    globalCoordinate: toGlobalCoordinate("ALLY", { row: "FRONT", column: "LEFT" }),
    combatStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  const unit = createBattleUnit(member, "ALLY", {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 100,
  });
  if (value === undefined) {
    return unit;
  }
  return {
    ...unit,
    skillCounters: { [SKILL_ID]: { [COUNTER_ID]: { value, carry: 0 } } },
  };
}

function unitAt(
  id: string,
  side: Side,
  row: PositionRow,
  column: PositionColumn,
  overrides: Partial<BattleUnit> = {},
): BattleUnit {
  const position = { row, column };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate(side, position),
    combatStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  return {
    ...createBattleUnit(member, side, { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 }),
    ...overrides,
  };
}

/** M7-001E（Issue #248）: `TARGET_HAS_EFFECT`/`HAS_STATUS`が読む最小の`AppliedEffect`。 */
function effect(
  id: string,
  categories: readonly EffectImmunityCategory[],
  magnitude = -0.2,
): AppliedEffect {
  const effectActionDefinitionId = createEffectActionDefinitionId(`ACT_${id.toUpperCase()}`);
  return {
    effectInstanceId: createEffectInstanceId(`battle-1:effect:${id}`),
    effectActionDefinitionId,
    kindKey: effectKindKeyFromDefinitionId(effectActionDefinitionId),
    duplicate: true,
    targetUnitId: createBattleUnitId("OWNER"),
    magnitude,
    categories,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

function marker(unit: BattleUnit, markerIdValue: string, stackCount: number): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId("MARKER_INSTANCE_1"),
    markerId: createMarkerId(markerIdValue),
    sourceUnitId: unit.battleUnitId,
    targetUnitId: unit.battleUnitId,
    stackCount,
    stackMax: null,
    decayingStackCount: 0,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
  };
}

describe("evaluateTriggerCondition", () => {
  it("UT-R-PS-01-001: TRUE always matches", () => {
    expect(
      evaluateTriggerCondition({ kind: "TRUE" }, { eventType: "TurnStarted", payload: {} }),
    ).toBe(true);
  });

  it("UT-R-PS-01-002: EVENT_PAYLOAD compares a payload field with the operator", () => {
    const condition: ConditionDefinition = {
      kind: "EVENT_PAYLOAD",
      field: "hpDamage",
      op: "GT",
      value: 0,
    };
    expect(
      evaluateTriggerCondition(condition, { eventType: "DamageApplied", payload: { hpDamage: 5 } }),
    ).toBe(true);
    expect(
      evaluateTriggerCondition(condition, { eventType: "DamageApplied", payload: { hpDamage: 0 } }),
    ).toBe(false);
  });

  it("UT-R-PS-01-003: EVENT_PAYLOAD supports EQ/NEQ/IN/CONTAINS against string and array payload fields", () => {
    expect(
      evaluateTriggerCondition(
        { kind: "EVENT_PAYLOAD", field: "status", op: "EQ", value: "FREEZE" },
        { eventType: "StatusApplied", payload: { status: "FREEZE" } },
      ),
    ).toBe(true);
    expect(
      evaluateTriggerCondition(
        { kind: "EVENT_PAYLOAD", field: "status", op: "NEQ", value: "FREEZE" },
        { eventType: "StatusApplied", payload: { status: "STUN" } },
      ),
    ).toBe(true);
    expect(
      evaluateTriggerCondition(
        { kind: "EVENT_PAYLOAD", field: "status", op: "IN", value: ["FREEZE", "STUN"] as never },
        { eventType: "StatusApplied", payload: { status: "STUN" } },
      ),
    ).toBe(true);
  });

  it('UT-R-ATM-03-005: EVENT_PAYLOAD field "damageType" is an alias for the UnitBeingAttacked damageTypes set — any element satisfying the comparison makes it true', () => {
    const condition: ConditionDefinition = {
      kind: "EVENT_PAYLOAD",
      field: "damageType",
      op: "EQ",
      value: "EN",
    };
    // 混在した集合（複数のDAMAGE定義＋捕捉済み追撃ライダーの型）でいずれかが一致すれば真。
    expect(
      evaluateTriggerCondition(condition, {
        eventType: "UnitBeingAttacked",
        payload: { damageTypes: ["PHYSICAL", "EN"] },
      }),
    ).toBe(true);
    expect(
      evaluateTriggerCondition(condition, {
        eventType: "UnitBeingAttacked",
        payload: { damageTypes: ["PHYSICAL"] },
      }),
    ).toBe(false);
    expect(
      evaluateTriggerCondition(condition, {
        eventType: "UnitBeingAttacked",
        payload: { damageTypes: [] },
      }),
    ).toBe(false);
    // 実フィールド`damageType`を持つイベント（`DamageWillBeApplied`等）は従来どおり直接比較する。
    expect(
      evaluateTriggerCondition(condition, {
        eventType: "DamageWillBeApplied",
        payload: { damageType: "EN" },
      }),
    ).toBe(true);
    // 別名は`damageType`にだけ効き、他のfieldへ複数形の推測を広げない。
    expect(
      evaluateTriggerCondition(
        { kind: "EVENT_PAYLOAD", field: "status", op: "EQ", value: "FREEZE" },
        { eventType: "StatusApplied", payload: { statuses: ["FREEZE"] } },
      ),
    ).toBe(false);
  });

  it("UT-R-PS-01-004: EVENT_PAYLOAD returns false when the field is missing from payload", () => {
    const condition: ConditionDefinition = {
      kind: "EVENT_PAYLOAD",
      field: "missingField",
      op: "EQ",
      value: 1,
    };
    expect(evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: {} })).toBe(
      false,
    );
  });

  it("UT-R-PS-01-193 [R-ACT-04]: 効果によるリソース変化は原因の種類で判定し、種類を持たないEX獲得では否定条件も成立しない", () => {
    const isClamp: ConditionDefinition = {
      kind: "EVENT_PAYLOAD",
      field: "effectChangeKind",
      op: "EQ",
      value: "CAPACITY_CLAMP",
    };
    const changed = (payload: Record<string, unknown>) =>
      [isClamp, { kind: "NOT", condition: isClamp } as const].map((condition) =>
        evaluateTriggerCondition(condition, { eventType: "ResourceChanged", payload }),
      );
    const byEffect = (effectChangeKind: string) =>
      changed({ reason: "EFFECT_ACTION", effectChangeKind });

    expect(byEffect("CAPACITY_CLAMP")).toEqual([true, false]);
    expect(byEffect("DIRECT_MODIFICATION")).toEqual([false, true]);
    expect(changed({ reason: "EX_GAIN" })).toEqual([false, false]);
  });

  it("UT-R-PS-01-005: AND requires every sub-condition to hold", () => {
    const condition: ConditionDefinition = {
      kind: "AND",
      conditions: [
        { kind: "EVENT_PAYLOAD", field: "a", op: "EQ", value: 1 },
        { kind: "EVENT_PAYLOAD", field: "b", op: "EQ", value: 2 },
      ],
    };
    expect(
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: { a: 1, b: 2 } }),
    ).toBe(true);
    expect(
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: { a: 1, b: 3 } }),
    ).toBe(false);
  });

  it("UT-R-PS-01-006: OR requires at least one sub-condition to hold", () => {
    const condition: ConditionDefinition = {
      kind: "OR",
      conditions: [
        { kind: "EVENT_PAYLOAD", field: "a", op: "EQ", value: 1 },
        { kind: "EVENT_PAYLOAD", field: "b", op: "EQ", value: 2 },
      ],
    };
    expect(
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: { a: 0, b: 2 } }),
    ).toBe(true);
    expect(
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: { a: 0, b: 0 } }),
    ).toBe(false);
  });

  it("UT-R-PS-01-007: NOT inverts the inner condition", () => {
    const condition: ConditionDefinition = {
      kind: "NOT",
      condition: { kind: "EVENT_PAYLOAD", field: "a", op: "EQ", value: 1 },
    };
    expect(
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: { a: 1 } }),
    ).toBe(false);
    expect(
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: { a: 2 } }),
    ).toBe(true);
  });

  it("UT-R-PS-01-008: an unsupported condition kind throws a clear DomainValidationError (LAST_RESULT is EffectStep-scoped, not a trigger/activationCondition concern)", () => {
    const condition: ConditionDefinition = {
      kind: "LAST_RESULT",
      field: "resultKind",
      op: "EQ",
      value: "HIT",
    };
    expect(() =>
      evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: {} }),
    ).toThrow(DomainValidationError);
  });

  describe("RUNTIME_COUNTER (Issue #143)", () => {
    const condition: Extract<ConditionDefinition, { kind: "RUNTIME_COUNTER" }> = {
      kind: "RUNTIME_COUNTER",
      counter: COUNTER_ID,
      op: "GTE",
      value: 1,
    };

    it("UT-R-PS-01-009: throws when no RuntimeCounterLookupContext is supplied", () => {
      expect(() =>
        evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: {} }),
      ).toThrow(DomainValidationError);
    });

    it("UT-R-PS-01-010: an absent counter defaults to value 0", () => {
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner: ownerWithCounter(), skillDefinitionId: SKILL_ID },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-011: compares the owning skill's current counter value with op/value", () => {
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner: ownerWithCounter(1), skillDefinitionId: SKILL_ID },
        ),
      ).toBe(true);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner: ownerWithCounter(0), skillDefinitionId: SKILL_ID },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-012 (RUNTIME_COUNTER_MODULO): modulo adds 'value mod modulo == 0' as an extra condition (every 3rd)", () => {
      const everyThird: ConditionDefinition = { ...condition, modulo: 3 };
      expect(
        evaluateTriggerCondition(
          everyThird,
          { eventType: "TurnStarted", payload: {} },
          { owner: ownerWithCounter(3), skillDefinitionId: SKILL_ID },
        ),
      ).toBe(true);
      expect(
        evaluateTriggerCondition(
          everyThird,
          { eventType: "TurnStarted", payload: {} },
          { owner: ownerWithCounter(4), skillDefinitionId: SKILL_ID },
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          everyThird,
          { eventType: "TurnStarted", payload: {} },
          { owner: ownerWithCounter(6), skillDefinitionId: SKILL_ID },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-013: a counter belonging to a different SkillDefinitionId is not visible (SKILL_RUNTIME scope isolation)", () => {
      const owner = ownerWithCounter(5);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          {
            owner,
            skillDefinitionId: createSkillDefinitionId("SKL_OTHER"),
          },
        ),
      ).toBe(false);
    });

    describe("APPLIED_EFFECT scope (EFF-005, Issue #162)", () => {
      it("UT-R-EFF-11-007: reads the counter from context.effectCounters when supplied, without requiring skillDefinitionId", () => {
        expect(
          evaluateTriggerCondition(
            condition,
            { eventType: "TurnStarted", payload: {} },
            { owner: ownerWithCounter(), effectCounters: { [COUNTER_ID]: { value: 2, carry: 0 } } },
          ),
        ).toBe(true);
      });

      it("UT-R-EFF-11-008: an absent counter in effectCounters defaults to value 0", () => {
        expect(
          evaluateTriggerCondition(
            condition,
            { eventType: "TurnStarted", payload: {} },
            { owner: ownerWithCounter(), effectCounters: {} },
          ),
        ).toBe(false);
      });

      it("UT-R-EFF-11-009: effectCounters is isolated from the owner's skillCounters (AppliedEffect scope has no visibility into SkillRuntime scope)", () => {
        const owner = ownerWithCounter(5);
        expect(
          evaluateTriggerCondition(
            condition,
            { eventType: "TurnStarted", payload: {} },
            { owner, effectCounters: {} },
          ),
        ).toBe(false);
      });

      it("UT-R-EFF-11-010: effectCounters takes precedence over skillDefinitionId when both are supplied", () => {
        expect(
          evaluateTriggerCondition(
            condition,
            { eventType: "TurnStarted", payload: {} },
            {
              owner: ownerWithCounter(0),
              skillDefinitionId: SKILL_ID,
              effectCounters: { [COUNTER_ID]: { value: 1, carry: 0 } },
            },
          ),
        ).toBe(true);
      });
    });
  });

  describe("POSITION_RELATION (Issue #144, TRIGGER_POSITION_RELATION)", () => {
    const inFrontOfTriggerTarget: ConditionDefinition = {
      kind: "POSITION_RELATION",
      target: { kind: "TRIGGER_TARGET" },
      relation: "IN_FRONT_OF",
    };

    it.each([
      {
        side: "ALLY",
        ownerRow: "BACK",
        ownerCol: "LEFT",
        targetRow: "FRONT",
        targetCol: "LEFT",
        expected: true,
      },
      {
        side: "ALLY",
        ownerRow: "BACK",
        ownerCol: "CENTER",
        targetRow: "FRONT",
        targetCol: "CENTER",
        expected: true,
      },
      {
        side: "ALLY",
        ownerRow: "BACK",
        ownerCol: "RIGHT",
        targetRow: "FRONT",
        targetCol: "RIGHT",
        expected: true,
      },
      {
        side: "ALLY",
        ownerRow: "BACK",
        ownerCol: "LEFT",
        targetRow: "FRONT",
        targetCol: "CENTER",
        expected: false,
      },
      {
        side: "ALLY",
        ownerRow: "FRONT",
        ownerCol: "LEFT",
        targetRow: "BACK",
        targetCol: "LEFT",
        expected: false,
      },
      {
        side: "ENEMY",
        ownerRow: "BACK",
        ownerCol: "LEFT",
        targetRow: "FRONT",
        targetCol: "LEFT",
        expected: true,
      },
      {
        side: "ENEMY",
        ownerRow: "FRONT",
        ownerCol: "LEFT",
        targetRow: "BACK",
        targetCol: "LEFT",
        expected: false,
      },
    ] as const)(
      "UT-R-PS-01-014: $side owner at $ownerRow/$ownerCol vs target at $targetRow/$targetCol -> $expected",
      ({ side, ownerRow, ownerCol, targetRow, targetCol, expected }) => {
        const owner = unitAt("OWNER", side, ownerRow, ownerCol);
        const target = unitAt("TARGET", side, targetRow, targetCol);
        const getUnit = (id: BattleUnitId): BattleUnit | undefined =>
          [owner, target].find((u) => u.battleUnitId === id);
        expect(
          evaluateTriggerCondition(
            inFrontOfTriggerTarget,
            { eventType: "TurnStarted", payload: {}, targetUnitIds: [target.battleUnitId] },
            { owner, skillDefinitionId: SKILL_ID, getUnit },
          ),
        ).toBe(expected);
      },
    );

    it("UT-R-PS-01-015: resolves the target via TRIGGER_SOURCE", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      const source = unitAt("SOURCE", "ALLY", "FRONT", "LEFT");
      const getUnit = (id: BattleUnitId): BattleUnit | undefined =>
        [owner, source].find((u) => u.battleUnitId === id);
      const condition: ConditionDefinition = {
        kind: "POSITION_RELATION",
        target: { kind: "TRIGGER_SOURCE" },
        relation: "IN_FRONT_OF",
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {}, sourceUnitId: source.battleUnitId },
          { owner, skillDefinitionId: SKILL_ID, getUnit },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-016: no target in the event (absent target) does not match", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      expect(
        evaluateTriggerCondition(
          inFrontOfTriggerTarget,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => undefined },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-017: a defeated target does not match, even at the correct coordinate", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      const defeatedTarget = unitAt("TARGET", "ALLY", "FRONT", "LEFT", { currentHp: 0 });
      const getUnit = (id: BattleUnitId): BattleUnit | undefined =>
        [owner, defeatedTarget].find((u) => u.battleUnitId === id);
      expect(
        evaluateTriggerCondition(
          inFrontOfTriggerTarget,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [defeatedTarget.battleUnitId] },
          { owner, skillDefinitionId: SKILL_ID, getUnit },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-018: a targetUnitId that no longer resolves to a unit does not match", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      expect(
        evaluateTriggerCondition(
          inFrontOfTriggerTarget,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [createBattleUnitId("GONE")] },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => undefined },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-019: matches if any of multiple targetUnitIds satisfies the relation", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      const wrongColumn = unitAt("WRONG", "ALLY", "FRONT", "CENTER");
      const inFront = unitAt("RIGHT_ONE", "ALLY", "FRONT", "LEFT");
      const getUnit = (id: BattleUnitId): BattleUnit | undefined =>
        [owner, wrongColumn, inFront].find((u) => u.battleUnitId === id);
      expect(
        evaluateTriggerCondition(
          inFrontOfTriggerTarget,
          {
            eventType: "TurnStarted",
            payload: {},
            targetUnitIds: [wrongColumn.battleUnitId, inFront.battleUnitId],
          },
          { owner, skillDefinitionId: SKILL_ID, getUnit },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-020: throws when no getUnit lookup is supplied in context", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      expect(() =>
        evaluateTriggerCondition(
          inFrontOfTriggerTarget,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [createBattleUnitId("TARGET")] },
          { owner, skillDefinitionId: SKILL_ID },
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-R-PS-01-021: throws when context itself is missing", () => {
      expect(() =>
        evaluateTriggerCondition(inFrontOfTriggerTarget, {
          eventType: "TurnStarted",
          payload: {},
          targetUnitIds: [createBattleUnitId("TARGET")],
        }),
      ).toThrow(DomainValidationError);
    });
  });

  describe("POSITION_RELATION ADJACENT_ORTHOGONAL (R-TGT-04, Issue #1156)", () => {
    const adjacentTriggerTarget: ConditionDefinition = {
      kind: "POSITION_RELATION",
      target: { kind: "TRIGGER_TARGET" },
      relation: "ADJACENT_ORTHOGONAL",
    };

    function matchesAdjacent(owner: BattleUnit, ...targets: readonly BattleUnit[]): boolean {
      return evaluateTriggerCondition(
        adjacentTriggerTarget,
        {
          eventType: "TurnStarted",
          payload: {},
          targetUnitIds: targets.map((target) => target.battleUnitId),
        },
        {
          owner,
          skillDefinitionId: SKILL_ID,
          getUnit: (id) => [owner, ...targets].find((unit) => unit.battleUnitId === id),
        },
      );
    }

    // 所有者の位置ごとに、隣接する位置だけを列挙する。残りの位置は全て不成立になる。
    const ADJACENT_POSITIONS = [
      { ownerAt: "FRONT/LEFT", adjacent: ["FRONT/CENTER", "BACK/LEFT"] },
      { ownerAt: "FRONT/CENTER", adjacent: ["FRONT/LEFT", "FRONT/RIGHT", "BACK/CENTER"] },
      { ownerAt: "FRONT/RIGHT", adjacent: ["FRONT/CENTER", "BACK/RIGHT"] },
      { ownerAt: "BACK/LEFT", adjacent: ["BACK/CENTER", "FRONT/LEFT"] },
      { ownerAt: "BACK/CENTER", adjacent: ["BACK/LEFT", "BACK/RIGHT", "FRONT/CENTER"] },
      { ownerAt: "BACK/RIGHT", adjacent: ["BACK/CENTER", "FRONT/RIGHT"] },
    ] as const;
    const ALL_POSITIONS = ADJACENT_POSITIONS.map(({ ownerAt }) => ownerAt);

    function unitAtPosition(id: string, side: Side, at: (typeof ALL_POSITIONS)[number]) {
      const [row, column] = at.split("/") as [PositionRow, PositionColumn];
      return unitAt(id, side, row, column);
    }

    it.each(
      (["ALLY", "ENEMY"] as const).flatMap((side) =>
        ADJACENT_POSITIONS.map((positions) => ({ side, ...positions })),
      ),
    )(
      "UT-R-PS-01-194: $side owner at $ownerAt matches only $adjacent",
      ({ side, ownerAt, adjacent }) => {
        const owner = unitAtPosition("OWNER", side, ownerAt);
        const matched = ALL_POSITIONS.filter(
          (at) => at !== ownerAt && matchesAdjacent(owner, unitAtPosition("TARGET", side, at)),
        );
        expect([...matched].sort()).toEqual([...adjacent].sort());
      },
    );

    it("UT-R-PS-01-195: a unit across the side boundary does not match, even at a neighbouring coordinate", () => {
      const allyFront = unitAt("ALLY_FRONT", "ALLY", "FRONT", "LEFT");
      const enemyFront = unitAt("ENEMY_FRONT", "ENEMY", "FRONT", "LEFT");
      expect(matchesAdjacent(allyFront, enemyFront)).toBe(false);
      expect(matchesAdjacent(enemyFront, allyFront)).toBe(false);
    });

    it("UT-R-PS-01-196: the owner is not adjacent to itself", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "CENTER");
      expect(matchesAdjacent(owner, owner)).toBe(false);
    });

    it("UT-R-PS-01-197: a defeated adjacent unit does not match", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "CENTER");
      const defeated = unitAt("TARGET", "ALLY", "FRONT", "CENTER", { currentHp: 0 });
      expect(matchesAdjacent(owner, defeated)).toBe(false);
    });

    it("UT-R-PS-01-198: matches if any of multiple targets is adjacent", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "LEFT");
      const diagonal = unitAt("DIAGONAL", "ALLY", "FRONT", "CENTER");
      const beside = unitAt("BESIDE", "ALLY", "BACK", "CENTER");
      expect(matchesAdjacent(owner, diagonal)).toBe(false);
      expect(matchesAdjacent(owner, diagonal, beside)).toBe(true);
    });
  });

  describe("RESOLUTION_PHASE (Issue #144, TRIGGER_EXCLUSION_TIMING)", () => {
    const owner = ownerWithCounter();

    it("UT-R-PS-01-022: matches (negate: false) when resolutionPhase equals the declared phase", () => {
      const condition: ConditionDefinition = {
        kind: "RESOLUTION_PHASE",
        phase: "TURN_START",
        negate: false,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, resolutionPhase: "TURN_START" },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-023: does not match (negate: false) when resolutionPhase differs from the declared phase", () => {
      const condition: ConditionDefinition = {
        kind: "RESOLUTION_PHASE",
        phase: "TURN_START",
        negate: false,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, resolutionPhase: "TURN_END" },
        ),
      ).toBe(false);
    });

    it.each(["BATTLE_START", "TURN_START", "TURN_END"] as const)(
      "UT-R-PS-01-024: negate: true excludes the %s phase (TRIGGER_EXCLUSION_TIMING)",
      (phase) => {
        const condition: ConditionDefinition = { kind: "RESOLUTION_PHASE", phase, negate: true };
        expect(
          evaluateTriggerCondition(
            condition,
            { eventType: "TurnStarted", payload: {} },
            { owner, skillDefinitionId: SKILL_ID, resolutionPhase: phase },
          ),
        ).toBe(false);
      },
    );

    it("UT-R-PS-01-025: an AND of three negated RESOLUTION_PHASE conditions matches during normal action resolution (resolutionPhase undefined)", () => {
      const condition: ConditionDefinition = {
        kind: "AND",
        conditions: (["BATTLE_START", "TURN_START", "TURN_END"] as const).map((phase) => ({
          kind: "RESOLUTION_PHASE" as const,
          phase,
          negate: true,
        })),
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-026: an AND of three negated RESOLUTION_PHASE conditions is excluded when resolutionPhase is one of them", () => {
      const condition: ConditionDefinition = {
        kind: "AND",
        conditions: (["BATTLE_START", "TURN_START", "TURN_END"] as const).map((phase) => ({
          kind: "RESOLUTION_PHASE" as const,
          phase,
          negate: true,
        })),
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, resolutionPhase: "TURN_END" },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-027: does not throw when context is entirely missing (defaults to normal/undefined phase)", () => {
      const condition: ConditionDefinition = {
        kind: "RESOLUTION_PHASE",
        phase: "BATTLE_START",
        negate: true,
      };
      expect(evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: {} })).toBe(
        true,
      );
    });
  });

  describe("TARGET_STATE (EFF-003: production Catalogの ACT_HARRIET_SAGE_PS1_CONTINUOUS_HEAL が TARGET_STATE/SELF/IS_ALIVE を使用)", () => {
    it("UT-R-PS-01-028: IS_ALIVE/SELF matches the owner's own alive state", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-029: IS_ALIVE/SELF reflects a defeated owner", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT", { currentHp: 0 });
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_ALIVE",
        op: "EQ",
        value: false,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(true);
    });

    it("UT-R-TEX-03-028 (R-TEX-03 #9, Issue #948): IS_DEFEATED/SELF is true for a defeated owner and for one whose break is pending, false for a living owner", () => {
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_DEFEATED",
        op: "EQ",
        value: true,
      };
      const evaluateFor = (owner: BattleUnit) =>
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        );
      expect(evaluateFor(unitAt("OWNER", "ENEMY", "FRONT", "LEFT"))).toBe(false);
      expect(evaluateFor(unitAt("OWNER", "ENEMY", "FRONT", "LEFT", { currentHp: 0 }))).toBe(true);
      expect(
        evaluateFor(
          unitAt("OWNER", "ENEMY", "FRONT", "LEFT", { currentHp: 0, breakPending: true }),
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-030: HP_RATIO/TRIGGER_TARGET compares the resolved target's current/maximum HP ratio", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const target = unitAt("TARGET", "ENEMY", "FRONT", "LEFT", { currentHp: 30 });
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "TRIGGER_TARGET" },
        field: "HP_RATIO",
        op: "LTE",
        value: 0.3,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [target.battleUnitId] },
          {
            owner,
            skillDefinitionId: SKILL_ID,
            getUnit: (id) => (id === target.battleUnitId ? target : undefined),
          },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-141 (Issue #585, R-NUM-02): HP_RATIO EQ 1 is true for a full-HP target even when combatStats.maximumHp is fractional", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const target = unitAt("TARGET", "ENEMY", "FRONT", "LEFT", {
        currentHp: 100,
        combatStats: { ...owner.combatStats, maximumHp: 100.5 },
      });
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "TRIGGER_TARGET" },
        field: "HP_RATIO",
        op: "EQ",
        value: 1,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [target.battleUnitId] },
          {
            owner,
            skillDefinitionId: SKILL_ID,
            getUnit: (id) => (id === target.battleUnitId ? target : undefined),
          },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-031: ATTRIBUTE/POSITION_ROW/POSITION_COLUMN/RESOURCE_* resolve from the target's own BattleUnit fields", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "RIGHT", {
        attribute: "SHY",
        currentAp: 2,
        currentPp: 1,
        currentExtraGauge: 40,
      });
      const context = { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner };
      const check = (
        field:
          | "ATTRIBUTE"
          | "POSITION_ROW"
          | "POSITION_COLUMN"
          | "RESOURCE_AP"
          | "RESOURCE_PP"
          | "RESOURCE_EX_GAUGE",
        value: string | number,
      ): boolean =>
        evaluateTriggerCondition(
          { kind: "TARGET_STATE", target: { kind: "SELF" }, field, op: "EQ", value },
          { eventType: "TurnStarted", payload: {} },
          context,
        );

      expect(check("ATTRIBUTE", "SHY")).toBe(true);
      expect(check("POSITION_ROW", "BACK")).toBe(true);
      expect(check("POSITION_COLUMN", "RIGHT")).toBe(true);
      expect(check("RESOURCE_AP", 2)).toBe(true);
      expect(check("RESOURCE_PP", 1)).toBe(true);
      expect(check("RESOURCE_EX_GAUGE", 40)).toBe(true);
    });

    it("UT-R-PS-01-151 [R-PS-01, R-ATR-04] (Issue #687): ATTRIBUTE is existentially quantified over the target's main attribute and subAttribute", () => {
      const owner = unitAt("OWNER", "ALLY", "BACK", "RIGHT", {
        attribute: "SHY",
        subAttribute: "AGGRESSIVE",
      });
      const context = { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner };
      const check = (value: string): boolean =>
        evaluateTriggerCondition(
          { kind: "TARGET_STATE", target: { kind: "SELF" }, field: "ATTRIBUTE", op: "EQ", value },
          { eventType: "TurnStarted", payload: {} },
          context,
        );

      expect(check("SHY")).toBe(true);
      expect(check("AGGRESSIVE")).toBe(true);
      expect(check("CUTE")).toBe(false);
    });

    it("UT-R-PS-01-032: throws when no context with getUnit is supplied", () => {
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      };
      expect(() =>
        evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: {} }),
      ).toThrow(DomainValidationError);
    });

    it("UT-R-PS-01-033: resolving to an unknown/absent target does not match", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "TRIGGER_TARGET" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => undefined },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-059 (M7-001E、Issue #248): HAS_STATUS matches the statuses the resolved target currently holds, without needing a UnitDefinition lookup", () => {
      const stunned = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        appliedEffects: [{ ...effect("e1", ["DEBUFF", "STATUS"]), statusKind: "STUN" }],
      });
      const clean = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "HAS_STATUS",
        op: "EQ",
        value: "STUN",
      };
      const check = (owner: BattleUnit): boolean =>
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        );

      expect(check(stunned)).toBe(true);
      expect(check(clean)).toBe(false);
    });

    it("UT-R-PS-01-055 (M7-001E、Issue #248、CAP_TARGET_STATE_EXTENDED_FIELD): UNIT_TYPE and ROLE resolve from the unitDefinitions the caller threads through, and throw without them", () => {
      const unitDefinitionId = createUnitDefinitionId("UNIT_A");
      const unitDefinitions = new Map<typeof unitDefinitionId, UnitDefinition>([
        [
          unitDefinitionId,
          { unitDefinitionId, unitType: "AGILE", role: "CONTROL" } as UnitDefinition,
        ],
      ]);
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const conditionFor = (field: "UNIT_TYPE" | "ROLE", value: string): ConditionDefinition => ({
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field,
        op: "EQ",
        value,
      });
      const base = { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner };

      expect(
        evaluateTriggerCondition(
          conditionFor("UNIT_TYPE", "AGILE"),
          { eventType: "TurnStarted", payload: {} },
          {
            ...base,
            unitDefinitions,
          },
        ),
      ).toBe(true);
      expect(
        evaluateTriggerCondition(
          conditionFor("UNIT_TYPE", "PHYSICAL"),
          { eventType: "TurnStarted", payload: {} },
          {
            ...base,
            unitDefinitions,
          },
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          conditionFor("ROLE", "CONTROL"),
          { eventType: "TurnStarted", payload: {} },
          {
            ...base,
            unitDefinitions,
          },
        ),
      ).toBe(true);
      // 呼び出し側が`unitDefinitions`を渡さない場合は、黙ってfalseにせず例外で隔離する。
      expect(() =>
        evaluateTriggerCondition(
          conditionFor("UNIT_TYPE", "AGILE"),
          { eventType: "TurnStarted", payload: {} },
          base,
        ),
      ).toThrow(DomainValidationError);
    });
  });

  /**
   * M7-001E（Issue #248、`CAP_TARGET_EFFECT_QUERY`）: PS trigger／AS・PSの
   * `activationCondition`／R-EFF-08の`expiration.conditions`も、ACTION step条件と
   * 同じ`TARGET_HAS_EFFECT`契約で対象の保持効果を照会できる。
   */
  describe("TARGET_HAS_EFFECT (CAP_TARGET_EFFECT_QUERY, Issue #248 M7-001E)", () => {
    const hasBuff: ConditionDefinition = {
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "TRIGGER_TARGET" },
      categories: ["BUFF"],
    };

    it("UT-R-PS-01-056: matches when the resolved trigger target holds an effect of the queried category", () => {
      const buffed = unitAt("TARGET", "ENEMY", "FRONT", "LEFT", {
        appliedEffects: [effect("e1", ["BUFF"], 0.2)],
      });
      const debuffed = unitAt("TARGET", "ENEMY", "FRONT", "LEFT", {
        appliedEffects: [effect("e2", ["DEBUFF"])],
      });
      const check = (target: BattleUnit): boolean =>
        evaluateTriggerCondition(
          hasBuff,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [target.battleUnitId] },
          { owner: target, skillDefinitionId: SKILL_ID, getUnit: () => target },
        );

      expect(check(buffed)).toBe(true);
      expect(check(debuffed)).toBe(false);
    });

    it("UT-R-PS-01-057: resolving to no unit does not match, and no getUnit lookup throws (same isolation as TARGET_STATE)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      expect(
        evaluateTriggerCondition(
          hasBuff,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => undefined },
        ),
      ).toBe(false);
      expect(() =>
        evaluateTriggerCondition(hasBuff, { eventType: "TurnStarted", payload: {} }),
      ).toThrow(DomainValidationError);
    });

    it("UT-R-LNK-03-020 (DMG-007, Issue #187): narrows by effectActionDefinitionIds and grantedBy: SELF, matching only the link this owner granted (SKL_DOROTHEA_PIONEER_PS2)", () => {
      const ownLink: ConditionDefinition = {
        kind: "TARGET_HAS_EFFECT",
        target: { kind: "TRIGGER_TARGET" },
        categories: ["DEBUFF"],
        effectActionDefinitionIds: [createEffectActionDefinitionId("ACT_LINK")],
        grantedBy: "SELF",
      };
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const linkFrom = (
        sourceUnitId: string | undefined,
        definitionId = "ACT_LINK",
      ): AppliedEffect => ({
        ...effect("link", ["DEBUFF"]),
        effectActionDefinitionId: createEffectActionDefinitionId(definitionId),
        ...(sourceUnitId === undefined ? {} : { sourceUnitId: createBattleUnitId(sourceUnitId) }),
        damageLink: { linkToUnitId: createBattleUnitId("PEER"), linkRate: 0.35 },
      });
      const check = (held: AppliedEffect): boolean => {
        const target = unitAt("TARGET", "ENEMY", "FRONT", "LEFT", { appliedEffects: [held] });
        return evaluateTriggerCondition(
          ownLink,
          { eventType: "TurnStarted", payload: {}, targetUnitIds: [target.battleUnitId] },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => target },
        );
      };

      expect(check(linkFrom("OWNER"))).toBe(true);
      // 別のユニットが付与した同じ定義のリンクは「自身が付与した」に当たらない。
      expect(check(linkFrom("SOMEONE_ELSE"))).toBe(false);
      // 自身が付与していても別定義のリンクは一致しない。
      expect(check(linkFrom("OWNER", "ACT_OTHER_LINK"))).toBe(false);
      // 付与者を持たない付与（Memory由来など）も一致しない。
      expect(check(linkFrom(undefined))).toBe(false);
    });

    it("UT-R-PS-01-058: narrows a DEBUFF query to burn, so a poisoned (but not burning) target does not match", () => {
      const burnQuery: ConditionDefinition = {
        kind: "TARGET_HAS_EFFECT",
        target: { kind: "SELF" },
        categories: ["DEBUFF"],
        continuousDamageKinds: ["BURN"],
      };
      const burning = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        appliedEffects: [
          {
            ...effect("e1", ["DEBUFF"]),
            continuousDamage: { continuousDamageKind: "BURN", damageType: "PHYSICAL" },
          },
        ],
      });
      const poisoned = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        appliedEffects: [
          {
            ...effect("e2", ["DEBUFF"]),
            continuousDamage: { continuousDamageKind: "POISON", damageType: "PHYSICAL" },
          },
        ],
      });
      const check = (owner: BattleUnit): boolean =>
        evaluateTriggerCondition(
          burnQuery,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        );

      expect(check(burning)).toBe(true);
      expect(check(poisoned)).toBe(false);
    });
  });

  /**
   * Issue #649: `TARGET_HAS_EFFECT`の個数版。PS trigger／`activationCondition`は
   * `resolveTargetReferenceIds`が解決した`BattleUnitId`集合へ存在量化するため、
   * 複数対象でも評価できる（`TARGET_HAS_EFFECT`と同じ、`TARGET_STATE`と同じ隔離方針）。
   */
  describe("TARGET_EFFECT_COUNT (Issue #649, the count sibling of TARGET_HAS_EFFECT)", () => {
    const atLeastTwoBuffs: ConditionDefinition = {
      kind: "TARGET_EFFECT_COUNT",
      target: { kind: "SELF" },
      categories: ["BUFF"],
      op: "GTE",
      value: 2,
    };

    it("UT-R-PS-01-144 (Issue #649): matches when the resolved owner's matching-effect count satisfies op/value", () => {
      const two = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        appliedEffects: [effect("e1", ["BUFF"], 0.2), effect("e2", ["BUFF"], 0.1)],
      });
      const one = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        appliedEffects: [effect("e1", ["BUFF"], 0.2)],
      });
      const check = (owner: BattleUnit): boolean =>
        evaluateTriggerCondition(
          atLeastTwoBuffs,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        );

      expect(check(two)).toBe(true);
      expect(check(one)).toBe(false);
    });

    it("UT-R-PS-01-145 (Issue #649): resolving to no unit does not match, and no getUnit lookup throws (same isolation as TARGET_HAS_EFFECT)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const noTarget: ConditionDefinition = {
        ...atLeastTwoBuffs,
        target: { kind: "TRIGGER_TARGET" },
      };
      expect(
        evaluateTriggerCondition(
          noTarget,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => undefined },
        ),
      ).toBe(false);
      expect(() =>
        evaluateTriggerCondition(noTarget, { eventType: "TurnStarted", payload: {} }),
      ).toThrow(DomainValidationError);
    });

    it("UT-R-PS-01-146 (Issue #649): only effects matching the queried categories are counted, mirroring TARGET_HAS_EFFECT's classification", () => {
      const oneBuffOneDebuff = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        appliedEffects: [effect("e1", ["BUFF"], 0.2), effect("e2", ["DEBUFF"])],
      });
      expect(
        evaluateTriggerCondition(
          atLeastTwoBuffs,
          { eventType: "TurnStarted", payload: {} },
          { owner: oneBuffOneDebuff, skillDefinitionId: SKILL_ID, getUnit: () => oneBuffOneDebuff },
        ),
      ).toBe(false);
    });
  });

  describe("TARGET_HAS_MARKER (RES-004, Issue #171: CAP_PASSIVE_ACTIVATION_CONDITION)", () => {
    it("UT-R-PS-01-039: matches when the resolved target has any stack of the marker", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
        markers: markerHoldingsOf([
          marker(unitAt("OWNER", "ALLY", "FRONT", "LEFT"), "MARKER_STOIC", 1),
        ]),
      });
      const condition: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_STOIC"),
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-152: markerIds compares countCondition against the total of every listed marker", () => {
      const self = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const owner = {
        ...self,
        markers: markerHoldingsOf([
          marker(self, "MARKER_SCAR", 3),
          marker(self, "MARKER_SCAR_TEMP", 1),
        ]),
      };
      const condition = (value: number): ConditionDefinition => ({
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerIds: [createMarkerId("MARKER_SCAR"), createMarkerId("MARKER_SCAR_TEMP")],
        countCondition: { op: "GTE", value },
      });
      const evaluate = (c: ConditionDefinition): boolean =>
        evaluateTriggerCondition(
          c,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        );

      expect(evaluate(condition(4))).toBe(true);
      expect(evaluate(condition(5))).toBe(false);
    });

    it("UT-R-PS-01-158 [R-EFF-10]: countCondition counts every grant instance of the same markerId", () => {
      const self = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const owner = {
        ...self,
        markers: markerHoldingsOf([
          marker(self, "MARKER_SCAR", 1),
          { ...marker(self, "MARKER_SCAR", 1), markerInstanceId: createMarkerInstanceId("MI_2") },
        ]),
      };
      const condition = (value: number): ConditionDefinition => ({
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_SCAR"),
        countCondition: { op: "GTE", value },
      });
      const evaluate = (c: ConditionDefinition): boolean =>
        evaluateTriggerCondition(
          c,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        );

      expect(evaluate(condition(2))).toBe(true);
      expect(evaluate(condition(3))).toBe(false);
    });

    it("UT-R-PS-01-153: markerIds does not match when the target holds none of the listed markers, even for an LT countCondition", () => {
      const self = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const owner = { ...self, markers: markerHoldingsOf([marker(self, "MARKER_OTHER", 1)]) };
      const condition: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerIds: [createMarkerId("MARKER_SCAR"), createMarkerId("MARKER_SCAR_TEMP")],
        countCondition: { op: "LT", value: 4 },
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-040: does not match when the resolved target lacks the marker entirely", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT", { markers: NO_MARKERS });
      const condition: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_STOIC"),
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-041: does not match a different markerId held by the same target", () => {
      const self = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const owner = { ...self, markers: markerHoldingsOf([marker(self, "MARKER_OTHER", 1)]) };
      const condition: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_STOIC"),
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-042: countCondition compares the marker's stackCount instead of only checking presence", () => {
      const self = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const owner = { ...self, markers: markerHoldingsOf([marker(self, "MARKER_KYOCHO", 2)]) };
      const condition: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_KYOCHO"),
        countCondition: { op: "GTE", value: 2 },
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(true);
      const belowThreshold = {
        ...self,
        markers: markerHoldingsOf([marker(self, "MARKER_KYOCHO", 1)]),
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner: belowThreshold, skillDefinitionId: SKILL_ID, getUnit: () => belowThreshold },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-043: an absent marker is false with countCondition regardless of op/value (presence gates first)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT", { markers: NO_MARKERS });
      const gteOne: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_KYOCHO"),
        countCondition: { op: "GTE", value: 1 },
      };
      expect(
        evaluateTriggerCondition(
          gteOne,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-143: an absent marker stays false even for countCondition operators that a stackCount of 0 would satisfy (EQ 0, LTE 1)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT", { markers: NO_MARKERS });
      const eqZero: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_KYOCHO"),
        countCondition: { op: "EQ", value: 0 },
      };
      const lteOne: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_KYOCHO"),
        countCondition: { op: "LTE", value: 1 },
      };
      expect(
        evaluateTriggerCondition(
          eqZero,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          lteOne,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-044: throws when no context with getUnit is supplied", () => {
      const condition: ConditionDefinition = {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_STOIC"),
      };
      expect(() =>
        evaluateTriggerCondition(condition, { eventType: "TurnStarted", payload: {} }),
      ).toThrow(DomainValidationError);
    });
  });

  describe("ALIVE_UNIT_COUNT (RES-004, Issue #171, G-03/Issue #44)", () => {
    it("UT-R-PS-01-045: counts alive units on the owner's relative ALLY side, excludeSelf true", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const ally = unitAt("ALLY_1", "ALLY", "FRONT", "CENTER");
      const enemy = unitAt("ENEMY_1", "ENEMY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "ALIVE_UNIT_COUNT",
        side: "ALLY",
        excludeSelf: true,
        op: "GT",
        value: 0,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, units: [owner, ally, enemy] },
        ),
      ).toBe(true);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, units: [owner, enemy] },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-046: excludeSelf false counts the owner itself among ALLY", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "ALIVE_UNIT_COUNT",
        side: "ALLY",
        excludeSelf: false,
        op: "GT",
        value: 0,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, units: [owner] },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-047: excludes defeated units from the count", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const defeatedAlly = unitAt("ALLY_1", "ALLY", "FRONT", "CENTER", { currentHp: 0 });
      const condition: ConditionDefinition = {
        kind: "ALIVE_UNIT_COUNT",
        side: "ALLY",
        excludeSelf: true,
        op: "GT",
        value: 0,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, units: [owner, defeatedAlly] },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-048: side is relative to the owner (ENEMY counts the opposite side of the owner)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const enemy = unitAt("ENEMY_1", "ENEMY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "ALIVE_UNIT_COUNT",
        side: "ENEMY",
        excludeSelf: false,
        op: "EQ",
        value: 1,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, units: [owner, enemy] },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-049: throws when no context with units is supplied", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "ALIVE_UNIT_COUNT",
        side: "ALLY",
        excludeSelf: false,
        op: "GT",
        value: 0,
      };
      expect(() =>
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID },
        ),
      ).toThrow(DomainValidationError);
    });
  });

  describe("SELF_MEMORY_EQUIPPED (Issue #674)", () => {
    it("UT-R-PS-01-147: matches when the owner's side has the memoryDefinitionId equipped (owner.side)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "SELF_MEMORY_EQUIPPED",
        memoryDefinitionId: createMemoryDefinitionId("MEM_FATHERS_AND_MY_WISH", "condition"),
      };
      const memoriesBySide = {
        ALLY: [memoryDefinition("MEM_FATHERS_AND_MY_WISH")],
        ENEMY: [],
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, memoriesBySide },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-148: does not match when the owner's side lacks the memoryDefinitionId", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "SELF_MEMORY_EQUIPPED",
        memoryDefinitionId: createMemoryDefinitionId("MEM_FATHERS_AND_MY_WISH", "condition"),
      };
      const memoriesBySide = {
        ALLY: [memoryDefinition("MEM_OTHER")],
        ENEMY: [],
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, memoriesBySide },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-149: falls back to ownerSide when there is no owner (Memory evaluation context)", () => {
      const condition: ConditionDefinition = {
        kind: "SELF_MEMORY_EQUIPPED",
        memoryDefinitionId: createMemoryDefinitionId("MEM_FATHERS_AND_MY_WISH", "condition"),
      };
      const memoriesBySide = {
        ALLY: [memoryDefinition("MEM_FATHERS_AND_MY_WISH")],
        ENEMY: [],
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { ownerSide: "ALLY", memoriesBySide },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-150: throws when no context with memoriesBySide and an owner (or ownerSide) is supplied", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const condition: ConditionDefinition = {
        kind: "SELF_MEMORY_EQUIPPED",
        memoryDefinitionId: createMemoryDefinitionId("MEM_FATHERS_AND_MY_WISH", "condition"),
      };
      expect(() =>
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID },
        ),
      ).toThrow(DomainValidationError);
    });
  });

  describe("TURN_NUMBER (RES-004, Issue #171)", () => {
    it("UT-R-PS-01-050: compares context.turnNumber with op/value", () => {
      const owner = ownerWithCounter();
      const condition: ConditionDefinition = { kind: "TURN_NUMBER", op: "NEQ", value: 1 };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, turnNumber: 1 },
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, turnNumber: 2 },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-051: modulo compares (turnNumber mod modulo) against op/value (every 2nd turn)", () => {
      const owner = ownerWithCounter();
      const condition: ConditionDefinition = {
        kind: "TURN_NUMBER",
        op: "EQ",
        value: 0,
        modulo: 2,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, turnNumber: 2 },
        ),
      ).toBe(true);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, turnNumber: 3 },
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID, turnNumber: 4 },
        ),
      ).toBe(true);
    });

    it("UT-R-PS-01-052: throws when no context with turnNumber is supplied", () => {
      const owner = ownerWithCounter();
      const condition: ConditionDefinition = { kind: "TURN_NUMBER", op: "EQ", value: 1 };
      expect(() =>
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: {} },
          { owner, skillDefinitionId: SKILL_ID },
        ),
      ).toThrow(DomainValidationError);
    });
  });

  describe("HP_RATIO_CROSSED (R-PS-01: HP割合が閾値を上から下へ跨いだときだけ成立する)", () => {
    const condition: ConditionDefinition = {
      kind: "HP_RATIO_CROSSED",
      threshold: 0.5,
      direction: "DOWN",
    };
    const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
    const context = { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner };
    const crossed = (hpBefore: unknown, hpAfter: unknown): boolean =>
      evaluateTriggerCondition(
        condition,
        {
          eventType: "TurnStarted",
          payload: { hpBefore, hpAfter },
          targetUnitIds: [owner.battleUnitId],
          targetMaximumHp: { [owner.battleUnitId]: 100 },
        },
        context,
      );

    it("UT-R-PS-01-154: matches a reduction that goes from above the threshold to at or below it", () => {
      expect(crossed(60, 40)).toBe(true);
      // ちょうど50%は「以下」に含まれる。
      expect(crossed(51, 50)).toBe(true);
    });

    it("UT-R-PS-01-155: does not match a reduction that stays below or starts exactly at the threshold, nor one that stays above it", () => {
      expect(crossed(40, 30)).toBe(false);
      expect(crossed(50, 30)).toBe(false);
      expect(crossed(90, 60)).toBe(false);
    });

    it("UT-R-PS-01-156: matches again after the HP was healed back above the threshold, because each crossing is judged from that event's own before/after", () => {
      expect(crossed(60, 45)).toBe(true);
      expect(crossed(45, 40)).toBe(false);
      // 回復で55へ戻った後の被弾。
      expect(crossed(55, 48)).toBe(true);
    });

    it("UT-R-PS-01-157: missing or non-number hpBefore/hpAfter and an event without its event-time maximum HP are not matches", () => {
      expect(crossed(undefined, 40)).toBe(false);
      expect(crossed(60, "40")).toBe(false);
      // 所有者の現在の最大HP（100）で代用すると成立して見える。
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: { hpBefore: 60, hpAfter: 40 },
            targetUnitIds: [owner.battleUnitId],
          },
          context,
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-200: judges the HP a unit spent by itself from the before/after of its ResourceChanged, which names the unit in the payload and has no target", () => {
      const spent = (payload: Readonly<Record<string, unknown>>, withMaximumHp = true): boolean =>
        evaluateTriggerCondition(
          condition,
          {
            eventType: "ResourceChanged",
            payload: { battleUnitId: owner.battleUnitId, resource: "HP", ...payload },
            sourceUnitId: owner.battleUnitId,
            ...(withMaximumHp ? { targetMaximumHp: { [owner.battleUnitId]: 100 } } : {}),
          },
          context,
        );
      expect(spent({ before: 100, after: 40 })).toBe(true);
      expect(spent({ before: 51, after: 50 })).toBe(true);
      expect(spent({ before: 50, after: 20 })).toBe(false);
      expect(spent({ before: 100, after: 60 })).toBe(false);
      expect(spent({ before: 40, after: 100 })).toBe(false);
      expect(spent({ before: 100, after: 40 }, false)).toBe(false);
      // APやEXゲージの増減は、値の上で跨いで見えてもHPではない。
      expect(spent({ resource: "EX", before: 100, after: 40 })).toBe(false);
    });
  });

  describe("DAMAGE_MAX_HP_RATIO (R-PS-01: 1ヒットの被弾量を最大HP比で照合する)", () => {
    const condition: ConditionDefinition = {
      kind: "DAMAGE_MAX_HP_RATIO",
      field: "hitPointDamage",
      op: "GTE",
      value: 0.15,
    };

    it("UT-R-PS-01-138: compares the event's damage field against the TRIGGER_TARGET's maximum HP (GTE boundary is inclusive)", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      // 発生時点の最大HP 100: 15ダメージ = ちょうど15% -> 成立、14 -> 不成立。
      const context = {
        owner,
        skillDefinitionId: SKILL_ID,
        getUnit: () => owner,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: { hitPointDamage: 15 },
            targetUnitIds: [owner.battleUnitId],
            targetMaximumHp: { [owner.battleUnitId]: 100 },
          },
          context,
        ),
      ).toBe(true);
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: { hitPointDamage: 14 },
            targetUnitIds: [owner.battleUnitId],
            targetMaximumHp: { [owner.battleUnitId]: 100 },
          },
          context,
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-139: a missing or non-number damage field and an unresolvable target are not matches", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      const context = {
        owner,
        skillDefinitionId: SKILL_ID,
        getUnit: () => owner,
      };
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: {},
            targetUnitIds: [owner.battleUnitId],
            targetMaximumHp: { [owner.battleUnitId]: 100 },
          },
          context,
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: { hitPointDamage: "15" },
            targetUnitIds: [owner.battleUnitId],
            targetMaximumHp: { [owner.battleUnitId]: 100 },
          },
          context,
        ),
      ).toBe(false);
      expect(
        evaluateTriggerCondition(
          condition,
          { eventType: "TurnStarted", payload: { hitPointDamage: 15 }, targetUnitIds: [] },
          context,
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-140: the current board never stands in for a missing event-time maximum HP", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: { hitPointDamage: 100 },
            targetUnitIds: [owner.battleUnitId],
          },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(false);
    });

    it("UT-R-PS-01-142 (Issue #586, R-NUM-02): the boundary is exactly hit against the truncated event-time maximum HP even when it is fractional", () => {
      const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
      // 切り捨て後の最大HP100に対し15ダメージ＝ちょうど15%（GTE 0.15は成立）。
      // 分母を切り捨て前の100.5のまま使うと15/100.5≒0.1492…となり不成立になる。
      expect(
        evaluateTriggerCondition(
          condition,
          {
            eventType: "TurnStarted",
            payload: { hitPointDamage: 15 },
            targetUnitIds: [owner.battleUnitId],
            targetMaximumHp: { [owner.battleUnitId]: 100.5 },
          },
          { owner, skillDefinitionId: SKILL_ID, getUnit: () => owner },
        ),
      ).toBe(true);
    });
  });
});

describe("evaluateTriggerCondition: ATTRIBUTE_ADVANTAGE (R-ATR-05)", () => {
  const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT", {
    attribute: "SHY",
    subAttribute: "SMART",
  });
  const evaluate = (target: BattleUnit) => {
    const units = [owner, target];
    return evaluateTriggerCondition(
      { kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "TRIGGER_SOURCE" } },
      { eventType: "TurnStarted", payload: {}, sourceUnitId: target.battleUnitId },
      {
        owner,
        skillDefinitionId: SKILL_ID,
        getUnit: (id) => units.find((unit) => unit.battleUnitId === id),
      },
    );
  };

  it("UT-R-ATR-05-008: the PS owner is the attacker; main and sub attribute advantages both hold", () => {
    expect(evaluate(unitAt("E_CUTE", "ENEMY", "FRONT", "LEFT", { attribute: "CUTE" }))).toBe(true);
    expect(evaluate(unitAt("E_AGG", "ENEMY", "FRONT", "LEFT", { attribute: "AGGRESSIVE" }))).toBe(
      true,
    );
  });

  it("UT-R-ATR-05-009: the target's sub attribute is not considered, and an unresolvable target is not a match", () => {
    expect(
      evaluate(
        unitAt("E_SHY_CUTE", "ENEMY", "FRONT", "LEFT", { attribute: "SHY", subAttribute: "CUTE" }),
      ),
    ).toBe(false);
    expect(
      evaluateTriggerCondition(
        { kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "TRIGGER_SOURCE" } },
        { eventType: "TurnStarted", payload: {} },
        { owner, skillDefinitionId: SKILL_ID, getUnit: () => undefined },
      ),
    ).toBe(false);
  });

  it("UT-R-ATR-05-010: throws without an owner (Memory evaluation has no attacking unit)", () => {
    expect(() =>
      evaluateTriggerCondition(
        { kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "TRIGGER_SOURCE" } },
        { eventType: "TurnStarted", payload: {} },
        { ownerSide: "ALLY", getUnit: () => undefined },
      ),
    ).toThrow(DomainValidationError);
  });
});

describe("evaluateTriggerCondition: SELECTED_TARGET_STATE (R-PS-09)", () => {
  const owner = unitAt("OWNER", "ALLY", "FRONT", "CENTER");
  const farthestIsCute: ConditionDefinition = {
    kind: "SELECTED_TARGET_STATE",
    selector: {
      kind: "SELECT",
      side: "ENEMY",
      count: 1,
      filters: [],
      order: ["FARTHEST"],
      includeDefeated: false,
    },
    field: "ATTRIBUTE",
    op: "EQ",
    value: "CUTE",
  };
  const evaluate = (units: readonly BattleUnit[]) =>
    evaluateTriggerCondition(
      farthestIsCute,
      { eventType: "TurnStarted", payload: {} },
      { owner, skillDefinitionId: SKILL_ID, units: [owner, ...units] },
    );

  it("UT-R-PS-09-001: evaluates the field against the unit the selector picks (the farthest enemy), not against any enemy", () => {
    const near = unitAt("E_NEAR", "ENEMY", "FRONT", "CENTER", { attribute: "CUTE" });
    const far = unitAt("E_FAR", "ENEMY", "BACK", "LEFT", { attribute: "CLEVER" });
    expect(evaluate([near, far])).toBe(false);
    expect(evaluate([near, { ...far, attribute: "CUTE" }])).toBe(true);
  });

  it("UT-R-PS-09-002: a defeated farthest enemy is skipped, so the selection moves to the next one", () => {
    const near = unitAt("E_NEAR", "ENEMY", "FRONT", "CENTER", { attribute: "CUTE" });
    const far = unitAt("E_FAR", "ENEMY", "BACK", "LEFT", {
      attribute: "CLEVER",
      currentHp: 0,
    });
    expect(evaluate([near, far])).toBe(true);
  });

  it("UT-R-PS-09-003: an empty selection is not a match", () => {
    expect(evaluate([])).toBe(false);
  });

  it("UT-R-PS-09-004: throws without an owner or without the unit list", () => {
    expect(() =>
      evaluateTriggerCondition(
        farthestIsCute,
        { eventType: "TurnStarted", payload: {} },
        { ownerSide: "ALLY", units: [] },
      ),
    ).toThrow(DomainValidationError);
    expect(() =>
      evaluateTriggerCondition(
        farthestIsCute,
        { eventType: "TurnStarted", payload: {} },
        { owner, skillDefinitionId: SKILL_ID },
      ),
    ).toThrow(DomainValidationError);
  });
});

describe("evaluateTriggerCondition: TRIGGER_SKILL_USE_TARGET (R-PS-04)", () => {
  const owner = unitAt("OWNER", "ALLY", "FRONT", "CENTER");
  const other = unitAt("OTHER", "ALLY", "FRONT", "LEFT");
  const receivedBySelf: ConditionDefinition = {
    kind: "TRIGGER_SKILL_USE_TARGET",
    target: { kind: "SELF" },
  };
  const evaluate = (processed: readonly BattleUnitId[] | undefined) =>
    evaluateTriggerCondition(
      receivedBySelf,
      { eventType: "TurnStarted", payload: {}, sourceUnitId: other.battleUnitId },
      {
        owner,
        skillDefinitionId: SKILL_ID,
        getUnit: (id) => [owner, other].find((unit) => unit.battleUnitId === id),
        triggerSkillUse: {
          skillUseId: () => undefined,
          hitUnitIds: () => new Set(),
          processedTargetUnitIds: () => processed,
          isSettled: () => false,
        },
      },
    );

  it("UT-R-PS-04-023: holds only when the triggering skill use actually processed the referenced unit (a self-buff of another ally or a PS aimed only at others does not count)", () => {
    expect(evaluate([other.battleUnitId, owner.battleUnitId])).toBe(true);
    expect(evaluate([other.battleUnitId])).toBe(false);
    expect(evaluate([])).toBe(false);
    // 契機がスキル使用に属さない（記録を持たない）なら受けた事実も無い。
    expect(evaluate(undefined)).toBe(false);
  });

  it("UT-R-PS-04-024: throws without the triggering skill use record (only a PS trigger / activationCondition supplies it)", () => {
    expect(() =>
      evaluateTriggerCondition(
        receivedBySelf,
        { eventType: "TurnStarted", payload: {} },
        { owner, skillDefinitionId: SKILL_ID },
      ),
    ).toThrow(DomainValidationError);
  });
});

describe("evaluateTriggerCondition: 予備選出で未確定の対象 (決定B59)", () => {
  const owner = unitAt("OWNER", "ALLY", "FRONT", "LEFT");
  const enemy = unitAt("ENEMY", "ENEMY", "FRONT", "LEFT");
  const isDefeatedTarget: ConditionDefinition = {
    kind: "TARGET_STATE",
    target: { kind: "TRIGGER_TARGET" },
    field: "IS_ALIVE",
    op: "EQ",
    value: false,
  };
  const evaluate = (
    condition: ConditionDefinition,
    maximumEnemies: number,
    targetUnitIds: readonly BattleUnitId[] = [],
  ) =>
    evaluateTriggerCondition(
      condition,
      {
        eventType: "SkillUseStarting",
        payload: {},
        targetUnitIds,
        undeterminedTargets: [
          {
            allyCount: { minimum: 0, maximum: 0 },
            enemyCount: { minimum: 0, maximum: maximumEnemies },
          },
        ],
      },
      {
        owner,
        skillDefinitionId: SKILL_ID,
        getUnit: (id) => [owner, enemy].find((unit) => unit.battleUnitId === id),
      },
    );

  it("UT-R-PS-01-183: a condition no known target satisfies stays unknown while an undetermined target may satisfy it, so neither it nor its negation holds", () => {
    expect(evaluate(isDefeatedTarget, 1, [enemy.battleUnitId])).toBe(false);
    expect(evaluate({ kind: "NOT", condition: isDefeatedTarget }, 1, [enemy.battleUnitId])).toBe(
      false,
    );
    // 未確定の指定が0体にしかならなければ、判明した対象だけで否定できる。
    expect(evaluate({ kind: "NOT", condition: isDefeatedTarget }, 0, [enemy.battleUnitId])).toBe(
      true,
    );
  });

  it("UT-R-PS-01-184: a known target that satisfies the condition is enough, and conditions on other references are unaffected", () => {
    const alive: ConditionDefinition = { ...isDefeatedTarget, value: true };
    expect(evaluate(alive, 1, [enemy.battleUnitId])).toBe(true);
    const ownerDefeated: ConditionDefinition = { ...isDefeatedTarget, target: { kind: "SELF" } };
    expect(evaluate({ kind: "NOT", condition: ownerDefeated }, 1)).toBe(true);
  });
});

describe("evaluateTriggerCondition: TARGET_STATE field SIDE", () => {
  const owner = unitAt("OWNER", "ENEMY", "FRONT", "LEFT");
  const mate = unitAt("MATE", "ENEMY", "FRONT", "CENTER");
  const opponent = unitAt("OPPONENT", "ALLY", "FRONT", "LEFT");
  const units = [owner, mate, opponent];
  const sourceIsAlly: ConditionDefinition = {
    kind: "TARGET_STATE",
    target: { kind: "TRIGGER_SOURCE" },
    field: "SIDE",
    op: "EQ",
    value: "ALLY",
  };

  it("UT-R-PS-01-199: the side is relative to the PS owner", () => {
    const evaluate = (source: BattleUnit) =>
      evaluateTriggerCondition(
        sourceIsAlly,
        { eventType: "TurnStarted", payload: {}, sourceUnitId: source.battleUnitId },
        { owner, getUnit: (id) => units.find((unit) => unit.battleUnitId === id) },
      );

    expect(evaluate(mate)).toBe(true);
    expect(evaluate(opponent)).toBe(false);
  });
});
