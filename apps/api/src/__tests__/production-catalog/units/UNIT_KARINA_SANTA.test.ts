import { describe, expect, it } from "vitest";
import type { BattleDomainEvent } from "../../../domain/battle/events/domain-event.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { createSkillDefinitionId } from "../../../domain/catalog/definitions/catalog-ids.js";
import type { RandomSource } from "../../../domain/ports/random-source.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId } from "../../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import { chanceEvasionOf, evasionOf, hitRolls } from "../../../testing/production-unit/evasion.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
} from "../../../testing/production-unit/passive-activation.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  type BoardOverrides,
  type PrecedingAction,
  type ProductionBoard,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import { realDamage, turnStarted } from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_KARINA_SANTA`（【ダウナー系サンタギャル】カリナ・ジェンティーレ）のユニット単位
 * production結合テスト（`12_テスト戦略.md`「ユニット効果軸」、Issue #1184）。
 *
 * EX・AS1・AS2の追加攻撃は、「プレゼント」を消費して同じDAMAGEへ足すヒット（R-SKL-03）で表す。
 * 別のDAMAGEに分けると、サブユニットなどの追加ダメージが追加攻撃の数だけ重なるためである。
 * PS1は回避しても発動するため、実ダメージと回避の2つを契機に持つ（R-ATM-03）。
 * PS2の前列の効果は、誘引を親とする連動グループ（R-EFF-09）で同時に消える。再発動では誘引の
 * 残り回数だけを戻し（R-TGT-14）、「サンタコス」を持つ間は連動する効果を付け直さない。
 */

const UNIT_DEFINITION_ID = "UNIT_KARINA_SANTA";
const PRESENT = "MARKER_KARINA_SANTA_PRESENT";
const SANTACOS = "MARKER_KARINA_SANTA_SANTACOS";
const EX = "SKL_KARINA_SANTA_EX";
const AS1 = "SKL_KARINA_SANTA_AS1";
const AS2 = "SKL_KARINA_SANTA_AS2";
const PS1 = "SKL_KARINA_SANTA_PS1";
const PS2 = "SKL_KARINA_SANTA_PS2";

/** 前提の効果を借りる相手役: 盾、追撃、サブユニット、バフ解除、暗闇、肩代わり。 */
const SHIELD = "ACT_MERU_BESIDE_PS2_SHIELD";
const FOLLOW_UP = "ACT_FEE_ACTOR_PS1_FOLLOW_UP";
const SUBUNIT = "ACT_NADYA_SUCCESSOR_EX_SUBUNIT";
const REMOVE_BUFF = "ACT_NOEL_RUMBLE_PS2_REMOVE_BUFF";
const BLIND = "ACT_RAMI_SKYWING_EX_BLIND";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  "UNIT_MERU_BESIDE",
  "UNIT_FEE_ACTOR",
  "UNIT_NADYA_SUCCESSOR",
  "UNIT_NOEL_RUMBLE",
  "UNIT_RAMI_SKYWING",
  "UNIT_EVIE_ECO",
]);

const on = (unitId: string, ...effectActionDefinitionIds: readonly string[]) =>
  effectActionDefinitionIds.map((effectActionDefinitionId) => ({
    effectActionDefinitionId,
    targets: [unitId],
  }));
const presents = (stackCount: number) => ({ markerId: PRESENT, stackCount });
const presentsLeft = (stackCount: number) => ({ unitId: SUBJECT_ID, ...presents(stackCount) });

const EX_READY = { currentExtraGauge: 6 } as const;
const EX_COST = { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: -6 } as const;
const AS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;
const AS1_COOLDOWN = [{ unitId: SUBJECT_ID, skillDefinitionId: AS1, remaining: 1 }] as const;
const SPEED_DOWN = {
  unitId: "enemy:front",
  effectActionDefinitionId: "ACT_KARINA_SANTA_EX_SPEED_DOWN",
  magnitude: -30,
  timeLimit: { unit: "BATTLE", count: 1 },
};
const DEF_DOWN = {
  unitId: "enemy:front",
  effectActionDefinitionId: "ACT_KARINA_SANTA_AS1_DEF_DOWN",
  magnitude: -0.2,
  timeLimit: { unit: "ACTION", count: 1 },
};

const ATTRACTION = "ACT_KARINA_SANTA_PS2_ATTRACTION";
const FRONT_EFFECTS = [
  ATTRACTION,
  "ACT_KARINA_SANTA_PS2_DMG_DOWN",
  "ACT_KARINA_SANTA_PS2_EX_GAIN_DOWN",
  "ACT_KARINA_SANTA_PS2_SANTACOS_MARKER",
] as const;
const FRONT_APPLIED = [
  {
    unitId: SUBJECT_ID,
    effectActionDefinitionId: ATTRACTION,
    magnitude: 0,
    consumption: { kind: "ATTRACTED_SKILL", maxCount: 2 },
    statusKind: "ATTRACTION",
  },
  { unitId: SUBJECT_ID, effectActionDefinitionId: FRONT_EFFECTS[1], magnitude: -0.5 },
  { unitId: SUBJECT_ID, effectActionDefinitionId: FRONT_EFFECTS[2], magnitude: -1 },
];
/** PS2を前列で使った後の状態。 */
const FRONT_STATE: readonly PrecedingAction[] = FRONT_EFFECTS.map((effectActionDefinitionId) => ({
  effectActionDefinitionId,
  target: "SELF",
  withPrevious: true,
}));

const TURN_START = {
  kind: "PASSIVE",
  skillDefinitionId: PS2,
  trigger: turnStarted({ turnNumber: 1 }),
} as const;
const struckBy = (from: string) =>
  ({
    kind: "PASSIVE",
    skillDefinitionId: PS1,
    trigger: realDamage({ from, to: SUBJECT_ID, skillType: "AS" }),
  }) as const;
const BACK_ROW = { position: { column: "LEFT", row: "BACK" } } as const;

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。攻撃力1000・防御力500。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: EX,
    intent: "敵単体に威力212で攻撃し、行動速度を30低下させる（「プレゼント」なし）",
    use: { kind: "ACTIVE", skillDefinitionId: EX, actionType: "EX" },
    board: { subject: { state: EX_READY } },
    expected: {
      actions: on("enemy:front", "ACT_KARINA_SANTA_EX_DAMAGE"),
      hpDeltas: { "enemy:front": -1060 },
      effectsApplied: [SPEED_DOWN],
      resources: [EX_COST],
    },
  },
  {
    skillDefinitionId: EX,
    intent:
      "「プレゼント」を1つ消費して威力106の追加攻撃を行う（3つまで）。対象がシールドを所持している場合、このスキル内での威力を20%上昇させる",
    use: { kind: "ACTIVE", skillDefinitionId: EX, actionType: "EX" },
    board: { subject: { state: EX_READY, markers: [presents(5)] } },
    precedingActions: [{ effectActionDefinitionId: SHIELD, target: "ENEMY" }],
    expected: {
      actions: [
        ...on(SUBJECT_ID, "ACT_KARINA_SANTA_EX_POWER_UP"),
        ...on("enemy:front", "ACT_KARINA_SANTA_EX_DAMAGE"),
      ],
      // 500×2.12×1.2 + 500×1.06×1.2×3 = 3180。盾が1000を吸収する。
      hpDeltas: { "enemy:front": -2180 },
      effectsApplied: [SPEED_DOWN],
      effectsRemoved: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: SHIELD,
          magnitude: 1000,
        },
      ],
      markers: [presentsLeft(2)],
      resources: [EX_COST],
    },
  },
  {
    skillDefinitionId: AS1,
    intent:
      "敵単体に威力74.2で4ヒット攻撃し、1行動の間防御力を20%低下させる。「プレゼント」を1つ消費して威力42.4の追加攻撃を行う（2つまで）",
    use: { kind: "ACTIVE", skillDefinitionId: AS1 },
    board: { subject: { markers: [presents(3)] } },
    expected: {
      actions: on("enemy:front", "ACT_KARINA_SANTA_AS1_DAMAGE"),
      // 371×4 + (1000-400)×0.424=254 ×2。防御力の低下は追加攻撃から乗る。
      hpDeltas: { "enemy:front": -1992 },
      effectsApplied: [DEF_DOWN],
      markers: [presentsLeft(1)],
      resources: AS_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: AS1,
    intent: "(「プレゼント」なし): 追加攻撃は行わず、防御力だけを下げる",
    use: { kind: "ACTIVE", skillDefinitionId: AS1 },
    expected: {
      actions: on("enemy:front", "ACT_KARINA_SANTA_AS1_DAMAGE"),
      hpDeltas: { "enemy:front": -1484 },
      effectsApplied: [DEF_DOWN],
      resources: AS_RESOURCES,
      cooldowns: AS1_COOLDOWN,
    },
  },
  {
    skillDefinitionId: AS2,
    intent:
      "敵単体に威力212で攻撃する。「プレゼント」を1つ消費して威力74.2の追加攻撃を行う（2つまで）",
    use: { kind: "ACTIVE", skillDefinitionId: AS2 },
    board: { subject: { markers: [presents(3)] } },
    expected: {
      actions: on("enemy:front", "ACT_KARINA_SANTA_AS2_DAMAGE"),
      hpDeltas: { "enemy:front": -1802 },
      markers: [presentsLeft(1)],
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: PS1,
    intent:
      "自身が敵から攻撃を受けた直後に発動。自身のHPを威力40で回復し、「プレゼント」を1つ付与する",
    use: struckBy("enemy:front"),
    expected: {
      actions: on(SUBJECT_ID, "ACT_KARINA_SANTA_PS1_HEAL", "ACT_KARINA_SANTA_PRESENT_MARKER"),
      hpDeltas: { [SUBJECT_ID]: 400 },
      markers: [presentsLeft(1)],
      resources: [
        { unitId: SUBJECT_ID, resource: "PP", delta: -1 },
        { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: PS1,
    intent: "(「サンタコス」): PPを1加算する。PSの使用で得られるEXゲージは-100%",
    use: struckBy("enemy:front"),
    precedingActions: FRONT_STATE,
    expected: {
      actions: on(
        SUBJECT_ID,
        "ACT_KARINA_SANTA_PS1_HEAL",
        "ACT_KARINA_SANTA_PRESENT_MARKER",
        "ACT_KARINA_SANTA_PS1_PP_GAIN",
      ),
      hpDeltas: { [SUBJECT_ID]: 400 },
      markers: [presentsLeft(1)],
    },
  },
  {
    skillDefinitionId: PS1,
    intent: "(不成立): 味方からのダメージでは発動しない",
    use: struckBy("ally:front"),
    expected: { activated: false },
  },
  {
    skillDefinitionId: PS2,
    intent:
      "(前列): 「プレゼント」1つにつき最大HP×5%回復して全て解除し、誘引・被ダメージ-50%・EXゲージ-100%・「サンタコス」を付与する",
    use: TURN_START,
    board: { subject: { markers: [presents(2)] } },
    expected: {
      actions: on(
        SUBJECT_ID,
        "ACT_KARINA_SANTA_PS2_HEAL",
        "ACT_KARINA_SANTA_PS2_REMOVE_PRESENTS",
        ...FRONT_EFFECTS,
      ),
      hpDeltas: { [SUBJECT_ID]: 1000 },
      effectsApplied: FRONT_APPLIED,
      markers: [{ unitId: SUBJECT_ID, markerId: SANTACOS, stackCount: 1 }],
      markersRemoved: [presentsLeft(2)],
      resources: [
        { unitId: SUBJECT_ID, resource: "PP", delta: -2 },
        { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 2 },
      ],
    },
  },
  {
    skillDefinitionId: PS2,
    intent: "(前列・誘引が残っている): 誘引だけを付け直し、連動する効果は重ねない",
    use: TURN_START,
    precedingActions: FRONT_STATE,
    expected: {
      actions: on(SUBJECT_ID, ATTRACTION),
      resources: [{ unitId: SUBJECT_ID, resource: "PP", delta: -2 }],
    },
  },
  {
    skillDefinitionId: PS2,
    intent: "(後列): 回復は5つまで。「プレゼント」を全て解除した後、4つ付与する",
    use: TURN_START,
    board: {
      subject: { ...BACK_ROW, markers: [presents(7)], state: { currentHp: 1000 } },
    },
    expected: {
      actions: on(
        SUBJECT_ID,
        "ACT_KARINA_SANTA_PS2_HEAL",
        "ACT_KARINA_SANTA_PS2_REMOVE_PRESENTS",
        ...new Array<string>(4).fill("ACT_KARINA_SANTA_PRESENT_MARKER"),
      ),
      hpDeltas: { [SUBJECT_ID]: 2500 },
      markers: [presentsLeft(4)],
      resources: [
        { unitId: SUBJECT_ID, resource: "PP", delta: -2 },
        { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 2 },
      ],
    },
  },
];

const observe = ({ use, board, precedingActions }: SkillBehaviourCase) =>
  observeSkillUse({
    snapshot,
    unitDefinitionId: UNIT_DEFINITION_ID,
    use,
    ...(board === undefined ? {} : { board }),
    ...(precedingActions === undefined ? {} : { precedingActions }),
  });

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;
const withUnit = (units: readonly BattleUnit[], id: string, state: Partial<BattleUnit>) =>
  units.map((unit) => (unit.battleUnitId === id ? { ...unit, ...state } : unit));
const effectIdsOf = (units: readonly BattleUnit[], id: string) =>
  unitIn(units, id).appliedEffects.map((effect) => effect.effectActionDefinitionId as string);
const stacksOf = (units: readonly BattleUnit[], markerId: string) =>
  unitIn(units, SUBJECT_ID)
    .markers.grants.filter((marker) => (marker.markerId as string) === markerId)
    .reduce((total, marker) => total + marker.stackCount, 0);
const attractionLeft = (units: readonly BattleUnit[]) =>
  unitIn(units, SUBJECT_ID).appliedEffects.find((effect) => effect.statusKind === "ATTRACTION")
    ?.duration.consumptionRemaining;

/** 実スキル使用1回（契機にしたPSの連鎖を含む）を、解決スコープの終了まで進める。 */
function castSkill(
  board: ProductionBoard,
  units: readonly BattleUnit[],
  actorUnitId: string,
  skillDefinitionId: string,
  random: RandomSource = noMissNoCrit(256),
) {
  const skill = board.definitions.skillDefinitions.get(createSkillDefinitionId(skillDefinitionId))!;
  const recorder = new EventRecorder(createBattleId("B_KARINA"));
  const actionType = skill.skillType === "EX" ? "EX" : "AS";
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
    createActionId("B_KARINA:action:1"),
    recorder.nextResolutionScopeId(),
  );
  const events: readonly BattleDomainEvent[] = recorder.getEvents();
  return {
    units: resolved.units,
    /** ヒットごとの対象と計算ダメージ。 */
    hits: events.flatMap((event) =>
      event.eventType === "DamageApplied"
        ? [[String(event.payload.targetUnitId), event.payload.calculatedDamage] as const]
        : [],
    ),
    passives: events.flatMap((event) =>
      event.eventType === "PassiveActivated" ? [String(event.payload.skillDefinitionId)] : [],
    ),
  };
}

const damagesOf = (hits: readonly (readonly [string, number])[]) =>
  hits.map(([, damage]) => damage);

describe("production Catalog UNIT_KARINA_SANTA (【ダウナー系サンタギャル】カリナ・ジェンティーレ)", () => {
  it.each(BEHAVIOURS)("IT-UNIT-KARINA-SANTA-001: $skillDefinitionId — $intent", (behaviour) => {
    expect(observe(behaviour)).toEqual(behaviour.expected);
  });

  it("IT-UNIT-KARINA-SANTA-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
    const unit = unitFrom(snapshot, UNIT_DEFINITION_ID);
    expect([...new Set(BEHAVIOURS.map((entry) => entry.skillDefinitionId))].sort()).toEqual(
      [
        ...unit.activeSkillDefinitionIds,
        ...unit.passiveSkillDefinitionIds,
        unit.extraSkillDefinitionId,
      ].sort(),
    );
  });

  it("IT-UNIT-KARINA-SANTA-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-KARINA-SANTA-004 [R-SKL-03]: EXの総威力は「プレゼント」0〜3つで212・318・424・530になり、4つ以上持っていても消費は3つまで", () => {
    const results = [0, 1, 2, 3, 4].map((count) => {
      const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
        subject: { state: EX_READY, ...(count === 0 ? {} : { markers: [presents(count)] }) },
      });
      const { units } = castSkill(board, board.units, SUBJECT_ID, EX);
      return {
        // 攻撃力1000・防御力500なので、ダメージ÷5が威力になる。
        power: (5000 - unitIn(units, "enemy:front").currentHp) / 5,
        left: stacksOf(units, PRESENT),
      };
    });
    expect(results).toEqual([
      { power: 212, left: 0 },
      { power: 318, left: 0 },
      { power: 424, left: 0 },
      { power: 530, left: 0 },
      { power: 530, left: 1 },
    ]);
  });

  it("IT-UNIT-KARINA-SANTA-005 [R-DMG-08, R-EFF-04]: シールドの判定はEXの開始時に行い、途中で盾が割れても全ヒットの威力が20%上がる。EXの後には残らない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { state: EX_READY, markers: [presents(3)] },
    });
    const shielded = applyPrecedingActions(board, [
      { effectActionDefinitionId: SHIELD, target: "ENEMY" },
    ]);
    const cast = castSkill(board, shielded, SUBJECT_ID, EX);
    // 盾1000は本体の1272で割れる。
    expect(damagesOf(cast.hits)).toEqual([1272, 636, 636, 636]);
    expect(effectIdsOf(cast.units, SUBJECT_ID)).toEqual([]);

    const next = castSkill(board, withUnit(cast.units, SUBJECT_ID, EX_READY), SUBJECT_ID, EX);
    expect(damagesOf(next.hits)).toEqual([1060]);
  });

  it("IT-UNIT-KARINA-SANTA-006 [R-SUB-02, R-FUP-01]: サブユニットの追加ダメージと追撃は、追加攻撃を含む1回の攻撃で1回分だけ出る", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { state: EX_READY, markers: [presents(3)] },
    });
    const buffed = applyPrecedingActions(board, [
      { effectActionDefinitionId: SUBUNIT, target: "SELF" },
      { effectActionDefinitionId: FOLLOW_UP, target: "SELF" },
    ]);
    const { hits } = castSkill(board, buffed, SUBJECT_ID, EX);
    // サブユニット 1000×0.234、追撃 1000×0.2808。
    expect(damagesOf(hits).sort((a, b) => b - a)).toEqual([1060, 530, 530, 530, 280, 234]);
  });

  describe("PS1の契機", () => {
    /** 敵側のカリナ（PP0でPSを使わない）がAS1（4ヒット）で攻撃する。 */
    const attackedBoard = (state: Partial<BattleUnit> = {}, allies?: BoardOverrides["allies"]) =>
      productionBoard(snapshot, UNIT_DEFINITION_ID, {
        subject: { state },
        ...(allies === undefined ? {} : { allies }),
        enemies: [
          {
            id: "enemy:front",
            position: { column: "CENTER", row: "FRONT" },
            unitDefinitionId: UNIT_DEFINITION_ID,
            state: { currentPp: 0 },
          },
        ],
      });
    const outcomeOf = (
      board: ProductionBoard,
      random?: RandomSource,
      units: readonly BattleUnit[] = board.units,
    ) => {
      const cast = castSkill(board, units, "enemy:front", AS1, random);
      return {
        activations: cast.passives.filter((id) => id === PS1).length,
        presents: stacksOf(cast.units, PRESENT),
      };
    };
    const ONCE = { activations: 1, presents: 1 };
    const NEVER = { activations: 0, presents: 0 };

    it("IT-UNIT-KARINA-SANTA-007 [R-ATM-03, R-PS-07]: 4ヒットのうち何ヒットを回避しても、1回の攻撃で1回だけ発動する", () => {
      expect(outcomeOf(attackedBoard())).toEqual(ONCE);
      expect(outcomeOf(attackedBoard({ appliedEffects: [evasionOf(SUBJECT_ID)] }))).toEqual(ONCE);
      const chance = attackedBoard({ appliedEffects: [chanceEvasionOf(SUBJECT_ID)] });
      expect(outcomeOf(chance, hitRolls(["EVADE", "HIT", "EVADE", "HIT"]))).toEqual(ONCE);
      expect(outcomeOf(chance, hitRolls(["HIT", "EVADE", "HIT", "EVADE"]))).toEqual(ONCE);
    });

    it("IT-UNIT-KARINA-SANTA-008 [R-HIT-03, R-INT-02]: 暗闇によるMISSと、味方にかばわれた攻撃では発動しない", () => {
      const board = attackedBoard();
      const blinded = applyPrecedingActions(board, [
        { effectActionDefinitionId: BLIND, target: "ENEMY" },
      ]);
      expect(effectIdsOf(blinded, "enemy:front")).toEqual([BLIND]);
      expect(outcomeOf(board, undefined, blinded)).toEqual(NEVER);

      const covered = attackedBoard({}, [
        {
          id: "ally:evie",
          position: { column: "LEFT", row: "BACK" },
          unitDefinitionId: "UNIT_EVIE_ECO",
        },
      ]);
      const cast = castSkill(covered, covered.units, "enemy:front", AS1);
      expect(new Set(cast.hits.map(([target]) => target))).toEqual(new Set(["ally:evie"]));
      expect(cast.passives).not.toContain(PS1);
    });
  });

  describe("PS2の誘引と連動する効果", () => {
    /** 敵の対象は中央前列の味方が第一優先で、カリナは左前列にいる。 */
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      subject: { position: { column: "LEFT", row: "FRONT" } },
      allies: [{ id: "ally:front", position: { column: "CENTER", row: "FRONT" } }],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          unitDefinitionId: UNIT_DEFINITION_ID,
          state: { currentPp: 0 },
        },
      ],
    });
    const startTurn = (units: readonly BattleUnit[]) => {
      const chain = openPassiveChain({ definitions: board.definitions, actorUnitId: SUBJECT_ID });
      const after = chain.fire(turnStarted({ turnNumber: 1 }), units);
      expect(activatedPassiveSkillIds(chain)).toEqual([PS2]);
      return after;
    };
    const attack = (units: readonly BattleUnit[]) =>
      castSkill(board, withUnit(units, "enemy:front", { currentAp: 4 }), "enemy:front", AS2);

    it("IT-UNIT-KARINA-SANTA-009 [R-TGT-14, R-EFF-09]: 2スキル目のダメージまで軽減が効き、そのスキルの終わりに連動する3つの効果も消える。続くPS1にはPPの加算もEXゲージの減少も働かない", () => {
      const started = startTurn(board.units);
      expect(unitIn(started, SUBJECT_ID).currentPp).toBe(2);

      const first = attack(started);
      expect(first.hits).toEqual([[SUBJECT_ID, 530]]);
      expect(attractionLeft(first.units)).toBe(1);
      // PS1の消費と「サンタコス」の加算で差し引き0。EXゲージはPS2の使用で得た2のまま。
      expect(first.passives).toEqual([PS1]);
      expect(unitIn(first.units, SUBJECT_ID)).toMatchObject({
        currentPp: 2,
        currentExtraGauge: 2,
      });

      const second = attack(first.units);
      expect(second.hits).toEqual([[SUBJECT_ID, 530]]);
      expect(second.passives).toEqual([PS1]);
      const subject = unitIn(second.units, SUBJECT_ID);
      expect(subject.appliedEffects).toEqual([]);
      expect(stacksOf(second.units, SANTACOS)).toBe(0);
      // 2回目のPS1は、敵のスキルが終わって「サンタコス」が消えた後に発動する（R-ATM-02 #3）。
      expect(subject).toMatchObject({ currentPp: 1, currentExtraGauge: 3 });
      expect(stacksOf(second.units, PRESENT)).toBe(2);

      // 誘引が消えた後は、第一優先の味方が軽減なしで受ける。
      expect(attack(second.units).hits).toEqual([["ally:front", 1060]]);
    });

    it("IT-UNIT-KARINA-SANTA-010 [R-EFF-09, R-EFF-02]: 誘引だけがバフ解除の対象になり、解除されると連動する3つの効果も消える", () => {
      const started = startTurn(board.units);
      expect(
        unitIn(started, SUBJECT_ID)
          .appliedEffects.filter((effect) => effect.duration.definition.dispellable)
          .map((effect) => effect.effectActionDefinitionId),
      ).toEqual([ATTRACTION]);

      const removed = applyPrecedingActions({ ...board, units: started }, [
        { effectActionDefinitionId: REMOVE_BUFF, target: "SELF" },
      ]);
      expect(unitIn(removed, SUBJECT_ID).appliedEffects).toEqual([]);
      expect(stacksOf(removed, SANTACOS)).toBe(0);
    });

    it("IT-UNIT-KARINA-SANTA-011 [R-TGT-14]: 1スキル引き付けた後のターン開始で残り2回へ戻り、連動する効果は1つずつのまま", () => {
      const once = attack(startTurn(board.units)).units;
      expect(attractionLeft(once)).toBe(1);

      const again = startTurn(withUnit(once, SUBJECT_ID, { currentPp: 2 }));
      expect(attractionLeft(again)).toBe(2);
      expect(effectIdsOf(again, SUBJECT_ID)).toEqual(FRONT_EFFECTS.slice(0, 3));
      expect(stacksOf(again, SANTACOS)).toBe(1);
      expect(stacksOf(again, PRESENT)).toBe(0);
    });
  });
});
