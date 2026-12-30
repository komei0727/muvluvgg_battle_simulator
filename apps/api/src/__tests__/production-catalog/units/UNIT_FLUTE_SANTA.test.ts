import { describe, expect, it } from "vitest";
import type { BattleDomainEvent } from "../../../domain/battle/events/domain-event.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { AppliedEffect } from "../../../domain/battle/model/applied-effect.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { createSkillDefinitionId } from "../../../domain/catalog/definitions/catalog-ids.js";
import type { RandomSource } from "../../../domain/ports/random-source.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import { chanceEvasionOf, evasionOf, hitRolls } from "../../../testing/production-unit/evasion.js";
import { openPassiveChain } from "../../../testing/production-unit/passive-activation.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  type BoardOverrides,
  type ProductionBoard,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  continuousDamageApplied,
  hitPointReduced,
  skillUseCompleted,
  unitDefeated,
} from "../../../testing/production-unit/trigger-events.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";

/**
 * `UNIT_FLUTE_SANTA`（【＃聖夜のアゲぽよサンタギャル】フルート・メルヴィル）のユニット単位
 * production結合テスト（`12_テスト戦略.md`「ユニット効果軸」、Issue #1163）。
 *
 * EXは陣営を重みで選ぶ抽選（R-TGT-12）を5回分並べ、当たった相手の陣営で効果を分ける。敵へのヒットを
 * 抽選の回ごとに別の定義にするのは、同じ敵が2回選ばれて片方だけ回避したときに、命中した回の分だけ
 * 「サゲぽよ」を付けるためである（命中履歴はDAMAGE定義ごとに積み上がる、R-SKL-06 #4a）。
 * AS1のEXゲージは、味方前列への攻撃の後に、攻撃した対象の数（R-SKL-08）で加算する。攻撃の前に数えると、
 * 順番が来る前に倒れた味方や、中断で攻撃しなかった味方まで含むためである。
 * PS1とPS2は別々のイベントで候補になるため、互いの発動を数えるカウンターで排他にする（Q-CAT-EFF-22）。
 */

const UNIT_DEFINITION_ID = "UNIT_FLUTE_SANTA";
const SAGEPOYO = "MARKER_FLUTE_SANTA_SAGEPOYO";
const AGEPOYO = "MARKER_FLUTE_SANTA_AGEPOYO";
const EX = "SKL_FLUTE_SANTA_EX";
const AS1 = "SKL_FLUTE_SANTA_AS1";
const PS1 = "SKL_FLUTE_SANTA_PS1";
const PS2 = "SKL_FLUTE_SANTA_PS2";
const PS3 = "SKL_FLUTE_SANTA_PS3";

/** 敵全体へEN攻撃するAS2（威力63.6、この盤面で1体318ダメージ）を借りる相手役。 */
const ATTACKER_UNIT_ID = "UNIT_LILY_SINGER";
const ATTACKER_AS2 = "SKL_LILY_SINGER_AS2";
/** 味方のデバフを解除するEXと、自身への引き寄せ・肩代わりを借りる相手役。 */
const CLEANSER_UNIT_ID = "UNIT_LILYA_SAINT";
const COVERER_UNIT_ID = "UNIT_EVIE_ECO";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  ATTACKER_UNIT_ID,
  CLEANSER_UNIT_ID,
  COVERER_UNIT_ID,
]);

/**
 * 抽選1回が引く乱数。1つ目が陣営（0.2未満なら味方）、残りが陣営内の並べ替え。
 * 既定の盤面（味方3体・敵3体）で、どちらの陣営も続けて2つ引く。
 */
const DRAW = {
  self: [0, 0, 0],
  allyFront: [0, 0.34, 0],
  allyBack: [0, 0.67, 0],
  enemyFront: [0.2, 0, 0],
  enemyLeft: [0.2, 0.34, 0],
  enemyBack: [0.2, 0.67, 0],
} as const;
type Draw = keyof typeof DRAW;
const drawing = (...draws: readonly Draw[]) =>
  new SequenceRandomSource([
    ...draws.flatMap((draw) => DRAW[draw]),
    ...new Array<number>(64).fill(0.99),
  ]);

const BATTLE_LONG = { timeLimit: { unit: "BATTLE", count: 1 } };
const ONE_ACTION = { timeLimit: { unit: "ACTION", count: 1 } };
const SAGEPOYO_ACTIONS = [
  "ACT_FLUTE_SANTA_SAGEPOYO_MARKER",
  "ACT_FLUTE_SANTA_SAGEPOYO_HEALING_DOWN",
  "ACT_FLUTE_SANTA_SAGEPOYO_EX_GAIN_DOWN",
] as const;
/** 「サゲぽよ」1つに連動する低下。 */
const sagepoyoEffects = (unitId: string) =>
  SAGEPOYO_ACTIONS.slice(1).map((effectActionDefinitionId) => ({
    unitId,
    effectActionDefinitionId,
    magnitude: -0.2,
    ...BATTLE_LONG,
  }));
const on = (unitId: string, ...effectActionDefinitionIds: readonly string[]) =>
  effectActionDefinitionIds.map((effectActionDefinitionId) => ({
    effectActionDefinitionId,
    targets: [unitId],
  }));
/** 抽選の回ごとのヒット。内容は同じで、命中を回ごとに見分けるために分けてある。 */
const ENEMY_DAMAGE = {
  1: "ACT_FLUTE_SANTA_EX_ENEMY_DAMAGE_1",
  2: "ACT_FLUTE_SANTA_EX_ENEMY_DAMAGE_2",
  3: "ACT_FLUTE_SANTA_EX_ENEMY_DAMAGE_3",
  4: "ACT_FLUTE_SANTA_EX_ENEMY_DAMAGE_4",
  5: "ACT_FLUTE_SANTA_EX_ENEMY_DAMAGE_5",
} as const;
const enemyDraw = (draw: keyof typeof ENEMY_DAMAGE, unitId: string) =>
  on(unitId, ENEMY_DAMAGE[draw], ...SAGEPOYO_ACTIONS);
const allyDraw = (unitId: string, atkUp: boolean) => [
  ...on(unitId, "ACT_FLUTE_SANTA_EX_ALLY_DAMAGE"),
  ...on(
    SUBJECT_ID,
    "ACT_FLUTE_SANTA_AGEPOYO_MARKER",
    ...(atkUp ? ["ACT_FLUTE_SANTA_EX_ATK_UP_GAINED"] : []),
  ),
];

const EX_COST = [{ unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: -8 }] as const;
const PS1_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "PP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;
const PS2_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "PP", delta: -2 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 2 },
] as const;
const PS2_COOLDOWN = [{ unitId: SUBJECT_ID, skillDefinitionId: PS2, remaining: 99 }] as const;

/** EXだけを見る行ではPPを0にし、EXの後に続くPS3を発動させない。 */
const EX_READY = { state: { currentExtraGauge: 8, currentPp: 0 } } as const;
const withAgepoyo = (stackCount: number): BoardOverrides => ({
  subject: { ...EX_READY, markers: [{ markerId: AGEPOYO, stackCount }] },
});

/** 敵が4体いて、4体目は対象3体から外れる。契機の敵を先頭にする並び順の差が出る。 */
const FOUR_ENEMIES: BoardOverrides = {
  enemies: [
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
    { id: "enemy:right", position: { column: "RIGHT", row: "FRONT" } },
    { id: "enemy:back", position: { column: "CENTER", row: "BACK" }, state: { currentHp: 1400 } },
  ],
};
/** 60%から14%へ下がる。 */
const crossed = (target: string) =>
  hitPointReduced({ source: "ally:back", target, damage: 4600, hpBefore: 6000 });
const defeatedByHit = (target: string) =>
  hitPointReduced({ source: "enemy:front", target, damage: 6000, hpBefore: 6000 });
const ps2Hits = (...unitIds: readonly string[]) => ({
  actions: unitIds.flatMap((unitId) => on(unitId, "ACT_FLUTE_SANTA_PS2_DAMAGE")),
  // (1000-500)×1.908 = 954
  hpDeltas: Object.fromEntries(unitIds.map((unitId) => [unitId, -954])),
  resources: PS2_RESOURCES,
  cooldowns: PS2_COOLDOWN,
});

const BACK_ROW: BoardOverrides = {
  subject: { position: { column: "CENTER", row: "BACK" } },
  allies: [
    { id: "ally:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "ally:left", position: { column: "LEFT", row: "FRONT" } },
    { id: "ally:back", position: { column: "LEFT", row: "BACK" } },
  ],
};
const AS1_RESOURCES = (exGauge: number) => [
  { unitId: SUBJECT_ID, resource: "AP" as const, delta: -2 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE" as const, delta: exGauge },
];
const AS1_ENEMY_ROW = [
  ...on("enemy:front", "ACT_FLUTE_SANTA_AS1_DAMAGE"),
  ...on("enemy:left", "ACT_FLUTE_SANTA_AS1_DAMAGE"),
  ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_AS1_HEAL"),
];
const regen = (unitId: string, effectActionDefinitionId: string, magnitude: number, count = 1) => ({
  unitId,
  effectActionDefinitionId,
  magnitude,
  timeLimit: { unit: "ACTION", count },
});

const ALLY_DEFEATED: BoardOverrides = {
  subject: {
    state: { cooldowns: { [createSkillDefinitionId(PS2)]: { unit: "TURN", remaining: 50 } } },
  },
  allies: [
    { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 0 } },
    { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
  ],
};
const EX_COMPLETED = skillUseCompleted({
  actor: SUBJECT_ID,
  targets: ["enemy:front"],
  skillType: "EX",
});
const DOT = "ACT_FLUTE_SANTA_PS3_DOT";

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly (SkillBehaviourCase & { readonly draws?: readonly Draw[] })[] = [
  {
    skillDefinitionId: EX,
    intent:
      "(敵のみ): 敵が抽選された場合、1回の抽選につき威力78で1回EN攻撃し、1つ「サゲぽよ」を付与する。「アゲぽよ」1つにつき攻撃力を5%上昇させて攻撃を行う",
    use: { kind: "ACTIVE", skillDefinitionId: EX, actionType: "EX" },
    board: withAgepoyo(2),
    draws: ["enemyFront", "enemyLeft", "enemyFront", "enemyBack", "enemyFront"],
    expected: {
      actions: [
        ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_EX_ATK_UP"),
        ...enemyDraw(1, "enemy:front"),
        ...enemyDraw(2, "enemy:left"),
        ...enemyDraw(3, "enemy:front"),
        ...enemyDraw(4, "enemy:back"),
        ...enemyDraw(5, "enemy:front"),
      ],
      // 攻撃力+10%: (1100-500)×0.78 = 468
      hpDeltas: { "enemy:front": -1404, "enemy:left": -468, "enemy:back": -468 },
      effectsApplied: [
        ...sagepoyoEffects("enemy:front"),
        ...sagepoyoEffects("enemy:front"),
        ...sagepoyoEffects("enemy:front"),
        ...sagepoyoEffects("enemy:left"),
        ...sagepoyoEffects("enemy:back"),
      ],
      markers: [
        { unitId: "enemy:front", markerId: SAGEPOYO, stackCount: 3 },
        { unitId: "enemy:left", markerId: SAGEPOYO, stackCount: 1 },
        { unitId: "enemy:back", markerId: SAGEPOYO, stackCount: 1 },
      ],
      resources: EX_COST,
    },
  },
  {
    skillDefinitionId: EX,
    intent:
      "(味方を含む): 味方が抽選された場合、威力50で1回EN攻撃し、自身に1つ「アゲぽよ」を付与する。攻撃力の上昇は5つまで",
    use: { kind: "ACTIVE", skillDefinitionId: EX, actionType: "EX" },
    board: withAgepoyo(3),
    draws: ["self", "enemyFront", "allyBack", "allyFront", "enemyBack"],
    expected: {
      actions: [
        ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_EX_ATK_UP"),
        ...allyDraw(SUBJECT_ID, true),
        ...enemyDraw(2, "enemy:front"),
        ...allyDraw("ally:back", true),
        ...allyDraw("ally:front", false),
        ...enemyDraw(5, "enemy:back"),
      ],
      hpDeltas: {
        // +15%: (1150-500)×0.5 = 325
        [SUBJECT_ID]: -325,
        // 4つで+20%: (1200-500)×0.78 = 546、(1200-500)×0.5 = 350
        "enemy:front": -546,
        "ally:back": -350,
        // 5つで+25%。6つ目では増えない: (1250-500)×0.5 = 375、(1250-500)×0.78 = 585
        "ally:front": -375,
        "enemy:back": -585,
      },
      effectsApplied: [...sagepoyoEffects("enemy:front"), ...sagepoyoEffects("enemy:back")],
      markers: [
        { unitId: SUBJECT_ID, markerId: AGEPOYO, stackCount: 6 },
        { unitId: "enemy:front", markerId: SAGEPOYO, stackCount: 1 },
        { unitId: "enemy:back", markerId: SAGEPOYO, stackCount: 1 },
      ],
      resources: EX_COST,
    },
  },
  {
    skillDefinitionId: EX,
    intent:
      "(5つ): 対象の所持する「サゲぽよ」が5つ以上になった場合、「サゲぽよ」を全て解除して対象に1行動の気絶を付与する",
    use: { kind: "ACTIVE", skillDefinitionId: EX, actionType: "EX" },
    board: { subject: EX_READY },
    draws: ["enemyFront", "enemyFront", "enemyFront", "enemyFront", "enemyFront"],
    expected: {
      actions: [
        ...([1, 2, 3, 4, 5] as const).flatMap((draw) => enemyDraw(draw, "enemy:front")),
        ...on("enemy:front", "ACT_FLUTE_SANTA_EX_STUN", "ACT_FLUTE_SANTA_EX_CLEAR_SAGEPOYO"),
      ],
      // (1000-500)×0.78 = 390。「アゲぽよ」が無ければ攻撃力は上がらない。
      hpDeltas: { "enemy:front": -1950 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_FLUTE_SANTA_EX_STUN",
          magnitude: 0,
          ...ONE_ACTION,
          statusKind: "STUN",
        },
      ],
      resources: EX_COST,
    },
  },
  {
    skillDefinitionId: AS1,
    intent:
      "(前列): 前列優先で敵横一列に対象の最大HP×30%のダメージを与えるEN攻撃を行い、与えたダメージの40%分自身のHPを回復する。自身の攻撃力×80%を上限とする",
    use: { kind: "ACTIVE", skillDefinitionId: AS1 },
    board: {
      enemies: [
        { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
        {
          id: "enemy:left",
          position: { column: "LEFT", row: "FRONT" },
          combatStats: { maximumHp: 2000 },
          state: { currentHp: 2000 },
        },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    expected: {
      actions: AS1_ENEMY_ROW,
      // 最大HP10000の30%は上限の800で止まり、2000の30%は600のまま。回復は1400の40%。
      hpDeltas: { "enemy:front": -800, "enemy:left": -600, [SUBJECT_ID]: 560 },
      resources: AS1_RESOURCES(2),
    },
  },
  {
    skillDefinitionId: AS1,
    intent:
      "(後列): さらに味方前衛に対して対象の最大HP×12.5%のダメージを与えるEN攻撃を行い、2行動の間、行動時に最大HP×12.5%を継続回復する効果を付与して、自身のEXゲージを自身が攻撃した味方1体につき1加算する。自身の攻撃力×15%を上限とする",
    use: { kind: "ACTIVE", skillDefinitionId: AS1 },
    board: BACK_ROW,
    expected: {
      actions: [
        ...AS1_ENEMY_ROW,
        ...on("ally:front", "ACT_FLUTE_SANTA_AS1_ALLY_DAMAGE", "ACT_FLUTE_SANTA_AS1_ALLY_REGEN"),
        ...on("ally:left", "ACT_FLUTE_SANTA_AS1_ALLY_DAMAGE", "ACT_FLUTE_SANTA_AS1_ALLY_REGEN"),
        ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_AS1_EX_GAUGE_UP", "ACT_FLUTE_SANTA_AS1_EX_GAUGE_UP"),
      ],
      // 味方への150×2は回復量に含めない（800×2の40% = 640）。
      hpDeltas: {
        "enemy:front": -800,
        "enemy:left": -800,
        [SUBJECT_ID]: 640,
        "ally:front": -150,
        "ally:left": -150,
      },
      effectsApplied: ["ally:front", "ally:left"].map((unitId) =>
        regen(unitId, "ACT_FLUTE_SANTA_AS1_ALLY_REGEN", 1250, 2),
      ),
      resources: AS1_RESOURCES(4),
    },
  },
  {
    skillDefinitionId: AS1,
    intent: "(後列・味方前衛なし): 前列に味方がいなくても、敵への攻撃と回復は行う",
    use: { kind: "ACTIVE", skillDefinitionId: AS1 },
    board: {
      ...BACK_ROW,
      allies: [{ id: "ally:back", position: { column: "LEFT", row: "BACK" } }],
    },
    expected: {
      actions: AS1_ENEMY_ROW,
      hpDeltas: { "enemy:front": -800, "enemy:left": -800, [SUBJECT_ID]: 640 },
      resources: AS1_RESOURCES(2),
    },
  },
  {
    skillDefinitionId: PS1,
    intent:
      "他の味方が倒された際に発動。味方全体に1行動の間、行動時に最大HP×20%を継続回復する効果を付与し、敵全体に「サゲぽよ」を1つずつ付与する。さらに「スノー・アーカイブ」のクールタイムを解除する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: PS1,
      trigger: unitDefeated({ unit: "ally:front", defeatedBy: "enemy:front" }),
    },
    board: ALLY_DEFEATED,
    expected: {
      actions: [
        ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_PS1_REGEN"),
        ...on("ally:back", "ACT_FLUTE_SANTA_PS1_REGEN"),
        ...["enemy:front", "enemy:left", "enemy:back"].flatMap((id) => on(id, ...SAGEPOYO_ACTIONS)),
        ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_PS1_RESET_PS2_COOLDOWN"),
      ],
      effectsApplied: [
        regen(SUBJECT_ID, "ACT_FLUTE_SANTA_PS1_REGEN", 2000),
        regen("ally:back", "ACT_FLUTE_SANTA_PS1_REGEN", 2000),
        ...["enemy:front", "enemy:left", "enemy:back"].flatMap(sagepoyoEffects),
      ],
      markers: ["enemy:front", "enemy:left", "enemy:back"].map((unitId) => ({
        unitId,
        markerId: SAGEPOYO,
        stackCount: 1,
      })),
      resources: PS1_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: PS2, remaining: 0 }],
    },
  },
  {
    skillDefinitionId: PS1,
    intent: "(不成立): 敵が倒されても発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: PS1,
      trigger: unitDefeated({ unit: "enemy:front", defeatedBy: SUBJECT_ID }),
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: PS2,
    intent:
      "(敵): 敵のHPが15%以下になった際に発動。対象の敵を含めた敵3体に対し威力190.8でEN攻撃する",
    use: { kind: "PASSIVE", skillDefinitionId: PS2, trigger: crossed("enemy:back") },
    board: FOUR_ENEMIES,
    expected: ps2Hits("enemy:back", "enemy:front", "enemy:left"),
  },
  {
    skillDefinitionId: PS2,
    intent: "(倒れた敵): 対象の敵が倒されていた場合は敵3体に攻撃を行う",
    use: { kind: "PASSIVE", skillDefinitionId: PS2, trigger: defeatedByHit("enemy:front") },
    board: {
      enemies: FOUR_ENEMIES.enemies!.map((enemy) =>
        enemy.id === "enemy:front" ? { ...enemy, state: { currentHp: 0 } } : enemy,
      ),
    },
    expected: ps2Hits("enemy:left", "enemy:right", "enemy:back"),
  },
  {
    skillDefinitionId: PS2,
    intent: "(味方): 対象が味方だった場合、敵3体に加えて対象の味方にも威力190.8でEN攻撃する",
    use: { kind: "PASSIVE", skillDefinitionId: PS2, trigger: crossed("ally:front") },
    expected: ps2Hits("enemy:front", "enemy:left", "enemy:back", "ally:front"),
  },
  {
    skillDefinitionId: PS2,
    intent: "(契機: 継続ダメージ): 継続ダメージでちょうど15%になった敵でも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: PS2,
      trigger: continuousDamageApplied({
        source: "ally:back",
        target: "enemy:back",
        damage: 1,
        hpBefore: 1501,
      }),
    },
    board: FOUR_ENEMIES,
    expected: ps2Hits("enemy:back", "enemy:front", "enemy:left"),
  },
  {
    skillDefinitionId: PS2,
    intent: "(契機: 継続ダメージ・味方): 継続ダメージで15%以下になった味方でも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: PS2,
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: "ally:front",
        damage: 100,
        hpBefore: 1550,
      }),
    },
    expected: ps2Hits("enemy:front", "enemy:left", "enemy:back", "ally:front"),
  },
  {
    skillDefinitionId: PS2,
    intent: "(不成立: 自身): 自身のHPが15%以下になっても発動しない（「自身を除く味方」に限る）",
    use: { kind: "PASSIVE", skillDefinitionId: PS2, trigger: crossed(SUBJECT_ID) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: PS2,
    intent: "(不成立): 既に15%以下の敵が受けたダメージでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: PS2,
      trigger: hitPointReduced({
        source: SUBJECT_ID,
        target: "enemy:front",
        damage: 100,
        hpBefore: 1500,
      }),
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: PS2,
    intent: "(不成立: 一撃で倒れた味方): PS1が使えるあいだは、一撃で倒れた味方では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: PS2, trigger: defeatedByHit("ally:front") },
    board: { allies: ALLY_DEFEATED.allies! },
    expected: { activated: false },
  },
  {
    skillDefinitionId: PS3,
    intent:
      "自身がEXスキルを使用するたびに発動。「サゲぽよ」状態の敵全体に対し、1行動の間行動時に攻撃力×15%の継続ENダメージを与えるデバフを付与する。加えて自身に「アゲぽよ」を1つ付与する",
    use: { kind: "PASSIVE", skillDefinitionId: PS3, trigger: EX_COMPLETED },
    board: {
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          markers: [{ markerId: SAGEPOYO }],
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
        {
          id: "enemy:back",
          position: { column: "CENTER", row: "BACK" },
          markers: [{ markerId: SAGEPOYO, stackCount: 2 }],
        },
      ],
    },
    expected: {
      actions: [
        ...on("enemy:front", DOT),
        ...on("enemy:back", DOT),
        ...on(SUBJECT_ID, "ACT_FLUTE_SANTA_AGEPOYO_MARKER"),
      ],
      effectsApplied: [regen("enemy:front", DOT, 150), regen("enemy:back", DOT, 150)],
      markers: [{ unitId: SUBJECT_ID, markerId: AGEPOYO, stackCount: 1 }],
      resources: PS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: PS3,
    intent: "(対象なし): 「サゲぽよ」状態の敵がいなくても発動し、「アゲぽよ」は付与する",
    use: { kind: "PASSIVE", skillDefinitionId: PS3, trigger: EX_COMPLETED },
    expected: {
      actions: on(SUBJECT_ID, "ACT_FLUTE_SANTA_AGEPOYO_MARKER"),
      markers: [{ unitId: SUBJECT_ID, markerId: AGEPOYO, stackCount: 1 }],
      resources: PS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: PS3,
    intent: "(不成立): 自身のアクティブスキルの使用では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: PS3,
      trigger: skillUseCompleted({
        actor: SUBJECT_ID,
        targets: ["enemy:front"],
        skillType: "AS",
      }),
    },
    expected: { activated: false },
  },
];

const observe = ({ use, board, precedingActions, draws }: (typeof BEHAVIOURS)[number]) =>
  observeSkillUse({
    snapshot,
    unitDefinitionId: UNIT_DEFINITION_ID,
    use,
    ...(board === undefined ? {} : { board }),
    ...(precedingActions === undefined ? {} : { precedingActions }),
    ...(draws === undefined ? {} : { random: drawing(...draws) }),
  });

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;
const withUnit = (units: readonly BattleUnit[], id: string, state: Partial<BattleUnit>) =>
  units.map((unit) => (unit.battleUnitId === id ? { ...unit, ...state } : unit));
const effectIdsOf = (units: readonly BattleUnit[], id: string) =>
  unitIn(units, id).appliedEffects.map((effect) => effect.effectActionDefinitionId as string);
const stacksOf = (units: readonly BattleUnit[], id: string, markerId: string) =>
  unitIn(units, id)
    .markers.grants.filter((marker) => (marker.markerId as string) === markerId)
    .reduce((total, marker) => total + marker.stackCount, 0);

/** 実スキル使用1回（契機にしたPSの連鎖を含む）を、解決スコープの終了まで進める。 */
function castSkill(
  board: ProductionBoard,
  units: readonly BattleUnit[],
  actorUnitId: string,
  skillDefinitionId: string,
  battleId: string,
  random: RandomSource = noMissNoCrit(256),
) {
  const skill = board.definitions.skillDefinitions.get(createSkillDefinitionId(skillDefinitionId))!;
  const recorder = new EventRecorder(createBattleId(battleId));
  const actionType = skill.skillType === "EX" ? "EX" : "AS";
  const resolutionScopeId = recorder.nextResolutionScopeId();
  const actionId = createActionId(`${battleId}:action:1`);
  const resolved = resolveSkillUse(
    unitIn(units, actorUnitId),
    skill,
    actionType,
    actionType,
    units,
    board.definitions,
    random,
    recorder,
    1,
    0,
    actionId,
    resolutionScopeId,
  );
  const events: readonly BattleDomainEvent[] = recorder.getEvents();
  return { units: resolved.units, events, passives: passivesIn(events) };
}

/** `UNIT_EVIE_ECO` PS1の引き寄せ・肩代わりを、`covererUnitId` が使った状態でフルートへ持たせる。 */
function coveredBy(covererUnitId: string): readonly AppliedEffect[] {
  const covererId = createBattleUnitId(covererUnitId);
  return unitIn(
    applyPrecedingActions(productionBoard(snapshot, COVERER_UNIT_ID), [
      { effectActionDefinitionId: "ACT_EVIE_ECO_PS1_REDIRECT", target: "SELF" },
      { effectActionDefinitionId: "ACT_EVIE_ECO_PS1_COVER", target: "SELF" },
    ]),
    SUBJECT_ID,
  ).appliedEffects.map((effect) => ({
    ...effect,
    sourceUnitId: covererId,
    sourceSide: "ENEMY" as const,
    ...(effect.targetRedirect === undefined
      ? {}
      : { targetRedirect: { ...effect.targetRedirect, redirectToUnitId: covererId } }),
    ...(effect.cover === undefined ? {} : { cover: { ...effect.cover, covererUnitId: covererId } }),
  }));
}

const passivesIn = (events: readonly BattleDomainEvent[]) =>
  events.flatMap((event) =>
    event.eventType === "PassiveActivated" ? [event.payload.skillDefinitionId as string] : [],
  );

describe("production Catalog UNIT_FLUTE_SANTA (【＃聖夜のアゲぽよサンタギャル】フルート・メルヴィル)", () => {
  it.each(BEHAVIOURS)("IT-UNIT-FLUTE-SANTA-001: $skillDefinitionId — $intent", (behaviour) => {
    expect(observe(behaviour)).toEqual(behaviour.expected);
  });

  it("IT-UNIT-FLUTE-SANTA-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
    const unit = unitFrom(snapshot, UNIT_DEFINITION_ID);
    const declared = [
      ...unit.activeSkillDefinitionIds,
      ...unit.passiveSkillDefinitionIds,
      unit.extraSkillDefinitionId,
    ];
    expect([...new Set(BEHAVIOURS.map((entry) => entry.skillDefinitionId))].sort()).toEqual(
      [...declared].sort(),
    );
  });

  it("IT-UNIT-FLUTE-SANTA-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
    resetExecutedActionIds();
    for (const behaviour of BEHAVIOURS) {
      observe(behaviour);
    }
    expect(
      unexecutedEffectActionIds(
        unitEffectActionClosure(snapshot, UNIT_DEFINITION_ID),
        collectedExecutedActionIds(),
      ),
    ).toEqual([]);
  });

  it("IT-UNIT-FLUTE-SANTA-004 [R-PS-01, R-EFF-04]: EXの後にPS3が発動し、付けた「サゲぽよ」の敵へ継続ダメージを付ける。攻撃力の上昇はEXの後に残らない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: {
        state: { currentExtraGauge: 8 },
        markers: [{ markerId: AGEPOYO, stackCount: 5 }],
      },
    });
    const { units, passives } = castSkill(
      board,
      board.units,
      SUBJECT_ID,
      EX,
      "B_FLUTE_EX",
      drawing("enemyLeft", "enemyLeft", "self", "enemyLeft", "enemyBack"),
    );
    expect(passives).toEqual([PS3]);
    expect(["enemy:front", "enemy:left", "enemy:back"].map((id) => effectIdsOf(units, id))).toEqual(
      [[], expect.arrayContaining([DOT]), expect.arrayContaining([DOT])],
    );
    // 継続ダメージは、EXの上昇が消えた後の攻撃力1000を基準にする。
    expect(
      unitIn(units, "enemy:left").appliedEffects.find(
        (effect) => (effect.effectActionDefinitionId as string) === DOT,
      )?.magnitude,
    ).toBe(150);
    expect(unitIn(units, SUBJECT_ID).combatStats.attack).toBe(1000);
    expect(effectIdsOf(units, SUBJECT_ID)).toEqual([]);
    // EXの味方抽選で1つ、PS3で1つ増える。
    expect(stacksOf(units, SUBJECT_ID, AGEPOYO)).toBe(7);
  });

  it("IT-UNIT-FLUTE-SANTA-005 [R-EFF-09]: PS1で「サゲぽよ」が5つになっても気絶せず、次のEXが1つ付けた時点で、連動する低下ごとすべて消えて気絶する", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      ...ALLY_DEFEATED,
      subject: { state: { currentExtraGauge: 8 } },
    });
    const four = applyPrecedingActions(
      board,
      Array.from({ length: 4 }, () =>
        SAGEPOYO_ACTIONS.map((effectActionDefinitionId) => ({
          effectActionDefinitionId,
          target: "ENEMY" as const,
        })),
      ).flat(),
    );
    const chain = openPassiveChain({ definitions: board.definitions, actorUnitId: "enemy:front" });
    const five = chain.fire(unitDefeated({ unit: "ally:front", defeatedBy: "enemy:front" }), four);
    expect(stacksOf(five, "enemy:front", SAGEPOYO)).toBe(5);
    expect(effectIdsOf(five, "enemy:front")).toHaveLength(10);
    expect(effectIdsOf(five, "enemy:front")).not.toContain("ACT_FLUTE_SANTA_EX_STUN");

    const { units } = castSkill(
      board,
      withUnit(five, SUBJECT_ID, { currentPp: 0, currentExtraGauge: 8 }),
      SUBJECT_ID,
      EX,
      "B_FLUTE_STUN",
      drawing("enemyFront", "enemyLeft", "enemyLeft", "enemyLeft", "enemyFront"),
    );
    // 1回目の抽選で消えて気絶し、5回目の抽選で新しい1つが付く。
    expect(stacksOf(units, "enemy:front", SAGEPOYO)).toBe(1);
    expect([...effectIdsOf(units, "enemy:front")].sort()).toEqual(
      ["ACT_FLUTE_SANTA_EX_STUN", ...SAGEPOYO_ACTIONS.slice(1)].sort(),
    );
    // 他の敵の「サゲぽよ」は巻き込まれない（PS1の1つ＋EXの3つ）。
    expect(stacksOf(units, "enemy:left", SAGEPOYO)).toBe(4);
    expect(effectIdsOf(units, "enemy:left")).toHaveLength(8);
  });

  it("IT-UNIT-FLUTE-SANTA-006 [R-SKL-06]: 同じ敵が2回抽選されて片方だけ回避すると、命中した回の分だけ「サゲぽよ」が付く", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: EX_READY,
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { appliedEffects: [chanceEvasionOf("enemy:front")] },
        },
      ],
    });
    const cast = () =>
      castSkill(
        board,
        board.units,
        SUBJECT_ID,
        EX,
        "B_FLUTE_EVADED",
        // 敵が1体なら陣営内の並べ替えは乱数を引かず、1回の抽選は陣営の1つだけになる。
        hitRolls([0.2, 0.2, 0.2, 0.2, 0.2, "HIT", "EVADE", "HIT", "EVADE", "EVADE"]),
      ).units;
    const units = cast();
    expect(stacksOf(units, "enemy:front", SAGEPOYO)).toBe(2);
    expect(unitIn(units, "enemy:front").currentHp).toBe(5000 - 390 * 2);
  });

  it("IT-UNIT-FLUTE-SANTA-007 [R-TGT-12, R-TGT-10]: 先の抽選で倒れた相手に当たった回は空振りになり、選び直しも「アゲぽよ」の付与もしない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: EX_READY,
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 1 } },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 1 },
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    });
    const { units } = castSkill(
      board,
      board.units,
      SUBJECT_ID,
      EX,
      "B_FLUTE_WHIFF",
      drawing("enemyFront", "enemyFront", "allyFront", "allyFront", "enemyFront"),
    );
    expect(units.map((unit) => unit.currentHp)).toEqual([5000, 0, 5000, 0, 5000, 5000]);
    expect(stacksOf(units, SUBJECT_ID, AGEPOYO)).toBe(1);
  });

  it("IT-UNIT-FLUTE-SANTA-008 [R-HEAL-01, R-ACT-03, R-EFF-09]: 「サゲぽよ」は1つにつき回復量とEXゲージ獲得量を20%下げ、味方のデバフ解除では消えない", () => {
    // 敵側にもう1人のフルートを置き、AS1の自己回復（800×2の40%）とEX獲得（AP2）で量る。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          unitDefinitionId: UNIT_DEFINITION_ID,
        },
        {
          id: "enemy:back",
          position: { column: "CENTER", row: "BACK" },
          unitDefinitionId: CLEANSER_UNIT_ID,
          state: { currentExtraGauge: 7 },
        },
      ],
    });
    const gained = (units: readonly BattleUnit[], battleId: string) => {
      const after = unitIn(
        castSkill(board, units, "enemy:front", AS1, battleId).units,
        "enemy:front",
      );
      const before = unitIn(units, "enemy:front").currentHp;
      return { hp: after.currentHp - before, exGauge: after.currentExtraGauge };
    };
    expect(gained(board.units, "B_FLUTE_PLAIN")).toEqual({ hp: 640, exGauge: 2 });

    const one = applyPrecedingActions(
      board,
      SAGEPOYO_ACTIONS.map((id) => ({ effectActionDefinitionId: id, target: "ENEMY" as const })),
    );
    expect(gained(one, "B_FLUTE_ONE")).toEqual({ hp: 512, exGauge: 1 });
    const five = applyPrecedingActions(
      { ...board, units: one },
      Array.from({ length: 4 }, () => SAGEPOYO_ACTIONS)
        .flat()
        .map((id) => ({ effectActionDefinitionId: id, target: "ENEMY" as const })),
    );
    expect(gained(five, "B_FLUTE_FIVE")).toEqual({ hp: 0, exGauge: 0 });

    const cleansed = castSkill(
      board,
      five,
      "enemy:back",
      "SKL_LILYA_SAINT_EX",
      "B_FLUTE_CLEANSE",
    ).units;
    expect(stacksOf(cleansed, "enemy:front", SAGEPOYO)).toBe(5);
    expect(gained(cleansed, "B_FLUTE_CLEANSED")).toEqual({ hp: 0, exGauge: 0 });
  });

  it("IT-UNIT-FLUTE-SANTA-009 [R-DMG-02]: AS1の上限は与ダメージの増加を掛けた後に効き、上限に届かない攻撃だけが増える", () => {
    const { hpDeltas } = observeSkillUse({
      snapshot,
      unitDefinitionId: UNIT_DEFINITION_ID,
      use: { kind: "ACTIVE", skillDefinitionId: AS1 },
      board: {
        enemies: [
          { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
          {
            id: "enemy:left",
            position: { column: "LEFT", row: "FRONT" },
            combatStats: { maximumHp: 2000 },
            state: { currentHp: 2000 },
          },
        ],
      },
      // 与ダメージ+7.5%
      precedingActions: [
        { effectActionDefinitionId: "ACT_LILYA_SAINT_EX_MARKER", target: "SELF" },
        {
          effectActionDefinitionId: "ACT_LILYA_SAINT_EX_DMG_UP",
          target: "SELF",
          withPrevious: true,
        },
      ],
    });
    expect(hpDeltas).toMatchObject({ "enemy:front": -800, "enemy:left": -645 });
  });

  it("IT-UNIT-FLUTE-SANTA-010 [R-INT-01, R-INT-02]: 敵にかばわれていても、AS1の味方への攻撃と付与は味方前列に付く。味方が回避してもEXゲージは増える", () => {
    const { hpDeltas, effectsApplied, resources } = observeSkillUse({
      snapshot,
      unitDefinitionId: UNIT_DEFINITION_ID,
      use: { kind: "ACTIVE", skillDefinitionId: AS1 },
      board: {
        ...BACK_ROW,
        subject: { ...BACK_ROW.subject, state: { appliedEffects: coveredBy("enemy:back") } },
        allies: BACK_ROW.allies!.map((ally) =>
          ally.id === "ally:left"
            ? { ...ally, state: { appliedEffects: [evasionOf("ally:left")] } }
            : ally,
        ),
      },
    });
    // 敵への攻撃の1体分は enemy:back が引き受ける。上限は50%軽減の後に効く（1500→800）。
    expect(hpDeltas).toEqual({
      "enemy:front": -800,
      "enemy:back": -800,
      "ally:front": -150,
      [SUBJECT_ID]: 640,
    });
    expect(effectsApplied?.map((effect) => effect.unitId)).toEqual(["ally:front", "ally:left"]);
    expect(resources).toEqual(AS1_RESOURCES(4));
  });

  it("IT-UNIT-FLUTE-SANTA-011 [R-INT-02, R-TGT-12]: EXを敵がかばうのは最初に抽選された敵の分だけで、「サゲぽよ」はかばった敵に付く", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { state: { ...EX_READY.state, appliedEffects: coveredBy("enemy:back") } },
    });
    const { units } = castSkill(
      board,
      board.units,
      SUBJECT_ID,
      EX,
      "B_FLUTE_COVERED",
      drawing("allyFront", "enemyLeft", "enemyFront", "enemyFront", "allyBack"),
    );
    expect(
      ["enemy:front", "enemy:left", "enemy:back"].map((id) => stacksOf(units, id, SAGEPOYO)),
    ).toEqual([2, 0, 1]);
    expect(unitIn(units, "enemy:left").currentHp).toBe(5000);
    expect(unitIn(units, "ally:front").currentHp).toBe(4750);
  });

  describe("AS1のEXゲージは、攻撃した味方1体につき1加算する", () => {
    const FRONT_ROW = ["ally:front", "ally:left", "ally:right"] as const;
    type FrontRowStates = Partial<Record<(typeof FRONT_ROW)[number], Partial<BattleUnit>>>;
    /** 味方前列3体を攻撃した後の、味方の分のEXゲージ（AP2の獲得分を除く）と各ユニットのHP。 */
    const castOnFrontRow = (battleId: string, states: FrontRowStates) => {
      const columns = ["CENTER", "LEFT", "RIGHT"] as const;
      const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
        subject: { position: { column: "CENTER", row: "BACK" }, state: { currentPp: 0 } },
        allies: FRONT_ROW.map((id, index) => ({
          id,
          position: { column: columns[index]!, row: "FRONT" as const },
          ...(states[id] === undefined ? {} : { state: states[id] }),
        })),
      });
      const { units } = castSkill(board, board.units, SUBJECT_ID, AS1, battleId);
      return {
        gained: unitIn(units, SUBJECT_ID).currentExtraGauge - 2,
        subjectHp: unitIn(units, SUBJECT_ID).currentHp,
        frontRowHp: FRONT_ROW.map((id) => unitIn(units, id).currentHp),
      };
    };
    const holding = (id: string, state: Pick<AppliedEffect, "reflect" | "damageLink">) => {
      const { statusKind: _kind, statusDetails: _details, ...effect } = evasionOf(id);
      return { appliedEffects: [{ ...effect, ...state }] };
    };

    it("IT-UNIT-FLUTE-SANTA-015 [R-SKL-08]: 攻撃で倒れた味方も、攻撃を回避した味方も数える", () => {
      expect(
        castOnFrontRow("B_FLUTE_ALL_KILLED", {
          "ally:front": { currentHp: 10 },
          "ally:left": { currentHp: 10 },
          "ally:right": { currentHp: 10 },
        }),
      ).toEqual({ gained: 3, subjectHp: 5640, frontRowHp: [0, 0, 0] });
      expect(
        castOnFrontRow("B_FLUTE_MIXED", {
          "ally:front": { appliedEffects: [evasionOf("ally:front")] },
          "ally:left": { currentHp: 10 },
        }),
      ).toEqual({ gained: 3, subjectHp: 5640, frontRowHp: [5000, 0, 4850] });
    });

    it("IT-UNIT-FLUTE-SANTA-016 [R-LNK-01, R-SKL-08]: 攻撃の順番が来る前に、他の味方からのダメージリンクで倒れた味方は数えない", () => {
      const { gained, frontRowHp } = castOnFrontRow("B_FLUTE_LINKED", {
        "ally:front": holding("ally:front", {
          damageLink: { linkToUnitId: createBattleUnitId("ally:left"), linkRate: 0.35 },
        }),
        "ally:left": { currentHp: 10 },
      });
      expect(frontRowHp).toEqual([4902, 0, 4850]);
      expect(gained).toBe(2);
    });

    it("IT-UNIT-FLUTE-SANTA-018 [R-LNK-01, R-SKL-08]: 攻撃を回避した味方は、その後に他の味方からのダメージリンクで倒れても数える", () => {
      const { gained, frontRowHp } = castOnFrontRow("B_FLUTE_EVADED_THEN_LINKED", {
        "ally:front": { currentHp: 10, appliedEffects: [evasionOf("ally:front")] },
        "ally:left": holding("ally:left", {
          damageLink: { linkToUnitId: createBattleUnitId("ally:front"), linkRate: 0.35 },
        }),
      });
      expect(frontRowHp).toEqual([0, 4902, 4850]);
      expect(gained).toBe(3);
    });

    it("IT-UNIT-FLUTE-SANTA-017 [R-INT-03, R-SKL-01]: 味方の反射でフルートが倒れて攻撃が中断したら、攻撃していない味方の分を加算しない", () => {
      expect(
        castOnFrontRow("B_FLUTE_REFLECTED", {
          "ally:front": holding("ally:front", {
            reflect: { formula: { kind: "CONSTANT", value: 9000 }, allowRecursiveReflect: false },
          }),
        }),
      ).toEqual({ gained: 0, subjectHp: 0, frontRowHp: [4850, 5000, 5000] });
    });
  });

  describe("PS1とPS2の優先関係（敵全体攻撃で味方が1体318ダメージを受ける）", () => {
    /** 最大HP2000の味方。318を受けると、520からは202（約10%）、310からは0になる。 */
    const frail = (id: string, column: "LEFT" | "RIGHT", currentHp: number) => ({
      id,
      position: { column, row: "FRONT" as const },
      combatStats: { maximumHp: 2000 },
      state: { currentHp },
    });
    const boardWith = (...allies: BoardOverrides["allies"] & object) =>
      productionBoard(snapshot, UNIT_DEFINITION_ID, {
        allies,
        enemies: [
          {
            id: "enemy:front",
            position: { column: "CENTER", row: "FRONT" },
            unitDefinitionId: ATTACKER_UNIT_ID,
            state: { currentHp: 10000 },
          },
        ],
      });
    const attack = (board: ProductionBoard, units: readonly BattleUnit[], battleId: string) => {
      const result = castSkill(
        board,
        withUnit(units, "enemy:front", { currentAp: 4, currentPp: 0, cooldowns: {} }),
        "enemy:front",
        ATTACKER_AS2,
        battleId,
      );
      return {
        ...result,
        passives: result.passives.filter((id) => id.startsWith("SKL_FLUTE_SANTA_")),
      };
    };

    it("IT-UNIT-FLUTE-SANTA-012 [R-PS-04]: 味方が一撃で倒れるとPS1だけが発動し、PS1を使い終えた後に別の味方が一撃で倒れるとPS2が発動する", () => {
      const board = boardWith(frail("ally:a", "LEFT", 310), frail("ally:b", "RIGHT", 2000));
      const first = attack(board, board.units, "B_FLUTE_PS1");
      expect(first.passives).toEqual([PS1]);
      expect(unitIn(first.units, "ally:a").currentHp).toBe(0);
      expect(stacksOf(first.units, "enemy:front", SAGEPOYO)).toBe(1);

      // 威力190.8は敵にだけ当たり、倒れた味方には向かわない。
      const enemyHp = unitIn(first.units, "enemy:front").currentHp;
      const second = attack(
        board,
        withUnit(first.units, "ally:b", { currentHp: 310, appliedEffects: [] }),
        "B_FLUTE_PS2",
      );
      expect(second.passives).toEqual([PS2]);
      expect(unitIn(second.units, "ally:b").currentHp).toBe(0);
      expect(unitIn(second.units, "enemy:front").currentHp).toBe(enemyHp - 954);
      // PS1は戦闘中に1回だけ。
      expect(stacksOf(second.units, "enemy:front", SAGEPOYO)).toBe(1);
    });

    it("IT-UNIT-FLUTE-SANTA-013 [R-PS-07]: 味方が15%以下で残るとPS2が発動し、その攻撃で味方が倒れてもPS1は発動しない。次の行動で別の味方が倒れれば発動する", () => {
      const board = boardWith(frail("ally:a", "LEFT", 520), frail("ally:b", "RIGHT", 2000));
      const first = attack(board, board.units, "B_FLUTE_PS2_KILLS");
      expect(first.passives).toEqual([PS2]);
      expect(unitIn(first.units, "ally:a").currentHp).toBe(0);
      expect(stacksOf(first.units, "enemy:front", SAGEPOYO)).toBe(0);
      expect(unitIn(first.units, SUBJECT_ID).cooldowns).toMatchObject({ [PS2]: { remaining: 99 } });

      const second = attack(
        board,
        withUnit(first.units, "ally:b", { currentHp: 310 }),
        "B_FLUTE_PS1_LATER",
      );
      expect(second.passives).toEqual([PS1]);
      expect(unitIn(second.units, SUBJECT_ID).cooldowns).toMatchObject({ [PS2]: { remaining: 0 } });
    });

    it("IT-UNIT-FLUTE-SANTA-014 [R-PS-07]: 1回の攻撃で味方が2体倒れても、PS1と同じタイミングではPS2は発動しない", () => {
      const board = boardWith(frail("ally:a", "LEFT", 310), frail("ally:b", "RIGHT", 310));
      expect(attack(board, board.units, "B_FLUTE_BOTH").passives).toEqual([PS1]);
    });
  });
});
