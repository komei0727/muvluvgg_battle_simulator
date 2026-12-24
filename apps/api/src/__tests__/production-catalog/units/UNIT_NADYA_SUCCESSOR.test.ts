import { describe, expect, it } from "vitest";
import type { BattleDomainEvent } from "../../../domain/battle/events/domain-event.js";
import type { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import {
  createRuntimeCounterId,
  createSkillDefinitionId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import type { DamageType } from "../../../domain/catalog/definitions/catalog-enums.js";
import { loadProductionSnapshot, unitFrom } from "../../../testing/fixtures/index.js";
import { observeClassificationTrigger } from "../../../testing/production-unit/effect-application.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import { observeLifecycleDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import {
  BOARD_COMBAT_STATS,
  PRODUCTION_CATALOG_DIR,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  type BoardUnitSpec,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  effectApplied,
  passiveActivated,
} from "../../../testing/production-unit/trigger-events.js";
import { openPassiveChain } from "../../../testing/production-unit/passive-activation.js";

/**
 * `UNIT_NADYA_SUCCESSOR`(【輝ける次代の娘】ナージャ・ヴォルコワ)のユニット単位
 * production結合テスト(`12_テスト戦略.md`「ユニット効果軸」)。
 *
 * 単位は**スキル使用1回**。実 `catalog/` の未改変定義を実経路へ通し、下表が
 * 「発動したか」「誰が対象になったか」「どの分岐の腕が選ばれたか」「何が起きたか」
 * を1行ずつ宣言する。`intent` は原文の該当句で、`raw/` がCIに存在しない以上、
 * 転記が正しいかをレビューできる唯一の接点になる。
 */

const UNIT_DEFINITION_ID = "UNIT_NADYA_SUCCESSOR";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

/**
 * 4種の「ドルズィヤ」と、raw原文が書く追加ダメージの倍率
 * （Ⅳ(EX)・Ⅰ(AS1)が攻撃力×23.4%、Ⅱ(PS1)が31.2%、Ⅲ(PS2)が42.4%）。
 */
const SUBUNIT_MULTIPLIERS = [
  { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_SUBUNIT", skillMultiplier: 0.234 },
  { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT", skillMultiplier: 0.234 },
  { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS1_SUBUNIT", skillMultiplier: 0.312 },
  { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_SUBUNIT", skillMultiplier: 0.424 },
] as const;

/** ヒットごとの `DamageCalculated`。追加ダメージは自分の定義IDで1件ずつ現れる。 */
function damageCalculationsOf(recorder: EventRecorder) {
  return recorder
    .getEvents()
    .filter(
      (event): event is Extract<BattleDomainEvent, { eventType: "DamageCalculated" }> =>
        event.eventType === "DamageCalculated",
    )
    .map((event) => ({
      effectActionDefinitionId: String(event.payload.effectActionDefinitionId),
      damageType: event.payload.damageType,
      skillPower: event.payload.skillPower,
      finalDamage: event.payload.finalDamage,
    }));
}

const TRAINING = "MARKER_NADYA_SUCCESSOR_TRAINING";
const MARK = "MARKER_NADYA_SUCCESSOR_MARK";

/** 攻撃力が1体だけ高い敵陣。EXの `HIGHEST_ATTACK` の判別用。 */
const ENEMY_WITH_HIGHEST_ATTACK: readonly BoardUnitSpec[] = [
  { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
  { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
  {
    id: "enemy:back",
    position: { column: "CENTER", row: "BACK" },
    state: { combatStats: { ...BOARD_COMBAT_STATS, attack: 2000 } },
  },
];

/** 行動速度が1体だけ速い敵陣。AS1の `FASTEST` の判別用。 */
const ENEMY_WITH_FASTEST: readonly BoardUnitSpec[] = [
  { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
  { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
  {
    id: "enemy:back",
    position: { column: "CENTER", row: "BACK" },
    state: { combatStats: { ...BOARD_COMBAT_STATS, actionSpeed: 200 } },
  },
];

/**
 * 最速が既定対象（敵前列中央）と一致する敵陣。前提アクションの適用先（`ENEMY` は
 * `count: 1` + `DEFAULT`）とAS1の対象を同じ敵へ揃えるために使う。
 */
const ENEMY_FRONT_FASTEST: readonly BoardUnitSpec[] = [
  {
    id: "enemy:front",
    position: { column: "CENTER", row: "FRONT" },
    state: { combatStats: { ...BOARD_COMBAT_STATS, actionSpeed: 200 } },
  },
  { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
  { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
];

/** 「研鑽」を3つ持ち、最速が既定対象と一致する盤面。AS1のBRANCH成立側を作る。 */
const SUBJECT_WITH_THREE_TRAINING = {
  subject: { markers: [{ markerId: TRAINING, stackCount: 3 }] },
  enemies: ENEMY_FRONT_FASTEST,
};

/** PS3は「パッシブスキル3回目の使用」でだけ発動する。counterを2に置いて次を3回目にする。 */
const PS3_COUNTER_AT_TWO = {
  subject: {
    state: {
      skillCounters: {
        [createSkillDefinitionId("SKL_NADYA_SUCCESSOR_PS3")]: {
          [createRuntimeCounterId("SKL_NADYA_SUCCESSOR_PS3_TRIGGER_COUNT")]: { value: 2, carry: 0 },
        },
      },
    },
  },
};

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_EX",
    intent:
      "攻撃力が最も高い敵単体に威力148.4で攻撃し、1行動の気絶を付与する。さらに自身に対し「研鑽」を1つと、2行動の間、自身の最大HP×25%のHPを持ち、攻撃時に攻撃力×23.4%のダメージを追加するサブユニット「ドルズィヤⅣ」を付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_NADYA_SUCCESSOR_EX" },
    board: { enemies: ENEMY_WITH_HIGHEST_ATTACK },
    expected: {
      // EXが付与した気絶そのものがPS2（「敵に気絶が付与された際に発動」）の契機に
      // なるため、同じ行動の中でPS2が実際に走る。R-ATM-01により、その候補は気絶の
      // 付与時点で検出されるがEXの全効果が解決してから発動する。
      actions: [
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_DAMAGE", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_STUN", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_TRAINING_MARK",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_SUBUNIT", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_DAMAGE", targets: ["enemy:back"] },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_TRAINING_MARK",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_SUBUNIT", targets: ["ally:subject"] },
      ],
      // EX本体742（威力148.4%）とPS2の攻撃の合計。R-ATM-01でPS2がEXの効果処理の
      // 後になったため、PS2の攻撃はEXが先に付与した「研鑽」とサブユニット
      // （攻撃時追加ダメージ、R-SUB-02）が乗った状態で解決する。
      hpDeltas: { "enemy:back": -1366 },
      effectsApplied: [
        {
          unitId: "ally:subject",
          // サブユニットの耐久力は付与時の最大HP10000の25%。
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_SUBUNIT",
          magnitude: 2500,
          timeLimit: { unit: "ACTION", count: 2 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_SUBUNIT",
          magnitude: 2500,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_EX_STUN",
          magnitude: 0,
          timeLimit: { unit: "ACTION", count: 1 },
          statusKind: "STUN",
        },
      ],
      // 「研鑽」はPS2の1つとEXの1つで2つになる。
      markers: [{ unitId: "ally:subject", markerId: TRAINING, stackCount: 2 }],
      // PS2の発動分。EX自身はEXゲージを全量消費する（この盤面では0のため差分なし）。
      resources: [
        { unitId: "ally:subject", resource: "PP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_AS1",
    intent:
      "最も行動速度が速い敵単体に威力85.8で攻撃し、行動速度を15低下させ(重複可)、「メトカ」を1つ付与する。さらに自身に対し1行動の間、自身の最大HP×25%のHPを持ち、攻撃時に攻撃力×23.4%のダメージを追加するサブユニット「ドルズィヤⅠ」を付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_NADYA_SUCCESSOR_AS1" },
    board: { enemies: ENEMY_WITH_FASTEST },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_DAMAGE", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_MARK", targets: ["enemy:back"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT", targets: ["ally:subject"] },
      ],
      hpDeltas: { "enemy:back": -429 },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT",
          magnitude: 2500,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:back",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN",
          magnitude: -15,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      markers: [{ unitId: "enemy:back", markerId: MARK, stackCount: 1 }],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_AS1",
    intent:
      "対象に「メトカ」が付与されていた場合、1行動の間与ダメージを20%減少させるデバフを付与する(重複可)",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_NADYA_SUCCESSOR_AS1" },
    board: { enemies: ENEMY_FRONT_FASTEST },
    // 「メトカ」は実 production 定義（AS1自身が配るマーカー）で用意する。
    precedingActions: [
      { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_MARK", target: "ENEMY" },
    ],
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_DAMAGE", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_DMG_DOWN_DEBUFF",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_MARK", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT", targets: ["ally:subject"] },
      ],
      hpDeltas: { "enemy:front": -429 },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT",
          magnitude: 2500,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN",
          magnitude: -15,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_DMG_DOWN_DEBUFF",
          magnitude: -0.2,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
      // 前提で1つ載っているため、この使用の分と合わせて2つになる。
      markers: [{ unitId: "enemy:front", markerId: MARK, stackCount: 2 }],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_AS1",
    intent:
      "自身が所持している「研鑽」が3つ以上だった場合、この攻撃のダメージは50%増加し、攻撃後付与されている「研鑽」を全て解除する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_NADYA_SUCCESSOR_AS1" },
    board: SUBJECT_WITH_THREE_TRAINING,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_DAMAGE_BOOSTED",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_MARK", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_CLEAR_TRAINING",
          targets: ["ally:subject"],
        },
      ],
      // 基礎429（威力85.8%）に与ダメージ+50%が乗って643（切り捨て）。
      hpDeltas: { "enemy:front": -643 },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SUBUNIT",
          magnitude: 2500,
          timeLimit: { unit: "ACTION", count: 1 },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN",
          magnitude: -15,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      // 増えるのは敵へ入った「メトカ」だけで、自身の「研鑽」3つは保持ごと無くなる。
      markers: [{ unitId: "enemy:front", markerId: MARK, stackCount: 1 }],
      markersRemoved: [{ unitId: "ally:subject", markerId: TRAINING, stackCount: 3 }],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1",
    intent:
      "自身に状態異常が付与された際に発動。自身に対し「研鑽」を1つと、1行動の間、自身の最大HP×35%のHPを持ち、攻撃時に攻撃力×31.2%のダメージを追加するサブユニット「ドルズィヤⅡ」を付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1",
      // 契機の状態異常は炎上（`APPLY_CONTINUOUS_DAMAGE`）にする。気絶・凍結を
      // 使うと実戦闘では所有者自身がその状態になるため、R-STS-02/R-STS-03により
      // 発動直前の再確認で必ず捨てられる（`IT-UNIT-NADYA-SUCCESSOR-005` が実経路で
      // その帰結を固定する）。この行が見たいのは発動後に何が起きるかである。
      trigger: effectApplied({
        source: "enemy:front",
        target: "ally:subject",
        effectKind: "APPLY_CONTINUOUS_DAMAGE",
        continuousDamageKind: "BURN",
        categories: ["DEBUFF", "STATUS"],
      }),
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS1_TRAINING_MARK",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS1_SUBUNIT", targets: ["ally:subject"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS1_SUBUNIT",
          magnitude: 3500,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
      markers: [{ unitId: "ally:subject", markerId: TRAINING, stackCount: 1 }],
      resources: [
        { unitId: "ally:subject", resource: "PP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1",
    intent: "(不成立): 他の味方への状態異常付与では発動しない(「自身に」付与された場合に限る)",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1",
      trigger: effectApplied({
        source: "enemy:front",
        target: "ally:front",
        effectKind: "APPLY_CONTINUOUS_DAMAGE",
        continuousDamageKind: "BURN",
        categories: ["DEBUFF", "STATUS"],
      }),
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS2",
    intent:
      "敵に気絶が付与された際に発動。付与された敵単体に威力78で攻撃する。さらに自身に対し「研鑽」1つと、1行動の間、自身の最大HP×25%のHPを持ち、攻撃時に攻撃力×42.4%のダメージを追加するサブユニット「ドルズィヤⅢ」を付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS2",
      trigger: effectApplied({
        source: "ally:subject",
        target: "enemy:left",
        effectKind: "APPLY_STATUS",
        categories: ["DEBUFF", "STATUS"],
        statusKind: "STUN",
      }),
      triggeredBy: "ally:subject",
    },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_DAMAGE", targets: ["enemy:left"] },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_TRAINING_MARK",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_SUBUNIT", targets: ["ally:subject"] },
      ],
      hpDeltas: { "enemy:left": -390 },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS2_SUBUNIT",
          magnitude: 2500,
          timeLimit: { unit: "ACTION", count: 1 },
        },
      ],
      markers: [{ unitId: "ally:subject", markerId: TRAINING, stackCount: 1 }],
      resources: [
        { unitId: "ally:subject", resource: "PP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS2",
    intent: "(不成立): 気絶以外の状態異常が敵へ付与されても発動しない(「気絶が」に限る)",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS2",
      trigger: effectApplied({
        source: "ally:subject",
        target: "enemy:left",
        effectKind: "APPLY_STATUS",
        categories: ["DEBUFF", "STATUS"],
        statusKind: "FREEZE",
      }),
      triggeredBy: "ally:subject",
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS3",
    intent:
      "自身がパッシブスキルを3回使用するたびに発動。自身の攻撃力を7.5%、会心ダメージを7.5%上昇させる(重複可)。さらに味方全体の行動速度を30上昇させる(重複可)",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS3",
      trigger: passiveActivated({
        actor: "ally:subject",
        skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1",
      }),
      triggeredBy: "ally:subject",
    },
    board: PS3_COUNTER_AT_TWO,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_ATK_UP", targets: ["ally:subject"] },
        {
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_CRIT_DMG_UP",
          targets: ["ally:subject"],
        },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_SPEED_UP", targets: ["ally:subject"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_SPEED_UP", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_SPEED_UP", targets: ["ally:back"] },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_ATK_UP",
          magnitude: 0.075,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_CRIT_DMG_UP",
          magnitude: 0.075,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_SPEED_UP",
          magnitude: 30,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_SPEED_UP",
          magnitude: 30,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_NADYA_SUCCESSOR_PS3_SPEED_UP",
          magnitude: 30,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: [
        { unitId: "ally:subject", resource: "PP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS3",
    intent: "(不成立): 1回目・2回目のパッシブ発動では発動しない(「3回使用するたび」に限る)",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS3",
      trigger: passiveActivated({
        actor: "ally:subject",
        skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1",
      }),
      triggeredBy: "ally:subject",
    },
    expected: { activated: false },
  },
];

describe("production Catalog UNIT_NADYA_SUCCESSOR (【輝ける次代の娘】ナージャ・ヴォルコワ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-NADYA-SUCCESSOR-001: $skillDefinitionId — $intent",
    ({ use, board, precedingActions, random, expected }) => {
      expect(
        observeSkillUse({
          snapshot,
          unitDefinitionId: UNIT_DEFINITION_ID,
          use,
          ...(board === undefined ? {} : { board }),
          ...(precedingActions === undefined ? {} : { precedingActions }),
          ...(random === undefined ? {} : { random: random() }),
        }),
      ).toEqual(expected);
    },
  );

  it("IT-UNIT-NADYA-SUCCESSOR-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-NADYA-SUCCESSOR-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
    resetExecutedActionIds();
    for (const { use, board, precedingActions, random } of BEHAVIOURS) {
      observeSkillUse({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        use,
        ...(board === undefined ? {} : { board }),
        ...(precedingActions === undefined ? {} : { precedingActions }),
        ...(random === undefined ? {} : { random: random() }),
      });
    }
    expect(
      unexecutedEffectActionIds(
        unitEffectActionClosure(snapshot, UNIT_DEFINITION_ID),
        collectedExecutedActionIds(),
      ),
    ).toEqual([]);
  });

  it("IT-UNIT-NADYA-SUCCESSOR-004 [R-SUB-02] (R-SUB-02): 4種の「ドルズィヤ」はどれもダメージタイプを宣言しないため、追加ダメージは**契機になった攻撃のタイプを引き継ぐ**。保持している数だけ1ヒットずつ、それぞれ自分の倍率で加わる", () => {
    // `-001` の各行は付与そのもの（耐久力と存続期間 — EXが2行動、AS1/PS1/PS2が
    // 1行動）までを固定する。追加ダメージは**以後の自分の攻撃**に属し、しかも
    // 「引き継ぐ」かどうかはタイプの違う2発を撃たないと「常に物理」と区別できない。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const armed = applyPrecedingActions(
      board,
      SUBUNIT_MULTIPLIERS.map(({ effectActionDefinitionId }) => ({
        effectActionDefinitionId,
        target: "SELF" as const,
      })),
    );
    const strike = (damageType: DamageType) =>
      damageCalculationsOf(
        observeLifecycleDamageProbe({
          definitions: board.definitions,
          units: armed,
          attackerUnitId: "ally:subject",
          targetUnitId: "enemy:front",
          power: 1,
          damageType,
          battleId: `B_NADYA_SUBUNIT_${damageType}`,
        }).recorder,
      );

    // 契機の一撃（攻撃力1000 - 防御力500 = 500）に続いて、保持順に4件の追加ヒット。
    // 各追加ダメージ = 付与者の付与時攻撃力1000 × 倍率（所持者の攻撃力1000 ≥ 対象の
    // 防御力500 のため防御による減衰なし、R-SUB-02）。
    const additional = SUBUNIT_MULTIPLIERS.map(({ effectActionDefinitionId, skillMultiplier }) => ({
      effectActionDefinitionId,
      skillPower: 1000 * skillMultiplier,
      finalDamage: Math.floor(1000 * skillMultiplier),
    }));
    expect(strike("PHYSICAL")).toEqual([
      {
        effectActionDefinitionId: "ACT_TEST_DAMAGE_PROBE",
        damageType: "PHYSICAL",
        skillPower: 1,
        finalDamage: 500,
      },
      ...additional.map((entry) => ({ ...entry, damageType: "PHYSICAL" })),
    ]);
    // 同じ保持のまま契機だけをENへ変えると、追加ダメージも揃ってENになる。
    expect(strike("EN")).toEqual([
      {
        effectActionDefinitionId: "ACT_TEST_DAMAGE_PROBE",
        damageType: "EN",
        skillPower: 1,
        finalDamage: 500,
      },
      ...additional.map((entry) => ({ ...entry, damageType: "EN" })),
    ]);
  });

  it("IT-UNIT-NADYA-SUCCESSOR-005 [R-PS-01] (R-PS-01/R-STS-01/R-STS-02): PS1の「自身に状態異常」とPS2の「敵に気絶」は実 resolver が載せた分類・`statusKind` と帰属で分かれるが、自身への**気絶**はR-STS-02がPS1を発動直前に捨てるため炎上でしか成立しない", () => {
    // `-001` のPS1／PS2行が使う契機イベントはハーネスが組み立てたもので、payload の
    // `categories`／`statusKind` はテスト側の宣言でしかない。**実装がその効果を
    // どう分類したか**と、**その効果を実際に保持した所有者がPSを撃てるか**は、
    // 実 resolver に付与させたこの経路にしか現れない。
    //
    // ナージャは炎上を配らないため、状態異常のもう一方の系統だけ供給元を併読する。
    const withBurnSupplier = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
      UNIT_DEFINITION_ID,
      "UNIT_FEE_ACTOR",
    ]);
    const board = productionBoard(withBurnSupplier, UNIT_DEFINITION_ID);
    const trigger = (effectActionDefinitionId: string, from: string, to: string) =>
      observeClassificationTrigger({
        definitions: board.definitions,
        units: board.units,
        effectActionDefinitionId,
        from,
        to,
        battleId: `B_NADYA_CLASSIFY_${effectActionDefinitionId}_${to}`,
      });

    const stunClassification = {
      effectKind: "APPLY_STATUS",
      categories: ["DEBUFF", "STATUS"],
      statusKind: "STUN",
    };
    // 敵への気絶はPS2（`targetSelector: ENEMY` ＋ `statusKind: STUN`）だけを呼ぶ。
    expect(trigger("ACT_NADYA_SUCCESSOR_EX_STUN", "ally:subject", "enemy:front")).toEqual({
      classification: stunClassification,
      activated: ["SKL_NADYA_SUCCESSOR_PS2"],
    });
    // 自身への気絶は分類上PS1の契機を満たすが、その気絶を受けたのはPS1の所有者
    // 自身なので、R-STS-02「気絶中はAS・PS・EXを新たに使用できない」により発動
    // 直前の再確認（R-PS-04）で捨てられる。凍結（R-STS-03）も同じ帰結になる。
    expect(trigger("ACT_NADYA_SUCCESSOR_EX_STUN", "enemy:front", "ally:subject")).toEqual({
      classification: stunClassification,
      activated: [],
    });
    // 行動を止めない状態異常（炎上）でなら、同じ `targetSelector: SELF` ＋ `STATUS`
    // でPS1が実際に発動する。
    expect(trigger("ACT_FEE_ACTOR_EX_BURN", "enemy:front", "ally:subject")).toEqual({
      classification: { effectKind: "APPLY_CONTINUOUS_DAMAGE", categories: ["DEBUFF", "STATUS"] },
      activated: ["SKL_NADYA_SUCCESSOR_PS1"],
    });
    // 自身へのデバフは状態異常ではないためPS1を呼ばない（`STATUS` はデバフより狭い）。
    expect(trigger("ACT_NADYA_SUCCESSOR_AS1_SPEED_DOWN", "enemy:front", "ally:subject")).toEqual({
      classification: { effectKind: "APPLY_STAT_MOD", categories: ["DEBUFF"] },
      activated: [],
    });
  });

  it("IT-UNIT-NADYA-SUCCESSOR-006 [R-EFF-11, R-PS-01]: PS3は自身の発動を数えず、他のPSを3回使うたびに発動し、効果の終了後にカウンターを0へ戻す（SR-357）", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const counterId = createRuntimeCounterId("SKL_NADYA_SUCCESSOR_PS3_TRIGGER_COUNT");
    const ps3Id = createSkillDefinitionId("SKL_NADYA_SUCCESSOR_PS3");
    let units = board.units;
    const ps3Fired: boolean[] = [];
    const counterAfter: number[] = [];
    // 他のPS（PS1）の発動を6回続け、1回ごとにPS3が発動したかとカウンターの値を記録する。
    for (let use = 1; use <= 6; use += 1) {
      const chain = openPassiveChain({
        definitions: board.definitions,
        actorUnitId: "ally:subject",
        battleId: `B_NADYA_PS3_CYCLE_${use}`,
      });
      units = chain.fire(
        passiveActivated({ actor: "ally:subject", skillDefinitionId: "SKL_NADYA_SUCCESSOR_PS1" }),
        units,
      );
      ps3Fired.push(
        chain
          .eventsOfType("PassiveActivated")
          .some((event) => event.payload.skillDefinitionId === ps3Id),
      );
      const subject = units.find((unit) => unit.battleUnitId === board.subject.battleUnitId)!;
      counterAfter.push(subject.skillCounters?.[ps3Id]?.[counterId]?.value ?? 0);
    }

    expect(ps3Fired).toEqual([false, false, true, false, false, true]);
    expect(counterAfter).toEqual([1, 2, 0, 1, 2, 0]);
  });
});
