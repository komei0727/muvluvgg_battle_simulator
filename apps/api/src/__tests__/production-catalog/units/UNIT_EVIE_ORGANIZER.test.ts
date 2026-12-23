import { describe, expect, it } from "vitest";
import {
  createEffectActionDefinitionId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createTargetBindingId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import { resolveSkillUse } from "../../../domain/battle/resolution/action-skill-use-resolver.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { BattleDomainEvent } from "../../../domain/battle/events/domain-event.js";
import type { EffectActionDefinition } from "../../../domain/catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../../domain/catalog/definitions/skill-definition.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../../domain/shared/ids.js";
import {
  openPassiveChain,
  type PassiveTriggerEvent,
} from "../../../testing/production-unit/passive-activation.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import {
  definitionsWith,
  loadProductionSnapshot,
  noMissNoCrit,
  unitFrom,
} from "../../../testing/fixtures/index.js";
import { observeLifecycleDamageProbe } from "../../../testing/production-unit/damage-probe.js";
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
import { observeActivationCounters } from "../../../testing/production-unit/runtime-counter.js";

/**
 * `UNIT_EVIE_ORGANIZER`（【理想求める運営委員】エヴィ・レーナルト）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 「注目」は敵へ積む解除可能なMarker（付与のたびに1スタック、上限なし、戦闘終了まで）、
 * 「偵察」はPS3が自身へ付ける解除不可のMarkerで表す。偵察・ステルス・被ダメージ減少は
 * PS3のシールドを親とする連動グループの子であり、シールドの消滅と同時に消える。
 * 「解除不可」は解除スキルで消えないという意味で、ステルスは通常どおり第一優先対象に
 * 選ばれた1回で消費される（R-TGT-08）。子だけの消費は親のシールドと偵察を残す。
 */

const UNIT_DEFINITION_ID = "UNIT_EVIE_ORGANIZER";
const CHUMOKU = "MARKER_EVIE_ORGANIZER_CHUMOKU";
const TEISATSU = "MARKER_EVIE_ORGANIZER_TEISATSU";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

const IN_TEISATSU: BoardOverrides = { subject: { markers: [{ markerId: TEISATSU }] } };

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

const FRONT_HAS_CHUMOKU: BoardOverrides = { enemies: enemiesWithChumoku({ front: 1 }) };

/** AS1: 既定順の先頭（中央列前）が最も多く注目を持ち、左列前が注目を持たない盤面。 */
const LEFT_HAS_FEWEST_CHUMOKU = enemiesWithChumoku({ front: 2, back: 1 });

const AS1_RESOURCES = [
  { unitId: "ally:subject", resource: "AP", delta: -1 },
  { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
] as const;

/** AS1の偵察側が付ける「次の攻撃での与ダメージ15%減少」。 */
const AS1_DMG_DOWN_APPLIED = (unitId: string) => ({
  unitId,
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_DMG_DOWN",
  magnitude: -0.15,
  consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
});

/** AS1が解除するバフの前提。会心率+20%を7個積み、6個だけ解除されることを確かめる。 */
const ENEMY_HAS_SEVEN_BUFFS: readonly PrecedingAction[] = Array.from({ length: 7 }, () => ({
  effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_CRIT_UP",
  target: "ENEMY" as const,
}));

/**
 * 反射・リンクの `DamageApplied` を合成する。どちらも元の攻撃の `skillType` を引き継ぎ、
 * 実pipelineは `isReflectedDamage`／`isLinkedDamage` だけで通常ヒットと区別する。
 * フラグ以外は通常ヒットと同じ欄なので、フラグを外した同じイベントが発動することを
 * 対照行で確かめる。
 */
function propagatedDamageApplied(
  flag: "isReflectedDamage" | "isLinkedDamage" | null,
): PassiveTriggerEvent<"DamageApplied"> {
  const targetUnitId = createBattleUnitId("enemy:front");
  return {
    eventType: "DamageApplied",
    category: "FACT",
    sourceUnitId: createBattleUnitId("ally:front"),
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

const PS1_TRIGGER = realDamage({ from: "ally:front", to: "enemy:front", skillType: "AS" });

const PS1_ACTIVATED = {
  actions: [
    { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_EX_UP", targets: ["ally:front"] },
    { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_CRIT_UP", targets: ["ally:front"] },
    { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_VULN", targets: ["enemy:front"] },
  ],
  effectsApplied: [
    {
      unitId: "ally:front",
      effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_CRIT_UP",
      magnitude: 0.2,
      timeLimit: { unit: "ACTION", count: 1 },
    },
    {
      unitId: "enemy:front",
      effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_VULN",
      magnitude: 0.15,
      consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
    },
  ],
  resources: [
    { unitId: "ally:subject", resource: "PP", delta: -1 },
    { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
    { unitId: "ally:front", resource: "EX_GAUGE", delta: 1 },
  ],
  cooldowns: [
    { unitId: "ally:subject", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1", remaining: 1 },
  ],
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
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS2_DAMAGE", targets: ["enemy:front"] },
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS2_ATK_DOWN", targets: ["enemy:front"] },
    ],
    // (1000-500)×1.56 = 780
    hpDeltas: { "enemy:front": -780 },
    effectsApplied: [
      {
        unitId: "enemy:front",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS2_ATK_DOWN",
        magnitude: attackDown,
        timeLimit: { unit: "ACTION", count: 1 },
      },
    ],
    resources: [
      { unitId: "ally:subject", resource: "PP", delta: -1 },
      { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
    ],
    cooldowns: [
      { unitId: "ally:subject", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2", remaining: 1 },
    ],
  } as const;
}

const PS3_TRIGGER = turnStarted({ turnNumber: 1 });

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_EX",
    intent: "敵単体に威力106で3ヒット攻撃し「注目」を3つ付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_EX", actionType: "EX" },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_EX_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_CHUMOKU_MARKER", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_CHUMOKU_MARKER", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_CHUMOKU_MARKER", targets: ["enemy:front"] },
      ],
      // 1ヒット (1000-500)×1.06 = 530 を3ヒット。
      hpDeltas: { "enemy:front": -1590 },
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 3 }],
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1",
    intent:
      "「注目」が最も少ない敵を優先し、自身が「偵察」状態の場合、敵単体のバフを6個解除し、対象の次の攻撃での与ダメージを15%減少させるデバフと「注目」を1つ付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1" },
    board: {
      subject: { markers: [{ markerId: TEISATSU }] },
      enemies: LEFT_HAS_FEWEST_CHUMOKU,
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_REMOVE_BUFFS",
          resultKind: "SKIPPED",
          targets: ["enemy:left"],
        },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_DMG_DOWN", targets: ["enemy:left"] },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_CHUMOKU_MARKER", targets: ["enemy:left"] },
      ],
      effectsApplied: [AS1_DMG_DOWN_APPLIED("enemy:left")],
      markers: [{ unitId: "enemy:left", markerId: CHUMOKU, stackCount: 1 }],
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1",
    intent: "(バフ解除): 解除するバフは6個までで、7個目は残る",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1" },
    board: IN_TEISATSU,
    precedingActions: ENEMY_HAS_SEVEN_BUFFS,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_REMOVE_BUFFS",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_DMG_DOWN", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
      ],
      effectsApplied: [AS1_DMG_DOWN_APPLIED("enemy:front")],
      effectsRemoved: Array.from({ length: 6 }, () => ({
        unitId: "enemy:front",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_CRIT_UP",
        magnitude: 0.2,
        timeLimit: { unit: "ACTION", count: 1 },
      })),
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 1 }],
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1",
    intent:
      "(重複なし): 次の攻撃での与ダメージ15%減少は重複せず、既に同じデバフを持つ敵には付け直さない（バフ解除と注目の付与は行う）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1" },
    board: IN_TEISATSU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_DMG_DOWN", target: "ENEMY" },
    ],
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_REMOVE_BUFFS",
          resultKind: "SKIPPED",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_CHUMOKU_MARKER",
          targets: ["enemy:front"],
        },
      ],
      markers: [{ unitId: "enemy:front", markerId: CHUMOKU, stackCount: 1 }],
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1",
    intent:
      "「注目」が最も少ない敵を優先し、自身が「偵察」状態ではない場合、対象に威力212で攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_AS1" },
    board: { enemies: LEFT_HAS_FEWEST_CHUMOKU },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_AS1_DAMAGE", targets: ["enemy:left"] },
      ],
      // (1000-500)×2.12 = 1060
      hpDeltas: { "enemy:left": -1060 },
      resources: AS1_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent:
      "他の味方が「注目」状態の敵に攻撃した後に発動。攻撃した味方単体のEXゲージを1加算し、1行動の間会心率を20%上昇させる（重複可）。さらに攻撃された敵単体に対し、次の攻撃での被ダメージを15%増加させるデバフを付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(契機: EX): 他の味方のEXスキルでの攻撃の後にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
      trigger: realDamage({ from: "ally:front", to: "enemy:front", skillType: "EX" }),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(契機: PS): 他の味方のパッシブスキルでの攻撃の後にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
      trigger: realDamage({ from: "ally:front", to: "enemy:front", skillType: "PS" }),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent:
      "(重複なし): 次の攻撃での被ダメージ15%増加は重複せず、既に同じデバフを持つ敵には付け直さない（味方へのEX・会心率は付く）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1", trigger: PS1_TRIGGER },
    board: FRONT_HAS_CHUMOKU,
    precedingActions: [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS1_VULN", target: "ENEMY" },
    ],
    expected: {
      actions: PS1_ACTIVATED.actions.slice(0, 2),
      effectsApplied: PS1_ACTIVATED.effectsApplied.slice(0, 1),
      resources: PS1_ACTIVATED.resources,
      cooldowns: PS1_ACTIVATED.cooldowns,
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(不成立: 注目): 「注目」状態ではない敵への攻撃では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1", trigger: PS1_TRIGGER },
    board: { enemies: enemiesWithChumoku({ left: 1 }) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(対照): 反射・リンクのフラグを持たない同じ形のダメージでは発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
      trigger: propagatedDamageApplied(null),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: PS1_ACTIVATED,
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(不成立: 反射): 味方の反射ダメージが「注目」状態の敵に届いても発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
      trigger: propagatedDamageApplied("isReflectedDamage"),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(不成立: リンク): 味方からのリンクダメージが「注目」状態の敵に届いても発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
      trigger: propagatedDamageApplied("isLinkedDamage"),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(不成立: 他の味方): 自身の攻撃では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
      trigger: realDamage({ from: "ally:subject", to: "enemy:front", skillType: "AS" }),
    },
    board: FRONT_HAS_CHUMOKU,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1",
    intent: "(不成立: 偵察): 自身が「偵察」状態の場合、このスキルは発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS1", trigger: PS1_TRIGGER },
    board: { ...FRONT_HAS_CHUMOKU, ...IN_TEISATSU },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2",
    intent:
      "「注目」状態の敵がアクティブスキルを使用した後に発動。対象の敵単体に威力156で攻撃し、1行動の間、対象の攻撃力を「注目」1つにつき10%低下させる（重複可）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2", trigger: PS2_TRIGGER },
    board: { enemies: enemiesWithChumoku({ front: 3 }) },
    // 注目3つ×−10%。浮動小数の積なので期待値も同じ式で作る。
    expected: ps2Activated(3 * -0.1),
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2",
    intent: "(上限): 攻撃力の低下は「注目」5個分（50%）を上限とする",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2", trigger: PS2_TRIGGER },
    board: { enemies: enemiesWithChumoku({ front: 7 }) },
    expected: ps2Activated(-0.5),
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2",
    intent: "(不成立: 注目): 「注目」状態ではない敵のアクティブスキル使用では発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2", trigger: PS2_TRIGGER },
    board: { enemies: enemiesWithChumoku({ left: 3 }) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2",
    intent: "(不成立: スキル種別): EXスキルの使用では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_EVIE_ORGANIZER_PS2",
      trigger: skillUseCompleted({
        actor: "enemy:front",
        targets: ["ally:subject"],
        skillType: "EX",
      }),
    },
    board: { enemies: enemiesWithChumoku({ front: 3 }) },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS3",
    intent:
      "ターン開始時に発動。自身のHPを最大HP×10%消費して、自身に対し最大HP×60%のシールドを付与する。さらにステルスと「偵察」、および被ダメージを10%減少させる効果を付与する（解除不可）",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS3", trigger: PS3_TRIGGER },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_HP_COST", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_SHIELD", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_STEALTH", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_TEISATSU_MARKER",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_DMG_DOWN", targets: ["ally:subject"] },
      ],
      // 最大HP 10000の60% = 6000のシールド。ステルス・被ダメージ減少と「偵察」はシールドの
      // 消滅と同時に消える（-005）。ステルスはそれより前に対象選択で消費され得る（-006）。
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_SHIELD",
          magnitude: 6000,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_STEALTH",
          magnitude: 0,
          statusKind: "STEALTH",
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_DMG_DOWN",
          magnitude: -0.1,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      // 最大HP 10000の10%を消費する。
      hpDeltas: { "ally:subject": -1000 },
      markers: [{ unitId: "ally:subject", markerId: TEISATSU, stackCount: 1 }],
      resources: [
        { unitId: "ally:subject", resource: "PP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_EVIE_ORGANIZER_PS3",
    intent: "(条件): このスキルは戦闘中に1度しか発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_EVIE_ORGANIZER_PS3", trigger: PS3_TRIGGER },
    board: {
      subject: {
        state: {
          skillCounters: {
            [createSkillDefinitionId("SKL_EVIE_ORGANIZER_PS3")]: {
              [createRuntimeCounterId("SKL_EVIE_ORGANIZER_PS3_ACTIVATIONS")]: {
                value: 1,
                carry: 0,
              },
            },
          },
        },
      },
    },
    expected: { activated: false },
  },
];

/** 敵役が撃つ最小の単体攻撃AS（実Catalogとは無関係）。実対象選択を通すために使う。 */
const ENEMY_ATTACK_SKILL_ID = "SKL_TEST_STEALTH_PROBE";
const ENEMY_ATTACK_ACTION_ID = "ACT_TEST_STEALTH_PROBE";

function enemyAttackAction(): EffectActionDefinition {
  return {
    kind: "DAMAGE",
    effectActionDefinitionId: createEffectActionDefinitionId(ENEMY_ATTACK_ACTION_ID),
    metadata: { tags: [] },
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: 1,
      critical: { mode: "PREVENTED" },
      accuracy: { mode: "GUARANTEED" },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
      damageModifiers: [],
      link: { enabled: false },
    },
  };
}

function enemyAttackSkill(): SkillDefinition {
  const binding = createTargetBindingId("TGT_TEST_STEALTH_PROBE");
  return {
    skillDefinitionId: createSkillDefinitionId(ENEMY_ATTACK_SKILL_ID),
    skillType: "AS",
    cost: { resource: "AP", amount: 0 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: binding,
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: 1,
            filters: [],
            order: ["DEFAULT"],
            includeDefeated: false,
          },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: binding },
          actions: [
            { effectActionDefinitionId: createEffectActionDefinitionId(ENEMY_ATTACK_ACTION_ID) },
          ],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: true },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: ENEMY_ATTACK_SKILL_ID, tags: [] },
  };
}

const subjectIn = (units: readonly BattleUnit[]) =>
  units.find((unit) => unit.battleUnitId === "ally:subject")!;

describe("production Catalog UNIT_EVIE_ORGANIZER (【理想求める運営委員】エヴィ・レーナルト)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-EVIE-ORGANIZER-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-EVIE-ORGANIZER-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-EVIE-ORGANIZER-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-EVIE-ORGANIZER-004 (R-EFF-11): PS3 の発動回数counterは、自分自身の PassiveActivated でだけ増える", () => {
    expect(observeActivationCounters(snapshot, UNIT_DEFINITION_ID)).toEqual({
      declarations: [
        {
          skillDefinitionId: "SKL_EVIE_ORGANIZER_PS3",
          counter: "SKL_EVIE_ORGANIZER_PS3_ACTIVATIONS",
          scope: "SKILL_RUNTIME",
          amount: 1,
        },
      ],
      changesByActivatedSkill: {
        SKL_EVIE_ORGANIZER_PS3: [
          {
            skillDefinitionId: "SKL_EVIE_ORGANIZER_PS3",
            counter: "SKL_EVIE_ORGANIZER_PS3_ACTIVATIONS",
            before: 0,
            after: 1,
            valueChanged: true,
          },
        ],
      },
      changesOnUnrelatedSkill: [],
    });
  });

  it("IT-UNIT-EVIE-ORGANIZER-005 [R-EFF-09] (R-EFF-09): PS3のシールドを削り切ると、ステルス・「偵察」・被ダメージ減少も同時に消える（解除不可でも連動して消える）", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const shielded = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_SHIELD", target: "SELF" },
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_STEALTH", target: "SELF" },
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_TEISATSU_MARKER", target: "SELF" },
      { effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_DMG_DOWN", target: "SELF" },
    ]);
    const strike = (units: readonly BattleUnit[], power: number, battleId: string) =>
      observeLifecycleDamageProbe({
        definitions: board.definitions,
        units,
        attackerUnitId: "enemy:front",
        targetUnitId: "ally:subject",
        damageType: "PHYSICAL",
        power,
        battleId,
      });

    // (1000-500)×0.9（被ダメージ10%減少） = 450。シールド6000は割れず、子はすべて残る。
    const chipped = strike(shielded, 1, "B_EVIE_ORGANIZER_SHIELD_CHIP");
    expect(chipped.expirations).toEqual([]);
    expect(subjectIn(chipped.units).markers.grants.map((marker) => marker.markerId)).toEqual([
      TEISATSU,
    ]);

    // 残り5550を超える攻撃（500×20×0.9 = 9000）でシールドが割れ、子が先に連動して消える。
    const broken = strike(chipped.units, 20, "B_EVIE_ORGANIZER_SHIELD_BREAK");
    // 巻き添えの子は親より先に通知される（R-EFF-09の通知順序）。「偵察」Markerの除去は
    // 効果の失効とは別に、保持Markerが空になったことで確かめる。
    expect(broken.expirations).toEqual([
      {
        unitId: "ally:subject",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_STEALTH",
        reason: "LINKED_GROUP_CASCADE",
        cascaded: true,
      },
      {
        unitId: "ally:subject",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_DMG_DOWN",
        reason: "LINKED_GROUP_CASCADE",
        cascaded: true,
      },
      {
        unitId: "ally:subject",
        effectActionDefinitionId: "ACT_EVIE_ORGANIZER_PS3_SHIELD",
        reason: "SHIELD_DEPLETED",
        cascaded: false,
      },
    ]);
    expect(subjectIn(broken.units).appliedEffects).toEqual([]);
    expect(subjectIn(broken.units).markers.grants).toEqual([]);
  });

  it("IT-UNIT-EVIE-ORGANIZER-006 [R-TGT-08] (R-TGT-08): PS3のステルスは敵の対象選択を他の味方へ逸らした1回で消費される。消費は子だけの失効なので、シールド・「偵察」・被ダメージ減少は残る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const chain = openPassiveChain({
      definitions: board.definitions,
      actorUnitId: "ally:subject",
      battleId: "B_EVIE_ORGANIZER_STEALTH",
    });
    const afterPlayCall = chain.fire(PS3_TRIGGER, board.units);
    expect(
      subjectIn(afterPlayCall).appliedEffects.filter((effect) => effect.statusKind === "STEALTH"),
    ).toHaveLength(1);

    // 敵の単体攻撃を実対象選択（`SELECT`+`DEFAULT`）ごと通す。ステルスが無ければ
    // 定義順の先頭である ally:subject が選ばれる位置関係にしてある。
    const attackSkill = enemyAttackSkill();
    const attackAction = enemyAttackAction();
    const effectActions = new Map(board.definitions.effectActions);
    effectActions.set(attackAction.effectActionDefinitionId, attackAction);
    const definitions = definitionsWith(snapshot, {
      units: [...board.definitions.unitDefinitions.values()],
      skills: [attackSkill],
      overrides: { effectActions },
    });
    const attacker = afterPlayCall.find((unit) => unit.battleUnitId === "enemy:front")!;
    const recorder = new EventRecorder(createBattleId("B_EVIE_ORGANIZER_STEALTH_ATTACK"));
    const attacked = resolveSkillUse(
      attacker,
      attackSkill,
      "AS",
      "AS",
      afterPlayCall,
      definitions,
      noMissNoCrit(),
      recorder,
      1,
      0,
      createActionId("B_EVIE_ORGANIZER_STEALTH_ATTACK:action:1"),
      recorder.nextResolutionScopeId(),
    );

    const damaged = recorder
      .getEvents()
      .filter(
        (event): event is Extract<BattleDomainEvent, { eventType: "DamageApplied" }> =>
          event.eventType === "DamageApplied",
      )
      .map((event) => event.payload.targetUnitId);
    expect(damaged).toEqual(["ally:front"]);

    const afterAttack = subjectIn(attacked.units);
    expect(afterAttack.appliedEffects.map((effect) => effect.effectActionDefinitionId)).toEqual([
      "ACT_EVIE_ORGANIZER_PS3_SHIELD",
      "ACT_EVIE_ORGANIZER_PS3_DMG_DOWN",
    ]);
    expect(afterAttack.markers.grants.map((marker) => marker.markerId)).toEqual([TEISATSU]);
  });
});
