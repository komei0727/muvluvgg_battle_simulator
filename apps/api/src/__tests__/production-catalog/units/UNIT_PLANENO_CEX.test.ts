import { describe, expect, it } from "vitest";
import { loadProductionSnapshot, unitFrom } from "../../../testing/fixtures/index.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import {
  PRODUCTION_CATALOG_DIR,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  type BoardUnitSpec,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import { createHitPoint } from "../../../domain/battle/model/resource-gauge.js";
import { observeEffectExpiry } from "../../../testing/production-unit/effect-expiry.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
} from "../../../testing/production-unit/passive-activation.js";
import { observeLifecycleDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import {
  continuousDamageApplied,
  realDamage,
  turnStarted,
} from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_PLANENO_CEX`（複合戦術演習の敵「プラネノ」）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 単位は**スキル使用1回**。実 `catalog/` の未改変定義を実経路へ通し、下表が
 * 「発動したか」「誰が対象になったか」「何が起きたか」を1行ずつ宣言する。`intent` は
 * 原文の該当句で、`raw/` がCIに存在しない以上、転記が正しいかをレビューできる
 * 唯一の接点になる。
 */

const UNIT_DEFINITION_ID = "UNIT_PLANENO_CEX";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

const AP_COST = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;
const PP_COST = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

const COSMOL = "MARKER_PLANENO_CEX_COSMOL";

function cosmol(stackCount: number) {
  return [{ markerId: COSMOL, stackCount }];
}

const THREE_ALLIES: readonly BoardUnitSpec[] = [
  { id: "ally:front", position: { column: "LEFT", row: "FRONT" } },
  { id: "ally:right", position: { column: "RIGHT", row: "FRONT" } },
  { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
];

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_PLANENO_CEX_AS1",
    intent:
      "味方のそれぞれに付与されている「コスモル」の数に応じて、1つ以上: 攻撃力と防御力を10%上昇（重複可）、3つ以上: さらに3ヒットまで被ダメージを20%減少（重複可）、5つ以上: さらに1行動の間、与ダメージを20%増加（重複可）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_PLANENO_CEX_AS1" },
    board: {
      subject: { markers: cosmol(1) },
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, markers: cosmol(3) },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" }, markers: cosmol(5) },
        { id: "ally:none", position: { column: "RIGHT", row: "BACK" } },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DMG_TAKEN_DOWN", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DMG_TAKEN_DOWN", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DMG_DEALT_UP", targets: ["ally:back"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DMG_TAKEN_DOWN",
          magnitude: -0.2,
          consumption: { kind: "INCOMING_HIT", maxCount: 3 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DMG_TAKEN_DOWN",
          magnitude: -0.2,
          consumption: { kind: "INCOMING_HIT", maxCount: 3 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DMG_DEALT_UP",
          magnitude: 0.2,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
      resources: AP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_PLANENO_CEX_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_AS1",
    intent: "(不成立): 味方に「コスモル」が付与されていない場合、このスキルは発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_PLANENO_CEX_AS1" },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_AS2",
    intent:
      "HP割合が最も低い味方単体のHPを威力50で回復する。さらに対象に対し、4行動の「コスモル」を1つ付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_PLANENO_CEX_AS2" },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(1000, 10000) },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_HEAL", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_COSMOL", targets: ["ally:front"] },
      ],
      hpDeltas: { "ally:front": 500 },
      markers: [{ unitId: "ally:front", markerId: COSMOL, stackCount: 1 }],
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_AS2",
    intent: "対象に付与されている「コスモル」1つにつき、このスキルによる回復量が10%増加する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_PLANENO_CEX_AS2" },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(1000, 10000) },
          markers: cosmol(2),
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_HEAL", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_COSMOL", targets: ["ally:front"] },
      ],
      hpDeltas: { "ally:front": 600 },
      markers: [{ unitId: "ally:front", markerId: COSMOL, stackCount: 3 }],
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_AS2",
    intent: "(「コスモル」が4つ以上): 回復量の増加は3つ分まで",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_PLANENO_CEX_AS2" },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(1000, 10000) },
          markers: cosmol(5),
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_HEAL", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_COSMOL", targets: ["ally:front"] },
      ],
      hpDeltas: { "ally:front": 650 },
      markers: [{ unitId: "ally:front", markerId: COSMOL, stackCount: 6 }],
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS1",
    intent: "ターン開始時に発動。自身のHPを最大HP×10%分回復する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS1",
      trigger: turnStarted({ turnNumber: 2 }),
      turnNumber: 2,
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS1_HEAL", targets: ["ally:subject"] },
      ],
      hpDeltas: { "ally:subject": 1000 },
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS1",
    intent: "自身が「コスモル」を付与されていた場合は追加で最大HP×15%分の回復を行う",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS1",
      trigger: turnStarted({ turnNumber: 2 }),
      turnNumber: 2,
    },
    board: { subject: { markers: cosmol(1) } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS1_HEAL", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS1_COSMOL_HEAL", targets: ["ally:subject"] },
      ],
      hpDeltas: { "ally:subject": 2500 },
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS1",
    intent: "(不成立): このスキルは1ターン目には発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS1",
      trigger: turnStarted({ turnNumber: 1 }),
      turnNumber: 1,
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent:
      "味方が累計で最大HP×15%のダメージを受けた際に発動。対象の味方を含む味方3体に「コスモル」を1つ付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: realDamage({ from: "enemy:front", to: "ally:back", skillType: "AS", power: 3 }),
    },
    board: { allies: THREE_ALLIES },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:front"] },
      ],
      markers: [
        { unitId: "ally:subject", markerId: COSMOL, stackCount: 1 },
        { unitId: "ally:front", markerId: COSMOL, stackCount: 1 },
        { unitId: "ally:back", markerId: COSMOL, stackCount: 1 },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent: "(自身が受けた場合): 自身も「味方」に含む",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: realDamage({ from: "enemy:front", to: "ally:subject", skillType: "AS", power: 3 }),
    },
    board: { allies: THREE_ALLIES },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:right"] },
      ],
      markers: [
        { unitId: "ally:subject", markerId: COSMOL, stackCount: 1 },
        { unitId: "ally:front", markerId: COSMOL, stackCount: 1 },
        { unitId: "ally:right", markerId: COSMOL, stackCount: 1 },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent: "(他の味方がいない): 対象の味方だけに付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: realDamage({ from: "enemy:front", to: "ally:subject", skillType: "AS", power: 3 }),
    },
    board: { allies: [] },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", targets: ["ally:subject"] },
      ],
      markers: [{ unitId: "ally:subject", markerId: COSMOL, stackCount: 1 }],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent: "(不成立): 累計が最大HP×15%に届かなければ発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: realDamage({ from: "enemy:front", to: "ally:back", skillType: "AS", power: 2.9 }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent: "(不成立): 閾値は自身ではなく、ダメージを受けた味方の最大HPで測る",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: realDamage({ from: "enemy:front", to: "ally:back", skillType: "AS", power: 3 }),
    },
    board: {
      allies: [
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          combatStats: { maximumHp: 20000 },
        },
      ],
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent: "(不成立): ダメージを受けた味方が倒れたなら発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: realDamage({ from: "enemy:front", to: "ally:back", skillType: "AS", power: 20 }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_PLANENO_CEX_PS2",
    intent: "(不成立): 継続ダメージは累計に含めない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_PLANENO_CEX_PS2",
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: "ally:back",
        damage: 1500,
        hpBefore: 5000,
      }),
    },
    expected: { activated: false },
  },
];

describe("production Catalog UNIT_PLANENO_CEX (プラネノ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-PLANENO-CEX-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-PLANENO-CEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-PLANENO-CEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-PLANENO-CEX-004 [R-EFF-11]: PS2の累計は味方ごとに分かれ、2体が10%ずつ受けても発動せず、同じ味方が合計15%に届いた時に発動する", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, { allies: THREE_ALLIES });
    let units = board.units;
    // 威力2は最大HP10000の10%（1000）、威力1は5%（500）。
    const activations = (
      [
        ["ally:front", 2],
        ["ally:back", 2],
        ["ally:back", 1],
        ["ally:front", 1],
      ] as const
    ).map(([targetUnitId, power], index) => {
      const battleId = `B_PLANENO_CUMULATIVE_${index}`;
      const chain = openPassiveChain({
        definitions: board.definitions,
        actorUnitId: "enemy:front",
        battleId,
      });
      units = observeLifecycleDamageProbe({
        units,
        definitions: board.definitions,
        attackerUnitId: "enemy:front",
        targetUnitId,
        power,
        battleId,
        onFactEventForPassiveChain: (event, current) => chain.fireRecorded(event, current),
      }).units;
      return activatedPassiveSkillIds(chain);
    });
    expect(activations).toEqual([[], [], ["SKL_PLANENO_CEX_PS2"], ["SKL_PLANENO_CEX_PS2"]]);
  });

  it("IT-UNIT-PLANENO-CEX-005 [R-EFF-04]: AS2の「コスモル」は保持者の4行動で失効し、PS2の「コスモル」は残り続ける", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, { allies: [] });
    const granted = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_PLANENO_CEX_AS2_COSMOL", target: "SELF" },
      { effectActionDefinitionId: "ACT_PLANENO_CEX_PS2_COSMOL", target: "SELF" },
    ]);
    const steps = observeEffectExpiry({
      units: granted,
      definitions: board.definitions,
      steps: Array.from({ length: 4 }, () => ({
        kind: "ACTION_END" as const,
        actor: "ally:subject",
      })),
      watchMarkers: ["ally:subject"],
    }).steps;
    expect(steps.map((step) => step.markers)).toEqual(
      [2, 2, 2, 1].map((stackCount) => ({ [`ally:subject/${COSMOL}`]: stackCount })),
    );
  });
});
