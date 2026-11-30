import { describe, expect, it } from "vitest";
import {
  createRuntimeCounterId,
  createSkillDefinitionId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import { loadProductionSnapshot, skillFrom } from "../../../testing/fixtures/index.js";
import { noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import { resolveWait } from "../../../domain/battle/resolution/action-wait-resolver.js";
import { createBattleId } from "../../../domain/shared/ids.js";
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
  selectedActiveSkill,
  type BoardOverrides,
  type PrecedingAction,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  continuousDamageApplied,
  hitPointReduced,
  skillUseCompleted,
} from "../../../testing/production-unit/trigger-events.js";
import { observeExGaugeGain } from "../../../testing/production-unit/resource-gain.js";
import { observeActivationCounters } from "../../../testing/production-unit/runtime-counter.js";

/**
 * `UNIT_FEE_ORGANIZER`（【心弾む運営委員】フィー・ドレーゼ）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 「勝負」状態は自身が保持する解除不可のMarkerで表し、EX・AS2の分岐、AS1・PS1の
 * 発動可否をすべてこのMarkerの所持で判定する。勝負側の行は盤面で自身へMarkerを持たせる。
 */

const UNIT_DEFINITION_ID = "UNIT_FEE_ORGANIZER";
const SHOUBU = "MARKER_FEE_ORGANIZER_SHOUBU";
/** AS1が解除するシールドの前提。攻撃1回では割れない量（付与者の攻撃力1000×150%）を持つ。 */
const SHIELD_ACTION_ID = "ACT_AOI_GUARDIAN_EX_SHIELD";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  "UNIT_AOI_GUARDIAN",
]);

const IN_SHOUBU: BoardOverrides = { subject: { markers: [{ markerId: SHOUBU }] } };

/**
 * AS・EXの使用はPS1の契機でもあり、観測には実際に連鎖したPS1まで載る。スキル本体だけを
 * 見る行はPPを0にしてPS1の発動を止める（PS1の振る舞いはPS1の行が固定する）。
 */
const NO_PP = { currentPp: 0 } as const;
const WITHOUT_PS1: BoardOverrides = { subject: { state: NO_PP } };

/** AS1: 中央列前の敵が最も攻撃力が高く、同じ縦一列の後ろに別の敵がいる盤面。 */
const CENTER_TOP_ATTACKER: BoardOverrides = {
  subject: { state: NO_PP },
  enemies: [
    {
      id: "enemy:front",
      position: { column: "CENTER", row: "FRONT" },
      combatStats: { attack: 2000 },
    },
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
    { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
  ],
};

/** AS1: 既定順では選ばれない左列前の敵が最も攻撃力が高く、その縦一列に他の敵はいない盤面。 */
const LEFT_TOP_ATTACKER_ALONE: BoardOverrides = {
  subject: { state: NO_PP },
  enemies: [
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" }, combatStats: { attack: 2000 } },
    { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
  ],
};

/**
 * AS1: 後列の敵が最も攻撃力が高く、縦一列の「他の敵」が前列の敵になる盤面。前提アクションは
 * 既定順の敵（前列）へ付くため、縦一列側が既にデバフを持つ状態を作れる。
 */
const BACK_TOP_ATTACKER: BoardOverrides = {
  subject: { state: NO_PP },
  enemies: [
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
    {
      id: "enemy:back",
      position: { column: "CENTER", row: "BACK" },
      combatStats: { attack: 2000 },
    },
  ],
};

const ENEMY_HAS_SHIELD: readonly PrecedingAction[] = [
  { effectActionDefinitionId: SHIELD_ACTION_ID, target: "ENEMY" },
];

/** PS1: 自身以外の味方が3体いる盤面。自身以外を優先するため自身には付かない。 */
const THREE_OTHER_ALLIES: BoardOverrides = {
  allies: [
    { id: "ally:front", position: { column: "LEFT", row: "FRONT" } },
    { id: "ally:right", position: { column: "RIGHT", row: "FRONT" } },
    { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
  ],
};

const PS1_SELF_EFFECTS = [
  {
    unitId: "ally:subject",
    effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_DMG_DOWN",
    magnitude: -0.15,
    timeLimit: { unit: "ACTION", count: 1 },
    consumption: { kind: "INCOMING_HIT", maxCount: 1 },
  },
  {
    unitId: "ally:subject",
    effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_DEBUFF_IMMUNITY",
    magnitude: 0,
    timeLimit: { unit: "ACTION", count: 1 },
  },
] as const;

const atkUp = (unitId: string) => ({
  unitId,
  effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP",
  magnitude: 0.15,
  timeLimit: { unit: "ACTION", count: 1 },
});

const PS1_RESOURCES = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

/** PS1: 自身以外の味方が2体だけの既定盤面での発動結果（3体目に自身が入る）。 */
const PS1_ACTIVATED_DEFAULT_BOARD = {
  actions: [
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_DMG_DOWN", targets: ["ally:subject"] },
    {
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_DEBUFF_IMMUNITY",
      targets: ["ally:subject"],
    },
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP", targets: ["ally:front"] },
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP", targets: ["ally:back"] },
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP", targets: ["ally:subject"] },
  ],
  // 観測はユニット単位にまとまるため、自身が受けた攻撃力上昇は自身の効果の後に並ぶ。
  effectsApplied: [
    ...PS1_SELF_EFFECTS,
    atkUp("ally:subject"),
    atkUp("ally:front"),
    atkUp("ally:back"),
  ],
  resources: PS1_RESOURCES,
} as const;

const PS2_TRIGGER = hitPointReduced({
  source: "enemy:front",
  target: "ally:subject",
  // HP 5000 → 3000（最大HP 10000の50% → 30%）で40%を跨ぐ。
  damage: 2000,
  hpBefore: 5000,
});

/** PS2: 発動したときの観測（中央列の前後へ攻撃し、自身に「勝負」とEX獲得バフ）。 */
const PS2_ACTIVATED = {
  actions: [
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_DAMAGE", targets: ["enemy:front"] },
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_DAMAGE", targets: ["enemy:back"] },
    {
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_SHOUBU_MARKER",
      targets: ["ally:subject"],
    },
    {
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP",
      targets: ["ally:subject"],
    },
  ],
  // (1000-500)×1.6064 = 803.2 → 803。前後列は既定順の敵（中央列前）を含む縦一列。
  hpDeltas: { "enemy:front": -803, "enemy:back": -803 },
  effectsApplied: [
    {
      unitId: "ally:subject",
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP",
      magnitude: 1,
      timeLimit: { unit: "BATTLE", count: 1 },
    },
  ],
  markers: [{ unitId: "ally:subject", markerId: SHOUBU, stackCount: 1 }],
  resources: [
    { unitId: "ally:subject", resource: "PP", delta: -1 },
    { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
  ],
} as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_EX",
    intent: "「勝負」状態ではない場合、敵横一列に威力124.8で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_EX", actionType: "EX" },
    board: WITHOUT_PS1,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DAMAGE", targets: ["enemy:left"] },
      ],
      // (1000-500)×1.248 = 624。後列は横一列に含まれない。
      hpDeltas: { "enemy:front": -624, "enemy:left": -624 },
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_EX",
    intent:
      "「勝負」状態の場合、敵単体に威力54.6で5ヒット攻撃し、1行動の間与ダメージを65%減少させるデバフを付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_EX", actionType: "EX" },
    board: IN_SHOUBU,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DAMAGE_SHOUBU",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DMG_DOWN", targets: ["enemy:front"] },
      ],
      // 1ヒット (1000-500)×0.546 = 273 を5ヒット。デバフはヒット数によらず1つだけ付く。
      hpDeltas: { "enemy:front": -1365 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DMG_DOWN",
          magnitude: -0.65,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_EX",
    intent:
      "(重複なし): 「勝負」状態のEXの与ダメージ65%減少は重複せず、既に同じデバフを持つ敵には付け直さない（5ヒット攻撃は入る）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_EX", actionType: "EX" },
    board: IN_SHOUBU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DMG_DOWN", target: "ENEMY" },
    ],
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_EX_DAMAGE_SHOUBU",
          targets: ["enemy:front"],
        },
      ],
      hpDeltas: { "enemy:front": -1365 },
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_AS1",
    intent:
      "最も攻撃力の高い敵単体に威力94.8で攻撃し、所持しているシールドを全て解除する。さらに対象と同じ縦一列の他の敵単体に威力113.76で攻撃し、行動速度を50低下させ、次の攻撃での与ダメージを10%減少させる",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1" },
    board: CENTER_TOP_ATTACKER,
    precedingActions: ENEMY_HAS_SHIELD,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DAMAGE", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_REMOVE_SHIELD",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DAMAGE_COLUMN",
          targets: ["enemy:back"],
        },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_SPEED_DOWN", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DMG_DOWN", targets: ["enemy:back"] },
      ],
      // 攻撃してから解除するため、主対象への (1000-500)×0.948 = 474 はシールド1500が
      // 受け止めてHPは減らず、残量1026のシールドが解除される。縦一列の後ろは
      // (1000-500)×1.1376 = 568.8 → 568。
      hpDeltas: { "enemy:back": -568 },
      effectsApplied: [
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_SPEED_DOWN",
          magnitude: -50,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DMG_DOWN",
          magnitude: -0.1,
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
        },
      ],
      effectsRemoved: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: SHIELD_ACTION_ID,
          magnitude: 1500,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_AS1",
    intent:
      "(対象): 既定順ではなく最も攻撃力の高い敵を狙い、その縦一列に他の敵がいなければ主対象への攻撃だけで終わる",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1" },
    board: LEFT_TOP_ATTACKER_ALONE,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DAMAGE", targets: ["enemy:left"] },
        // シールドを持たない対象への解除は、解除するものが無く SKIPPED で終わる。
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_REMOVE_SHIELD",
          resultKind: "SKIPPED",
          targets: ["enemy:left"],
        },
      ],
      hpDeltas: { "enemy:left": -474 },
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_AS1",
    intent:
      "(重複なし): 次の攻撃での与ダメージ10%減少は重複せず、既に同じデバフを持つ敵には付け直さない（攻撃と行動速度低下は付く）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1" },
    board: BACK_TOP_ATTACKER,
    precedingActions: [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DMG_DOWN", target: "ENEMY" },
    ],
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DAMAGE", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_REMOVE_SHIELD",
          resultKind: "SKIPPED",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_DAMAGE_COLUMN",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_SPEED_DOWN", targets: ["enemy:front"] },
      ],
      hpDeltas: { "enemy:back": -474, "enemy:front": -568 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS1_SPEED_DOWN",
          magnitude: -50,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
      cooldowns: [
        { unitId: "ally:subject", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_AS1",
    intent: "(不成立: 勝負): 「勝負」状態の場合、このスキルは発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_AS1" },
    board: IN_SHOUBU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_AS2",
    intent: "「勝負」状態ではない場合、敵横一列に威力120.48で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_AS2" },
    board: WITHOUT_PS1,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS2_DAMAGE", targets: ["enemy:left"] },
      ],
      // (1000-500)×1.2048 = 602.4 → 602
      hpDeltas: { "enemy:front": -602, "enemy:left": -602 },
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_AS2",
    intent:
      "「勝負」状態の場合、敵単体に威力200.8で攻撃し、与えたダメージの15%分自身のHPを回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_AS2" },
    board: IN_SHOUBU,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS2_DAMAGE_SHOUBU",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_AS2_HEAL", targets: ["ally:subject"] },
      ],
      // (1000-500)×2.008 = 1004、その15% = 150.6 → 150。
      hpDeltas: { "enemy:front": -1004, "ally:subject": 150 },
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
    intent:
      "自身がアクティブスキルを使用した後に発動。自身に対し1行動の間、1ヒットまで被ダメージを15%減少させる効果と、向けられるデバフを1つまで無効にする効果を付与する。さらに味方3体（自身以外を優先）の攻撃力を1行動の間15%上昇させる。自身以外が2体しかいなければ3体目は自身になる",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
      triggeredBy: "ally:subject",
    },
    expected: PS1_ACTIVATED_DEFAULT_BOARD,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
    intent: "(契機: EX): EXスキルを使用した後にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "EX",
      }),
      triggeredBy: "ally:subject",
    },
    expected: PS1_ACTIVATED_DEFAULT_BOARD,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
    intent: "(対象): 自身以外の味方が3体いれば、攻撃力上昇は自身以外の3体にだけ付く",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
      triggeredBy: "ally:subject",
    },
    board: THREE_OTHER_ALLIES,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_DMG_DOWN", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_DEBUFF_IMMUNITY",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP", targets: ["ally:right"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS1_ATK_UP", targets: ["ally:back"] },
      ],
      effectsApplied: [
        ...PS1_SELF_EFFECTS,
        atkUp("ally:front"),
        atkUp("ally:right"),
        atkUp("ally:back"),
      ],
      resources: PS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
    intent: "(不成立: スキル種別): パッシブスキルの使用後には発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "PS",
      }),
      triggeredBy: "ally:subject",
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
    intent: "(不成立: 使用者): 他の味方のアクティブスキル使用後には発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:front",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
      triggeredBy: "ally:front",
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
    intent: "(不成立: 勝負): 「勝負」状態の場合、このスキルは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
      triggeredBy: "ally:subject",
    },
    board: IN_SHOUBU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
    intent:
      "自身のHPが40%以下になった際に発動。敵前後列に威力160.64で攻撃し、自身に「勝負」を付与する（解除不可）。さらに自身に対し、アクティブスキルの使用で獲得するEXゲージを100%増加させるバフを付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_PS2", trigger: PS2_TRIGGER },
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
    intent: "(契機: 継続ダメージ): 毒・炎上などの継続ダメージで40%を跨いだ場合にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: "ally:subject",
        damage: 200,
        hpBefore: 4100,
      }),
    },
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
    intent: "(条件): 既に40%以下のまま受けたダメージでは発動しない（40%を上から下へ跨いだ時だけ）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
      trigger: hitPointReduced({
        source: "enemy:front",
        target: "ally:subject",
        damage: 1000,
        hpBefore: 4000,
      }),
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
    intent: "(条件): このスキルは戦闘中に一度しか発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_PS2", trigger: PS2_TRIGGER },
    board: {
      subject: {
        state: {
          skillCounters: {
            [createSkillDefinitionId("SKL_FEE_ORGANIZER_PS2")]: {
              [createRuntimeCounterId("SKL_FEE_ORGANIZER_PS2_ACTIVATIONS")]: { value: 1, carry: 0 },
            },
          },
        },
      },
    },
    expected: { activated: false },
  },
];

describe("production Catalog UNIT_FEE_ORGANIZER (【心弾む運営委員】フィー・ドレーゼ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-FEE-ORGANIZER-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-FEE-ORGANIZER-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-FEE-ORGANIZER-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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
        [SHIELD_ACTION_ID],
      ),
    ).toEqual([]);
  });

  it("IT-UNIT-FEE-ORGANIZER-004 (R-ACT-02): 「勝負」状態ではAS1が候補から外れ、宣言順の次のAS2が選ばれる", () => {
    expect(selectedActiveSkill({ snapshot, unitDefinitionId: UNIT_DEFINITION_ID })).toBe(
      "SKL_FEE_ORGANIZER_AS1",
    );
    expect(
      selectedActiveSkill({ snapshot, unitDefinitionId: UNIT_DEFINITION_ID, board: IN_SHOUBU }),
    ).toBe("SKL_FEE_ORGANIZER_AS2");
  });

  it("IT-UNIT-FEE-ORGANIZER-005 [R-ACT-04] (G-05): PS2のバフを持つ間、ASの使用で得るEXゲージが2倍になる", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const buffed = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP", target: "SELF" },
    ]);
    const earn = (units: typeof board.units, battleId: string) => {
      const observed = observeExGaugeGain({
        units,
        definitions: board.definitions,
        skill: skillFrom(snapshot, "SKL_FEE_ORGANIZER_AS2"),
        actorUnitId: "ally:subject",
        battleId,
      });
      return { gain: observed.gain, modifiers: observed.modifiers };
    };

    expect(earn(board.units, "B_FEE_ORGANIZER_EX_GAIN_BASE")).toEqual({
      gain: { before: 0, after: 1, gained: 1 },
      modifiers: [],
    });
    expect(earn(buffed, "B_FEE_ORGANIZER_EX_GAIN_UP")).toEqual({
      gain: { before: 0, after: 2, gained: 2 },
      modifiers: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP",
          magnitude: 1,
          instances: 1,
        },
      ],
    });
  });

  it("IT-UNIT-FEE-ORGANIZER-007 [R-ACT-04] (G-05): PS2のバフは「アクティブスキルの使用で」得る分だけに効き、PS発動と待機（気絶中を含む）で得るEXゲージは増やさない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const buffPrecondition: readonly PrecedingAction[] = [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP", target: "SELF" },
    ];

    // PS発動: PS1の消費PP1と同量の1だけ得る（バフがAS以外へ漏れると2になる）。
    expect(
      observeSkillUse({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        use: {
          kind: "PASSIVE",
          skillDefinitionId: "SKL_FEE_ORGANIZER_PS1",
          trigger: skillUseCompleted({
            actor: "ally:subject",
            targets: ["enemy:front"],
            skillType: "AS",
          }),
          triggeredBy: "ally:subject",
        },
        precedingActions: buffPrecondition,
      }).resources,
    ).toEqual([
      { unitId: "ally:subject", resource: "PP", delta: -1 },
      { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
    ]);

    // 気絶中の待機: AP1消費と同量の1だけ得る。
    const buffed = applyPrecedingActions(board, buffPrecondition);
    const actor = buffed.find((unit) => unit.battleUnitId === "ally:subject")!;
    const recorder = new EventRecorder(createBattleId("B_FEE_ORGANIZER_WAIT_GAIN"));
    const waited = resolveWait(
      actor,
      "AS",
      "STUNNED",
      "AP",
      buffed,
      board.definitions,
      noMissNoCrit(),
      recorder,
      1,
      1,
      recorder.nextActionId(),
      recorder.nextResolutionScopeId(),
    ).units.find((unit) => unit.battleUnitId === "ally:subject")!;
    expect({ ap: waited.currentAp, ex: waited.currentExtraGauge }).toEqual({
      ap: actor.currentAp - 1,
      ex: actor.currentExtraGauge + 1,
    });
  });

  it("IT-UNIT-FEE-ORGANIZER-006 (R-EFF-11): PS2 の発動回数counterは、自分自身の PassiveActivated でだけ増える", () => {
    expect(observeActivationCounters(snapshot, UNIT_DEFINITION_ID)).toEqual({
      declarations: [
        {
          skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
          counter: "SKL_FEE_ORGANIZER_PS2_ACTIVATIONS",
          scope: "SKILL_RUNTIME",
          amount: 1,
        },
      ],
      changesByActivatedSkill: {
        SKL_FEE_ORGANIZER_PS2: [
          {
            skillDefinitionId: "SKL_FEE_ORGANIZER_PS2",
            counter: "SKL_FEE_ORGANIZER_PS2_ACTIVATIONS",
            before: 0,
            after: 1,
            valueChanged: true,
          },
        ],
      },
      changesOnUnrelatedSkill: [],
    });
  });
});
