import { describe, expect, it } from "vitest";
import { loadProductionSnapshot, unitFrom } from "../../../testing/fixtures/index.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import {
  PRODUCTION_CATALOG_DIR,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  createRuntimeCounterId,
  createSkillDefinitionId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import { createHitPoint } from "../../../domain/battle/model/resource-gauge.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
} from "../../../testing/production-unit/passive-activation.js";
import { observeCumulativeThresholdCounter } from "../../../testing/production-unit/runtime-counter.js";
import { realDamage, skillUseCompleted } from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_GRAN_GARDON_CEX`（複合戦術演習のボス「グランガルドン」）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 単位は**スキル使用1回**。実 `catalog/` の未改変定義を実経路へ通し、下表が
 * 「発動したか」「誰が対象になったか」「何が起きたか」を1行ずつ宣言する。`intent` は
 * 原文の該当句で、`raw/` がCIに存在しない以上、転記が正しいかをレビューできる
 * 唯一の接点になる。
 */

const UNIT_DEFINITION_ID = "UNIT_GRAN_GARDON_CEX";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

const AP_COST = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;
const PP_COST = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

/** 既定順で先に来る前列より、後列の残りHPを多くした敵配置。 */
const RICHER_BACK = [
  { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
  {
    id: "enemy:back",
    position: { column: "CENTER", row: "BACK" },
    state: { currentHp: createHitPoint(6000, 10000) },
  },
] as const;

/** これまでにアクティブスキルを `count` 回使い終えた局面。 */
function activeSkillUses(count: number) {
  return {
    skillCounters: {
      [createSkillDefinitionId("SKL_GRAN_GARDON_CEX_PS2")]: {
        [createRuntimeCounterId("SKL_GRAN_GARDON_CEX_PS2_AS_USES")]: { value: count, carry: 0 },
      },
    },
  };
}

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_EX",
    intent:
      "敵横一列に威力70.2で攻撃し、1行動の間行動速度を100低下させる。速度デバフは自身のHPが少ないほど高い効果を発揮し、HP25%時点で最高値となる",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GRAN_GARDON_CEX_EX" },
    board: { subject: { state: { currentHp: createHitPoint(2500, 10000) } } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_DAMAGE", targets: ["enemy:left"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN", targets: ["enemy:left"] },
      ],
      hpDeltas: { "enemy:front": -351, "enemy:left": -351 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN",
          magnitude: -100,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:left",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN",
          magnitude: -100,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_EX",
    intent: "(HP62.5%): 速度低下はHP100%の0とHP25%の100の中間になる",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GRAN_GARDON_CEX_EX" },
    board: { subject: { state: { currentHp: createHitPoint(6250, 10000) } } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_DAMAGE", targets: ["enemy:left"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN", targets: ["enemy:left"] },
      ],
      hpDeltas: { "enemy:front": -351, "enemy:left": -351 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN",
          magnitude: -50,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:left",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN",
          magnitude: -50,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_EX",
    intent: "(HP25%未満): 速度低下は最高値の100から増えない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GRAN_GARDON_CEX_EX" },
    board: { subject: { state: { currentHp: createHitPoint(1000, 10000) } } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_DAMAGE", targets: ["enemy:left"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN", targets: ["enemy:left"] },
      ],
      hpDeltas: { "enemy:front": -351, "enemy:left": -351 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN",
          magnitude: -100,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:left",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_EX_SPEED_DOWN",
          magnitude: -100,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS1",
    intent: "敵全体に威力46.8で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS1" },
    board: { subject: { state: { currentHp: createHitPoint(4999, 10000) } } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_AS1_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_AS1_DAMAGE", targets: ["enemy:left"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_AS1_DAMAGE", targets: ["enemy:back"] },
      ],
      hpDeltas: { "enemy:front": -234, "enemy:left": -234, "enemy:back": -234 },
      resources: AP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS1", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS1",
    intent: "(不成立): 自身のHPが50%以上の場合、このスキルは発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS1" },
    board: { subject: { state: { currentHp: createHitPoint(5000, 10000) } } },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS2",
    intent: "敵2体に威力70.2で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GRAN_GARDON_CEX_AS2" },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_AS2_DAMAGE", targets: ["enemy:left"] },
      ],
      hpDeltas: { "enemy:front": -351, "enemy:left": -351 },
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS1",
    intent:
      "累計で最大HP×10%のダメージを受けた際に発動。味方全体に対し、攻撃力を3%、防御力を3%上昇させる（重複可・解除不可）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS1",
      trigger: realDamage({ from: "enemy:front", to: "ally:subject", skillType: "AS", power: 2 }),
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_ATK_UP", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_DEF_UP", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_ATK_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_DEF_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_ATK_UP", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_DEF_UP", targets: ["ally:back"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_ATK_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_DEF_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_ATK_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_DEF_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_ATK_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS1_DEF_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS1",
    intent: "(不成立): 累計が最大HP×10%に届かなければ発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS1",
      trigger: realDamage({ from: "enemy:front", to: "ally:subject", skillType: "AS", power: 1.9 }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS1",
    intent: "(不成立): 自身以外の味方が生存していない場合、このスキルは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS1",
      trigger: realDamage({ from: "enemy:front", to: "ally:subject", skillType: "AS", power: 2 }),
    },
    board: { allies: [] },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
    intent: "アクティブスキルを2回使用するたびに発動。最も残りHPの多い敵単体に威力93.6で攻撃する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
    },
    board: { allies: [], enemies: RICHER_BACK, subject: { state: activeSkillUses(1) } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS2_DAMAGE", targets: ["enemy:back"] },
      ],
      hpDeltas: { "enemy:back": -468 },
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
    intent: "自身が対象に対して有利属性だった場合、さらに威力46.8で追加攻撃する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
    },
    board: {
      allies: [],
      enemies: RICHER_BACK.map((enemy) => ({ ...enemy, attribute: "SMART" as const })),
      subject: { attribute: "CUTE", state: activeSkillUses(1) },
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS2_DAMAGE", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_GRAN_GARDON_CEX_PS2_ADVANTAGE_DAMAGE",
          targets: ["enemy:back"],
        },
      ],
      hpDeltas: { "enemy:back": -702 },
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
    intent: "(不成立): 1回目のアクティブスキルでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
    },
    board: { allies: [], enemies: RICHER_BACK },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
    intent: "(不成立): 自身以外の味方が生存している場合、このスキルは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GRAN_GARDON_CEX_PS2",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
    },
    board: { enemies: RICHER_BACK, subject: { state: activeSkillUses(1) } },

    expected: { activated: false },
  },
];

describe("production Catalog UNIT_GRAN_GARDON_CEX (グランガルドン)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-GRAN-GARDON-CEX-001: $skillDefinitionId — $intent",
    ({ use, board, precedingActions, expected }) => {
      expect(
        observeSkillUse({
          snapshot,
          unitDefinitionId: UNIT_DEFINITION_ID,
          use,
          ...(board === undefined ? {} : { board }),
          ...(precedingActions === undefined ? {} : { precedingActions }),
        }),
      ).toEqual(expected);
    },
  );

  it("IT-UNIT-GRAN-GARDON-CEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
    const unit = unitFrom(snapshot, UNIT_DEFINITION_ID);
    const declared = [
      ...unit.activeSkillDefinitionIds,
      ...unit.passiveSkillDefinitionIds,
      ...(unit.extraSkillDefinitionId === undefined ? [] : [unit.extraSkillDefinitionId]),
    ];
    expect([...new Set(BEHAVIOURS.map((entry) => entry.skillDefinitionId))].sort()).toEqual(
      [...declared].sort(),
    );
  });

  it("IT-UNIT-GRAN-GARDON-CEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
    resetExecutedActionIds();
    for (const { use, board, precedingActions } of BEHAVIOURS) {
      observeSkillUse({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        use,
        ...(board === undefined ? {} : { board }),
        ...(precedingActions === undefined ? {} : { precedingActions }),
      });
    }
    expect(
      unexecutedEffectActionIds(
        unitEffectActionClosure(snapshot, UNIT_DEFINITION_ID),
        collectedExecutedActionIds(),
      ),
    ).toEqual([]);
  });

  it("IT-UNIT-GRAN-GARDON-CEX-004 [R-EFF-11]: PS1の累計は自身の最大HPの10%ごとに1つ進み、届かない被弾では発動条件が成立しない", () => {
    const observed = observeCumulativeThresholdCounter(
      snapshot,
      UNIT_DEFINITION_ID,
      "SKL_GRAN_GARDON_CEX_PS1",
    );
    expect(observed.declaration).toEqual({
      counter: "SKL_GRAN_GARDON_CEX_PS1_CUMULATIVE_DAMAGE_RATIO",
      scope: "SKILL_RUNTIME",
      maxHpRatio: 0.1,
    });
    expect(observed.subThreshold.triggerMatched).toBe(false);
    expect(observed.atThreshold).toMatchObject({
      changes: [{ before: 0, after: 1 }],
      triggerMatched: true,
    });
    expect(observed.crossing.changes).toMatchObject([{ before: 0, after: 2 }]);
  });

  it("IT-UNIT-GRAN-GARDON-CEX-005 [R-EFF-11]: PS2は味方の生存中のアクティブスキルも回数に数え、味方が全員倒れた後の1回目でも通算2回目なら発動する", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      allies: [{ id: "ally:front", position: { column: "LEFT", row: "FRONT" } }],
    });
    const useActiveSkill = (units: readonly BattleUnit[], battleId: string) => {
      const chain = openPassiveChain({
        definitions: board.definitions,
        actorUnitId: "ally:subject",
        battleId,
      });
      const after = chain.fire(
        skillUseCompleted({ actor: "ally:subject", targets: ["enemy:front"], skillType: "AS" }),
        units,
      );
      return { after, activated: activatedPassiveSkillIds(chain) };
    };

    const accompanied = useActiveSkill(board.units, "B_GRAN_GARDON_ACCOMPANIED");
    expect(accompanied.activated).toEqual([]);

    const alone = accompanied.after.map((unit) =>
      unit.battleUnitId === "ally:front" ? { ...unit, currentHp: createHitPoint(0, 10000) } : unit,
    );
    expect(useActiveSkill(alone, "B_GRAN_GARDON_ALONE").activated).toEqual([
      "SKL_GRAN_GARDON_CEX_PS2",
    ]);
  });
});
