import { describe, expect, it } from "vitest";
import { resolveBreak } from "../../../domain/battle/effects/break-resolution-service.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { ExerciseRuntime } from "../../../domain/battle/model/exercise-runtime.js";
import {
  loadProductionSnapshot,
  seedRecorder,
  skillFrom,
  unitFrom,
} from "../../../testing/fixtures/index.js";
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
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createTargetBindingId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../../domain/catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../../domain/catalog/definitions/skill-definition.js";
import { CatalogBuilder } from "../../../testing/scenario/catalog-builder.js";
import {
  attackSkill,
  damageEffectAction,
  exSkillDefinition,
  formationSlot,
  tacticalExerciseCommand,
  unitDefinition,
} from "../../../testing/scenario/definition-builders.js";
import { runExerciseScenario } from "../../../testing/scenario/run-scenario.js";

/**
 * `UNIT_FEE_ORGANIZER_TEX`（【心弾む運営委員】フィー・ドレーゼ・戦術演習版）のユニット単位
 * production結合テスト（`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 戦術演習の敵専用（`category: EXERCISE_ENEMY`、R-TEX-11）。プレイアブル版 `UNIT_FEE_ORGANIZER`
 * との差分は、Lv200固定のステータスと、PS2「試合はここから+」の2点だけである。
 * - 「勝負」は解除不可ではない。ブレイクからの復活（R-TEX-05 #2）で解除され、通常状態へ戻る。
 * - 戦闘中1回の制限を持たない。復活後に再び40%を跨げば、また発動する。
 *
 * 演習敵は単騎（Q-TEX-01）のため、盤面に味方を置かない。PS1の「味方3体」は自身だけになる。
 */

const UNIT_DEFINITION_ID = "UNIT_FEE_ORGANIZER_TEX";
const SHOUBU = "MARKER_FEE_ORGANIZER_TEX_SHOUBU";
const EX_GAIN_UP = "ACT_FEE_ORGANIZER_TEX_PS2_EX_GAIN_UP";
/** AS1が解除するシールドの前提。攻撃1回では割れない量（付与者の攻撃力1000×150%）を持つ。 */
const SHIELD_ACTION_ID = "ACT_AOI_GUARDIAN_EX_SHIELD";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  "UNIT_AOI_GUARDIAN",
]);

/**
 * AS・EXの使用はPS1の契機でもあり、観測には実際に連鎖したPS1まで載る。スキル本体だけを
 * 見る行はPPを0にしてPS1の発動を止める（PS1の振る舞いはPS1の行が固定する）。
 */
const NO_PP = { currentPp: 0 } as const;
const SOLO: BoardOverrides = { allies: [] };
const WITHOUT_PS1: BoardOverrides = { allies: [], subject: { state: NO_PP } };
const IN_SHOUBU: BoardOverrides = { allies: [], subject: { markers: [{ markerId: SHOUBU }] } };

/** AS1: 中央列前の敵が最も攻撃力が高く、同じ縦一列の後ろに別の敵がいる盤面。 */
const CENTER_TOP_ATTACKER: BoardOverrides = {
  allies: [],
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
  allies: [],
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
  allies: [],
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

const AS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;

const PS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "PP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;

/** PS1: 単騎のため、自身への2効果と、「味方3体」の攻撃力上昇が自身1体にだけ付く。 */
const PS1_ACTIVATED = {
  actions: [
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS1_DMG_DOWN", targets: [SUBJECT_ID] },
    {
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS1_DEBUFF_IMMUNITY",
      targets: [SUBJECT_ID],
    },
    { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS1_ATK_UP", targets: [SUBJECT_ID] },
  ],
  effectsApplied: [
    {
      unitId: SUBJECT_ID,
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS1_DMG_DOWN",
      magnitude: -0.15,
      timeLimit: { unit: "ACTION", count: 1 },
      consumption: { kind: "INCOMING_HIT", maxCount: 1 },
    },
    {
      unitId: SUBJECT_ID,
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS1_DEBUFF_IMMUNITY",
      magnitude: 0,
      timeLimit: { unit: "ACTION", count: 1 },
    },
    {
      unitId: SUBJECT_ID,
      effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS1_ATK_UP",
      magnitude: 0.15,
      timeLimit: { unit: "ACTION", count: 1 },
    },
  ],
  resources: PS_RESOURCES,
} as const;

const PS2_TRIGGER = hitPointReduced({
  source: "enemy:front",
  target: SUBJECT_ID,
  // HP 5000 → 3000（最大HP 10000の50% → 30%）で40%を跨ぐ。
  damage: 2000,
  hpBefore: 5000,
});

const PS2_ACTIONS = [
  { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS2_DAMAGE", targets: ["enemy:front"] },
  { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS2_DAMAGE", targets: ["enemy:back"] },
  { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS2_SHOUBU_MARKER", targets: [SUBJECT_ID] },
  { effectActionDefinitionId: EX_GAIN_UP, targets: [SUBJECT_ID] },
] as const;

/** (1000-500)×1.6064 = 803.2 → 803。前後列は既定順の敵（中央列前）を含む縦一列。 */
const PS2_HP_DELTAS = { "enemy:front": -803, "enemy:back": -803 } as const;

const EX_GAIN_UP_APPLIED = {
  unitId: SUBJECT_ID,
  effectActionDefinitionId: EX_GAIN_UP,
  magnitude: 1,
  timeLimit: { unit: "BATTLE", count: 1 },
} as const;

/** PS2: 発動したときの観測（中央列の前後へ攻撃し、自身に「勝負」とEX獲得バフ）。 */
const PS2_ACTIVATED = {
  actions: PS2_ACTIONS,
  hpDeltas: PS2_HP_DELTAS,
  effectsApplied: [EX_GAIN_UP_APPLIED],
  markers: [{ unitId: SUBJECT_ID, markerId: SHOUBU, stackCount: 1 }],
  resources: PS_RESOURCES,
} as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_EX",
    intent: "「勝負」状態ではない場合、敵横一列に威力124.8で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_EX", actionType: "EX" },
    board: WITHOUT_PS1,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DAMAGE", targets: ["enemy:left"] },
      ],
      // (1000-500)×1.248 = 624。後列は横一列に含まれない。
      hpDeltas: { "enemy:front": -624, "enemy:left": -624 },
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_EX",
    intent:
      "「勝負」状態の場合、敵単体に威力54.6で5ヒット攻撃し、1行動の間与ダメージを65%減少させるデバフを付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_EX", actionType: "EX" },
    board: IN_SHOUBU,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DAMAGE_SHOUBU",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DMG_DOWN",
          targets: ["enemy:front"],
        },
      ],
      // 1ヒット (1000-500)×0.546 = 273 を5ヒット。デバフはヒット数によらず1つだけ付く。
      hpDeltas: { "enemy:front": -1365 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DMG_DOWN",
          magnitude: -0.65,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_EX",
    intent:
      "(重複なし): 「勝負」状態のEXの与ダメージ65%減少は重複せず、既に同じデバフを持つ敵には付け直さない（5ヒット攻撃は入る）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_EX", actionType: "EX" },
    board: IN_SHOUBU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DMG_DOWN", target: "ENEMY" },
    ],
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_EX_DAMAGE_SHOUBU",
          targets: ["enemy:front"],
        },
      ],
      hpDeltas: { "enemy:front": -1365 },
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1",
    intent:
      "最も攻撃力の高い敵単体に威力94.8で攻撃し、所持しているシールドを全て解除する。さらに対象と同じ縦一列の他の敵単体に威力113.76で攻撃し、行動速度を50低下させ、次の攻撃での与ダメージを10%減少させる",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1" },
    board: CENTER_TOP_ATTACKER,
    precedingActions: ENEMY_HAS_SHIELD,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DAMAGE",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_REMOVE_SHIELD",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DAMAGE_COLUMN",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_SPEED_DOWN",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DMG_DOWN",
          targets: ["enemy:back"],
        },
      ],
      // 攻撃してから解除するため、主対象への (1000-500)×0.948 = 474 はシールド1500が
      // 受け止めてHPは減らず、残量1026のシールドが解除される。縦一列の後ろは
      // (1000-500)×1.1376 = 568.8 → 568。
      hpDeltas: { "enemy:back": -568 },
      effectsApplied: [
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_SPEED_DOWN",
          magnitude: -50,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DMG_DOWN",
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
      resources: AS_RESOURCES,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1",
    intent:
      "(対象): 既定順ではなく最も攻撃力の高い敵を狙い、その縦一列に他の敵がいなければ主対象への攻撃だけで終わる",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1" },
    board: LEFT_TOP_ATTACKER_ALONE,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DAMAGE", targets: ["enemy:left"] },
        // シールドを持たない対象への解除は、解除するものが無く SKIPPED で終わる。
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_REMOVE_SHIELD",
          resultKind: "SKIPPED",
          targets: ["enemy:left"],
        },
      ],
      hpDeltas: { "enemy:left": -474 },
      resources: AS_RESOURCES,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1",
    intent:
      "(重複なし): 次の攻撃での与ダメージ10%減少は重複せず、既に同じデバフを持つ敵には付け直さない（攻撃と行動速度低下は付く）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1" },
    board: BACK_TOP_ATTACKER,
    precedingActions: [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DMG_DOWN", target: "ENEMY" },
    ],
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DAMAGE", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_REMOVE_SHIELD",
          resultKind: "SKIPPED",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_DAMAGE_COLUMN",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_SPEED_DOWN",
          targets: ["enemy:front"],
        },
      ],
      hpDeltas: { "enemy:back": -474, "enemy:front": -568 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS1_SPEED_DOWN",
          magnitude: -50,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: AS_RESOURCES,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1",
    intent: "(不成立: 勝負): 「勝負」状態の場合、このスキルは発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS1" },
    board: IN_SHOUBU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS2",
    intent: "「勝負」状態ではない場合、敵横一列に威力120.48で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS2" },
    board: WITHOUT_PS1,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS2_DAMAGE", targets: ["enemy:left"] },
      ],
      // (1000-500)×1.2048 = 602.4 → 602
      hpDeltas: { "enemy:front": -602, "enemy:left": -602 },
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS2",
    intent:
      "「勝負」状態の場合、敵単体に威力200.8で攻撃し、与えたダメージの15%分自身のHPを回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_AS2" },
    board: IN_SHOUBU,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS2_DAMAGE_SHOUBU",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_AS2_HEAL", targets: [SUBJECT_ID] },
      ],
      // (1000-500)×2.008 = 1004、その15% = 150.6 → 150。
      hpDeltas: { "enemy:front": -1004, [SUBJECT_ID]: 150 },
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
    intent:
      "自身がアクティブスキルを使用した後に発動。自身に対し1行動の間、1ヒットまで被ダメージを15%減少させる効果と、向けられるデバフを1つまで無効にする効果を付与する。さらに味方3体の攻撃力を1行動の間15%上昇させる（単騎のため自身だけ）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "AS" }),
      triggeredBy: SUBJECT_ID,
    },
    board: SOLO,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
    intent: "(契機: EX): EXスキルを使用した後にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "EX" }),
      triggeredBy: SUBJECT_ID,
    },
    board: SOLO,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
    intent: "(不成立: スキル種別): パッシブスキルの使用後には発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "PS" }),
      triggeredBy: SUBJECT_ID,
    },
    board: SOLO,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
    intent: "(不成立: 使用者): 敵のアクティブスキル使用後には発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
      trigger: skillUseCompleted({ actor: "enemy:front", targets: [SUBJECT_ID], skillType: "AS" }),
      triggeredBy: "enemy:front",
    },
    board: SOLO,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
    intent: "(不成立: 勝負): 「勝負」状態の場合、このスキルは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS1",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "AS" }),
      triggeredBy: SUBJECT_ID,
    },
    board: IN_SHOUBU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
    intent:
      "自身のHPが40%以下になった際に発動。敵前後列に威力160.64で攻撃し、自身に「勝負」を付与する。さらに自身に対し、アクティブスキルの使用で獲得するEXゲージを100%増加させるバフを付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2", trigger: PS2_TRIGGER },
    board: SOLO,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
    intent: "(契機: 継続ダメージ): 毒・炎上などの継続ダメージで40%を跨いだ場合にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: SUBJECT_ID,
        damage: 200,
        hpBefore: 4100,
      }),
    },
    board: SOLO,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
    intent:
      "(契機: ブレイク): 40%より上から一撃でHP0になった場合も発動する。発動はブレイク復活の後になり、全回復した状態のまま「勝負」に入る",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
      trigger: hitPointReduced({
        source: "enemy:front",
        target: SUBJECT_ID,
        damage: 5000,
        hpBefore: 5000,
      }),
    },
    // 発動時点の盤面は復活後の全回復した自身（既定の現在HP = 最大HP）。
    board: SOLO,
    expected: PS2_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
    intent: "(条件): 既に40%以下のまま受けたダメージでは発動しない（40%を上から下へ跨いだ時だけ）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
      trigger: hitPointReduced({
        source: "enemy:front",
        target: SUBJECT_ID,
        damage: 1000,
        hpBefore: 4000,
      }),
    },
    board: SOLO,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2",
    intent:
      "(回数制限なし): 戦闘中1回の制限を持たず、既に発動して「勝負」とEX獲得バフを持っていても、再び40%を跨げば発動する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_FEE_ORGANIZER_TEX_PS2", trigger: PS2_TRIGGER },
    board: IN_SHOUBU,
    precedingActions: [{ effectActionDefinitionId: EX_GAIN_UP, target: "SELF" }],
    expected: {
      actions: [
        PS2_ACTIONS[0],
        PS2_ACTIONS[1],
        // 「勝負」は上限1段のため付け直さない。EX獲得バフは2つ目も
        // 保持するが、原文に「重複可」が無いため効くのは1つ分（R-STA-03）。
        { ...PS2_ACTIONS[2], resultKind: "SKIPPED" },
        PS2_ACTIONS[3],
      ],
      hpDeltas: PS2_HP_DELTAS,
      effectsApplied: [EX_GAIN_UP_APPLIED],
      resources: PS_RESOURCES,
    },
  },
];

/**
 * 本番の演習版フィーを敵に置いた演習戦闘。味方は攻撃力 = フィーの防御力6395 + 1000 で、
 * 1回目の行動（最速）で `steps` の順にフィーへ効果を与える。ダメージは
 * (7395 - 6395) × 威力 = 1000 × 威力 になる（会心なし・必中）。
 */
const FEE_DEFENSE = 6395;
const FEE_MAXIMUM_HP = 410059;
const EXERCISE_ATTACKER_SKILL = "SKL_TEST_FEE_TEX_ATTACKER";
const EXERCISE_BATTLE_ID = "B_FEE_ORGANIZER_TEX_EXERCISE";

function exerciseAgainstFee(actions: readonly EffectActionDefinition[]) {
  const binding = createTargetBindingId("TGT_1");
  const base = attackSkill(EXERCISE_ATTACKER_SKILL, actions[0]!.effectActionDefinitionId, {
    guaranteedHit: true,
  });
  const skill: SkillDefinition = {
    ...base,
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: base.resolution.kind === "IMMEDIATE" ? base.resolution.targetBindings : [],
      steps: actions.map((action) => ({
        kind: "ACTION" as const,
        stepCondition: { kind: "TRUE" as const },
        targetCondition: { kind: "TRUE" as const },
        target: { kind: "BINDING" as const, targetBindingId: binding },
        actions: [{ effectActionDefinitionId: action.effectActionDefinitionId }],
      })),
    },
  };
  const catalog = new CatalogBuilder()
    .withUnit(
      ...snapshot.units.values(),
      unitDefinition("UNIT_TEST_FEE_TEX_ATTACKER", {
        baseStats: {
          attack: FEE_DEFENSE + 1000,
          defense: 1_000_000,
          maximumHp: 10_000_000,
          actionSpeed: 10_000,
        },
        activeSkillDefinitionIds: [createSkillDefinitionId(EXERCISE_ATTACKER_SKILL)],
      }),
    )
    .withSkill(...snapshot.skills.values(), exSkillDefinition(), skill)
    .withEffectAction(...snapshot.effectActions.values(), ...actions)
    .build();
  return runExerciseScenario({
    catalog,
    command: tacticalExerciseCommand({
      allyFormation: {
        slots: [formationSlot("UNIT_TEST_FEE_TEX_ATTACKER", 0)],
        memoryDefinitionIds: [],
      },
      enemyFormation: { slots: [formationSlot(UNIT_DEFINITION_ID, 0)], memoryDefinitionIds: [] },
    }),
    randomValues: Array.from({ length: 5000 }, () => 0.5),
    battleIds: [EXERCISE_BATTLE_ID],
  });
}

/**
 * HPを0にした最初のイベント（`lethalType`）から、ブレイク・復活・PS2発動・「勝負」付与
 * までの位置。PS2は**そのHP0到達のイベントを契機に**発動したものだけを数える — 復活後の
 * 別の被弾で40%を跨いだ発動と取り違えないためである。
 */
function breakSequence(
  result: ReturnType<typeof exerciseAgainstFee>,
  lethalType: "HIT_POINT_REDUCED" | "CONTINUOUS_DAMAGE_APPLIED",
) {
  const events = result.events;
  const lethal = events.findIndex(
    (event) =>
      event.type === lethalType && (event.details as { readonly hpAfter?: number }).hpAfter === 0,
  );
  const lethalEventId = `${EXERCISE_BATTLE_ID}:${events[lethal]!.sequence}`;
  const broken = events.findIndex((event, index) => index > lethal && event.type === "UNIT_BROKEN");
  const revived = events.findIndex(
    (event, index) => index > lethal && event.type === "UNIT_REVIVED",
  );
  const ps2 = events.findIndex((event) => {
    const details = event.details as {
      readonly skillDefinitionId?: string;
      readonly triggerEventId?: string;
    };
    return (
      event.type === "PASSIVE_ACTIVATED" &&
      details.skillDefinitionId === "SKL_FEE_ORGANIZER_TEX_PS2" &&
      details.triggerEventId === lethalEventId
    );
  });
  const shoubu = events.findIndex(
    (event, index) =>
      index > ps2 &&
      event.type === "MARKER_APPLIED" &&
      (event.details as { readonly markerId?: string }).markerId === SHOUBU,
  );
  return { lethal, broken, revived, ps2, shoubu };
}

/**
 * 1撃目で 410059 → 205030（50.0%）。付与した固定継続ダメージ（7395×100）が、
 * フィー自身の行動開始時にHPを0にする。
 */
function exerciseAgainstFeeWithLethalDot() {
  const toFifty = damageEffectAction("ACT_TEST_FEE_TEX_TO_50", 205.029, "PREVENTED");
  const lethalDot: EffectActionDefinition = {
    kind: "APPLY_CONTINUOUS_DAMAGE",
    effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_FEE_TEX_LETHAL_DOT"),
    metadata: { tags: [] },
    payload: {
      continuousDamageKind: "FIXED",
      damageType: "PHYSICAL",
      formula: {
        kind: "STAT_RATIO",
        source: { kind: "SKILL_SOURCE" },
        stat: "ATTACK",
        ratio: 100,
      },
      timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
      duration: {
        timeLimit: { unit: "TURN", count: 5 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
    },
  };
  return exerciseAgainstFee([toFifty, lethalDot]);
}

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

describe("production Catalog UNIT_FEE_ORGANIZER_TEX (【心弾む運営委員】フィー・ドレーゼ・戦術演習版)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-FEE-ORGANIZER-TEX-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-FEE-ORGANIZER-TEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-FEE-ORGANIZER-TEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-FEE-ORGANIZER-TEX-004 (R-ACT-02): 「勝負」状態ではAS1が候補から外れ、宣言順の次のAS2が選ばれる", () => {
    expect(
      selectedActiveSkill({ snapshot, unitDefinitionId: UNIT_DEFINITION_ID, board: SOLO }),
    ).toBe("SKL_FEE_ORGANIZER_TEX_AS1");
    expect(
      selectedActiveSkill({ snapshot, unitDefinitionId: UNIT_DEFINITION_ID, board: IN_SHOUBU }),
    ).toBe("SKL_FEE_ORGANIZER_TEX_AS2");
  });

  it("IT-UNIT-FEE-ORGANIZER-TEX-005 [R-ACT-04] (G-05): PS2のバフを持つ間、ASの使用で得るEXゲージが2倍になる", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const buffed = applyPrecedingActions(board, [
      { effectActionDefinitionId: EX_GAIN_UP, target: "SELF" },
    ]);
    const earn = (units: typeof board.units, battleId: string) => {
      const observed = observeExGaugeGain({
        units,
        definitions: board.definitions,
        skill: skillFrom(snapshot, "SKL_FEE_ORGANIZER_TEX_AS2"),
        actorUnitId: SUBJECT_ID,
        battleId,
      });
      return { gain: observed.gain, modifiers: observed.modifiers };
    };

    expect(earn(board.units, "B_FEE_ORGANIZER_TEX_EX_GAIN_BASE")).toEqual({
      gain: { before: 0, after: 1, gained: 1 },
      modifiers: [],
    });
    expect(earn(buffed, "B_FEE_ORGANIZER_TEX_EX_GAIN_UP")).toEqual({
      gain: { before: 0, after: 2, gained: 2 },
      modifiers: [{ effectActionDefinitionId: EX_GAIN_UP, magnitude: 1, instances: 1 }],
    });
  });

  it("IT-UNIT-FEE-ORGANIZER-TEX-006 [R-TEX-05]: 「勝負」とEX獲得バフはブレイクからの復活で解除され、AS1・PS1が再び使える通常状態へ戻る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const units = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_FEE_ORGANIZER_TEX_PS2_SHOUBU_MARKER", target: "SELF" },
      { effectActionDefinitionId: EX_GAIN_UP, target: "SELF" },
    ]);
    const before = unitIn(units, SUBJECT_ID);
    expect(before.markers.grants.map((marker) => marker.markerId)).toEqual([SHOUBU]);
    expect(before.appliedEffects.map((effect) => effect.effectActionDefinitionId)).toEqual([
      EX_GAIN_UP,
    ]);

    const { recorder, rootEventId } = seedRecorder("B_FEE_ORGANIZER_TEX_BREAK");
    const revived = unitIn(
      resolveBreak(
        {
          recorder,
          turnNumber: 1,
          cycleNumber: 0,
          resolutionScopeId: recorder.nextResolutionScopeId(),
          rootEventId,
          exercise: new ExerciseRuntime(board.subject.battleUnitId, board.subject.combatStats),
        },
        units,
        board.subject.battleUnitId,
        board.definitions.effectActions,
        rootEventId,
      ).units,
      SUBJECT_ID,
    );

    expect(recorder.getEvents().some((event) => event.eventType === "UnitRevived")).toBe(true);
    expect(revived.markers.grants).toEqual([]);
    expect(revived.appliedEffects).toEqual([]);
  });
  it("IT-UNIT-FEE-ORGANIZER-TEX-007 [R-PS-01, R-PS-04, R-TEX-04, R-TEX-06]: HP45%から一撃でブレイクしても、跨ぎは被弾時点の最大HPで判定し、ブレイク復活の後にPS2が発動して「勝負」が付く", () => {
    // 1撃目で 410059 → 184527（45.0%）、2撃目で0。2撃目は効果処理の中で40%を跨ぐ。
    const toFortyFive = damageEffectAction("ACT_TEST_FEE_TEX_TO_45", 225.532, "PREVENTED");
    const lethalHit = damageEffectAction("ACT_TEST_FEE_TEX_LETHAL", 1000, "PREVENTED");
    const result = exerciseAgainstFee([toFortyFive, lethalHit]);
    const LETHAL = "HIT_POINT_REDUCED";

    const hpAfterFirst = result.events.find((event) => event.type === "HIT_POINT_REDUCED")!
      .details as { readonly hpAfter: number };
    expect(hpAfterFirst.hpAfter / FEE_MAXIMUM_HP).toBeCloseTo(0.45, 3);

    const { lethal, broken, revived, ps2, shoubu } = breakSequence(result, LETHAL);
    expect(lethal).toBeGreaterThan(-1);
    expect(broken).toBeGreaterThan(lethal);
    // 復活後の最大HP（ブレイク強化後）で割り直すと被弾前は40%未満になるが、発動は取り消されない。
    expect(revived).toBeGreaterThan(broken);
    expect(ps2).toBeGreaterThan(revived);
    expect(shoubu).toBeGreaterThan(ps2);
  });

  it("IT-UNIT-FEE-ORGANIZER-TEX-008 [R-TEX-03, R-TEX-06]: 行動開始時の継続ダメージでHP50%から0になっても、PS2は候補から外れず、ブレイク復活の後に発動して「勝負」が付く", () => {
    const result = exerciseAgainstFeeWithLethalDot();
    const LETHAL = "CONTINUOUS_DAMAGE_APPLIED";

    const tick = result.events.find((event) => event.type === "CONTINUOUS_DAMAGE_APPLIED")!
      .details as { readonly hpBefore: number; readonly hpAfter: number };
    expect(tick.hpBefore / FEE_MAXIMUM_HP).toBeCloseTo(0.5, 3);
    expect(tick.hpAfter).toBe(0);

    const { lethal, broken, revived, ps2, shoubu } = breakSequence(result, LETHAL);
    expect(lethal).toBeGreaterThan(-1);
    expect(broken).toBeGreaterThan(lethal);
    expect(revived).toBeGreaterThan(broken);
    expect(ps2).toBeGreaterThan(revived);
    expect(shoubu).toBeGreaterThan(ps2);
  });

  it("IT-UNIT-FEE-ORGANIZER-TEX-009 [R-ACT-02]: 行動開始時の継続ダメージによるブレイクで「勝負」が付いたら、選択済みのAS1は発動条件の再確認で中断し、ダメージを与えない", () => {
    const result = exerciseAgainstFeeWithLethalDot();
    const events = result.events;
    const { shoubu } = breakSequence(result, "CONTINUOUS_DAMAGE_APPLIED");
    const actionEnd = events.findIndex(
      (event, index) => index > shoubu && event.type === "ACTION_COMPLETED",
    );
    const sameAction = events.slice(shoubu, actionEnd);
    const as1 = (event: (typeof events)[number]) =>
      (event.details as { readonly skillDefinitionId?: string }).skillDefinitionId ===
      "SKL_FEE_ORGANIZER_TEX_AS1";

    expect(shoubu).toBeGreaterThan(-1);
    // 対象の確定（`TARGETS_SELECTED`）は再確認の通過後なので、中断したAS1には現れない。
    expect(sameAction.filter(as1).map((event) => event.type)).toEqual([
      "SKILL_USE_STARTING",
      "SKILL_USE_INTERRUPTED",
    ]);
    expect(sameAction.find((event) => event.type === "SKILL_USE_INTERRUPTED")!.details).toEqual(
      expect.objectContaining({
        reason: "ACTIVATION_CONDITION_UNMET",
        resolvedEffectCount: 0,
        unresolvedEffectCount: 0,
      }),
    );
    // 本体へ進まないため、味方へのダメージもAS1のクールタイム設定も起きない。
    expect(
      sameAction.filter((event) =>
        ["DAMAGE_APPLIED", "HIT_POINT_REDUCED", "COOLDOWN_STARTED"].includes(event.type),
      ),
    ).toEqual([]);
  });
});
