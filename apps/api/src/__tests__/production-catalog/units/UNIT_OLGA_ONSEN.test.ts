import { describe, expect, it } from "vitest";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import { resolveSkillUse } from "../../../domain/battle/resolution/action-skill-use-resolver.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { createBattleId, createBattleUnitId } from "../../../domain/shared/ids.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
  type PassiveTriggerEvent,
} from "../../../testing/production-unit/passive-activation.js";
import { loadProductionSnapshot, noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
import {
  observeDamageProbe,
  observeLifecycleDamageProbe,
} from "../../../testing/production-unit/damage-probe.js";
import { observeEffectExpiry } from "../../../testing/production-unit/effect-expiry.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  type BoardOverrides,
  type BoardUnitSpec,
  type PrecedingAction,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  realDamage,
  unitBeingAttacked,
  unitDefeated,
} from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_OLGA_ONSEN`（【湯けむりの慈母】オルガ・ヴォルコワ）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」、Issue #916）。
 *
 * 「湯冷め」は敵へ付ける解除可能なMarker（再付与でも1個のまま期間だけ延長、オルガの次の
 * 行動終了まで、オルガの戦闘不能で消える）で表す。AS1のシールド被ダメージ補正は
 * `APPLY_SHIELD_DAMAGE_MOD`（R-SHD-04）、AS2の被ダメージ減少は湯冷め状態の敵の攻撃でだけ
 * 消費する条件付き補正（R-EFF-07 `onlyWhenConditionMet`）である。
 */

const UNIT_DEFINITION_ID = "UNIT_OLGA_ONSEN";
const YUZAME = "MARKER_OLGA_ONSEN_YUZAME";

/**
 * このユニットはシールドを付与しないため、前提のシールドは実Catalogのタイプなしシールド
 * （ロージー【選挙戦】EX、付与者の最大HP×70% = 7000、戦闘終了まで）で作る。
 */
const SHIELD_SOURCE_UNIT_ID = "UNIT_ROSIE_CAMPAIGN";
const SHIELD_ACTION = "ACT_ROSIE_CAMPAIGN_EX_SHIELD_MAXHP";
const SHIELD = 7000;

/** 次の攻撃1回にだけ効く与ダメージ補正（タチアナ【賢者】EX、−100%）。PS2の反撃が1回の攻撃かを見る。 */
const NEXT_ATTACK_SOURCE_UNIT_ID = "UNIT_TATIANA_SAGE";
const NEXT_ATTACK_DEBUFF = "ACT_TATIANA_SAGE_EX_DEBUFF";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  SHIELD_SOURCE_UNIT_ID,
  NEXT_ATTACK_SOURCE_UNIT_ID,
]);

/** 既定配置の敵3体（中央前・左前・中央後）のうち、指定した敵に湯冷めを持たせた盤面。 */
function enemiesWithYuzame(holders: readonly string[]): readonly BoardUnitSpec[] {
  const spec = (id: string, column: "LEFT" | "CENTER", row: "FRONT" | "BACK") => ({
    id,
    position: { column, row },
    ...(holders.includes(id) ? { markers: [{ markerId: YUZAME }] } : {}),
  });
  return [
    spec("enemy:front", "CENTER", "FRONT"),
    spec("enemy:left", "LEFT", "FRONT"),
    spec("enemy:back", "CENTER", "BACK"),
  ];
}

const FRONT_HAS_YUZAME: BoardOverrides = { enemies: enemiesWithYuzame(["enemy:front"]) };

/** 前列が3体の盤面（左・中央・右）。 */
const THREE_IN_FRONT_ROW: BoardOverrides = {
  enemies: [
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "enemy:right", position: { column: "RIGHT", row: "FRONT" } },
  ],
};

/** 前列が1体の盤面。 */
const ONE_IN_FRONT_ROW: BoardOverrides = {
  enemies: [
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
  ],
};

/** 既定順の先頭（中央列前）の敵がシールドを持つ前提。 */
const FRONT_ENEMY_SHIELDED: readonly PrecedingAction[] = [
  { effectActionDefinitionId: SHIELD_ACTION, target: "ENEMY" },
];

const AS1_RESOURCES = [
  { unitId: "ally:subject", resource: "AP", delta: -2 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 2 },
] as const;
const AS1_COOLDOWN = [
  { unitId: "ally:subject", skillDefinitionId: "SKL_OLGA_ONSEN_AS1", remaining: 2 },
] as const;

const ALLIES = ["ally:subject", "ally:front", "ally:back"] as const;

/** AS1: 味方全体へのシールド被ダメージ−20%（戦闘終了まで）。 */
const AS1_GUARD_ACTIONS = ALLIES.map((unitId) => ({
  effectActionDefinitionId: "ACT_OLGA_ONSEN_AS1_SHIELD_GUARD",
  targets: [unitId],
}));
const AS1_GUARD_APPLIED = ALLIES.map((unitId) => ({
  unitId,
  effectActionDefinitionId: "ACT_OLGA_ONSEN_AS1_SHIELD_GUARD",
  magnitude: -0.2,
  timeLimit: { unit: "BATTLE", count: 1 },
}));

/**
 * AS1: 横一列の対象数ごとの攻撃とデバフの定義。ID網羅監査はテンプレート文字列を数えないため、
 * 3段の定義IDを文字列リテラルで並べる。
 */
const AS1_TIERS = {
  1: { damage: "ACT_OLGA_ONSEN_AS1_DAMAGE_1", vuln: "ACT_OLGA_ONSEN_AS1_SHIELD_VULN_1" },
  2: { damage: "ACT_OLGA_ONSEN_AS1_DAMAGE_2", vuln: "ACT_OLGA_ONSEN_AS1_SHIELD_VULN_2" },
  3: { damage: "ACT_OLGA_ONSEN_AS1_DAMAGE_3", vuln: "ACT_OLGA_ONSEN_AS1_SHIELD_VULN_3" },
} as const;

/** AS1: 横一列の対象数nに応じた攻撃とデバフ。 */
function as1Hits(n: 1 | 2 | 3, targets: readonly string[]) {
  return targets.flatMap((unitId) => [
    { effectActionDefinitionId: AS1_TIERS[n].damage, targets: [unitId] },
    { effectActionDefinitionId: AS1_TIERS[n].vuln, targets: [unitId] },
  ]);
}
function as1Vuln(n: 1 | 2 | 3, magnitude: number, targets: readonly string[]) {
  return targets.map((unitId) => ({
    unitId,
    effectActionDefinitionId: AS1_TIERS[n].vuln,
    magnitude,
    timeLimit: { unit: "BATTLE", count: 1 },
  }));
}

const SELF_GUARD_APPLIED = {
  unitId: "ally:subject",
  effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD",
  magnitude: -0.25,
  timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
  consumption: { kind: "INCOMING_HIT", maxCount: 3 },
} as const;

function allyGuardApplied(unitId: string) {
  return {
    unitId,
    effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_ALLY_GUARD",
    magnitude: -0.25,
    timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
    consumption: { kind: "INCOMING_HIT", maxCount: 1 },
  } as const;
}

/**
 * AS2: 自身（3ヒット）と他の味方（1ヒット）への、湯冷め状態の敵からの被ダメージ−25%。
 * 付与の前に既存の同じ効果を解除して付け直す（再使用での更新と、複数のオルガからの重複防止）。
 * 前提が無い盤面では解除は空振り（SKIPPED）になる。
 */
const AS2_GUARDS = {
  actions: [
    {
      effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_REMOVE_GUARDS",
      resultKind: "SKIPPED",
      targets: ["ally:subject"],
    },
    { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD", targets: ["ally:subject"] },
    ...["ally:front", "ally:back"].flatMap((unitId) => [
      {
        effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_REMOVE_ALLY_GUARD",
        resultKind: "SKIPPED",
        targets: [unitId],
      },
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_ALLY_GUARD", targets: [unitId] },
    ]),
  ],
  effectsApplied: [
    SELF_GUARD_APPLIED,
    allyGuardApplied("ally:front"),
    allyGuardApplied("ally:back"),
  ],
} as const;

const AS2_RESOURCES = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

const PS_RESOURCES = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

const PS1_TRIGGER = unitBeingAttacked({ source: "enemy:front", target: "ally:front" });

const PS2_TRIGGER = realDamage({ from: "enemy:front", to: SUBJECT_ID, skillType: "AS" });

/**
 * 反射・リンクの `DamageApplied` を合成する。どちらも元の攻撃の `skillType` を引き継ぎ、
 * 実pipelineは `isReflectedDamage`／`isLinkedDamage` だけで通常ヒットと区別する。
 */
function propagatedDamageApplied(
  flag: "isReflectedDamage" | "isLinkedDamage" | null,
): PassiveTriggerEvent<"DamageApplied"> {
  const targetUnitId = createBattleUnitId(SUBJECT_ID);
  return {
    eventType: "DamageApplied",
    category: "FACT",
    sourceUnitId: createBattleUnitId("enemy:front"),
    targetUnitIds: [targetUnitId],
    payload: {
      effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_PROPAGATED_DAMAGE"),
      hitIndex: 0,
      targetUnitId,
      skillType: "AS",
      calculatedDamage: 500,
      hpDirectDamage: 0,
      typedShieldAbsorbed: 0,
      untypedShieldAbsorbed: 0,
      subUnitAbsorbed: 0,
      discardedDamage: 0,
      hitPointDamage: 500,
      hpBefore: 5000,
      hpAfter: 4500,
      defeated: false,
      ...(flag === null ? {} : { [flag]: true as const }),
    },
  };
}

/**
 * PS2: 中央列前の敵と、その上下左右に隣接する敵（左列前・中央列後）を1つの対象集合にして、
 * 1回の攻撃として威力84.8で反撃する。
 */
const PS2_ACTIVATED = {
  actions: ["enemy:front", "enemy:left", "enemy:back"].map((unitId) => ({
    effectActionDefinitionId: "ACT_OLGA_ONSEN_PS2_DAMAGE",
    targets: [unitId],
  })),
  // (1000-500)×0.848 = 424
  hpDeltas: { "enemy:front": -424, "enemy:left": -424, "enemy:back": -424 },
  resources: PS_RESOURCES,
} as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_EX",
    intent: "前列優先で敵横一列の所持しているシールドを全て解除し、威力190.8で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_EX", actionType: "EX" },
    precedingActions: FRONT_ENEMY_SHIELDED,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_EX_REMOVE_SHIELDS", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_EX_REMOVE_SHIELDS",
          resultKind: "SKIPPED",
          targets: ["enemy:left"],
        },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_EX_DAMAGE", targets: ["enemy:left"] },
      ],
      // シールドは攻撃の前に解除されるため吸収せず、(1000-500)×1.908 = 954 がHPへ通る。
      hpDeltas: { "enemy:front": -954, "enemy:left": -954 },
      effectsRemoved: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: SHIELD_ACTION,
          magnitude: SHIELD,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS1",
    intent:
      "(2体): 前列優先で敵横一列に攻撃し、シールドで受けるダメージを増加させるデバフを付与する。攻撃対象が2体なら威力149.8・デバフ+45%。さらに味方全体にシールドで受けるダメージを20%減少させるバフを付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS1" },
    expected: {
      actions: [...as1Hits(2, ["enemy:front", "enemy:left"]), ...AS1_GUARD_ACTIONS],
      // (1000-500)×1.498 = 749
      hpDeltas: { "enemy:front": -749, "enemy:left": -749 },
      effectsApplied: [...AS1_GUARD_APPLIED, ...as1Vuln(2, 0.45, ["enemy:front", "enemy:left"])],
      resources: AS1_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS1",
    intent: "(3体): 攻撃対象が3体なら威力124.8・デバフ+20%",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS1" },
    board: THREE_IN_FRONT_ROW,
    expected: {
      actions: [...as1Hits(3, ["enemy:front", "enemy:left", "enemy:right"]), ...AS1_GUARD_ACTIONS],
      // (1000-500)×1.248 = 624
      hpDeltas: { "enemy:left": -624, "enemy:front": -624, "enemy:right": -624 },
      effectsApplied: [
        ...AS1_GUARD_APPLIED,
        ...as1Vuln(3, 0.2, ["enemy:left", "enemy:front", "enemy:right"]),
      ],
      resources: AS1_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS1",
    intent: "(1体): 攻撃対象が1体なら威力174.8・デバフ+70%（威力+50・デバフ+50%まで増加）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS1" },
    board: ONE_IN_FRONT_ROW,
    expected: {
      actions: [...as1Hits(1, ["enemy:front"]), ...AS1_GUARD_ACTIONS],
      // (1000-500)×1.748 = 874
      hpDeltas: { "enemy:front": -874 },
      effectsApplied: [...AS1_GUARD_APPLIED, ...as1Vuln(1, 0.7, ["enemy:front"])],
      resources: AS1_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS2",
    intent:
      "敵単体に威力156で攻撃し「湯冷め」を付与する。さらに自身に3ヒットまで、自身以外の味方全体に1ヒットまで、「湯冷め」状態の敵からの被ダメージを25%減少させる効果を付与する（いずれも自身が1回行動を終えるまで）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS2" },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_YUZAME_MARKER", targets: ["enemy:front"] },
        ...AS2_GUARDS.actions,
      ],
      // (1000-500)×1.56 = 780
      hpDeltas: { "enemy:front": -780 },
      effectsApplied: AS2_GUARDS.effectsApplied,
      markers: [{ unitId: "enemy:front", markerId: YUZAME, stackCount: 1 }],
      resources: AS2_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS2",
    intent:
      "(優先): 「湯冷め」状態の敵を優先する。再付与しても「湯冷め」は1個のまま（スタック数は変わらない）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS2" },
    board: { enemies: enemiesWithYuzame(["enemy:back"]) },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_DAMAGE", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_YUZAME_MARKER", targets: ["enemy:back"] },
        ...AS2_GUARDS.actions,
      ],
      hpDeltas: { "enemy:back": -780 },
      effectsApplied: AS2_GUARDS.effectsApplied,
      resources: AS2_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS2",
    intent:
      "(再使用): 自身と他の味方が前回のAS2の効果を持っていれば、解除してから付け直す（件数は増えない）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS2" },
    precedingActions: [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD", target: "SELF" },
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_ALLY_GUARD", target: "ALLY" },
    ],
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_YUZAME_MARKER", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_REMOVE_GUARDS", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_REMOVE_ALLY_GUARD",
          targets: ["ally:front"],
        },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_ALLY_GUARD", targets: ["ally:front"] },
        ...AS2_GUARDS.actions.slice(4),
      ],
      hpDeltas: { "enemy:front": -780 },
      // 自身と ally:front は解除と付与が相殺し、効果の差分としては ally:back の付与だけが残る。
      effectsApplied: [allyGuardApplied("ally:back")],
      markers: [{ unitId: "enemy:front", markerId: YUZAME, stackCount: 1 }],
      resources: AS2_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_AS2",
    intent:
      "(複数のオルガ): 自身向けの3ヒットの効果を既に持つ味方（別のオルガ）には、1ヒットの効果を付けない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_AS2" },
    board: {
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: UNIT_DEFINITION_ID,
        },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    precedingActions: [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD", target: "ALLY" },
    ],
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_YUZAME_MARKER", targets: ["enemy:front"] },
        ...AS2_GUARDS.actions.slice(0, 2),
        ...AS2_GUARDS.actions.slice(4),
      ],
      hpDeltas: { "enemy:front": -780 },
      effectsApplied: [SELF_GUARD_APPLIED, allyGuardApplied("ally:back")],
      // 前提の効果は盤面の都合で検証対象（ally:subject）が付与者になっているため、
      // この行動の終了で期間が尽きる。実戦では付与した別のオルガの行動で数える。
      effectsRemoved: [{ ...SELF_GUARD_APPLIED, unitId: "ally:front" }],
      markers: [{ unitId: "enemy:front", markerId: YUZAME, stackCount: 1 }],
      resources: AS2_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS1",
    intent:
      "（同時発動制限）他の味方が「湯冷め」状態の敵に攻撃される前に発動。行動が終了するまでの間攻撃を自身に引き寄せ、20%をガードし肩代わりする。さらに攻撃してくる敵単体に対し、次に受ける攻撃での被ダメージを16.5%増加させるデバフを付与する（重複可）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_YUZAME,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_PS1_REDIRECT", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_PS1_COVER", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_PS1_VULN", targets: ["enemy:front"] },
      ],
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_OLGA_ONSEN_PS1_REDIRECT",
          magnitude: 0,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_OLGA_ONSEN_PS1_COVER",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_OLGA_ONSEN_PS1_VULN",
          magnitude: 0.165,
          consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
        },
      ],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS1",
    intent: "(不成立: 湯冷め): 「湯冷め」状態ではない敵の攻撃では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_PS1", trigger: PS1_TRIGGER },
    board: { enemies: enemiesWithYuzame(["enemy:left"]) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS1",
    intent: "(不成立: 他の味方): 自身が攻撃される前には発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_PS1",
      trigger: unitBeingAttacked({ source: "enemy:front", target: SUBJECT_ID }),
    },
    board: FRONT_HAS_YUZAME,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
    intent:
      "「湯冷め」状態の敵からの攻撃を受けた直後に発動。攻撃してきた敵単体および隣接する敵に対し威力84.8で反撃する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_PS2", trigger: PS2_TRIGGER },
    board: FRONT_HAS_YUZAME,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
    intent:
      "(1回の攻撃): 攻撃者と隣接する敵への反撃は1回の攻撃なので、次の攻撃1回にだけ効く与ダメージ補正は全員に乗って1回で消費される",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_PS2", trigger: PS2_TRIGGER },
    board: FRONT_HAS_YUZAME,
    precedingActions: [{ effectActionDefinitionId: NEXT_ATTACK_DEBUFF, target: "SELF" }],
    expected: {
      actions: PS2_ACTIVATED.actions,
      // 与ダメージ−100%で倍率0、最低1ダメージ（R-DMG-02）が3体すべてに入る。
      hpDeltas: { "enemy:front": -1, "enemy:left": -1, "enemy:back": -1 },
      effectsRemoved: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: NEXT_ATTACK_DEBUFF,
          magnitude: -1,
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
        },
      ],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
    intent: "(不成立: 湯冷め): 「湯冷め」状態ではない敵からの攻撃では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_PS2", trigger: PS2_TRIGGER },
    board: { enemies: enemiesWithYuzame(["enemy:left"]) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
    intent: "(対照): 反射・リンクのフラグを持たない同じ形のダメージでは発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
      trigger: propagatedDamageApplied(null),
    },
    board: FRONT_HAS_YUZAME,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
    intent: "(不成立: 反射): 「湯冷め」状態の敵からの反射ダメージでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
      trigger: propagatedDamageApplied("isReflectedDamage"),
    },
    board: FRONT_HAS_YUZAME,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
    intent: "(不成立: リンク): 「湯冷め」状態の敵からのリンクダメージでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_PS2",
      trigger: propagatedDamageApplied("isLinkedDamage"),
    },
    board: FRONT_HAS_YUZAME,
    expected: { activated: false },
  },
];

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

const shieldOf = (units: readonly BattleUnit[], id: string) =>
  unitIn(units, id)
    .appliedEffects.filter((effect) => effect.shield !== undefined)
    .reduce((sum, effect) => sum + effect.shield!.remaining, 0);

describe("production Catalog UNIT_OLGA_ONSEN (【湯けむりの慈母】オルガ・ヴォルコワ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-OLGA-ONSEN-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-OLGA-ONSEN-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-OLGA-ONSEN-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-OLGA-ONSEN-004 [R-SHD-04]: AS1のデバフを持つ敵のシールドは1.2倍（1体なら1.7倍）減り、デバフは重複せず強い方だけが効く。味方全体のバフはシールドの減りを0.8倍にする", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const strike = (units: readonly BattleUnit[], attacker: string, target: string) =>
      observeDamageProbe({ units, attackerUnitId: attacker, targetUnitId: target });

    // 攻撃力1000 - 防御力500 = 500 をシールド7000が全量受け止める。
    const weak = applyPrecedingActions(board, [
      ...FRONT_ENEMY_SHIELDED,
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS1_SHIELD_VULN_3", target: "ENEMY" },
    ]);
    const weakHit = strike(weak, SUBJECT_ID, "enemy:front");
    expect(weakHit.hpDeltas).toEqual({});
    expect(shieldOf(weakHit.units, "enemy:front")).toBe(SHIELD - 600);

    // +20%と+70%は同じ種類（重複なし）なので、強い+70%だけが効く: 500×1.7 = 850。
    const strong = applyPrecedingActions(board, [
      ...FRONT_ENEMY_SHIELDED,
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS1_SHIELD_VULN_3", target: "ENEMY" },
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS1_SHIELD_VULN_1", target: "ENEMY" },
    ]);
    expect(shieldOf(strike(strong, SUBJECT_ID, "enemy:front").units, "enemy:front")).toBe(
      SHIELD - 850,
    );

    // 味方側: −20%のバフでシールドの減りは 500×0.8 = 400。
    const guarded = applyPrecedingActions(board, [
      { effectActionDefinitionId: SHIELD_ACTION, target: "ALLY" },
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS1_SHIELD_GUARD", target: "ALLY" },
    ]);
    expect(shieldOf(strike(guarded, "enemy:front", "ally:front").units, "ally:front")).toBe(
      SHIELD - 400,
    );
  });

  it("IT-UNIT-OLGA-ONSEN-005 [R-EFF-04, R-EFF-10]: 「湯冷め」は敵の行動では減らず、オルガの次の行動終了で消える。オルガが戦闘不能になっても消える", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const granted = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_YUZAME_MARKER", target: "ENEMY" },
    ]);
    const steps = observeEffectExpiry({
      units: granted,
      definitions: board.definitions,
      steps: [
        { kind: "ACTION_END", actor: "enemy:front" },
        { kind: "ACTION_END", actor: SUBJECT_ID },
      ],
      watchMarkers: ["enemy:front"],
    }).steps;
    expect(steps[0]?.markers).toEqual({ [`enemy:front/${YUZAME}`]: 1 });
    expect(steps[1]?.markers).toEqual({});

    const chain = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: "enemy:front",
      battleId: "B_OLGA_ONSEN_YUZAME_DEFEAT",
    });
    const afterDefeat = chain.fire(
      unitDefeated({ unit: SUBJECT_ID, defeatedBy: "enemy:front" }),
      granted.map((unit) => (unit.battleUnitId === SUBJECT_ID ? { ...unit, currentHp: 0 } : unit)),
    );
    expect(unitIn(afterDefeat, "enemy:front").markerStates).toEqual([]);
  });

  it("IT-UNIT-OLGA-ONSEN-006 [R-EFF-07]: AS2の被ダメージ減少は「湯冷め」状態の敵の攻撃だけを軽減し、その3ヒット（他の味方は1ヒット）で消える。湯冷めでない敵の攻撃では回数が減らない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_HAS_YUZAME);
    const guarded = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD", target: "SELF" },
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_ALLY_GUARD", target: "ALLY" },
    ]);
    const strike = (
      units: readonly BattleUnit[],
      attacker: string,
      target: string,
      hitCount: number,
      battleId: string,
    ) =>
      observeLifecycleDamageProbe({
        definitions: board.definitions,
        units,
        attackerUnitId: attacker,
        targetUnitId: target,
        hitCount,
        battleId,
      });

    // 湯冷めでない敵（左列前）の2ヒット: 軽減も消費も起きない。
    const plain = strike(guarded, "enemy:left", SUBJECT_ID, 2, "B_OLGA_ONSEN_GUARD_PLAIN");
    expect(plain.calculated.incomingDamageMultiplier).toBe(1);
    expect(plain.consumptions).toEqual([]);
    expect(plain.hpDeltas).toEqual({ [SUBJECT_ID]: -1000 });

    // 湯冷めの敵（中央列前）の4ヒット: 3ヒットまで25%軽減して消費し、4ヒット目は素通し。
    const chilled = strike(plain.units, "enemy:front", SUBJECT_ID, 4, "B_OLGA_ONSEN_GUARD_CHILLED");
    expect(chilled.calculated.incomingDamageMultiplier).toBe(0.75);
    expect(chilled.consumptions.map((change) => [change.before, change.after])).toEqual([
      [3, 2],
      [2, 1],
      [1, 0],
    ]);
    expect(chilled.expirations).toEqual([
      {
        unitId: SUBJECT_ID,
        effectActionDefinitionId: "ACT_OLGA_ONSEN_AS2_SELF_GUARD",
        reason: "CONSUMPTION",
        cascaded: false,
      },
    ]);
    // 375×3 + 500 = 1625
    expect(chilled.hpDeltas).toEqual({ [SUBJECT_ID]: -1625 });

    // 他の味方は1ヒットで消える。
    const ally = strike(guarded, "enemy:front", "ally:front", 2, "B_OLGA_ONSEN_GUARD_ALLY");
    expect(ally.consumptions.map((change) => [change.before, change.after])).toEqual([[1, 0]]);
    expect(ally.hpDeltas).toEqual({ "ally:front": -875 });
  });

  it("IT-UNIT-OLGA-ONSEN-007 [R-INT-01, R-INT-02]: PS1が攻撃者へ付けた引き寄せ＋肩代わりは、味方への攻撃をオルガへ移し20%をガードする", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_HAS_YUZAME);
    const chain = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: "enemy:front",
      battleId: "B_OLGA_ONSEN_COVER",
    });
    const granted = chain.fire(PS1_TRIGGER, board.units);
    expect(activatedPassiveSkillIds(chain)).toContain("SKL_OLGA_ONSEN_PS1");

    const hit = observeDamageProbe({
      units: granted,
      attackerUnitId: "enemy:front",
      targetUnitId: "ally:front",
      battleId: "B_OLGA_ONSEN_COVER_HIT",
    });
    expect(hit.redirects.map((redirect) => redirect.reason)).toEqual(["TARGET_REDIRECT", "COVER"]);
    expect(hit.redirects[1]).toMatchObject({ newTargetUnitId: SUBJECT_ID, guardRate: 0.2 });
    // 500を20%ガードして400。名指しした味方は無傷。
    expect(hit.hpDeltas).toEqual({ [SUBJECT_ID]: -400 });
  });

  it("IT-UNIT-OLGA-ONSEN-008 [R-EFF-07] (Q-CAT-EFF-16): オルガ2体が続けてAS2を使っても、共通の味方の軽減は1件のまま25%で、湯冷めの敵の一撃で1件だけ消費される。先に使ったオルガ自身の3ヒットの効果は1ヒットの効果へ置き換えない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      ...FRONT_HAS_YUZAME,
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" } },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          unitDefinitionId: UNIT_DEFINITION_ID,
        },
      ],
    });
    const as2 = board.definitions.skillDefinitions.get(
      createSkillDefinitionId("SKL_OLGA_ONSEN_AS2"),
    )!;
    const useAs2 = (units: readonly BattleUnit[], actor: string, index: number) => {
      const recorder = new EventRecorder(createBattleId(`B_OLGA_ONSEN_TWO_OLGAS_${index}`));
      return resolveSkillUse(
        unitIn(units, actor),
        as2,
        "AS",
        "AS",
        units,
        board.definitions,
        noMissNoCrit(),
        recorder,
        1,
        0,
        createActionId(`B_OLGA_ONSEN_TWO_OLGAS_${index}:action:1`),
        recorder.nextResolutionScopeId(),
      ).units;
    };
    // 2体目のオルガ（ally:back）→ 検証対象のオルガの順に使う。
    const afterBoth = useAs2(useAs2(board.units, "ally:back", 1), SUBJECT_ID, 2);
    const guardIds = (units: readonly BattleUnit[], id: string) =>
      unitIn(units, id)
        .appliedEffects.map((effect) => effect.effectActionDefinitionId)
        .filter((effectId) => effectId.startsWith("ACT_OLGA_ONSEN_AS2_"));
    expect(guardIds(afterBoth, "ally:front")).toEqual(["ACT_OLGA_ONSEN_AS2_ALLY_GUARD"]);
    expect(guardIds(afterBoth, "ally:back")).toEqual(["ACT_OLGA_ONSEN_AS2_SELF_GUARD"]);
    expect(guardIds(afterBoth, SUBJECT_ID)).toEqual(["ACT_OLGA_ONSEN_AS2_SELF_GUARD"]);

    const hit = observeLifecycleDamageProbe({
      definitions: board.definitions,
      units: afterBoth,
      attackerUnitId: "enemy:front",
      targetUnitId: "ally:front",
      battleId: "B_OLGA_ONSEN_TWO_OLGAS_HIT",
    });
    // 500 × 0.75 = 375（2件重なると 500 × 0.5 = 250 になる）。
    expect(hit.calculated.incomingDamageMultiplier).toBe(0.75);
    expect(hit.hpDeltas).toEqual({ "ally:front": -375 });
    expect(hit.consumptions).toHaveLength(1);
    expect(guardIds(hit.units, "ally:front")).toEqual([]);
  });
});
