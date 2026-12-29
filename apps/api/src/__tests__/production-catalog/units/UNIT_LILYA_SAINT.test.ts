import { describe, expect, it } from "vitest";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { createSkillDefinitionId } from "../../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId } from "../../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";
import { observeDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import { observeEffectExpiry } from "../../../testing/production-unit/effect-expiry.js";
import { evasionOf } from "../../../testing/production-unit/evasion.js";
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
  type ProductionBoard,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  continuousDamageApplied,
  effectApplied,
  hitPointReduced,
  realEffectApplication,
} from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_LILYA_SAINT`（【聖導神国の聖女】リーリヤ・オリエンス）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」、Issue #1157）。
 *
 * 「祝福」は対象2体へ付ける解除不可のMarkerで表し、能力上昇・回避・軽減・ダメージ転送を子として
 * 連動させる（R-EFF-09）。「自身以外解除不可」は、敵の`REMOVE_EFFECTS`の対象外であることと、本人の
 * AS1の`REMOVE_MARKER`（dispellableを見ない）で表す。EXの3効果も「自身が倒れると解除される」ため、
 * 原文に名前の無い親Markerへ連動させる（付与者の戦闘不能で消えるのはMarkerとシールドだけ、R-EFF-10）。
 */

const UNIT_DEFINITION_ID = "UNIT_LILYA_SAINT";
const SHUKUFUKU = "MARKER_LILYA_SAINT_SHUKUFUKU";
const EX_MARKER = "MARKER_LILYA_SAINT_EX_BLESSING";

/** 敵全体へEN攻撃するAS2（威力63.6）と、解除対象にする攻撃力低下を借りる相手役。 */
const ATTACKER_UNIT_ID = "UNIT_LILY_SINGER";
const ATTACKER_AS2 = "SKL_LILY_SINGER_AS2";
const DEBUFF = "ACT_LILY_SINGER_AS1_ATK_DOWN";

/** 実Catalogのバフ全解除（`UNIT_SENKA_CHRISTMAS` PS2）。「祝福」が残るかを見る。 */
const BUFF_REMOVER_UNIT_ID = "UNIT_SENKA_CHRISTMAS";
const BUFF_REMOVAL = "ACT_SENKA_CHRISTMAS_PS2_REMOVE_BUFF";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  ATTACKER_UNIT_ID,
  BUFF_REMOVER_UNIT_ID,
]);

const debuffs = (count: number): readonly PrecedingAction[] =>
  Array.from({ length: count }, () => ({
    effectActionDefinitionId: DEBUFF,
    target: "ALLY" as const,
  }));

/** `debuffs`が既定の味方前列へ付けた攻撃力低下のうち、解除された分。 */
const removedDebuffs = (count: number) =>
  Array.from({ length: count }, () => ({
    unitId: "ally:front",
    effectActionDefinitionId: DEBUFF,
    magnitude: -0.3,
    timeLimit: { unit: "ACTION", count: 1 },
  }));

const SOURCE_ACTIONS = (count: number) => ({
  timeLimit: { unit: "ACTION", count, owner: "EFFECT_SOURCE" },
});

const EX_EFFECTS = (unitId: string) => [
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_EX_DMG_UP",
    magnitude: 0.075,
    ...SOURCE_ACTIONS(1),
  },
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_EX_MAX_HP_UP",
    magnitude: 0.3,
    ...SOURCE_ACTIONS(1),
  },
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_EX_DEBUFF_IMMUNITY",
    magnitude: 0,
    ...SOURCE_ACTIONS(1),
  },
];

const EX_ACTIONS = [
  "ACT_LILYA_SAINT_EX_MARKER",
  "ACT_LILYA_SAINT_EX_DMG_UP",
  "ACT_LILYA_SAINT_EX_MAX_HP_UP",
  "ACT_LILYA_SAINT_EX_DEBUFF_IMMUNITY",
] as const;

type BlessingLink = "ACT_LILYA_SAINT_AS1_LINK_TO_LOWEST" | "ACT_LILYA_SAINT_AS1_LINK_TO_HIGHEST";

/** 「祝福」が1体へ付ける効果。リンクだけは相手ごとに別の定義になる。 */
const blessingEffects = (unitId: string, link: BlessingLink) => [
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_ATK_UP",
    magnitude: 0.2,
    ...SOURCE_ACTIONS(2),
  },
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_DEF_UP",
    magnitude: 0.2,
    ...SOURCE_ACTIONS(2),
  },
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_EVASION",
    magnitude: 0,
    ...SOURCE_ACTIONS(2),
    statusKind: "EVASION",
  },
  {
    unitId,
    effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_DMG_DOWN",
    magnitude: -0.15,
    ...SOURCE_ACTIONS(2),
  },
  { unitId, effectActionDefinitionId: link, magnitude: 0.3, ...SOURCE_ACTIONS(2) },
];

const blessingActions = (unitId: string, link: BlessingLink) =>
  [
    "ACT_LILYA_SAINT_AS1_SHUKUFUKU_MARKER",
    "ACT_LILYA_SAINT_AS1_ATK_UP",
    "ACT_LILYA_SAINT_AS1_DEF_UP",
    "ACT_LILYA_SAINT_AS1_EVASION",
    "ACT_LILYA_SAINT_AS1_DMG_DOWN",
    link,
  ].map((effectActionDefinitionId) => ({ effectActionDefinitionId, targets: [unitId] }));

const removeShukufuku = (unitId: string, removed: boolean) => ({
  effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_REMOVE_SHUKUFUKU",
  ...(removed ? {} : { resultKind: "SKIPPED" }),
  targets: [unitId],
});

const AS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;
const PS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "PP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;
const AS1_COOLDOWN = [
  { unitId: SUBJECT_ID, skillDefinitionId: "SKL_LILYA_SAINT_AS1", remaining: 1 },
];
const PS1_COOLDOWN = [
  { unitId: SUBJECT_ID, skillDefinitionId: "SKL_LILYA_SAINT_PS1", remaining: 1 },
];

/** 後列のリーリヤから見て、前列左がHP割合最高（90%）、後列左が最低（10%）。 */
const FRONT_IS_HIGHEST: BoardOverrides = {
  subject: { position: { column: "CENTER", row: "BACK" } },
  allies: [
    { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 9000 } },
    { id: "ally:back", position: { column: "LEFT", row: "BACK" }, state: { currentHp: 1000 } },
  ],
};
const BACK_IS_HIGHEST: BoardOverrides = {
  subject: { position: { column: "CENTER", row: "BACK" } },
  allies: [
    { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 1000 } },
    { id: "ally:back", position: { column: "LEFT", row: "BACK" }, state: { currentHp: 9000 } },
  ],
};
/** 現在HPの順位とHP割合の順位を逆にし、割合で選んでいることを見る。 */
const RATIO_DIFFERS_FROM_HP: BoardOverrides = {
  subject: { position: { column: "CENTER", row: "BACK" } },
  allies: [
    {
      id: "ally:front",
      position: { column: "LEFT", row: "FRONT" },
      combatStats: { maximumHp: 2000 },
      state: { currentHp: 1800 },
    },
    {
      id: "ally:back",
      position: { column: "LEFT", row: "BACK" },
      combatStats: { maximumHp: 40000 },
      state: { currentHp: 8000 },
    },
  ],
};
const FULL_HP_BOARD: BoardOverrides = {
  subject: { state: { currentHp: 10000 } },
  allies: [
    { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 10000 } },
  ],
};

/** 最速の敵を既定順の先頭（前列中央）と別にする。 */
const FASTEST_IS_BACK: BoardOverrides = {
  enemies: [
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    {
      id: "enemy:back",
      position: { column: "CENTER", row: "BACK" },
      combatStats: { actionSpeed: 150 },
    },
  ],
};

const DEBUFF_ON_ALLY = effectApplied({
  source: "enemy:front",
  target: "ally:front",
  effectKind: "APPLY_STAT_MOD",
  categories: ["DEBUFF"],
});

const PS1_SHIELD = {
  unitId: "ally:front",
  effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_SHIELD",
  magnitude: 500,
  consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 2 },
};
const PS1_SPEED_DOWN = {
  unitId: "enemy:back",
  effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_SPEED_DOWN",
  magnitude: -100,
  timeLimit: { unit: "ACTION", count: 1 },
};
const PS1_ACTIONS = [
  { effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_REMOVE_DEBUFF", targets: ["ally:front"] },
  { effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_SHIELD", targets: ["ally:front"] },
  { effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_DAMAGE", targets: ["enemy:back"] },
  { effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_SPEED_DOWN", targets: ["enemy:back"] },
];

/** 60%から40%へ下がる。対象の最大HPを自身の2倍にし、シールドが自身の最大HP基準だと分かるようにする。 */
const crossed = (target: string) =>
  hitPointReduced({ source: "enemy:front", target, damage: 4000, hpBefore: 12000 });
const PS2_BOARD: BoardOverrides = {
  subject: { position: { column: "CENTER", row: "BACK" } },
  allies: [
    {
      id: "ally:front",
      position: { column: "CENTER", row: "FRONT" },
      combatStats: { maximumHp: 20000 },
    },
    {
      id: "ally:back",
      position: { column: "LEFT", row: "BACK" },
      combatStats: { maximumHp: 20000 },
    },
    {
      id: "ally:diagonal",
      position: { column: "LEFT", row: "FRONT" },
      combatStats: { maximumHp: 20000 },
    },
  ],
};

const ps2Expected = (target: string, buff: "DEF_UP" | "ATK_UP") => {
  const up = (unitId: string) => ({
    unitId,
    effectActionDefinitionId: `ACT_LILYA_SAINT_PS2_${buff}`,
    magnitude: 0.2,
    timeLimit: { unit: "ACTION", count: 1 },
  });
  return {
    actions: [
      { effectActionDefinitionId: "ACT_LILYA_SAINT_PS2_SHIELD", targets: [target] },
      { effectActionDefinitionId: `ACT_LILYA_SAINT_PS2_${buff}`, targets: [SUBJECT_ID] },
      { effectActionDefinitionId: `ACT_LILYA_SAINT_PS2_${buff}`, targets: [target] },
    ],
    effectsApplied: [
      up(SUBJECT_ID),
      {
        unitId: target,
        effectActionDefinitionId: "ACT_LILYA_SAINT_PS2_SHIELD",
        magnitude: 5000,
        ...SOURCE_ACTIONS(1),
      },
      up(target),
    ],
    resources: PS_RESOURCES,
  };
};

const ALLIES = [SUBJECT_ID, "ally:front", "ally:back"] as const;
/** リーリヤが後列中央のとき、隣の後列左は斜めの前列左より近い。 */
const ALLIES_FROM_BACK_ROW = [SUBJECT_ID, "ally:back", "ally:front"] as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_LILYA_SAINT_EX",
    intent:
      "味方全体のデバフを3つずつ解除する。さらに自身が1回行動を終えるまでの間、味方全体の与ダメージを7.5%増加させて（重複可）、最大HPを30%上昇させ、向けられるデバフを無効にする効果を付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_EX", actionType: "EX" },
    precedingActions: debuffs(4),
    expected: {
      actions: [
        ...ALLIES.map((unitId) => ({
          effectActionDefinitionId: "ACT_LILYA_SAINT_EX_REMOVE_DEBUFF",
          ...(unitId === "ally:front" ? {} : { resultKind: "SKIPPED" }),
          targets: [unitId],
        })),
        ...EX_ACTIONS.flatMap((effectActionDefinitionId) =>
          ALLIES.map((unitId) => ({ effectActionDefinitionId, targets: [unitId] })),
        ),
      ],
      effectsApplied: ALLIES.flatMap(EX_EFFECTS),
      effectsRemoved: removedDebuffs(3),
      // 最大HPが10000→13000へ上がる間、HP割合50%を保つ（5000→6500）。
      hpDeltas: { [SUBJECT_ID]: 1500, "ally:front": 1500, "ally:back": 1500 },
      markers: ALLIES.map((unitId) => ({ unitId, markerId: EX_MARKER, stackCount: 1 })),
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_AS1",
    intent:
      "最もHP割合の高い味方単体が前列に編成されている場合対象のEXゲージを1加算し、最もHP割合の低い味方単体のHPを威力40で回復する。さらに対象となった味方2体に対し「祝福」を付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_AS1" },
    board: FRONT_IS_HIGHEST,
    expected: {
      actions: [
        ...ALLIES_FROM_BACK_ROW.map((unitId) => removeShukufuku(unitId, false)),
        { effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_EX_GAUGE_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_HEAL", targets: ["ally:back"] },
        ...blessingActions("ally:front", "ACT_LILYA_SAINT_AS1_LINK_TO_LOWEST"),
        ...blessingActions("ally:back", "ACT_LILYA_SAINT_AS1_LINK_TO_HIGHEST"),
      ],
      // 1000×0.4 = 400
      hpDeltas: { "ally:back": 400 },
      effectsApplied: [
        ...blessingEffects("ally:front", "ACT_LILYA_SAINT_AS1_LINK_TO_LOWEST"),
        ...blessingEffects("ally:back", "ACT_LILYA_SAINT_AS1_LINK_TO_HIGHEST"),
      ],
      markers: [
        { unitId: "ally:front", markerId: SHUKUFUKU, stackCount: 1 },
        { unitId: "ally:back", markerId: SHUKUFUKU, stackCount: 1 },
      ],
      resources: [...AS_RESOURCES, { unitId: "ally:front", resource: "EX_GAUGE", delta: 1 }],
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_AS1",
    intent:
      "(後列): 最もHP割合の高い味方が後列ならEXゲージは加算しない。味方全体から「祝福」を解除してから付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_AS1" },
    board: {
      ...BACK_IS_HIGHEST,
      subject: { ...BACK_IS_HIGHEST.subject, markers: [{ markerId: SHUKUFUKU }] },
    },
    expected: {
      actions: [
        ...ALLIES_FROM_BACK_ROW.map((unitId) => removeShukufuku(unitId, unitId === SUBJECT_ID)),
        { effectActionDefinitionId: "ACT_LILYA_SAINT_AS1_HEAL", targets: ["ally:front"] },
        ...blessingActions("ally:back", "ACT_LILYA_SAINT_AS1_LINK_TO_LOWEST"),
        ...blessingActions("ally:front", "ACT_LILYA_SAINT_AS1_LINK_TO_HIGHEST"),
      ],
      hpDeltas: { "ally:front": 400 },
      effectsApplied: [
        ...blessingEffects("ally:front", "ACT_LILYA_SAINT_AS1_LINK_TO_HIGHEST"),
        ...blessingEffects("ally:back", "ACT_LILYA_SAINT_AS1_LINK_TO_LOWEST"),
      ],
      markers: [
        { unitId: "ally:front", markerId: SHUKUFUKU, stackCount: 1 },
        { unitId: "ally:back", markerId: SHUKUFUKU, stackCount: 1 },
      ],
      markersRemoved: [{ unitId: SUBJECT_ID, markerId: SHUKUFUKU, stackCount: 1 }],
      resources: AS_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_AS1",
    intent: "(不発): HPが100%未満の味方が存在しない場合、このスキルは発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_AS1" },
    board: FULL_HP_BOARD,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_AS1",
    intent: "(不発): 自身以外の味方が生存していない場合、このスキルは発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_AS1" },
    board: {
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 0 } },
      ],
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_AS2",
    intent:
      "「祝福」状態の味方を優先して味方2体にかけられているデバフを3個解除し、向けられるデバフを3個まで無効にするバフを付与する。対象が「祝福」状態だった場合、さらに1行動の間対象の会心率を10%上昇させ（重複可）、1スキルの間必中を付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_AS2" },
    board: {
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" } },
        {
          id: "ally:back",
          position: { column: "RIGHT", row: "BACK" },
          markers: [{ markerId: SHUKUFUKU }],
        },
      ],
    },
    expected: {
      actions: [
        ...["ally:back", SUBJECT_ID].map((unitId) => ({
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_REMOVE_DEBUFF",
          resultKind: "SKIPPED",
          targets: [unitId],
        })),
        ...["ally:back", SUBJECT_ID].map((unitId) => ({
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_DEBUFF_IMMUNITY",
          targets: [unitId],
        })),
        { effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_CRIT_UP", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_GUARANTEED_HIT", targets: ["ally:back"] },
      ],
      effectsApplied: [
        {
          unitId: SUBJECT_ID,
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_DEBUFF_IMMUNITY",
          magnitude: 0,
          ...SOURCE_ACTIONS(1),
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_DEBUFF_IMMUNITY",
          magnitude: 0,
          ...SOURCE_ACTIONS(1),
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_CRIT_UP",
          magnitude: 0.1,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_GUARANTEED_HIT",
          magnitude: 0,
          timeLimit: { unit: "SKILL_USE", count: 1 },
          statusKind: "GUARANTEED_HIT",
        },
      ],
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_AS2",
    intent: "(祝福なし): デバフは3個まで解除し、会心率上昇と必中は付与しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_LILYA_SAINT_AS2" },
    precedingActions: debuffs(4),
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_REMOVE_DEBUFF",
          resultKind: "SKIPPED",
          targets: [SUBJECT_ID],
        },
        { effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_REMOVE_DEBUFF", targets: ["ally:front"] },
        ...[SUBJECT_ID, "ally:front"].map((unitId) => ({
          effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_DEBUFF_IMMUNITY",
          targets: [unitId],
        })),
      ],
      effectsApplied: [SUBJECT_ID, "ally:front"].map((unitId) => ({
        unitId,
        effectActionDefinitionId: "ACT_LILYA_SAINT_AS2_DEBUFF_IMMUNITY",
        magnitude: 0,
        ...SOURCE_ACTIONS(1),
      })),
      effectsRemoved: removedDebuffs(3),
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent:
      "他の味方が敵からデバフを付与された際に発動。対象の味方単体のデバフを2つ解除し、攻撃力×50%のシールドを付与する。シールドは2回攻撃を受けると消滅する。さらに最も行動速度の高い敵単体に対し威力100でEN攻撃して1行動の間行動速度を100低下させ、与えたダメージの150%を「祝福」状態の味方に均等に分割して回復する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_LILYA_SAINT_PS1", trigger: DEBUFF_ON_ALLY },
    board: {
      ...FASTEST_IS_BACK,
      subject: { markers: [{ markerId: SHUKUFUKU }] },
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" } },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          markers: [{ markerId: SHUKUFUKU }],
        },
      ],
    },
    precedingActions: debuffs(3),
    expected: {
      actions: [
        ...PS1_ACTIONS,
        { effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_HEAL", targets: [SUBJECT_ID] },
        { effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_HEAL", targets: ["ally:back"] },
      ],
      // 攻撃 (1000-500)×1.0 = 500、回復 500×150% = 750 を2体で等分
      hpDeltas: { [SUBJECT_ID]: 375, "ally:back": 375, "enemy:back": -500 },
      effectsRemoved: removedDebuffs(2),
      effectsApplied: [PS1_SHIELD, PS1_SPEED_DOWN],
      resources: PS_RESOURCES,
      cooldowns: PS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent:
      "(祝福なし・実付与): 敵の実際のデバフ付与で発動し、「祝福」状態の味方がいなければ回復だけを省く",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS1",
      trigger: realEffectApplication({
        effectActionDefinitionId: DEBUFF,
        from: "enemy:front",
        to: "ally:front",
      }),
    },
    board: FASTEST_IS_BACK,
    expected: {
      actions: PS1_ACTIONS,
      hpDeltas: { "enemy:back": -500 },
      effectsRemoved: removedDebuffs(1),
      effectsApplied: [PS1_SHIELD, PS1_SPEED_DOWN],
      resources: PS_RESOURCES,
      cooldowns: PS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent: "(回避): 攻撃が回避されると、行動速度は下がらず回復もしない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_LILYA_SAINT_PS1", trigger: DEBUFF_ON_ALLY },
    board: {
      subject: { markers: [{ markerId: SHUKUFUKU }] },
      enemies: [
        { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
        {
          id: "enemy:back",
          position: { column: "CENTER", row: "BACK" },
          combatStats: { actionSpeed: 150 },
          state: { appliedEffects: [evasionOf("enemy:back")] },
        },
      ],
    },
    precedingActions: debuffs(1),
    expected: {
      actions: [
        PS1_ACTIONS[0]!,
        PS1_ACTIONS[1]!,
        { ...PS1_ACTIONS[2]!, resultKind: "MISSED" },
        {
          effectActionDefinitionId: "ACT_LILYA_SAINT_PS1_HEAL",
          resultKind: "SKIPPED",
          targets: [SUBJECT_ID],
        },
      ],
      effectsRemoved: removedDebuffs(1),
      effectsApplied: [PS1_SHIELD],
      resources: PS_RESOURCES,
      cooldowns: PS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent: "(不成立): 自身がデバフを付与されても発動しない（「他の味方が」に限る）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS1",
      trigger: effectApplied({
        source: "enemy:front",
        target: SUBJECT_ID,
        effectKind: "APPLY_STAT_MOD",
        categories: ["DEBUFF"],
      }),
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent: "(不成立): 味方が付けたデバフでは発動しない（「敵から」に限る）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS1",
      trigger: effectApplied({
        source: "ally:front",
        target: "ally:front",
        effectKind: "APPLY_STAT_MOD",
        categories: ["DEBUFF"],
      }),
      triggeredBy: "ally:front",
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent: "(不成立): 敵が付けたバフでは発動しない（「デバフを付与された際」に限る）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS1",
      trigger: effectApplied({
        source: "enemy:front",
        target: "ally:front",
        effectKind: "APPLY_STAT_MOD",
        categories: ["BUFF"],
      }),
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS1",
    intent: "(不成立): デバフを付与された味方が、発動の直前に倒れていれば発動しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_LILYA_SAINT_PS1", trigger: DEBUFF_ON_ALLY },
    board: {
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 0 } },
      ],
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent:
      "自身に隣接する味方のHPが50%以下になった際に発動。対象の味方単体に対し、自身が1回行動を終えるまでの間最大HP×50%分のシールドを付与する。さらに1行動の間、対象の味方が前列の場合自身と対象の防御力を20%上昇させる（重複可）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: crossed("ally:front"),
    },
    board: PS2_BOARD,
    expected: ps2Expected("ally:front", "DEF_UP"),
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent: "(後列): 対象の味方が後列の場合、自身と対象の攻撃力を20%上昇させる（重複可）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: crossed("ally:back"),
    },
    board: PS2_BOARD,
    expected: ps2Expected("ally:back", "ATK_UP"),
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent: "(契機: 継続ダメージ): 継続ダメージでちょうど50%になった場合にも発動する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: "ally:front",
        damage: 1,
        hpBefore: 10001,
      }),
    },
    board: PS2_BOARD,
    expected: ps2Expected("ally:front", "DEF_UP"),
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent: "(不成立: 位置): 斜めの味方が50%以下になっても発動しない（「自身に隣接する」に限る）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: crossed("ally:diagonal"),
    },
    board: PS2_BOARD,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent: "(不成立: 継続ダメージの位置): 継続ダメージでも、斜めの味方では発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: continuousDamageApplied({
        source: "enemy:front",
        target: "ally:diagonal",
        damage: 4000,
        hpBefore: 12000,
      }),
    },
    board: PS2_BOARD,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent: "(不成立): 既に50%以下の味方が受けたダメージでは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: hitPointReduced({
        source: "enemy:front",
        target: "ally:front",
        damage: 1000,
        hpBefore: 10000,
      }),
    },
    board: PS2_BOARD,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_LILYA_SAINT_PS2",
    intent: "(不成立): 隣接する味方がその被弾で倒れた場合は発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_LILYA_SAINT_PS2",
      trigger: hitPointReduced({
        source: "enemy:front",
        target: "ally:front",
        damage: 6000,
        hpBefore: 6000,
      }),
    },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" } },
      allies: [
        { id: "ally:front", position: { column: "CENTER", row: "FRONT" }, state: { currentHp: 0 } },
      ],
    },
    expected: { activated: false },
  },
];

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

const lilyaEffectsOf = (units: readonly BattleUnit[], id: string) =>
  unitIn(units, id)
    .appliedEffects.map((effect) => effect.effectActionDefinitionId as string)
    .filter((definitionId) => definitionId.startsWith("ACT_LILYA_SAINT_"));

const markersOf = (units: readonly BattleUnit[], id: string) =>
  unitIn(units, id).markers.grants.map((marker) => marker.markerId as string);

const blessed = (units: readonly BattleUnit[]) =>
  units
    .filter((unit) => markersOf(units, unit.battleUnitId).includes(SHUKUFUKU))
    .map((unit) => unit.battleUnitId as string);

/** 実スキル使用1回（契機にしたPSの連鎖を含む）。 */
function castSkill(
  board: ProductionBoard,
  units: readonly BattleUnit[],
  actorUnitId: string,
  skillDefinitionId: string,
  battleId: string,
) {
  const skill = board.definitions.skillDefinitions.get(createSkillDefinitionId(skillDefinitionId))!;
  const recorder = new EventRecorder(createBattleId(battleId));
  const actionType = skill.skillType === "EX" ? "EX" : "AS";
  const result = resolveSkillUse(
    unitIn(units, actorUnitId),
    skill,
    actionType,
    actionType,
    units,
    board.definitions,
    noMissNoCrit(),
    recorder,
    1,
    0,
    createActionId(`${battleId}:action:1`),
    recorder.nextResolutionScopeId(),
  );
  return {
    units: result.units,
    passives: recorder
      .getEvents()
      .filter((event) => event.eventType === "PassiveActivated")
      .map((event) => (event.payload as { skillDefinitionId: string }).skillDefinitionId),
  };
}

describe("production Catalog UNIT_LILYA_SAINT (【聖導神国の聖女】リーリヤ・オリエンス)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-LILYA-SAINT-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-LILYA-SAINT-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-LILYA-SAINT-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-LILYA-SAINT-004 [R-ACT-02]: 傷ついた味方がいればAS1、全員満タンか味方が自身だけならAS2が選ばれる", () => {
    const select = (board: BoardOverrides) =>
      selectedActiveSkill({ snapshot, unitDefinitionId: UNIT_DEFINITION_ID, board });
    expect(select({})).toBe("SKL_LILYA_SAINT_AS1");
    // 満タンでないのが自身だけでも「HPが100%未満の味方」に含む。
    expect(select({ ...FULL_HP_BOARD, subject: { state: { currentHp: 9999 } } })).toBe(
      "SKL_LILYA_SAINT_AS1",
    );
    expect(select(FULL_HP_BOARD)).toBe("SKL_LILYA_SAINT_AS2");
    expect(select({ allies: [] })).toBe("SKL_LILYA_SAINT_AS2");
  });

  it("IT-UNIT-LILYA-SAINT-005 [R-TGT-02]: AS1の2体は現在HPではなくHP割合で選び、同率ならリーリヤに近い順で、必ず別の味方になる", () => {
    const blessedOn = (overrides: BoardOverrides, battleId: string) => {
      const board = productionBoard(snapshot, UNIT_DEFINITION_ID, overrides);
      const { units } = castSkill(board, board.units, SUBJECT_ID, "SKL_LILYA_SAINT_AS1", battleId);
      return units
        .flatMap((unit) =>
          unit.appliedEffects
            .map((effect) => effect.effectActionDefinitionId as string)
            .filter((id) => id.includes("_LINK_TO_"))
            .map((id) => [id.endsWith("LOWEST") ? "highest" : "lowest", unit.battleUnitId]),
        )
        .sort();
    };
    expect(blessedOn(RATIO_DIFFERS_FROM_HP, "B_LILYA_RATIO")).toEqual([
      ["highest", "ally:front"],
      ["lowest", "ally:back"],
    ]);
    // 全員50%。最も近いのは距離0の自身、残りの中では隣の味方が距離2の味方より近い。
    expect(
      blessedOn(
        {
          subject: { position: { column: "LEFT", row: "BACK" } },
          allies: [
            { id: "ally:far", position: { column: "RIGHT", row: "BACK" } },
            { id: "ally:near", position: { column: "CENTER", row: "BACK" } },
          ],
        },
        "B_LILYA_TIE",
      ),
    ).toEqual([
      ["highest", SUBJECT_ID],
      ["lowest", "ally:near"],
    ]);
  });

  it("IT-UNIT-LILYA-SAINT-006 [R-LNK-01, R-EFF-09]: 「祝福」の2体は受けたダメージの30%を互いに転送し、AS1を使い直すと古い「祝福」は消えて新しい2体に付く", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_IS_HIGHEST);
    const first = castSkill(
      board,
      board.units,
      SUBJECT_ID,
      "SKL_LILYA_SAINT_AS1",
      "B_LILYA_FIRST",
    ).units;
    expect(blessed(first)).toEqual(["ally:front", "ally:back"]);

    for (const [target, partner] of [
      ["ally:front", "ally:back"],
      ["ally:back", "ally:front"],
    ] as const) {
      const hit = observeDamageProbe({
        units: first,
        attackerUnitId: "enemy:front",
        targetUnitId: target,
        power: 1,
        battleId: `B_LILYA_LINK_${target}`,
      });
      // 防御力500→600、軽減15%: (1000-600)×0.85 = 340。30%の102を相手へ渡し、238を自身が受ける。
      expect(hit.hpDeltas).toEqual({ [target]: -238, [partner]: -102 });
    }

    const swapped = first.map((unit) =>
      unit.battleUnitId === SUBJECT_ID
        ? { ...unit, currentHp: 10000 }
        : unit.battleUnitId === "ally:front"
          ? { ...unit, currentHp: 5000 }
          : unit,
    );
    const second = castSkill(
      board,
      swapped,
      SUBJECT_ID,
      "SKL_LILYA_SAINT_AS1",
      "B_LILYA_SECOND",
    ).units;
    expect(blessed(second)).toEqual([SUBJECT_ID, "ally:back"]);
    expect(lilyaEffectsOf(second, "ally:front")).toEqual([]);
    // 付け直した分だけを持ち、前回の分は残らない。
    expect(lilyaEffectsOf(second, "ally:back")).toHaveLength(5);
    expect(unitIn(second, "ally:front").combatStats.attack).toBe(1000);
  });

  it("IT-UNIT-LILYA-SAINT-007 [R-EFF-04, R-EFF-09]: EXの3効果はリーリヤの次の行動の終了時に、「祝福」は2回目の行動の終了時に、対象の行動では減らずに消える", () => {
    const expiryAfter = (skillDefinitionId: string, battleId: string, sourceActions: number) => {
      const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_IS_HIGHEST);
      const { units } = castSkill(board, board.units, SUBJECT_ID, skillDefinitionId, battleId);
      return observeEffectExpiry({
        units,
        definitions: board.definitions,
        steps: [
          { kind: "ACTION_END", actor: "ally:front" },
          ...Array.from({ length: sourceActions }, () => ({
            kind: "ACTION_END" as const,
            actor: SUBJECT_ID,
          })),
        ],
        watchMarkers: ["ally:front"],
        battleId: `${battleId}_EXPIRY`,
      });
    };

    const ex = expiryAfter("SKL_LILYA_SAINT_EX", "B_LILYA_EX", 1);
    expect(ex.steps[0]!.markers).toEqual({ [`ally:front/${EX_MARKER}`]: 1 });
    expect(Object.values(ex.steps[0]!.remaining)).toEqual(new Array(9).fill(1));
    expect(ex.steps[1]!.remaining).toEqual({});
    expect(ex.steps[1]!.markers).toEqual({});
    expect(unitIn(ex.units, "ally:front").combatStats.maximumHp).toBe(10000);

    const blessing = expiryAfter("SKL_LILYA_SAINT_AS1", "B_LILYA_AS1", 2);
    expect(Object.values(blessing.steps[0]!.remaining)).toEqual(new Array(10).fill(2));
    expect(Object.values(blessing.steps[1]!.remaining)).toEqual(new Array(10).fill(1));
    expect(blessing.steps[1]!.markers).toEqual({ [`ally:front/${SHUKUFUKU}`]: 1 });
    expect(blessing.steps[2]!.remaining).toEqual({});
    expect(blessing.steps[2]!.markers).toEqual({});
    expect(unitIn(blessing.units, "ally:front").combatStats.attack).toBe(1000);
  });

  it("IT-UNIT-LILYA-SAINT-008 [R-EFF-10]: リーリヤが実攻撃で倒れると、EXの3効果・「祝福」・PS2のシールドは消え、期限だけを持つPS2の能力上昇は残る", () => {
    // 威力63.6: (1000-500)×0.636 = 318。リーリヤのHP100は残らない。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 100 } },
      allies: [
        {
          id: "ally:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 9000 },
        },
      ],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          unitDefinitionId: ATTACKER_UNIT_ID,
        },
      ],
    });
    const lethal = (units: readonly BattleUnit[], battleId: string) => {
      const frail = units.map((unit) =>
        unit.battleUnitId === SUBJECT_ID ? { ...unit, currentHp: 1 } : unit,
      );
      const after = castSkill(board, frail, "enemy:front", ATTACKER_AS2, battleId).units;
      expect(unitIn(after, SUBJECT_ID).currentHp).toBe(0);
      return after;
    };

    for (const skillDefinitionId of ["SKL_LILYA_SAINT_EX", "SKL_LILYA_SAINT_AS1"]) {
      const held = castSkill(
        board,
        board.units,
        SUBJECT_ID,
        skillDefinitionId,
        `B_${skillDefinitionId}`,
      ).units;
      expect(markersOf(held, "ally:front")).toHaveLength(1);
      const after = lethal(held, `B_${skillDefinitionId}_DEFEAT`);
      expect(lilyaEffectsOf(after, "ally:front")).toEqual([]);
      expect(markersOf(after, "ally:front")).toEqual([]);
    }

    const shielded = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_LILYA_SAINT_PS2_SHIELD", target: "ALLY" },
      { effectActionDefinitionId: "ACT_LILYA_SAINT_PS2_DEF_UP", target: "ALLY" },
    ]);
    expect(lilyaEffectsOf(shielded, "ally:front")).toHaveLength(2);
    expect(lilyaEffectsOf(lethal(shielded, "B_LILYA_SHIELD_DEFEAT"), "ally:front")).toEqual([
      "ACT_LILYA_SAINT_PS2_DEF_UP",
    ]);
  });

  it("IT-UNIT-LILYA-SAINT-009 [R-EFF-09]: 「祝福」とその効果は敵のバフ解除では消えず、PS2の能力上昇は消える", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, FRONT_IS_HIGHEST);
    const { units } = castSkill(
      board,
      board.units,
      SUBJECT_ID,
      "SKL_LILYA_SAINT_AS1",
      "B_LILYA_DISPEL",
    );
    // 前提アクションの`ALLY`は既定順の先頭（リーリヤに近い後列左）へ解決する。
    const after = applyPrecedingActions({ ...board, units }, [
      { effectActionDefinitionId: "ACT_LILYA_SAINT_PS2_ATK_UP", target: "ALLY" },
      { effectActionDefinitionId: BUFF_REMOVAL, target: "ALLY" },
    ]);
    expect(blessed(after)).toEqual(["ally:front", "ally:back"]);
    expect(lilyaEffectsOf(after, "ally:back")).toEqual(
      blessingEffects("ally:back", "ACT_LILYA_SAINT_AS1_LINK_TO_HIGHEST").map(
        (effect) => effect.effectActionDefinitionId,
      ),
    );
  });

  it("IT-UNIT-LILYA-SAINT-010 [R-PS-01, R-TGT-04]: 敵の実攻撃で隣接する味方のHPが50%を下回るとPS2が発動し、その味方だけがシールドを得る", () => {
    // 全員が (1000-500)×0.636 = 318 を受ける。隣接する前列中央と、斜めの前列左がともに50%を下回る。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 8000 } },
      allies: [
        {
          id: "ally:diagonal",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: 5200 },
        },
        {
          id: "ally:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 5200 },
        },
      ],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          unitDefinitionId: ATTACKER_UNIT_ID,
        },
      ],
    });
    const { units, passives } = castSkill(
      board,
      board.units,
      "enemy:front",
      ATTACKER_AS2,
      "B_LILYA_PS2_CHAIN",
    );
    expect(passives).toEqual(["SKL_LILYA_SAINT_PS2"]);
    expect(unitIn(units, "ally:front").currentHp).toBe(4882);
    expect(lilyaEffectsOf(units, "ally:front")).toEqual([
      "ACT_LILYA_SAINT_PS2_SHIELD",
      "ACT_LILYA_SAINT_PS2_DEF_UP",
    ]);
    expect(lilyaEffectsOf(units, SUBJECT_ID)).toEqual(["ACT_LILYA_SAINT_PS2_DEF_UP"]);
    expect(lilyaEffectsOf(units, "ally:diagonal")).toEqual([]);
  });
});
