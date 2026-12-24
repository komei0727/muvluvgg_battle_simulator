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
import { createHitPoint } from "../../../domain/battle/model/resource-gauge.js";
import { observeDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import { observeEffectExpiry } from "../../../testing/production-unit/effect-expiry.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
} from "../../../testing/production-unit/passive-activation.js";
import { repeatedStatModGrant } from "../../../testing/production-unit/stat-mod-stacking.js";
import {
  criticalCheckResolved,
  unitBeingAttacked,
} from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_GARDO_SHELL_CEX`（複合戦術演習の敵「ガルドシェル」）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 単位は**スキル使用1回**。実 `catalog/` の未改変定義を実経路へ通し、下表が
 * 「発動したか」「誰が対象になったか」「何が起きたか」を1行ずつ宣言する。`intent` は
 * 原文の該当句で、`raw/` がCIに存在しない以上、転記が正しいかをレビューできる
 * 唯一の接点になる。
 */

const UNIT_DEFINITION_ID = "UNIT_GARDO_SHELL_CEX";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  "UNIT_DOROTHEA_PIONEER",
  "UNIT_PLANENO_CEX",
]);

const AP_COST = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;
const PP_COST = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

/** ロールが「ENアタッカー」の実ユニット。スタンドインのロールは物理アタッカーになる。 */
const EN_ATTACKER = "UNIT_DOROTHEA_PIONEER";

/** 攻撃してくる敵が先に得ているバフ3つ。古い順に2つだけが解除される。 */
const THREE_BUFFS = [
  "ACT_PLANENO_CEX_AS1_ATK_UP",
  "ACT_PLANENO_CEX_AS1_DEF_UP",
  "ACT_PLANENO_CEX_AS1_DMG_DEALT_UP",
].map((effectActionDefinitionId) => ({ effectActionDefinitionId, target: "ENEMY" as const }));

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS1",
    intent:
      "最も攻撃力の高い敵単体に威力85.8で攻撃する。このスキルはENアタッカーに対して優先して発動する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS1" },
    board: {
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          combatStats: { attack: 3000 },
        },
        {
          id: "enemy:left",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: EN_ATTACKER,
        },
        {
          id: "enemy:back",
          position: { column: "CENTER", row: "BACK" },
          unitDefinitionId: EN_ATTACKER,
          combatStats: { attack: 2000 },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_AS1_DAMAGE", targets: ["enemy:back"] },
      ],
      hpDeltas: { "enemy:back": -429 },
      resources: AP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS1", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS1",
    intent: "(ENアタッカーがいない): 最も攻撃力の高い敵単体に攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS1" },
    board: {
      enemies: [
        { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
        {
          id: "enemy:left",
          position: { column: "LEFT", row: "FRONT" },
          combatStats: { attack: 3000 },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_AS1_DAMAGE", targets: ["enemy:left"] },
      ],
      hpDeltas: { "enemy:left": -429 },
      resources: AP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS1", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS2",
    intent: "後列優先で敵単体に威力85.8で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS2" },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_AS2_DAMAGE", targets: ["enemy:back"] },
      ],
      hpDeltas: { "enemy:back": -429 },
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS2",
    intent: "(後列に敵がいない): 前列の敵へ攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GARDO_SHELL_CEX_AS2" },
    board: { enemies: [{ id: "enemy:front", position: { column: "CENTER", row: "FRONT" } }] },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_AS2_DAMAGE", targets: ["enemy:front"] },
      ],
      hpDeltas: { "enemy:front": -429 },
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
    intent:
      "攻撃してくる敵単体のバフを2つ解除し、この行動内の攻撃力を25%低下させ（重複可）、攻撃を自身に引き寄せて肩代わりする。自身のHPが50%以上の場合、3行動の間敵後衛の攻撃力を10%低下させる（重複可）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:back", target: "ally:front", skillType: "AS" }),
    },
    board: { enemies: [{ id: "enemy:back", position: { column: "CENTER", row: "BACK" } }] },
    precedingActions: [...THREE_BUFFS],
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_REMOVE_BUFFS",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_ATTACKER_ATK_DOWN",
          targets: ["enemy:back"],
        },
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_REDIRECT", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_COVER", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_BACK_ROW_ATK_DOWN",
          targets: ["enemy:back"],
        },
      ],
      effectsApplied: [
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_ATTACKER_ATK_DOWN",
          magnitude: -0.25,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_REDIRECT",
          magnitude: 0,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_COVER",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_BACK_ROW_ATK_DOWN",
          magnitude: -0.1,
          timeLimit: { unit: "ACTION", count: 3 },
        },
      ],
      effectsRemoved: [
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_ATK_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_PLANENO_CEX_AS1_DEF_UP",
          magnitude: 0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
    intent: "(HP50%未満): 敵後衛の攻撃力低下は付与しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:back", target: "ally:front", skillType: "AS" }),
    },
    board: { subject: { state: { currentHp: createHitPoint(4999, 10000) } } },

    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_REMOVE_BUFFS",
          targets: ["enemy:back"],
          resultKind: "SKIPPED",
        },
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_ATTACKER_ATK_DOWN",
          targets: ["enemy:back"],
        },
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_REDIRECT", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_COVER", targets: ["enemy:back"] },
      ],
      effectsApplied: [
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_ATTACKER_ATK_DOWN",
          magnitude: -0.25,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_REDIRECT",
          magnitude: 0,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS1_COVER",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
    intent: "(不成立): 前列の敵からの攻撃では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:front", target: "ally:front", skillType: "AS" }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
    intent: "(不成立): 後列の味方が攻撃されるときは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:back", target: "ally:back", skillType: "AS" }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
    intent: "(不成立): 自身が攻撃されるときは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:back", target: "ally:subject", skillType: "AS" }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
    intent: "(不成立): アクティブスキル以外の攻撃では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:back", target: "ally:front", skillType: "EX" }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
    intent:
      "敵の攻撃が会心攻撃になるたびに発動。会心攻撃を発生させた敵単体に対し3行動の間、会心率を5%、会心ダメージを15%減少させる",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
      trigger: criticalCheckResolved({ source: "enemy:front", target: "ally:front", result: true }),
    },

    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS2_CRIT_RATE_DOWN",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS2_CRIT_DMG_DOWN",
          targets: ["enemy:front"],
        },
      ],
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS2_CRIT_RATE_DOWN",
          magnitude: -0.05,
          timeLimit: { unit: "ACTION", count: 3 },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_GARDO_SHELL_CEX_PS2_CRIT_DMG_DOWN",
          magnitude: -0.15,
          timeLimit: { unit: "ACTION", count: 3 },
        },
      ],
      resources: PP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
    intent: "(不成立): 会心にならなかった攻撃では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
      trigger: criticalCheckResolved({
        source: "enemy:front",
        target: "ally:front",
        result: false,
      }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
    intent: "(不成立): 味方の会心攻撃では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
      trigger: criticalCheckResolved({ source: "ally:front", target: "enemy:front", result: true }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
    intent: "(不成立): 会心攻撃をした敵がすでに倒れているなら発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_SHELL_CEX_PS2",
      trigger: criticalCheckResolved({ source: "enemy:front", target: "ally:front", result: true }),
    },
    board: {
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: createHitPoint(0, 10000) },
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
      ],
    },
    expected: { activated: false },
  },
];

describe("production Catalog UNIT_GARDO_SHELL_CEX (ガルドシェル)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-GARDO-SHELL-CEX-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-GARDO-SHELL-CEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-GARDO-SHELL-CEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-GARDO-SHELL-CEX-004 [R-INT-01]: PS1の後、その敵の攻撃は名指しした前列の味方ではなく自身へ着弾し、引き寄せ・肩代わり・攻撃力25%低下はその行動の終わりで失効する。敵後衛の攻撃力10%低下だけが残る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const chain = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: "enemy:back",
      battleId: "B_GARDO_SHELL_REDIRECT",
    });
    const granted = chain.fire(
      unitBeingAttacked({ source: "enemy:back", target: "ally:front", skillType: "AS" }),
      board.units,
    );
    expect(activatedPassiveSkillIds(chain)).toEqual(["SKL_GARDO_SHELL_CEX_PS1"]);

    // 攻撃力1000が25%＋10%下がって650になり、防御500との差150が自身へ入る。
    const hit = observeDamageProbe({
      units: granted,
      attackerUnitId: "enemy:back",
      targetUnitId: "ally:front",
      battleId: "B_GARDO_SHELL_REDIRECT_HIT",
    });
    expect(hit.hpDeltas).toEqual({ "ally:subject": -150 });

    const [step] = observeEffectExpiry({
      units: granted,
      definitions: board.definitions,
      steps: [{ kind: "ACTION_END", actor: "enemy:front" }],
      watch: [{ unitId: "enemy:back", stat: "attack" }],
    }).steps;
    expect(step?.remaining).toEqual({ "enemy:back/ACT_GARDO_SHELL_CEX_PS1_BACK_ROW_ATK_DOWN": 3 });
    expect(step?.stats).toEqual({ "enemy:back/attack": 900 });
  });

  it("IT-UNIT-GARDO-SHELL-CEX-005 [R-STA-03]: PS2の会心率・会心ダメージ低下は原文に「重複可」が無いため、続けて付与しても1件分にとどまる", () => {
    const reductions = (
      [
        ["ACT_GARDO_SHELL_CEX_PS2_CRIT_RATE_DOWN", "criticalRate"],
        ["ACT_GARDO_SHELL_CEX_PS2_CRIT_DMG_DOWN", "criticalDamageBonus"],
      ] as const
    ).map(([effectActionDefinitionId, stat]) => {
      const { instanceCount, baseValue, effectiveValue } = repeatedStatModGrant({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        effectActionDefinitionId,
        target: "ENEMY",
        stat,
        board: { combatStats: { criticalRate: 0.5 } },
      });
      return { instanceCount, reduction: Number((effectiveValue - baseValue).toFixed(4)) };
    });
    expect(reductions).toEqual([
      { instanceCount: 2, reduction: -0.05 },
      { instanceCount: 2, reduction: -0.15 },
    ]);
  });
});
