import { describe, expect, it } from "vitest";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { resolveSkillUse } from "../../../domain/battle/resolution/action-skill-use-resolver.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../../domain/shared/ids.js";
import { createSkillUseId } from "../../../domain/shared/event-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import type { DamageResultRegistry } from "../../../domain/battle/skill/formula-evaluator.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
  type PassiveTriggerEvent,
} from "../../../testing/production-unit/passive-activation.js";
import { loadProductionSnapshot, unitFrom } from "../../../testing/fixtures/index.js";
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
 * `UNIT_OLGA_ONSEN_TEX`（戦術演習敵【湯けむりの慈母】オルガ・ヴォルコワ）のユニット単位
 * production結合テスト（`12_テスト戦略.md`「ユニット効果軸」、Issue #930）。
 *
 * プレイアブル版 `UNIT_OLGA_ONSEN` との差分は、AS1・AS2が味方へ何も付与しないことと、
 * PS1「鉄壁の湯けむり+」が肩代わりではなく自身が攻撃される直前の自身へのガード
 * （R-DMG-09、その攻撃で消費）になることだけである。
 */

const UNIT_DEFINITION_ID = "UNIT_OLGA_ONSEN_TEX";
const YUZAME = "MARKER_OLGA_ONSEN_TEX_YUZAME";

/**
 * このユニットはシールドを付与しないため、前提のシールドは実Catalogのタイプなしシールド
 * （ロージー【選挙戦】EX、付与者の最大HP×70% = 7000、戦闘終了まで）で作る。
 */
const SHIELD_SOURCE_UNIT_ID = "UNIT_ROSIE_CAMPAIGN";
const SHIELD_ACTION = "ACT_ROSIE_CAMPAIGN_EX_SHIELD_MAXHP";
const SHIELD = 7000;

/**
 * 攻撃前観測を受けても攻撃が来ない経路の再現に使う。フィー（運営委員）AS2は「勝負」中なら
 * 主対象だけを攻撃するが、else側の列攻撃の対象（同じ列の敵）も束縛が解決しているため
 * 「攻撃される直前」の観測を受ける（R-ATM-03 #2）。
 */
const NO_ATTACK_SOURCE_UNIT_ID = "UNIT_FEE_ORGANIZER";

/**
 * 同じ行動の中で、攻撃が来なかったスキル使用の後に別のユニットの攻撃が続く経路の再現に使う。
 * エレーナ（ととのう）AS3は「湯上がり」中なら継続ダメージの分岐だけを実行するが、else側の
 * DAMAGEの対象も攻撃前観測を受ける。ローラ（山）PS3はその完了（`SkillUseCompleted`）を
 * 契機に、同じ対象を攻撃する。
 */
const NON_DAMAGE_BRANCH_UNIT_ID = "UNIT_ELENA_SAUNA";
const SAME_ACTION_FOLLOWER_UNIT_ID = "UNIT_LAURA_MOUNTAIN";

/** 次の攻撃1回にだけ効く与ダメージ補正（タチアナ【賢者】EX、−100%）。PS2の反撃が1回の攻撃かを見る。 */
const NEXT_ATTACK_SOURCE_UNIT_ID = "UNIT_TATIANA_SAGE";
const NEXT_ATTACK_DEBUFF = "ACT_TATIANA_SAGE_EX_DEBUFF";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  SHIELD_SOURCE_UNIT_ID,
  NEXT_ATTACK_SOURCE_UNIT_ID,
  NO_ATTACK_SOURCE_UNIT_ID,
  NON_DAMAGE_BRANCH_UNIT_ID,
  SAME_ACTION_FOLLOWER_UNIT_ID,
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
  { unitId: "ally:subject", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1", remaining: 2 },
] as const;

/**
 * AS1: 横一列の対象数ごとの攻撃とデバフの定義。ID網羅監査はテンプレート文字列を数えないため、
 * 3段の定義IDを文字列リテラルで並べる。
 */
const AS1_TIERS = {
  1: { damage: "ACT_OLGA_ONSEN_TEX_AS1_DAMAGE_1", vuln: "ACT_OLGA_ONSEN_TEX_AS1_SHIELD_VULN_1" },
  2: { damage: "ACT_OLGA_ONSEN_TEX_AS1_DAMAGE_2", vuln: "ACT_OLGA_ONSEN_TEX_AS1_SHIELD_VULN_2" },
  3: { damage: "ACT_OLGA_ONSEN_TEX_AS1_DAMAGE_3", vuln: "ACT_OLGA_ONSEN_TEX_AS1_SHIELD_VULN_3" },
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

/** AS2: 自身への、湯冷め状態の敵からの被ダメージ−25%（3ヒット、自身の次の行動終了まで）。 */
const AS2_SELF_GUARD = {
  action: {
    effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_SELF_GUARD",
    targets: ["ally:subject"],
  },
  applied: {
    unitId: "ally:subject",
    effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_SELF_GUARD",
    magnitude: -0.25,
    timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
    consumption: { kind: "INCOMING_HIT", maxCount: 3 },
  },
} as const;

const AS2_RESOURCES = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

const PS_RESOURCES = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

const PS1_TRIGGER = unitBeingAttacked({ source: "enemy:front", target: SUBJECT_ID });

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
    effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS2_DAMAGE",
    targets: [unitId],
  })),
  // (1000-500)×0.848 = 424
  hpDeltas: { "enemy:front": -424, "enemy:left": -424, "enemy:back": -424 },
  resources: PS_RESOURCES,
} as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_EX",
    intent: "前列優先で敵横一列の所持しているシールドを全て解除し、威力190.8で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_EX", actionType: "EX" },
    precedingActions: FRONT_ENEMY_SHIELDED,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_EX_REMOVE_SHIELDS",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_EX_REMOVE_SHIELDS",
          resultKind: "SKIPPED",
          targets: ["enemy:left"],
        },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_EX_DAMAGE", targets: ["enemy:left"] },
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
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1",
    intent:
      "(2体): 前列優先で敵横一列に攻撃し、シールドで受けるダメージを増加させるデバフを付与する。攻撃対象が2体なら威力149.8・デバフ+45%。味方へは何も付与しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1" },
    expected: {
      actions: as1Hits(2, ["enemy:front", "enemy:left"]),
      // (1000-500)×1.498 = 749
      hpDeltas: { "enemy:front": -749, "enemy:left": -749 },
      effectsApplied: as1Vuln(2, 0.45, ["enemy:front", "enemy:left"]),
      resources: AS1_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1",
    intent: "(3体): 攻撃対象が3体なら威力124.8・デバフ+20%",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1" },
    board: THREE_IN_FRONT_ROW,
    expected: {
      actions: as1Hits(3, ["enemy:front", "enemy:left", "enemy:right"]),
      // (1000-500)×1.248 = 624
      hpDeltas: { "enemy:left": -624, "enemy:front": -624, "enemy:right": -624 },
      effectsApplied: as1Vuln(3, 0.2, ["enemy:left", "enemy:front", "enemy:right"]),
      resources: AS1_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1",
    intent: "(1体): 攻撃対象が1体なら威力174.8・デバフ+70%（威力+50・デバフ+50%まで増加）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS1" },
    board: ONE_IN_FRONT_ROW,
    expected: {
      actions: as1Hits(1, ["enemy:front"]),
      // (1000-500)×1.748 = 874
      hpDeltas: { "enemy:front": -874 },
      effectsApplied: as1Vuln(1, 0.7, ["enemy:front"]),
      resources: AS1_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS2",
    intent:
      "敵単体に威力156で攻撃し「湯冷め」を付与する。さらに自身に3ヒットまで「湯冷め」状態の敵からの被ダメージを25%減少させる効果を付与する（自身が1回行動を終えるまで）。他の味方へは何も付与しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS2" },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_DAMAGE", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_YUZAME_MARKER",
          targets: ["enemy:front"],
        },
        AS2_SELF_GUARD.action,
      ],
      // (1000-500)×1.56 = 780
      hpDeltas: { "enemy:front": -780 },
      effectsApplied: [AS2_SELF_GUARD.applied],
      markers: [{ unitId: "enemy:front", markerId: YUZAME, stackCount: 1 }],
      resources: AS2_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS2",
    intent:
      "(優先): 「湯冷め」状態の敵を優先する。再付与しても「湯冷め」は1個のまま（スタック数は変わらない）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_AS2" },
    board: { enemies: enemiesWithYuzame(["enemy:back"]) },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_DAMAGE", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_YUZAME_MARKER",
          targets: ["enemy:back"],
        },
        AS2_SELF_GUARD.action,
      ],
      hpDeltas: { "enemy:back": -780 },
      effectsApplied: [AS2_SELF_GUARD.applied],
      resources: AS2_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS1",
    intent:
      "自身が「湯冷め」状態の敵に攻撃される直前に発動。攻撃を20%ガードする。さらに攻撃してくる敵単体に対し、次に受ける攻撃での被ダメージを16.5%増加させるデバフを付与する（重複可）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_YUZAME,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS1_VULN", targets: ["enemy:front"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD",
          magnitude: -0.2,
          timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true },
          consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS1_VULN",
          magnitude: 0.165,
          consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
        },
      ],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS1",
    intent: "(不成立: 湯冷め): 「湯冷め」状態ではない敵の攻撃では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS1", trigger: PS1_TRIGGER },
    board: { enemies: enemiesWithYuzame(["enemy:left"]) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS1",
    intent: "(不成立: 他の味方): 他の味方が攻撃される前には発動しない（肩代わりしない）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS1",
      trigger: unitBeingAttacked({ source: "enemy:front", target: "ally:front" }),
    },
    board: FRONT_HAS_YUZAME,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
    intent:
      "「湯冷め」状態の敵からの攻撃を受けた直後に発動。攻撃してきた敵単体および隣接する敵に対し威力84.8で反撃する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2", trigger: PS2_TRIGGER },
    board: FRONT_HAS_YUZAME,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
    intent:
      "(1回の攻撃): 攻撃者と隣接する敵への反撃は1回の攻撃なので、次の攻撃1回にだけ効く与ダメージ補正は全員に乗って1回で消費される",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2", trigger: PS2_TRIGGER },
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
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
    intent: "(不成立: 湯冷め): 「湯冷め」状態ではない敵からの攻撃では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2", trigger: PS2_TRIGGER },
    board: { enemies: enemiesWithYuzame(["enemy:left"]) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
    intent: "(対照): 反射・リンクのフラグを持たない同じ形のダメージでは発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
      trigger: propagatedDamageApplied(null),
    },
    board: FRONT_HAS_YUZAME,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
    intent: "(不成立: 反射): 「湯冷め」状態の敵からの反射ダメージでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
      trigger: propagatedDamageApplied("isReflectedDamage"),
    },
    board: FRONT_HAS_YUZAME,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
    intent: "(不成立: リンク): 「湯冷め」状態の敵からのリンクダメージでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2",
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

/**
 * 実経路と同じく、攻撃前観測（`UnitBeingAttacked`）と被弾後の `DamageApplied` をPS連鎖へ渡して
 * 敵の1ヒットをオルガへ撃つ。PS1のガードが同じヒットの計算へ入るかを見る。
 */
function strikeOlgaThroughPassives(
  units: readonly BattleUnit[],
  definitions: Parameters<typeof observeLifecycleDamageProbe>[0]["definitions"],
  attackerUnitId: string,
  battleId: string,
) {
  const damageResults: DamageResultRegistry = new Map();
  // 連鎖とプローブは別のrecorderで採番するため、battleIdを分けてスキル使用IDの衝突を避ける
  // （PS1自身のスキル使用を、契機の攻撃のスキル使用と取り違えないため）。
  const chain = openPassiveChain({
    definitions,
    actorUnitId: attackerUnitId,
    battleId: `${battleId}_CHAIN`,
    damageResults,
  });
  const observation = observeLifecycleDamageProbe({
    definitions,
    units,
    attackerUnitId,
    targetUnitId: SUBJECT_ID,
    battleId,
    damageResults,
    onFactEventForPassiveChain: (event, current) => chain.fireRecorded(event, current),
  });
  return { chain, observation };
}

describe("production Catalog UNIT_OLGA_ONSEN_TEX (戦術演習敵【湯けむりの慈母】オルガ・ヴォルコワ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-OLGA-ONSEN-TEX-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-OLGA-ONSEN-TEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-OLGA-ONSEN-TEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-OLGA-ONSEN-TEX-004 [R-SHD-04]: AS1のデバフを持つ敵のシールドは1.2倍（1体なら1.7倍）減り、デバフは重複せず強い方だけが効く", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const strike = (units: readonly BattleUnit[]) =>
      observeDamageProbe({ units, attackerUnitId: SUBJECT_ID, targetUnitId: "enemy:front" });

    // 攻撃力1000 - 防御力500 = 500 をシールド7000が全量受け止める。
    const weak = applyPrecedingActions(board, [
      ...FRONT_ENEMY_SHIELDED,
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS1_SHIELD_VULN_3", target: "ENEMY" },
    ]);
    const weakHit = strike(weak);
    expect(weakHit.hpDeltas).toEqual({});
    expect(shieldOf(weakHit.units, "enemy:front")).toBe(SHIELD - 600);

    // +20%と+70%は同じ種類（重複なし）なので、強い+70%だけが効く: 500×1.7 = 850。
    const strong = applyPrecedingActions(board, [
      ...FRONT_ENEMY_SHIELDED,
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS1_SHIELD_VULN_3", target: "ENEMY" },
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS1_SHIELD_VULN_1", target: "ENEMY" },
    ]);
    expect(shieldOf(strike(strong).units, "enemy:front")).toBe(SHIELD - 850);
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-005 [R-EFF-04, R-EFF-10]: 「湯冷め」は敵の行動では減らず、オルガの次の行動終了で消える。オルガが戦闘不能になっても消える", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const granted = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_YUZAME_MARKER", target: "ENEMY" },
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
      battleId: "B_OLGA_ONSEN_TEX_YUZAME_DEFEAT",
    });
    const afterDefeat = chain.fire(
      unitDefeated({ unit: SUBJECT_ID, defeatedBy: "enemy:front" }),
      granted.map((unit) => (unit.battleUnitId === SUBJECT_ID ? { ...unit, currentHp: 0 } : unit)),
    );
    expect(unitIn(afterDefeat, "enemy:front").markers.grants).toEqual([]);
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-006 [R-EFF-07]: AS2の被ダメージ減少は「湯冷め」状態の敵の攻撃だけを軽減し、その3ヒットで消える。湯冷めでない敵の攻撃では回数が減らない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_HAS_YUZAME);
    const guarded = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_SELF_GUARD", target: "SELF" },
    ]);
    const strike = (
      units: readonly BattleUnit[],
      attacker: string,
      hitCount: number,
      battleId: string,
    ) =>
      observeLifecycleDamageProbe({
        definitions: board.definitions,
        units,
        attackerUnitId: attacker,
        targetUnitId: SUBJECT_ID,
        hitCount,
        battleId,
      });

    // 湯冷めでない敵（左列前）の2ヒット: 軽減も消費も起きない。
    const plain = strike(guarded, "enemy:left", 2, "B_OLGA_ONSEN_TEX_GUARD_PLAIN");
    expect(plain.calculated.incomingDamageMultiplier).toBe(1);
    expect(plain.consumptions).toEqual([]);
    expect(plain.hpDeltas).toEqual({ [SUBJECT_ID]: -1000 });

    // 湯冷めの敵（中央列前）の4ヒット: 3ヒットまで25%軽減して消費し、4ヒット目は素通し。
    const chilled = strike(plain.units, "enemy:front", 4, "B_OLGA_ONSEN_TEX_GUARD_CHILLED");
    expect(chilled.calculated.incomingDamageMultiplier).toBe(0.75);
    expect(chilled.consumptions.map((change) => [change.before, change.after])).toEqual([
      [3, 2],
      [2, 1],
      [1, 0],
    ]);
    expect(chilled.expirations).toEqual([
      {
        unitId: SUBJECT_ID,
        effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_SELF_GUARD",
        reason: "CONSUMPTION",
        cascaded: false,
      },
    ]);
    // 375×3 + 500 = 1625
    expect(chilled.hpDeltas).toEqual({ [SUBJECT_ID]: -1625 });
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-007 [R-DMG-09, R-ATM-03, R-EFF-07]: PS1は「湯冷め」状態の敵に攻撃される直前に発動し、その攻撃を20%ガードしてガードを消費する。湯冷めでない敵の攻撃では発動しない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_HAS_YUZAME);

    const chilled = strikeOlgaThroughPassives(
      board.units,
      board.definitions,
      "enemy:front",
      "B_OLGA_ONSEN_TEX_PS1_CHILLED",
    );
    expect(activatedPassiveSkillIds(chilled.chain)).toContain("SKL_OLGA_ONSEN_TEX_PS1");
    expect(chilled.observation.calculated.guardMultiplier).toBe(0.8);
    expect(chilled.observation.calculated.incomingDamageMultiplier).toBe(1);
    // 500 を20%ガードして400。
    expect(chilled.observation.hpDeltas[SUBJECT_ID]).toBe(-400);
    expect(chilled.observation.expirations).toContainEqual({
      unitId: SUBJECT_ID,
      effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD",
      reason: "CONSUMPTION",
      cascaded: false,
    });
    expect(
      unitIn(chilled.observation.units, SUBJECT_ID).appliedEffects.map((effect) =>
        String(effect.effectActionDefinitionId),
      ),
    ).not.toContain("ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD");

    const plain = strikeOlgaThroughPassives(
      board.units,
      board.definitions,
      "enemy:left",
      "B_OLGA_ONSEN_TEX_PS1_PLAIN",
    );
    expect(activatedPassiveSkillIds(plain.chain)).not.toContain("SKL_OLGA_ONSEN_TEX_PS1");
    expect(plain.observation.calculated.guardMultiplier).toBe(1);
    expect(plain.observation.hpDeltas[SUBJECT_ID]).toBe(-500);
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-008 [R-DMG-09, R-DMG-04]: AS2の被ダメージ−25%とPS1の20%ガードが同時に効くと積（×0.75×0.8 = ×0.6）になる", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_HAS_YUZAME);
    const guarded = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_AS2_SELF_GUARD", target: "SELF" },
    ]);

    const { chain, observation } = strikeOlgaThroughPassives(
      guarded,
      board.definitions,
      "enemy:front",
      "B_OLGA_ONSEN_TEX_PS1_WITH_AS2",
    );
    expect(activatedPassiveSkillIds(chain)).toContain("SKL_OLGA_ONSEN_TEX_PS1");
    expect(observation.calculated.incomingDamageMultiplier).toBe(0.75);
    expect(observation.calculated.guardMultiplier).toBe(0.8);
    // 500 × 0.75 × 0.8 = 300（加算なら 500 × (1 − 0.25 − 0.2) = 275）。
    expect(observation.hpDeltas[SUBJECT_ID]).toBe(-300);
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-009 [R-DMG-09, R-ATM-03, R-EFF-04]: 攻撃前観測でPS1が発動したのに攻撃が来なかったとき、ガードは契機のスキル使用の終了で消え、後の別の敵の攻撃へ持ち越されない", () => {
    // 盤面の主体はフィー（敵側から見た攻撃者）。オルガ（演習版）は主対象と同じ前列に置く。
    const board = productionBoard(snapshot, NO_ATTACK_SOURCE_UNIT_ID, {
      subject: {
        markers: [{ markerId: "MARKER_FEE_ORGANIZER_SHOUBU" }, { markerId: YUZAME }],
        state: { currentPp: 0 },
      },
      enemies: [
        { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
        {
          id: "enemy:olga",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: UNIT_DEFINITION_ID,
        },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    });
    const skill = board.definitions.skillDefinitions.get(
      createSkillDefinitionId("SKL_FEE_ORGANIZER_AS2"),
    )!;
    const recorder = new EventRecorder(createBattleId("B_OLGA_ONSEN_TEX_NO_ATTACK"));
    const guardEvents = (eventType: "EffectApplied" | "EffectExpired") =>
      recorder
        .getEvents()
        .filter(
          (event) =>
            event.eventType === eventType &&
            String(
              (event.payload as { effectActionDefinitionId: string }).effectActionDefinitionId,
            ) === "ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD",
        )
        .map((event) => (event.payload as { reason?: string }).reason ?? "APPLIED");

    // `resolveSkillUse` はスキル使用の終了処理から行動の完了までを通す。
    const afterAction = resolveSkillUse(
      unitIn(board.units, SUBJECT_ID),
      skill,
      "AS",
      "AS",
      board.units,
      board.definitions,
      new SequenceRandomSource(new Array<number>(256).fill(0.5)),
      recorder,
      1,
      1,
      createActionId("B_OLGA_ONSEN_TEX_NO_ATTACK:action:1"),
      recorder.nextResolutionScopeId(),
    ).units;

    // 攻撃前観測でPS1が発動してガードが付くが、攻撃は主対象へだけ向かうため消費されない。
    expect(unitIn(afterAction, "enemy:olga").currentHp).toBe(
      unitIn(board.units, "enemy:olga").currentHp,
    );
    expect(
      recorder
        .getEvents()
        .filter(
          (event) =>
            event.eventType === "PassiveActivated" &&
            String((event.payload as { skillDefinitionId: string }).skillDefinitionId) ===
              "SKL_OLGA_ONSEN_TEX_PS1",
        ),
    ).toHaveLength(1);
    expect(guardEvents("EffectApplied")).toEqual(["APPLIED"]);
    // 契機になったフィーのAS2の終了で、使われなかったガードは期間切れで消える。
    expect(guardEvents("EffectExpired")).toEqual(["TIME_LIMIT"]);
    expect(
      unitIn(afterAction, "enemy:olga").appliedEffects.map((effect) =>
        String(effect.effectActionDefinitionId),
      ),
    ).not.toContain("ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD");

    // 湯冷めでない味方（ally:front）の次の攻撃はガードされない（PS1も再発動しない）。
    const nextHit = observeLifecycleDamageProbe({
      definitions: board.definitions,
      units: afterAction,
      attackerUnitId: "ally:front",
      targetUnitId: "enemy:olga",
      battleId: "B_OLGA_ONSEN_TEX_NO_ATTACK_NEXT",
    });
    expect(nextHit.calculated.guardMultiplier).toBe(1);
    expect(nextHit.hpDeltas["enemy:olga"]).toBe(-500);
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-010 [R-DMG-09, R-ATM-03, R-EFF-04]: 攻撃前観測でPS1が発動したスキル使用が攻撃しなかったとき、ガードはそのスキル使用の終了で消え、同じ行動の中で続く別のユニットの攻撃には効かない", () => {
    // 盤面の主体はエレーナ（オルガから見た攻撃者）。ローラは同じ側の味方で、オルガ（演習版）は
    // 唯一の敵。エレーナは「湯上がり」中なので、AS3は継続ダメージの分岐へ進む。
    const board = productionBoard(snapshot, NON_DAMAGE_BRANCH_UNIT_ID, {
      subject: {
        markers: [{ markerId: "MARKER_ELENA_SAUNA_YUAGARI" }, { markerId: YUZAME }],
      },
      allies: [
        {
          id: "ally:laura",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: SAME_ACTION_FOLLOWER_UNIT_ID,
        },
      ],
      enemies: [
        {
          id: "enemy:olga",
          position: { column: "CENTER", row: "FRONT" },
          unitDefinitionId: UNIT_DEFINITION_ID,
        },
      ],
    });
    const skill = board.definitions.skillDefinitions.get(
      createSkillDefinitionId("SKL_ELENA_SAUNA_AS3"),
    )!;
    const recorder = new EventRecorder(createBattleId("B_OLGA_ONSEN_TEX_SAME_ACTION"));
    const afterAction = resolveSkillUse(
      unitIn(board.units, SUBJECT_ID),
      skill,
      "AS",
      "AS",
      board.units,
      board.definitions,
      new SequenceRandomSource(new Array<number>(256).fill(0.5)),
      recorder,
      1,
      1,
      createActionId("B_OLGA_ONSEN_TEX_SAME_ACTION:action:1"),
      recorder.nextResolutionScopeId(),
    ).units;
    const events = recorder.getEvents();
    const activated = (skillDefinitionId: string) =>
      events.filter(
        (event) =>
          event.eventType === "PassiveActivated" &&
          String((event.payload as { skillDefinitionId: string }).skillDefinitionId) ===
            skillDefinitionId,
      );

    // オルガのPS1は攻撃前観測で1回だけ発動し、ローラのPS3はAS3の完了で発動する。
    expect(activated("SKL_OLGA_ONSEN_TEX_PS1")).toHaveLength(1);
    expect(activated("SKL_LAURA_MOUNTAIN_PS3")).toHaveLength(1);

    // ガードはエレーナのAS3の終了（完了イベントの前）で期間切れになり、ローラの攻撃より先に消える。
    const guardExpiry = events.findIndex(
      (event) =>
        event.eventType === "EffectExpired" &&
        String((event.payload as { effectActionDefinitionId: string }).effectActionDefinitionId) ===
          "ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD",
    );
    const elenaCompleted = events.findIndex(
      (event) =>
        event.eventType === "SkillUseCompleted" && String(event.sourceUnitId) === SUBJECT_ID,
    );
    expect(guardExpiry).toBeGreaterThanOrEqual(0);
    expect(guardExpiry).toBeLessThan(elenaCompleted);
    expect((events[guardExpiry]!.payload as { reason: string }).reason).toBe("TIME_LIMIT");

    // ローラの攻撃はガードされない。
    const lauraHits = events.filter(
      (event) =>
        event.eventType === "DamageCalculated" &&
        String(event.sourceUnitId) === "ally:laura" &&
        String((event.payload as { targetUnitId: string }).targetUnitId) === "enemy:olga",
    );
    expect(lauraHits.length).toBeGreaterThan(0);
    expect(
      lauraHits.map((event) => (event.payload as { guardMultiplier: number }).guardMultiplier),
    ).toEqual(lauraHits.map(() => 1));
    expect(
      unitIn(afterAction, "enemy:olga").appliedEffects.map((effect) =>
        String(effect.effectActionDefinitionId),
      ),
    ).not.toContain("ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD");
  });

  it("IT-UNIT-OLGA-ONSEN-TEX-011 [R-DMG-09, R-EFF-07]: 別のスキル使用に結びついたPS1のガードは、そのスキル使用の途中に割り込んだ別の攻撃には効かず、消費もされない", () => {
    // 契機のスキル使用の途中で別のユニットの攻撃（PSの反撃・追撃など）が割り込んだ状態を、
    // 実定義のガードの結びつき先だけを別のスキル使用にして作る。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_HAS_YUZAME);
    const granted = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD", target: "SELF" },
    ]).map((unit) =>
      unit.battleUnitId === SUBJECT_ID
        ? {
            ...unit,
            appliedEffects: unit.appliedEffects.map((effect) => ({
              ...effect,
              duration: {
                ...effect.duration,
                triggerSkillUseId: createSkillUseId("B_OLGA_ONSEN_TEX_ELSEWHERE:skill-use:1"),
              },
            })),
          }
        : unit,
    );

    const hit = observeLifecycleDamageProbe({
      definitions: board.definitions,
      units: granted,
      attackerUnitId: "enemy:left",
      targetUnitId: SUBJECT_ID,
      battleId: "B_OLGA_ONSEN_TEX_INTERLEAVED",
    });
    expect(hit.calculated.guardMultiplier).toBe(1);
    expect(hit.hpDeltas[SUBJECT_ID]).toBe(-500);
    expect(hit.consumptions).toEqual([]);
    expect(
      unitIn(hit.units, SUBJECT_ID).appliedEffects.map((effect) => [
        String(effect.effectActionDefinitionId),
        effect.duration.consumptionRemaining,
      ]),
    ).toContainEqual(["ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD", 1]);
  });
});
