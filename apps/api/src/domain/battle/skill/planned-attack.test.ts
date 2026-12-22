import { describe, expect, it } from "vitest";
import {
  createTargetBindingId,
  type AttackKey,
  type EffectActionDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectSequenceInput } from "../../catalog/definitions/effect-sequence.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { createBattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { TriggerContext } from "../targeting/target-selection-policy.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";
import type { PlannedAttack } from "./planned-attack.js";
import { resolveDeferredBinding, resolveSkillOrder } from "./skill-resolution-service.js";

function unit(
  id: string,
  side: Side,
  position: FormationPosition,
  appliedEffects: readonly AppliedEffect[] = [],
): BattleUnit {
  const created = createBattleUnit(
    {
      enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
      battleUnitId: createBattleUnitId(id),
      unitDefinitionId: createUnitDefinitionId("UNIT_001"),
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
    },
    side,
    { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 },
  );
  return { ...created, appliedEffects };
}

const HIT = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_HIT",
    kind: "DAMAGE",
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: 1,
      critical: { mode: "NORMAL" },
    },
  },
  "effectAction",
);
const EFFECT_ACTIONS = new Map<EffectActionDefinitionId, EffectActionDefinition>([
  [HIT.effectActionDefinitionId, HIT],
]);

type Step = EffectSequenceInput["steps"][number];
type Target = NonNullable<Step["target"]>;
const binding = (targetBindingId: string): Target => ({ kind: "BINDING", targetBindingId });
const hit = (target: Target, attackKey: string): Step => ({
  kind: "ACTION",
  target,
  actions: [{ effectActionDefinitionId: "ACT_HIT", attackKey }],
});

const ACTOR = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
const FAR = unit("FAR", "ENEMY", { column: "RIGHT", row: "FRONT" });
const MIDDLE = unit("MIDDLE", "ENEMY", { column: "CENTER", row: "FRONT" });
const NEAR = unit("NEAR", "ENEMY", { column: "LEFT", row: "FRONT" });
const BOARD = [ACTOR, FAR, MIDDLE, NEAR];

function plan(
  resolution: EffectSequenceInput,
  actor = ACTOR,
  units: readonly BattleUnit[] = BOARD,
  triggerContext?: TriggerContext,
) {
  const skill = createSkillDefinition({
    skillDefinitionId: "SKL_1",
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: { kind: "IMMEDIATE", ...resolution },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "1" },
  });
  return resolveSkillOrder(skill, actor, units, EFFECT_ACTIONS, triggerContext);
}

const main = ({ attacks }: { readonly attacks?: ReadonlyMap<AttackKey, PlannedAttack> }) =>
  attacks?.get("MAIN" as AttackKey);
const originOf = (attack: PlannedAttack | undefined) =>
  attack?.origin.status === "RESOLVED" ? attack.origin.battleUnitId : attack?.origin.status;
const selectedBy = (attack: PlannedAttack | undefined) =>
  attack?.references.map(({ path, selection }) => [
    path,
    selection?.units.map(({ battleUnitId }) => battleUnitId),
  ]);

const FAR_TO_NEAR: EffectSequenceInput["targetBindings"] = [
  {
    targetBindingId: "TGT_BASE",
    selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["FARTHEST"] },
  },
  {
    targetBindingId: "TGT_ROW",
    selector: {
      kind: "BINDING_DERIVED",
      side: "ENEMY",
      base: binding("TGT_BASE"),
      area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
    },
  },
  {
    targetBindingId: "TGT_ADJACENT",
    selector: {
      kind: "BINDING_DERIVED",
      side: "ENEMY",
      base: binding("TGT_BASE"),
      area: { kind: "ADJACENT_ORTHOGONAL" },
    },
  },
  {
    targetBindingId: "TGT_TWO",
    selector: { kind: "SELECT", side: "ENEMY", count: 2, order: ["FARTHEST"] },
  },
];
describe("攻撃ごとの確定対象 (B34, B35)", () => {
  it("UT-R-ATM-ATK-001: 範囲攻撃の起点は、範囲の並び順の先頭ではなく基準の1体になる", () => {
    const resolved = plan({
      targetBindings: FAR_TO_NEAR,
      attacks: [{ attackKey: "MAIN", attackType: "RANGE", origin: binding("TGT_BASE") }],
      steps: [hit(binding("TGT_ROW"), "MAIN")],
    });
    const attack = main(resolved);
    expect(attack?.definition.attackType).toBe("RANGE");
    expect(originOf(attack)).toBe("FAR");
    expect(selectedBy(attack)).toEqual([["steps[0].actions[0]", ["NEAR", "MIDDLE", "FAR"]]]);
  });

  it("UT-R-ATM-ATK-002: 複数体指定は選択順の先頭を起点にする", () => {
    const attack = main(
      plan({
        targetBindings: FAR_TO_NEAR,
        attacks: [
          {
            attackKey: "MAIN",
            attackType: "MULTIPLE",
            origin: { kind: "FIRST_OF_BINDING", targetBindingId: "TGT_TWO" },
          },
        ],
        steps: [hit(binding("TGT_TWO"), "MAIN")],
      }),
    );
    expect(originOf(attack)).toBe("FAR");
  });

  it("UT-R-ATM-ATK-003: 同じ効果定義の参照を位置で区別し、束縛の選択結果をそのまま共有する", () => {
    const resolved = plan({
      targetBindings: FAR_TO_NEAR,
      attacks: [{ attackKey: "MAIN", attackType: "RANGE", origin: binding("TGT_BASE") }],
      steps: [
        hit(binding("TGT_BASE"), "MAIN"),
        {
          kind: "BRANCH",
          condition: { kind: "TRUE" },
          thenSteps: [hit(binding("TGT_ADJACENT"), "MAIN")],
        },
      ],
    });
    expect(selectedBy(main(resolved))).toEqual([
      ["steps[0].actions[0]", ["FAR"]],
      ["steps[1].thenSteps[0].actions[0]", ["MIDDLE"]],
    ]);
    expect(main(resolved)?.references[1]?.selection).toBe(
      resolved.resolvedBindings.get(createTargetBindingId("TGT_ADJACENT")),
    );
  });

  it("UT-R-ATM-ATK-004: 未確定の起点は0体と区別し、束縛が確定した時点で一度だけ埋める", () => {
    const resolution: EffectSequenceInput = {
      targetBindings: [
        {
          targetBindingId: "TGT_LATE",
          selector: { kind: "SELECT", side: "ENEMY", count: 1 },
          evaluation: "ON_FIRST_REFERENCE",
        },
      ],
      attacks: [{ attackKey: "MAIN", attackType: "SINGLE", origin: binding("TGT_LATE") }],
      steps: [hit(binding("TGT_LATE"), "MAIN")],
    };
    const late = createTargetBindingId("TGT_LATE");
    const resolved = plan(resolution);
    expect(main(resolved)?.origin).toEqual({ status: "PENDING" });
    resolveDeferredBinding(resolved, late, ACTOR, [ACTOR, MIDDLE]);
    expect(originOf(main(resolved))).toBe("MIDDLE");
    resolveDeferredBinding(resolved, late, ACTOR, [ACTOR, NEAR]);
    expect(originOf(main(resolved))).toBe("MIDDLE");

    const withoutEnemy = plan(resolution);
    resolveDeferredBinding(withoutEnemy, late, ACTOR, [ACTOR]);
    expect(main(withoutEnemy)?.origin).toEqual({ status: "NONE" });
  });

  it("UT-R-ATM-ATK-005: 契機の1体を起点にし、契機が無ければ未確定のままにする", () => {
    const resolution: EffectSequenceInput = {
      attacks: [{ attackKey: "MAIN", attackType: "SINGLE", origin: { kind: "TRIGGER_SOURCE" } }],
      steps: [
        {
          kind: "BRANCH",
          condition: { kind: "TRUE" },
          thenSteps: [hit({ kind: "TRIGGER_SOURCE" }, "MAIN")],
        },
      ],
    };
    const attack = main(
      plan(resolution, ACTOR, BOARD, { triggerSourceUnitId: createBattleUnitId("MIDDLE") }),
    );
    expect(originOf(attack)).toBe("MIDDLE");
    expect(selectedBy(attack)).toEqual([["steps[0].thenSteps[0].actions[0]", ["MIDDLE"]]]);
    expect(main(plan(resolution))?.origin).toEqual({ status: "PENDING" });
  });

  it("UT-R-ATM-ATK-006: 混乱で攻撃の陣営が反転したら、起点だけに使う束縛も同じ陣営から選ぶ", () => {
    const definitionId = createEffectActionDefinitionId("ACT_CONFUSION");
    const confused = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, [
      {
        effectInstanceId: createEffectInstanceId("ei-confusion"),
        effectActionDefinitionId: definitionId,
        kindKey: effectKindKeyFromDefinitionId(definitionId),
        duplicate: true,
        sourceUnitId: createBattleUnitId("MIDDLE"),
        targetUnitId: createBattleUnitId("ACTOR"),
        magnitude: 0,
        categories: ["DEBUFF"],
        statusKind: "CONFUSION",
        statusDetails: { confusion: { damageReductionRate: 0.3, lowAttackBaseDamageRate: 0.1 } },
        duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
        appliedTurnNumber: 1,
      },
    ]);
    const attack = main(
      plan(
        {
          targetBindings: [
            {
              targetBindingId: "TGT_ALL",
              selector: { kind: "SELECT", side: "ENEMY", count: "ALL" },
            },
            {
              targetBindingId: "TGT_ORIGIN",
              selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["LOWEST_HP_RATIO"] },
            },
          ],
          attacks: [{ attackKey: "MAIN", attackType: "RANGE", origin: binding("TGT_ORIGIN") }],
          steps: [hit(binding("TGT_ALL"), "MAIN")],
        },
        confused,
        [confused, MIDDLE],
      ),
    );
    expect(originOf(attack)).toBe("ACTOR");
  });
});
