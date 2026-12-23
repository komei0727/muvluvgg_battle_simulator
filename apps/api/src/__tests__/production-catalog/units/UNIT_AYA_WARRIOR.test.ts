import { describe, expect, it } from "vitest";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { resolveSkillUse } from "../../../domain/battle/resolution/action-skill-use-resolver.js";
import { createSkillDefinitionId } from "../../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId } from "../../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
import { observeLifecycleDamageProbe } from "../../../testing/production-unit/damage-probe.js";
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
  type ProductionBoard,
  type PrecedingAction,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import {
  realDamage,
  skillUseCompleted,
  unitBeingAttacked,
} from "../../../testing/production-unit/trigger-events.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";

/**
 * `UNIT_AYA_WARRIOR`（【辺境軍国の武人】アヤ・モノヴェ）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」、Issue #976）。
 *
 * 「武心」はPS1が自身へ付ける解除不可のMarkerで、同時に付けるシールドを親として連動する
 * （R-EFF-09）。PS2は武心を持つときだけ、PS3は持たないときだけ発動する。
 */

const UNIT_DEFINITION_ID = "UNIT_AYA_WARRIOR";
const BUSHIN = "MARKER_AYA_WARRIOR_BUSHIN";

/** 攻撃してくる敵が持つ与ダメージ+50%バフ（期限なし、解除可）。PS1で解除される。 */
const DAMAGE_UP_UNIT_ID = "UNIT_LILY_HERO";
const DAMAGE_UP = "ACT_LILY_HERO_EX_DAMAGE_UP";
/** 次の攻撃で消費する与ダメージ+50%バフ。消費型もPS1で解除される。 */
const NEXT_DAMAGE_UP_UNIT_ID = "UNIT_SAYA_LONGING";
const NEXT_DAMAGE_UP = "ACT_SAYA_LONGING_PS1_DMG_UP";
/** 攻撃力+18%バフ。与ダメージバフではないためPS1では残る。 */
const ATTACK_UP_UNIT_ID = "UNIT_NOEL_RUMBLE";
const ATTACK_UP = "ACT_NOEL_RUMBLE_PS1_ATK_UP";
/** 実Catalogのシールド解除（`UNIT_YUI_HEIR` EX）。武心が連動して消えるかを見る。 */
const SHIELD_REMOVER_UNIT_ID = "UNIT_YUI_HEIR";
const SHIELD_REMOVAL = "ACT_YUI_HEIR_EX_REMOVE_SHIELD";
/** 他の味方への攻撃を肩代わりし、受けたダメージの75%を反射する（`SKL_LUNA_HUNGRY_PS1`）。 */
const REFLECTOR_UNIT_ID = "UNIT_LUNA_HUNGRY";
const REFLECTOR_PASSIVE = "SKL_LUNA_HUNGRY_PS1";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  DAMAGE_UP_UNIT_ID,
  NEXT_DAMAGE_UP_UNIT_ID,
  ATTACK_UP_UNIT_ID,
  SHIELD_REMOVER_UNIT_ID,
  REFLECTOR_UNIT_ID,
]);

/** PS1が付けるシールドと武心（同じスキル使用で付与した親子）。 */
const WITH_BUSHIN: readonly PrecedingAction[] = [
  { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_SHIELD", target: "SELF" },
  { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_BUSHIN", target: "SELF", withPrevious: true },
];

/** 攻撃してくる敵（敵単体の前提アクションは `enemy:front` へ付く）が持つバフ。 */
const ATTACKER_BUFFS: readonly PrecedingAction[] = [
  { effectActionDefinitionId: DAMAGE_UP, target: "ENEMY" },
  { effectActionDefinitionId: ATTACK_UP, target: "ENEMY" },
  { effectActionDefinitionId: NEXT_DAMAGE_UP, target: "ENEMY" },
];

const ALWAYS_CRITICAL: BoardOverrides = { combatStats: { criticalRate: 1 } };

function critical(): SequenceRandomSource {
  return new SequenceRandomSource(new Array<number>(64).fill(0));
}

/** 左列2体・中央列1体・右列1体。EXの通常威力（左）と単体時威力（中央・右）を見る。 */
const COLUMNS_BOARD: BoardOverrides = {
  enemies: [
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
    { id: "enemy:left-back", position: { column: "LEFT", row: "BACK" } },
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
    { id: "enemy:right", position: { column: "RIGHT", row: "FRONT" } },
  ],
};

const PS1_TRIGGER = unitBeingAttacked({ source: "enemy:front", target: "ally:front" });

const PS1_COVER_ACTIONS = [
  {
    effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_DAMAGE_DEALT_DOWN",
    targets: ["enemy:front"],
  },
  { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_REDIRECT", targets: ["enemy:front"] },
  { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_COVER", targets: ["enemy:front"] },
] as const;

const ACTION_IN_PROGRESS = {
  unit: "ACTION",
  count: 1,
  owner: "BATTLE",
  countGrantAction: true,
} as const;

const PS1_COVER_EFFECTS = [
  {
    unitId: "enemy:front",
    effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_DAMAGE_DEALT_DOWN",
    magnitude: -0.25,
    timeLimit: ACTION_IN_PROGRESS,
  },
  {
    unitId: "enemy:front",
    effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_REDIRECT",
    magnitude: 0,
    timeLimit: ACTION_IN_PROGRESS,
  },
  {
    unitId: "enemy:front",
    // 肩代わり率（`damageShareRate`）がそのまま`magnitude`へ載る。
    effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_COVER",
    magnitude: 1,
    timeLimit: ACTION_IN_PROGRESS,
  },
] as const;

const PS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "PP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_EX",
    intent:
      "威力58.3で敵左列に2ヒット、中央列に3ヒット、右列に2ヒットEN攻撃する。それぞれの対象範囲で攻撃対象が1体しか存在しない場合、威力は79.5となる（左列1体・中央列2体・右列なし）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_AYA_WARRIOR_EX", actionType: "EX" },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_SIDE_SOLO",
          targets: ["enemy:left"],
        },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_CENTER",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_CENTER",
          targets: ["enemy:back"],
        },
      ],
      // 左列（1体）: (1000-500)×0.795 = 397 を2ヒット、中央列（2体）: (1000-500)×0.583 = 291 を3ヒット
      hpDeltas: { "enemy:left": -794, "enemy:front": -873, "enemy:back": -873 },
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_EX",
    intent: "(左列2体・中央列1体・右列1体): 列ごとに生存数で威力を切り替える",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_AYA_WARRIOR_EX", actionType: "EX" },
    board: COLUMNS_BOARD,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_SIDE", targets: ["enemy:left"] },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_SIDE",
          targets: ["enemy:left-back"],
        },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_CENTER_SOLO",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_EX_DAMAGE_SIDE_SOLO",
          targets: ["enemy:right"],
        },
      ],
      // 左列 291×2、中央列 397×3、右列 397×2
      hpDeltas: {
        "enemy:left": -582,
        "enemy:left-back": -582,
        "enemy:front": -1191,
        "enemy:right": -794,
      },
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_AS1",
    intent: "敵単体に威力159でEN攻撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_AYA_WARRIOR_AS1" },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_AS1_DAMAGE", targets: ["enemy:front"] },
      ],
      // (1000-500)×1.59 = 795
      hpDeltas: { "enemy:front": -795 },
      resources: [
        { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
        { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_AS1",
    intent: "(武心所持): AS1の攻撃後にPS2が続けて追撃する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_AYA_WARRIOR_AS1" },
    precedingActions: WITH_BUSHIN,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_AS1_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS2_DAMAGE", targets: ["enemy:front"] },
      ],
      // AS1 795 + PS2 58×9 = 522
      hpDeltas: { "enemy:front": -1317 },
      // ASの使用でEX+1、PS2の発動でPP-1・EX+1
      resources: [
        { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
        { unitId: SUBJECT_ID, resource: "PP", delta: -1 },
        { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_AS1",
    intent: "(武心所持・撃破): AS1で主対象を倒した場合、PS2は発動せずPPもEXゲージも動かない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_AYA_WARRIOR_AS1" },
    board: {
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 500 },
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    precedingActions: WITH_BUSHIN,
    // R-PS-04: 追撃先の主対象が元スキルで倒れたらPS全体が不発（PP消費・EX獲得なし）
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_AS1_DAMAGE", targets: ["enemy:front"] },
      ],
      hpDeltas: { "enemy:front": -500 },
      resources: [
        { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
        { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS1",
    intent:
      "他の味方が敵に攻撃される前に発動。攻撃してくる敵単体の与ダメージバフを全て解除して、この行動内での与ダメージを25%減少させるデバフを付与し、行動が終了するまでの間攻撃を自身に引き寄せ肩代わりする。さらに自身が「武心」状態ではない場合、自身に対し攻撃力×75%のシールドと「武心」を付与する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS1",
      trigger: PS1_TRIGGER,
      triggeredBy: "enemy:front",
    },
    precedingActions: ATTACKER_BUFFS,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_REMOVE_DAMAGE_DEALT_BUFFS",
          targets: ["enemy:front"],
        },
        ...PS1_COVER_ACTIONS,
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_SHIELD", targets: [SUBJECT_ID] },
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_BUSHIN", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [
        // 自身の攻撃力1000×75% = 750
        {
          unitId: SUBJECT_ID,
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_SHIELD",
          magnitude: 750,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        ...PS1_COVER_EFFECTS,
      ],
      // 与ダメージ増加バフ2件（期限なし・消費型）だけが外れ、攻撃力バフは残る。
      effectsRemoved: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: DAMAGE_UP,
          magnitude: 0.5,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: NEXT_DAMAGE_UP,
          magnitude: 0.5,
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
        },
      ],
      markers: [{ unitId: SUBJECT_ID, markerId: BUSHIN, stackCount: 1 }],
      resources: PS_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_AYA_WARRIOR_PS1", remaining: 2 }],
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS1",
    intent: "(武心所持): 既に「武心」状態ならシールドも「武心」も付け直さない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS1",
      trigger: PS1_TRIGGER,
      triggeredBy: "enemy:front",
    },
    precedingActions: WITH_BUSHIN,
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS1_REMOVE_DAMAGE_DEALT_BUFFS",
          resultKind: "SKIPPED",
          targets: ["enemy:front"],
        },
        ...PS1_COVER_ACTIONS,
      ],
      effectsApplied: PS1_COVER_EFFECTS,
      resources: PS_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_AYA_WARRIOR_PS1", remaining: 2 }],
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
    intent:
      "自身がアクティブスキルで攻撃した後に発動。攻撃した敵単体に威力11.66で9ヒットEN追撃する（会心なし）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "AS" }),
      triggeredBy: SUBJECT_ID,
    },
    precedingActions: WITH_BUSHIN,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS2_DAMAGE", targets: ["enemy:front"] },
      ],
      // (1000-500)×0.1166 = 58 を9ヒット
      hpDeltas: { "enemy:front": -522 },
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
    intent: "(会心): この攻撃が会心攻撃になった場合、自身の会心率を3%上昇させる（重複可）",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "AS" }),
      triggeredBy: SUBJECT_ID,
    },
    board: ALWAYS_CRITICAL,
    random: critical,
    precedingActions: WITH_BUSHIN,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS2_CRIT_UP", targets: [SUBJECT_ID] },
      ],
      // 会心（会心ダメージ+50%）: (1000-500)×0.1166×1.5 = 87 を9ヒット
      hpDeltas: { "enemy:front": -783 },
      effectsApplied: [
        {
          unitId: SUBJECT_ID,
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS2_CRIT_UP",
          magnitude: 0.03,
          timeLimit: { unit: "BATTLE", count: 1 },
        },
      ],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
    intent: "(武心なし): 「武心」状態ではない場合、このスキルは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
      trigger: skillUseCompleted({ actor: SUBJECT_ID, targets: ["enemy:front"], skillType: "AS" }),
      triggeredBy: SUBJECT_ID,
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
    intent: "(攻撃しないAS): アクティブスキルで攻撃していなければ発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS2",
      trigger: skillUseCompleted({
        actor: SUBJECT_ID,
        targets: ["enemy:front"],
        skillType: "AS",
        isAttack: false,
      }),
      triggeredBy: SUBJECT_ID,
    },
    precedingActions: WITH_BUSHIN,
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS3",
    intent:
      "自身が敵からの攻撃1ヒットで、最大HP×25%以上のダメージを負った際に発動。攻撃してきた敵単体に対し威力93.6でEN反撃し、1行動の気絶を付与する。さらに対象に隣接する敵に対して威力39でEN攻撃する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS3",
      // (1000-500)×5 = 2500 = 最大HP10000の25%
      trigger: realDamage({
        from: "enemy:front",
        to: SUBJECT_ID,
        skillType: "AS",
        power: 5,
      }),
      triggeredBy: "enemy:front",
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS3_COUNTER_DAMAGE",
          targets: ["enemy:front"],
        },
        { effectActionDefinitionId: "ACT_AYA_WARRIOR_PS3_STUN", targets: ["enemy:front"] },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS3_ADJACENT_DAMAGE",
          targets: ["enemy:left"],
        },
        {
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS3_ADJACENT_DAMAGE",
          targets: ["enemy:back"],
        },
      ],
      // 反撃 (1000-500)×0.936 = 468、隣接 (1000-500)×0.39 = 195
      hpDeltas: { "enemy:front": -468, "enemy:back": -195, "enemy:left": -195 },
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_AYA_WARRIOR_PS3_STUN",
          magnitude: 0,
          timeLimit: { unit: "ACTION", count: 1 },
          statusKind: "STUN",
        },
      ],
      resources: PS_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_AYA_WARRIOR_PS3", remaining: 1 }],
    },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS3",
    intent: "(25%未満): 1ヒットのダメージが最大HP×25%に届かなければ発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS3",
      // (1000-500)×4.998 = 2499
      trigger: realDamage({ from: "enemy:front", to: SUBJECT_ID, skillType: "AS", power: 4.998 }),
      triggeredBy: "enemy:front",
    },
    expected: { activated: false },
  },
  {
    skillDefinitionId: "SKL_AYA_WARRIOR_PS3",
    intent: "(武心所持): 「武心」状態の場合、このスキルは発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_AYA_WARRIOR_PS3",
      trigger: realDamage({ from: "enemy:front", to: SUBJECT_ID, skillType: "AS", power: 5 }),
      triggeredBy: "enemy:front",
    },
    // 武心だけを持たせる（シールドがあると吸収でHP減少が25%に届かず、武心の判定を見られない）。
    board: { subject: { markers: [{ markerId: BUSHIN }] } },
    expected: { activated: false },
  },
];

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

/** 実際のスキル使用を1回解決する（攻撃前観測・PS連鎖・着弾まで実戦闘と同じ経路）。 */
function useSkill(
  board: ProductionBoard,
  units: readonly BattleUnit[],
  actorUnitId: string,
  skillDefinitionId: string,
  battleId: string,
) {
  const skill = board.definitions.skillDefinitions.get(createSkillDefinitionId(skillDefinitionId))!;
  const recorder = new EventRecorder(createBattleId(battleId));
  const result = resolveSkillUse(
    unitIn(units, actorUnitId),
    skill,
    "AS",
    "AS",
    units,
    board.definitions,
    noMissNoCrit(),
    recorder,
    1,
    0,
    createActionId(`${battleId}:action:1`),
    recorder.nextResolutionScopeId(),
  );
  return { units: result.units, events: recorder.getEvents() };
}

const passivesIn = (events: ReturnType<EventRecorder["getEvents"]>) =>
  events
    .filter((event) => event.eventType === "PassiveActivated")
    .map((event) => (event.payload as { skillDefinitionId: string }).skillDefinitionId);

describe("production Catalog UNIT_AYA_WARRIOR (【辺境軍国の武人】アヤ・モノヴェ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-AYA-WARRIOR-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-AYA-WARRIOR-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-AYA-WARRIOR-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-AYA-WARRIOR-004 [R-EFF-09, R-SHD-01]: シールドが割れると「武心」も消える", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const held = applyPrecedingActions(board, WITH_BUSHIN);
    // (1000-500)×2 = 1000 > シールド750
    const struck = observeLifecycleDamageProbe({
      definitions: board.definitions,
      units: held,
      attackerUnitId: "enemy:front",
      targetUnitId: SUBJECT_ID,
      power: 2,
      hitCount: 1,
      battleId: "B_AYA_WARRIOR_SHIELD_BREAK",
    });
    const subject = unitIn(struck.units, SUBJECT_ID);
    expect(subject.appliedEffects).toEqual([]);
    expect(subject.markers.grants).toEqual([]);
  });

  it("IT-UNIT-AYA-WARRIOR-005 [R-EFF-02, R-EFF-09]: シールドを解除されると「武心」も連動して消える", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const held = applyPrecedingActions(board, WITH_BUSHIN);
    const dispelled = applyPrecedingActions({ ...board, units: held }, [
      { effectActionDefinitionId: SHIELD_REMOVAL, target: "SELF" },
    ]);
    const subject = unitIn(dispelled, SUBJECT_ID);
    expect(subject.appliedEffects).toEqual([]);
    expect(subject.markers.grants).toEqual([]);
  });

  it("IT-UNIT-AYA-WARRIOR-006 [R-EFF-09]: シールドが残っている間は「武心」も残る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const held = applyPrecedingActions(board, WITH_BUSHIN);
    // (1000-500)×1 = 500 < シールド750
    const struck = observeLifecycleDamageProbe({
      definitions: board.definitions,
      units: held,
      attackerUnitId: "enemy:front",
      targetUnitId: SUBJECT_ID,
      power: 1,
      hitCount: 1,
      battleId: "B_AYA_WARRIOR_SHIELD_HOLD",
    });
    const subject = unitIn(struck.units, SUBJECT_ID);
    expect(subject.markers.grants.map((marker) => marker.markerId)).toEqual([BUSHIN]);
  });
  it("IT-UNIT-AYA-WARRIOR-007 [R-ATM-03, R-INT-01, R-DMG-04]: 敵の実際の攻撃で、PS1が攻撃をアヤへ引き寄せ、攻撃者の与ダメージを25%減らす", () => {
    // アヤを後列に置き、敵の単体攻撃が前列の味方へ向かう盤面にする。攻撃役の敵には
    // 実Catalogの単体攻撃AS（アヤ自身のAS1、威力159）を使わせる。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { position: { column: "CENTER", row: "BACK" } },
      allies: [{ id: "ally:front", position: { column: "LEFT", row: "FRONT" } }],
    });
    const used = useSkill(
      board,
      board.units,
      "enemy:front",
      "SKL_AYA_WARRIOR_AS1",
      "B_AYA_WARRIOR_PS1_REAL_ATTACK",
    );

    expect(passivesIn(used.events)).toEqual(["SKL_AYA_WARRIOR_PS1"]);
    const calculated = used.events.filter((event) => event.eventType === "DamageCalculated");
    expect(
      calculated.map((event) => ({
        targetUnitId: event.payload.targetUnitId,
        outgoingDamageMultiplier: event.payload.outgoingDamageMultiplier,
      })),
    ).toEqual([{ targetUnitId: SUBJECT_ID, outgoingDamageMultiplier: 0.75 }]);
    // (1000-500)×1.59×0.75 = 596。PS1が先に付けたシールド750が全量を受け止める。
    const applied = used.events.filter((event) => event.eventType === "DamageApplied");
    expect(
      applied.map((event) => ({
        targetUnitId: event.payload.targetUnitId,
        calculatedDamage: event.payload.calculatedDamage,
        untypedShieldAbsorbed: event.payload.untypedShieldAbsorbed,
        hitPointDamage: event.payload.hitPointDamage,
      })),
    ).toEqual([
      {
        targetUnitId: SUBJECT_ID,
        calculatedDamage: 596,
        untypedShieldAbsorbed: 596,
        hitPointDamage: 0,
      },
    ]);
    expect(unitIn(used.units, "ally:front").currentHp).toBe(5000);
    expect(unitIn(used.units, SUBJECT_ID).markers.grants.map((marker) => marker.markerId)).toEqual([
      BUSHIN,
    ]);
  });

  it("IT-UNIT-AYA-WARRIOR-008 [R-INT-03, R-PS-01]: 反射ダメージで最大HP×25%以上を失ってもPS3は発動しない", () => {
    // 攻撃力3000: AS1の (3000-500)×1.59 = 3975 をルナが肩代わりし、その75% = 2981 を
    // アヤへ反射する。2981は最大HP10000の25%以上だが、敵の攻撃1ヒットではない。
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      combatStats: { attack: 3000 },
      enemies: [
        { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
        {
          id: "enemy:left",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: REFLECTOR_UNIT_ID,
        },
      ],
    });
    const used = useSkill(
      board,
      board.units,
      SUBJECT_ID,
      "SKL_AYA_WARRIOR_AS1",
      "B_AYA_WARRIOR_PS3_REFLECTED",
    );

    expect(passivesIn(used.events)).toEqual([REFLECTOR_PASSIVE]);
    const reflected = used.events
      .filter((event) => event.eventType === "DamageApplied")
      .filter((event) => event.payload.isReflectedDamage === true);
    expect(
      reflected.map((event) => ({
        targetUnitId: event.payload.targetUnitId,
        hitPointDamage: event.payload.hitPointDamage,
      })),
    ).toEqual([{ targetUnitId: SUBJECT_ID, hitPointDamage: 2981 }]);
  });
});
