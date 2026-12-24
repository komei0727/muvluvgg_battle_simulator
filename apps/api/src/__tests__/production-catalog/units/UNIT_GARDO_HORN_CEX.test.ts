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
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import { createHitPoint } from "../../../domain/battle/model/resource-gauge.js";
import {
  observeDamageProbe,
  observeLifecycleDamageProbe,
} from "../../../testing/production-unit/damage-probe.js";
import { observeEffectExpiry } from "../../../testing/production-unit/effect-expiry.js";
import { openPassiveChain } from "../../../testing/production-unit/passive-activation.js";
import {
  continuousDamageApplied,
  realDamage,
  turnStarted,
} from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_GARDO_HORN_CEX`（複合戦術演習の敵「ガルドホーン」）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 単位は**スキル使用1回**。実 `catalog/` の未改変定義を実経路へ通し、下表が
 * 「発動したか」「誰が対象になったか」「何が起きたか」を1行ずつ宣言する。`intent` は
 * 原文の該当句で、`raw/` がCIに存在しない以上、転記が正しいかをレビューできる
 * 唯一の接点になる。
 */

const UNIT_DEFINITION_ID = "UNIT_GARDO_HORN_CEX";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

const AP_COST = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;
const PP_COST = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

const ENEMY_FRONT_ONLY = [
  { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
] as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_AS1",
    intent:
      "最もHP割合の低い味方単体に対し、自身が1回行動を終えるまでの間、攻撃力×100%のシールドを付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GARDO_HORN_CEX_AS1" },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(3000, 10000) },
        },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          state: { currentHp: createHitPoint(1000, 10000) },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_AS1_SHIELD", targets: ["ally:back"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_AS1_SHIELD",
          magnitude: 1000,
          timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
        },
      ],
      resources: AP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GARDO_HORN_CEX_AS1", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_AS2",
    intent:
      "敵単体に威力156で攻撃し、与えたダメージの100%をHP割合の低い順に味方2体に均等に分配して回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_GARDO_HORN_CEX_AS2" },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(3000, 10000) },
        },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          state: { currentHp: createHitPoint(1000, 10000) },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_AS2_HEAL", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_AS2_HEAL", targets: ["ally:front"] },
      ],
      hpDeltas: { "enemy:front": -780, "ally:back": 390, "ally:front": 390 },
      resources: AP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
    intent:
      "味方のHPが40%以下になった際に発動。対象の味方単体に対し、現在HPの35%を超える攻撃のみ2ヒットまでダメージを無効化する効果を付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
      trigger: realDamage({
        from: "enemy:front",
        to: "ally:front",
        skillType: "AS",
        power: 2,
        event: "HitPointReduced",
      }),
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS1_IMMUNITY", targets: ["ally:front"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS1_IMMUNITY",
          magnitude: 0,
          consumption: { kind: "INCOMING_HIT", maxCount: 2 },
          statusKind: "DAMAGE_IMMUNITY",
        },
      ],
      resources: PP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
    intent: "(自身が継続ダメージで40%以下になる): 自身も「味方」に含む",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: "ally:subject",
        damage: 1500,
        hpBefore: 5000,
      }),
    },
    board: { subject: { state: { currentHp: createHitPoint(3500, 10000) } } },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS1_IMMUNITY", targets: ["ally:subject"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS1_IMMUNITY",
          magnitude: 0,
          consumption: { kind: "INCOMING_HIT", maxCount: 2 },
          statusKind: "DAMAGE_IMMUNITY",
        },
      ],
      resources: PP_COST,
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
    intent: "(不成立): 被弾後のHPが40%を上回るなら発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
      trigger: realDamage({
        from: "enemy:front",
        to: "ally:front",
        skillType: "AS",
        power: 1.9,
        event: "HitPointReduced",
      }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
    intent: "(不成立): 被弾した味方が倒れたなら発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
      trigger: realDamage({
        from: "enemy:front",
        to: "ally:front",
        skillType: "AS",
        power: 20,
        event: "HitPointReduced",
      }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
    intent: "(不成立): 敵のHPが40%以下になっても発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS1",
      trigger: realDamage({
        from: "ally:front",
        to: "enemy:front",
        skillType: "AS",
        power: 2,
        event: "HitPointReduced",
      }),
    },

    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
    intent:
      "ターン開始時に発動。1ターンの間、最もHPの多い味方と自身の間、また最もHPの多い味方と最もHPの少ない味方の間にそれぞれダメージリンクを付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
      trigger: turnStarted({ turnNumber: 1 }),
    },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(9000, 10000) },
        },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          state: { currentHp: createHitPoint(1000, 10000) },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_SELF_LINK", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_LEAST_HP_LINK",
          targets: ["ally:back"],
        },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_SELF_LINK",
          magnitude: 0.35,
          timeLimit: { unit: "TURN", count: 1, countGrantTurn: true },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_LEAST_HP_LINK",
          magnitude: 0.35,
          timeLimit: { unit: "TURN", count: 1, countGrantTurn: true },
        },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
    intent: "(自身が最もHPの少ない味方でもある): 自身から最もHPの多い味方へのリンクを2本とも張る",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
      trigger: turnStarted({ turnNumber: 1 }),
    },
    board: {
      subject: { state: { currentHp: createHitPoint(500, 10000) } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(9000, 10000) },
        },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          state: { currentHp: createHitPoint(1000, 10000) },
        },
      ],
    },

    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_SELF_LINK", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_LEAST_HP_LINK",
          targets: ["ally:subject"],
        },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_SELF_LINK",
          magnitude: 0.35,
          timeLimit: { unit: "TURN", count: 1, countGrantTurn: true },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_LEAST_HP_LINK",
          magnitude: 0.35,
          timeLimit: { unit: "TURN", count: 1, countGrantTurn: true },
        },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
    intent: "(自身が最もHPの多い味方): 最もHPの少ない味方からのリンクだけを張る",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
      trigger: turnStarted({ turnNumber: 1 }),
    },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(3000, 10000) },
        },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          state: { currentHp: createHitPoint(1000, 10000) },
        },
      ],
    },

    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_LEAST_HP_LINK",
          targets: ["ally:back"],
        },
      ],
      effectsApplied: [
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS2_LEAST_HP_LINK",
          magnitude: 0.35,
          timeLimit: { unit: "TURN", count: 1, countGrantTurn: true },
        },
      ],
      resources: PP_COST,
    },
  },
  {
    skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
    intent: "(不成立): 自身以外の味方がいなければ、つなぐ相手がいないため発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_GARDO_HORN_CEX_PS2",
      trigger: turnStarted({ turnNumber: 1 }),
    },
    board: { allies: [] },

    expected: { activated: false },
  },
];

describe("production Catalog UNIT_GARDO_HORN_CEX (ガルドホーン)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-GARDO-HORN-CEX-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-GARDO-HORN-CEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-GARDO-HORN-CEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-GARDO-HORN-CEX-004 [R-EFF-04]: AS1のシールドは、保持者ではなく付与した自身の行動終了で失効する", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const granted = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_AS1_SHIELD", target: "ALLY" },
    ]);
    const holder = granted.find((unit) => unit.appliedEffects.length > 0)!.battleUnitId;
    expect(holder).not.toBe("ally:subject");

    const steps = observeEffectExpiry({
      units: granted,
      definitions: board.definitions,
      steps: [
        { kind: "ACTION_END", actor: holder },
        { kind: "ACTION_END", actor: "ally:subject" },
      ],
    }).steps;
    expect(steps.map((step) => step.remaining)).toEqual([
      { [`${holder}/ACT_GARDO_HORN_CEX_AS1_SHIELD`]: 1 },
      {},
    ]);
  });

  it("IT-UNIT-GARDO-HORN-CEX-005 [R-DMG-02]: PS1は現在HPの35%を超える攻撃だけを無効にし、通した攻撃も2ヒットの残数に数える", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, { enemies: ENEMY_FRONT_ONLY });
    let units = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_GARDO_HORN_CEX_PS1_IMMUNITY", target: "SELF" },
    ]);
    const damages = [3.5, 2.6, 2.6].map((power, index) => {
      const hit = observeLifecycleDamageProbe({
        units,
        definitions: board.definitions,
        attackerUnitId: "enemy:front",
        targetUnitId: "ally:subject",
        power,
        battleId: `B_GARDO_HORN_IMMUNITY_${index}`,
      });
      units = hit.units;
      return hit.hpDeltas["ally:subject"] ?? 0;
    });
    // HP5000の35%は1750で、1発目はちょうどのため通るが残数を1つ使う。残りHP3250の
    // 35%（1137.5）を超える1300は2発目だけ無効になり、残数の尽きた3発目は通る。
    expect(damages).toEqual([-1750, 0, -1300]);
  });

  it("IT-UNIT-GARDO-HORN-CEX-006 [R-LNK-01]: PS2で自身に2本のリンクが付くと、受けたダメージの35%ずつ（合計70%）が最もHPの多い味方へ移る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: createHitPoint(9000, 10000) },
        },
      ],
    });
    const granted = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: "ally:subject",
      battleId: "B_GARDO_HORN_LINK",
    }).fire(turnStarted({ turnNumber: 1 }), board.units);

    const hit = observeDamageProbe({
      units: granted,
      attackerUnitId: "enemy:front",
      targetUnitId: "ally:subject",
      power: 2,
      battleId: "B_GARDO_HORN_LINK_HIT",
    });
    expect(hit.hpDeltas).toEqual({ "ally:subject": -300, "ally:front": -700 });
  });
});
