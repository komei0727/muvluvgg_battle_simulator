import { describe, expect, it } from "vitest";
import { resolveBreak } from "../../../domain/battle/effects/break-resolution-service.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { ExerciseRuntime } from "../../../domain/battle/model/exercise-runtime.js";
import { createEffectActionDefinitionId } from "../../../domain/catalog/definitions/catalog-ids.js";
import { createBattleUnitId } from "../../../domain/shared/ids.js";
import { loadProductionSnapshot, seedRecorder, unitFrom } from "../../../testing/fixtures/index.js";
import { observeLifecycleDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import {
  openPassiveChain,
  type PassiveTriggerEvent,
} from "../../../testing/production-unit/passive-activation.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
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
  skillUseCompleted,
  turnStarted,
} from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_EVIE_ORGANIZER_TEX`（【理想求める運営委員】エヴィ・レーナルト・戦術演習版）のユニット
 * 単位production結合テスト（`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 戦術演習の敵専用（`category: EXERCISE_ENEMY`、R-TEX-11）。プレイアブル版
 * `UNIT_EVIE_ORGANIZER` との差分:
 * - EX「アノマリー・アタック+」は、攻撃の前に自身の「偵察」を解除する。偵察中はPS1が候補に
 *   ならないため、先に外すことでEX自身の攻撃でもPS1が発動する（ユーザー確定）。
 * - PS1「サイドチャネル・リード+」は自身の攻撃を契機にし、EX・会心率も自身へ付く。
 * - PS3「プレイコール+」はHP0.5%消費・シールド3%で、ステルスを持たず、毎ターン発動する。
 *   「偵察」は自身以外解除不可（`dispellable: false`、自身のEXだけが外す）でシールドに
 *   連動しない。被ダメージ減少だけがシールドに連動し、付与のたびの組ごとに独立して消える。
 *
 * 演習敵は単騎（Q-TEX-01）のため、盤面に味方を置かない。
 */

const UNIT_DEFINITION_ID = "UNIT_EVIE_ORGANIZER_TEX";
const CHUMOKU = "MARKER_EVIE_ORGANIZER_TEX_CHUMOKU";
const TEISATSU = "MARKER_EVIE_ORGANIZER_TEX_TEISATSU";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

/** 既定配置の敵3体のうち、指定した敵にだけ「注目」を積んだ盤面。 */
function enemiesWithChumoku(stacks: {
  readonly front?: number;
  readonly left?: number;
  readonly back?: number;
}): readonly BoardUnitSpec[] {
  const markers = (count: number | undefined) =>
    count === undefined ? {} : { markers: [{ markerId: CHUMOKU, stackCount: count }] };
  return [
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" }, ...markers(stacks.front) },
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" }, ...markers(stacks.left) },
    { id: "enemy:back", position: { column: "CENTER", row: "BACK" }, ...markers(stacks.back) },
  ];
}

const TEISATSU_MARKERS = { markers: [{ markerId: TEISATSU }] } as const;

const SOLO: BoardOverrides = { allies: [] };
const FRONT_HAS_CHUMOKU: BoardOverrides = {
  allies: [],
  enemies: enemiesWithChumoku({ front: 1 }),
};
const FRONT_HAS_CHUMOKU_IN_TEISATSU: BoardOverrides = {
  ...FRONT_HAS_CHUMOKU,
  subject: TEISATSU_MARKERS,
};
const IN_TEISATSU: BoardOverrides = { allies: [], subject: TEISATSU_MARKERS };

/** AS1: 既定順の先頭（中央列前）が最も多く注目を持ち、左列前が注目を持たない盤面。 */
const LEFT_HAS_FEWEST_CHUMOKU = enemiesWithChumoku({ front: 2, back: 1 });

const AS1_RESOURCES = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

/** AS1の偵察側が付ける「次の攻撃での与ダメージ15%減少」。 */
const AS1_DMG_DOWN_APPLIED = (unitId: string) => ({
  unitId,
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_DMG_DOWN",
  magnitude: -0.15,
  consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
});

/** AS1が解除するバフの前提。会心率+20%を7個積み、6個だけ解除されることを確かめる。 */
const ENEMY_HAS_SEVEN_BUFFS: readonly PrecedingAction[] = Array.from({ length: 7 }, () => ({
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_CRIT_UP",
  target: "ENEMY" as const,
}));

/**
 * 反射・リンクの `DamageApplied` を合成する。どちらも元の攻撃の `skillType` を引き継ぎ、
 * 実pipelineは `isReflectedDamage`／`isLinkedDamage` だけで通常ヒットと区別する。
 * フラグを外した同じイベントが発動することを対照行で確かめる。
 */
function propagatedDamageApplied(
  flag: "isReflectedDamage" | "isLinkedDamage" | null,
): PassiveTriggerEvent<"DamageApplied"> {
  const targetUnitId = createBattleUnitId("enemy:front");
  return {
    eventType: "DamageApplied",
    category: "FACT",
    sourceUnitId: createBattleUnitId(SUBJECT_ID),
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
      hpBefore: 10000,
      hpAfter: 9500,
      defeated: false,
      ...(flag === null ? {} : { [flag]: true as const }),
    },
  };
}

const PS1_TRIGGER = realDamage({ from: SUBJECT_ID, to: "enemy:front", skillType: "AS" });

const PS1_ACTIONS = [
  { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_EX_UP", targets: ["ally:subject"] },
  { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_CRIT_UP", targets: ["ally:subject"] },
  { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_VULN", targets: ["enemy:front"] },
] as const;

const PS1_CRIT_UP_APPLIED = {
  unitId: "ally:subject",
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_CRIT_UP",
  magnitude: 0.2,
  timeLimit: { unit: "ACTION", count: 1 },
} as const;

const PS1_VULN_APPLIED = {
  unitId: "enemy:front",
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_VULN",
  magnitude: 0.15,
  consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
} as const;

const PS1_COOLDOWN = {
  unitId: "ally:subject",
  skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
  remaining: 1,
} as const;

const PS1_ACTIVATED = {
  actions: PS1_ACTIONS,
  effectsApplied: [PS1_CRIT_UP_APPLIED, PS1_VULN_APPLIED],
  // PS発動のEX+1と、PS1自身の効果によるEX+1が同じ自身に載る。
  resources: [
    { unitId: "ally:subject", resource: "PP", delta: -1 },
    { unitId: "ally:subject", resource: "EX_GAUGE", delta: 2 },
  ],
  cooldowns: [PS1_COOLDOWN],
} as const;

const PS2_TRIGGER = skillUseCompleted({
  actor: "enemy:front",
  targets: ["ally:subject"],
  skillType: "AS",
});

/** PS2: 注目をN個持つ中央列前の敵がASを使い終えたときの観測。 */
function ps2Activated(attackDown: number) {
  return {
    actions: [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS2_DAMAGE", targets: ["enemy:front"] },
      {
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS2_ATK_DOWN",
        targets: ["enemy:front"],
      },
    ],
    // (1000-500)×1.56 = 780
    hpDeltas: { "enemy:front": -780 },
    effectsApplied: [
      {
        unitId: "enemy:front",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS2_ATK_DOWN",
        magnitude: attackDown,
        timeLimit: { unit: "ACTION", count: 1 },
      },
    ],
    resources: [
      { unitId: "ally:subject", resource: "PP", delta: -1 },
      { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
    ],
    cooldowns: [
      { unitId: "ally:subject", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2", remaining: 1 },
    ],
  } as const;
}

const PS3_TRIGGER = turnStarted({ turnNumber: 1 });

const PS3_SHIELD_APPLIED = {
  unitId: "ally:subject",
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD",
  magnitude: 300,
  timeLimit: { unit: "BATTLE", count: 1 },
} as const;

const PS3_DMG_DOWN_APPLIED = {
  unitId: "ally:subject",
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN",
  magnitude: -0.1,
  timeLimit: { unit: "BATTLE", count: 1 },
} as const;

const PS3_RESOURCES = [
  { unitId: "ally:subject", resource: "PP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_EX",
    intent: "敵単体に威力106で3ヒット攻撃し「注目」を3つ付与する（偵察状態でなければ解除は空振る）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_EX", actionType: "EX" },
    board: SOLO,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_EX_REMOVE_TEISATSU",
          resultKind: "SKIPPED",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_EX_DAMAGE", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
      ],
      // 1ヒット (1000-500)×1.06 = 530 を3ヒット。攻撃時点で対象は注目を持たないため、
      // PS1は発動しない。
      hpDeltas: { "enemy:front": -1590 },
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 3 }],
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_EX",
    intent:
      "(偵察の解除): 自身が「偵察」状態の場合、攻撃の前に解除する。攻撃した敵が既に「注目」状態なら、このEXの攻撃の後にPS1が発動する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_EX", actionType: "EX" },
    board: FRONT_HAS_CHUMOKU_IN_TEISATSU,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_EX_REMOVE_TEISATSU",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_EX_DAMAGE", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
        ...PS1_ACTIONS,
      ],
      hpDeltas: { "enemy:front": -1590 },
      effectsApplied: [PS1_CRIT_UP_APPLIED, PS1_VULN_APPLIED],
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 4 }],
      markersRemoved: [{ unitId: "ally:subject", markerId: TEISATSU, stackCount: 1 }],
      resources: [
        { unitId: "ally:subject", resource: "PP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 2 },
      ],
      cooldowns: [PS1_COOLDOWN],
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1",
    intent:
      "「注目」が最も少ない敵を優先し、自身が「偵察」状態の場合、敵単体のバフを6個解除し、対象の次の攻撃での与ダメージを15%減少させるデバフと「注目」を1つ付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1" },
    board: { allies: [], subject: TEISATSU_MARKERS, enemies: LEFT_HAS_FEWEST_CHUMOKU },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_REMOVE_BUFFS",
          resultKind: "SKIPPED",
          targets: ["enemy:left"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_DMG_DOWN",
          targets: ["enemy:left"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:left"],
        },
      ],
      effectsApplied: [AS1_DMG_DOWN_APPLIED("enemy:left")],
      markers: [{ unitId: "enemy:left", markerId: CHUMOKU, stackCount: 1 }],
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1",
    intent: "(バフ解除): 解除するバフは6個までで、7個目は残る",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1" },
    board: IN_TEISATSU,
    precedingActions: ENEMY_HAS_SEVEN_BUFFS,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_REMOVE_BUFFS",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_DMG_DOWN",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
      ],
      effectsApplied: [AS1_DMG_DOWN_APPLIED("enemy:front")],
      effectsRemoved: Array.from({ length: 6 }, () => ({
        unitId: "enemy:front",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_CRIT_UP",
        magnitude: 0.2,
        timeLimit: { unit: "ACTION", count: 1 },
      })),
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 1 }],
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1",
    intent:
      "(重複なし): 次の攻撃での与ダメージ15%減少は重複せず、既に同じデバフを持つ敵には付け直さない（バフ解除と注目の付与は行う）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1" },
    board: IN_TEISATSU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_DMG_DOWN", target: "ENEMY" },
    ],
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_REMOVE_BUFFS",
          resultKind: "SKIPPED",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
      ],
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 1 }],
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1",
    intent:
      "「注目」が最も少ない敵を優先し、自身が「偵察」状態ではない場合、対象に威力212で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_AS1" },
    board: { allies: [], enemies: LEFT_HAS_FEWEST_CHUMOKU },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_AS1_DAMAGE", targets: ["enemy:left"] },
      ],
      // (1000-500)×2.12 = 1060。注目を持たない敵への攻撃なのでPS1は発動しない。
      hpDeltas: { "enemy:left": -1060 },
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent:
      "自身が「注目」状態の敵に攻撃した後に発動。自身のEXゲージを1加算し、1行動の間会心率を20%上昇させる（重複可）。さらに攻撃された敵単体に対し、次の攻撃での被ダメージを15%増加させるデバフを付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(契機: EX): 自身のEXスキルでの攻撃の後にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
      trigger: realDamage({ from: SUBJECT_ID, to: "enemy:front", skillType: "EX" }),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(契機: PS): 自身のパッシブスキルでの攻撃の後にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
      trigger: realDamage({ from: SUBJECT_ID, to: "enemy:front", skillType: "PS" }),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent:
      "(重複なし): 次の攻撃での被ダメージ15%増加は重複せず、既に同じデバフを持つ敵には付け直さない（自身へのEX・会心率は付く）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_CHUMOKU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS1_VULN", target: "ENEMY" },
    ],
    expected: {
      actions: PS1_ACTIONS.slice(0, 2),
      effectsApplied: [PS1_CRIT_UP_APPLIED],
      resources: PS1_ACTIVATED.resources,
      cooldowns: PS1_ACTIVATED.cooldowns,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(不成立: 注目): 「注目」状態ではない敵への攻撃では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1", trigger: PS1_TRIGGER },
    board: { allies: [], enemies: enemiesWithChumoku({ left: 1 }) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(対照): 反射・リンクのフラグを持たない同じ形のダメージでは発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
      trigger: propagatedDamageApplied(null),
      triggeredBy: SUBJECT_ID,
    },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(不成立: 反射): 自身の反射ダメージが「注目」状態の敵に届いても発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
      trigger: propagatedDamageApplied("isReflectedDamage"),
      triggeredBy: SUBJECT_ID,
    },
    board: FRONT_HAS_CHUMOKU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(不成立: リンク): 自身からのリンクダメージが「注目」状態の敵に届いても発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
      trigger: propagatedDamageApplied("isLinkedDamage"),
      triggeredBy: SUBJECT_ID,
    },
    board: FRONT_HAS_CHUMOKU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1",
    intent: "(不成立: 偵察): 自身が「偵察」状態の場合、このスキルは発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_CHUMOKU_IN_TEISATSU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2",
    intent:
      "「注目」状態の敵がアクティブスキルを使用した後に発動。対象の敵単体に威力156で攻撃し、1行動の間、対象の攻撃力を「注目」1つにつき10%低下させる（重複可）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2", trigger: PS2_TRIGGER },
    // 偵察中にしてPS2の攻撃によるPS1の連鎖を止め、PS2だけを観測する。
    board: { allies: [], subject: TEISATSU_MARKERS, enemies: enemiesWithChumoku({ front: 3 }) },
    // 注目3つ×−10%。浮動小数の積なので期待値も同じ式で作る。
    expected: ps2Activated(3 * -0.1),
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2",
    intent: "(上限): 攻撃力の低下は「注目」5個分（50%）を上限とする",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2", trigger: PS2_TRIGGER },
    board: { allies: [], subject: TEISATSU_MARKERS, enemies: enemiesWithChumoku({ front: 7 }) },
    expected: ps2Activated(-0.5),
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2",
    intent: "(不成立: 注目): 「注目」状態ではない敵のアクティブスキル使用では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2", trigger: PS2_TRIGGER },
    board: { allies: [], enemies: enemiesWithChumoku({ left: 3 }) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2",
    intent: "(不成立: スキル種別): EXスキルの使用では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS2",
      trigger: skillUseCompleted({
        actor: "enemy:front",
        targets: ["ally:subject"],
        skillType: "EX",
      }),
    },
    board: { allies: [], enemies: enemiesWithChumoku({ front: 3 }) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS3",
    intent:
      "ターン開始時に発動。自身のHPを最大HP×0.5%消費して、自身に対し最大HP×3%のシールドを付与する。さらに「偵察」（自身以外解除不可）、および被ダメージを10%減少させる効果を付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS3", trigger: PS3_TRIGGER },
    board: SOLO,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_HP_COST",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_TEISATSU_MARKER",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN",
          targets: ["ally:subject"],
        },
      ],
      // 最大HP 10000の3% = 300のシールド。
      effectsApplied: [PS3_SHIELD_APPLIED, PS3_DMG_DOWN_APPLIED],
      // 最大HP 10000の0.5%を消費する。
      hpDeltas: { "ally:subject": -50 },
      markers: [{ unitId: "ally:subject", markerId: TEISATSU, stackCount: 1 }],
      resources: PS3_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS3",
    intent:
      "(回数制限なし・重複可): 既に発動して「偵察」を持っていても毎ターン発動し、シールドと被ダメージ減少を重ねる（偵察は1つのまま）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_TEX_PS3",
      trigger: turnStarted({ turnNumber: 2 }),
    },
    board: IN_TEISATSU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD", target: "SELF" },
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN", target: "SELF" },
    ],
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_HP_COST",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_TEISATSU_MARKER",
          resultKind: "SKIPPED",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN",
          targets: ["ally:subject"],
        },
      ],
      effectsApplied: [PS3_SHIELD_APPLIED, PS3_DMG_DOWN_APPLIED],
      hpDeltas: { "ally:subject": -50 },
      resources: PS3_RESOURCES,
    },
  },
];

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

describe("production Catalog UNIT_EVIE_ORGANIZER_TEX (【理想求める運営委員】エヴィ・レーナルト・戦術演習版)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-EVIE-ORGANIZER-TEX-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-EVIE-ORGANIZER-TEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-EVIE-ORGANIZER-TEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-EVIE-ORGANIZER-TEX-004 [R-EFF-09]: PS3を2ターン発動すると、シールドと被ダメージ減少は組ごとに連動する。先に割れたシールドの組だけが消え、「偵察」は残る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const chain = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: SUBJECT_ID,
      battleId: "B_EVIE_ORGANIZER_TEX_PS3_TWICE",
    });
    const turn1 = chain.fire(turnStarted({ turnNumber: 1 }), board.units);
    const turn2 = chain.fire(turnStarted({ turnNumber: 2 }), turn1);
    const twice = unitIn(turn2, SUBJECT_ID);
    expect(twice.appliedEffects.map((effect) => effect.effectActionDefinitionId).sort()).toEqual(
      [
        "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN",
        "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN",
        "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD",
        "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD",
      ].sort(),
    );
    expect(twice.markers.grants.map((marker) => [marker.markerId, marker.stackCount])).toEqual([
      [TEISATSU, 1],
    ]);

    // (1000-500)×(1−0.1−0.1) = 400。シールドは付与の古い順に減るため、1つ目の300が割れ、
    // 2つ目は残り200になる。1つ目の組の被ダメージ減少だけが連動して消える。
    const struck = observeLifecycleDamageProbe({
      definitions: board.definitions,
      units: turn2,
      attackerUnitId: "enemy:front",
      targetUnitId: SUBJECT_ID,
      damageType: "PHYSICAL",
      power: 1,
      battleId: "B_EVIE_ORGANIZER_TEX_SHIELD_BREAK",
    });
    expect(struck.expirations).toEqual([
      {
        unitId: "ally:subject",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN",
        reason: "LINKED_GROUP_CASCADE",
        cascaded: true,
      },
      {
        unitId: "ally:subject",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD",
        reason: "SHIELD_DEPLETED",
        cascaded: false,
      },
    ]);
    const after = unitIn(struck.units, SUBJECT_ID);
    expect(
      after.appliedEffects.map((effect) => [
        effect.effectActionDefinitionId,
        effect.shield?.remaining ?? effect.magnitude,
      ]),
    ).toEqual([
      ["ACT_EVIE_ORGANIZER_TEX_PS3_SHIELD", 200],
      ["ACT_EVIE_ORGANIZER_TEX_PS3_DMG_DOWN", -0.1],
    ]);
    expect(after.markers.grants.map((marker) => marker.markerId)).toEqual([TEISATSU]);
  });

  it("IT-UNIT-EVIE-ORGANIZER-TEX-005 [R-TEX-05]: ブレイクからの復活でシールドと連動する被ダメージ減少は解除されるが、自身以外解除不可の「偵察」は残る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const chain = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: SUBJECT_ID,
      battleId: "B_EVIE_ORGANIZER_TEX_PLAY_CALL",
    });
    const units = chain.fire(PS3_TRIGGER, board.units);

    const { recorder, rootEventId } = seedRecorder("B_EVIE_ORGANIZER_TEX_BREAK");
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
    expect(revived.appliedEffects).toEqual([]);
    expect(revived.markers.grants.map((marker) => marker.markerId)).toEqual([TEISATSU]);
  });
});
