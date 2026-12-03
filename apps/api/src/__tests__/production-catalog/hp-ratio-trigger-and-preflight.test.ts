import { describe, expect, it } from "vitest";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type { SkillDefinition } from "../../domain/catalog/definitions/skill-definition.js";
import type { UnitDefinition } from "../../domain/catalog/definitions/unit-definition.js";
import { CatalogBuilder } from "../../testing/scenario/catalog-builder.js";
import {
  attackSkill,
  battleCommand,
  chargeSkill,
  damageEffectAction,
  exSkillDefinition,
  formationSlot,
  hpCostEffectAction,
  selfEffectSkill,
  tacticalExerciseCommand,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";
import { runExerciseScenario, runScenario } from "../../testing/scenario/run-scenario.js";

/**
 * 本番定義で、HP割合PSの契機判定（R-PS-01／R-PS-04）と演習ブレイク（R-TEX-03／R-TEX-06）、
 * 選択済みAS／EXの実行前確認（R-ACT-02）を実戦闘ごと固定する。
 *
 * - 最大HP比のtrigger条件は被弾時点の最大HPで判定し、ブレイク強化後の最大HPで割り直さない。
 * - 行動開始時の致死継続ダメージでも、HP0の演習敵自身の候補を落とさず、復活の後に発動する。
 * - 選択後の行動開始時処理とスキル使用前のPSで発動条件が崩れたら、本体の前で中断する。
 */
const NINA_ZINA_TEX = "UNIT_NINA_ZINA_FRONTRUNNER_TEX";
const FEE = "UNIT_FEE_ORGANIZER";
const MAO = "UNIT_MAO_COMMITTEE";
const ELENA = "UNIT_ELENA_MOODMAKER";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [NINA_ZINA_TEX, FEE, MAO, ELENA]);

const ATTACKER = "UNIT_TEST_PREFLIGHT_ATTACKER";
const ATTACKER_SKILL = "SKL_TEST_PREFLIGHT_ATTACKER";
const BATTLE_ID = "B_HP_RATIO_PREFLIGHT";

function unitOf(id: string): UnitDefinition {
  return snapshot.units.get(createUnitDefinitionId(id))!;
}

/** 合成の攻撃役が1回目の行動で `actions` を順に対象へ与えるスキル。 */
function scriptedSkill(actions: readonly EffectActionDefinition[]): SkillDefinition {
  const binding = createTargetBindingId("TGT_1");
  const base = attackSkill(ATTACKER_SKILL, actions[0]!.effectActionDefinitionId, {
    guaranteedHit: true,
  });
  return {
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
}

function catalogWith(
  attack: number,
  actions: readonly EffectActionDefinition[],
  extraUnits: readonly UnitDefinition[] = [],
) {
  return new CatalogBuilder()
    .withUnit(
      ...snapshot.units.values(),
      ...extraUnits,
      unitDefinition(ATTACKER, {
        baseStats: { attack, defense: 1_000_000, maximumHp: 10_000_000, actionSpeed: 10_000 },
        activeSkillDefinitionIds: [createSkillDefinitionId(ATTACKER_SKILL)],
      }),
    )
    .withSkill(...snapshot.skills.values(), exSkillDefinition(), scriptedSkill(actions))
    .withEffectAction(...snapshot.effectActions.values(), ...actions)
    .build();
}

/**
 * 本番定義の演習敵1体に、合成の攻撃役（攻撃力 = 敵の防御力 + 1000、最速、必中・会心なし）を
 * 当てる。ダメージは 1000 × 威力 になる。
 */
function exerciseAgainst(enemy: UnitDefinition, actions: readonly EffectActionDefinition[]) {
  return runExerciseScenario({
    catalog: catalogWith(enemy.baseStats.defense + 1000, actions, [enemy]),
    command: tacticalExerciseCommand({
      allyFormation: { slots: [formationSlot(ATTACKER, 0)], memoryDefinitionIds: [] },
      enemyFormation: {
        slots: [formationSlot(enemy.unitDefinitionId, 0)],
        memoryDefinitionIds: [],
      },
    }),
    randomValues: Array.from({ length: 5000 }, () => 0.5),
    battleIds: [BATTLE_ID],
  });
}

/**
 * プレイアブル版フィーの定義を演習敵として使う（PS2「試合はここから」が被弾・継続ダメージの
 * 両方を契機に40%の跨ぎを見る、本Issueで唯一の両契機の定義）。
 */
const FEE_AS_EXERCISE_ENEMY: UnitDefinition = {
  ...unitOf(FEE),
  category: "EXERCISE_ENEMY",
  exerciseActive: true,
};

const lethalPoison: EffectActionDefinition = {
  kind: "APPLY_CONTINUOUS_DAMAGE",
  effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_PREFLIGHT_DOT"),
  metadata: { tags: [] },
  payload: {
    continuousDamageKind: "FIXED",
    damageType: "PHYSICAL",
    formula: { kind: "STAT_RATIO", source: { kind: "SKILL_SOURCE" }, stat: "ATTACK", ratio: 100 },
    timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
    duration: {
      timeLimit: { unit: "TURN", count: 5 },
      dispellable: true,
      linkedEffectGroupId: null,
    },
  },
};

/** 行動開始時に現在HPの50%を削る毒（付与者の攻撃力を上限にする。攻撃役は十分大きい）。 */
const halfPoison: EffectActionDefinition = {
  kind: "APPLY_CONTINUOUS_DAMAGE",
  effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_PREFLIGHT_POISON"),
  metadata: { tags: [] },
  payload: {
    continuousDamageKind: "POISON",
    damageType: "PHYSICAL",
    formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.5 },
    timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
    duration: {
      timeLimit: { unit: "ACTION", count: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    },
  },
};

type Events = ReturnType<typeof runScenario>["events"];
const details = (event: Events[number]) =>
  event.details as {
    readonly hpBefore?: number;
    readonly hpAfter?: number;
    readonly skillDefinitionId?: string;
    readonly triggerEventId?: string;
    readonly markerId?: string;
    readonly reason?: string;
  };

/**
 * HP0にしたイベント（`lethalType` で `hpAfter === 0` の最初のもの）から、ブレイク・復活・
 * `passiveId` の発動までの位置。PSは**そのHP0到達のイベントを契機に**発動したものだけを
 * 数える — 復活後の別の被弾で跨いだ発動と取り違えないためである。
 */
function breakSequence(
  events: Events,
  lethalType: "HIT_POINT_REDUCED" | "CONTINUOUS_DAMAGE_APPLIED",
  passiveId: string,
) {
  const lethal = events.findIndex(
    (event) => event.type === lethalType && details(event).hpAfter === 0,
  );
  const lethalEventId = `${BATTLE_ID}:${events[lethal]!.sequence}`;
  const after = (type: string) =>
    events.findIndex((event, index) => index > lethal && event.type === type);
  const passive = events.findIndex(
    (event) =>
      event.type === "PASSIVE_ACTIVATED" &&
      details(event).skillDefinitionId === passiveId &&
      details(event).triggerEventId === lethalEventId,
  );
  return { lethal, broken: after("UNIT_BROKEN"), revived: after("UNIT_REVIVED"), passive };
}

function expectFiredAfterRevival(sequence: ReturnType<typeof breakSequence>) {
  expect(sequence.lethal).toBeGreaterThan(-1);
  expect(sequence.broken).toBeGreaterThan(sequence.lethal);
  expect(sequence.revived).toBeGreaterThan(sequence.broken);
  expect(sequence.passive).toBeGreaterThan(sequence.revived);
}

/** `actorUnitId` の、`from` 以降で最初の行動（`ACTION_STARTED` 〜 `ACTION_COMPLETED`）。 */
function firstActionOf(events: Events, actorUnitId: string, from = 0) {
  const start = events.findIndex(
    (event, index) =>
      index >= from &&
      event.type === "ACTION_STARTED" &&
      (event.details as { readonly actorUnitId?: string }).actorUnitId === actorUnitId,
  );
  const end = events.findIndex(
    (event, index) => index > start && event.type === "ACTION_COMPLETED",
  );
  return events.slice(start, end + 1);
}

/** 中断した行動では、スキル本体（ダメージ・効果適用・クールタイム設定）が起きない。 */
function expectInterrupted(action: Events, skillDefinitionId: string) {
  const skillEvents = action.filter(
    (event) => details(event).skillDefinitionId === skillDefinitionId,
  );
  // 対象の確定（`TARGETS_SELECTED`）は再確認の通過後なので、中断したスキル使用には現れない。
  expect(skillEvents.map((event) => event.type)).toEqual([
    "SKILL_USE_STARTING",
    "SKILL_USE_INTERRUPTED",
  ]);
  expect(details(skillEvents[1]!).reason).toBe("ACTIVATION_CONDITION_UNMET");
  const afterInterruption = action.slice(action.indexOf(skillEvents[1]!));
  expect(
    afterInterruption.filter((event) =>
      [
        "DAMAGE_APPLIED",
        "EFFECT_APPLIED",
        "MARKER_APPLIED",
        "HEAL_APPLIED",
        "COOLDOWN_STARTED",
      ].includes(event.type),
    ),
  ).toEqual([]);
}

describe("HP-ratio PS triggers across an exercise break (R-PS-01, R-PS-04, R-TEX-03, R-TEX-06)", () => {
  it("IT-R-PS-01-001 [R-PS-01, R-PS-04, R-TEX-04]: 演習版ニーナ／ジーナはHP55%から一撃でブレイクしても、被弾時点の最大HPで50%の跨ぎが成立し、復活の後にPS1が発動する", () => {
    const enemy = unitOf(NINA_ZINA_TEX);
    // 536089 → 294848（55.0%）→ 0。復活後の最大HP 643306 で割り直すと被弾前は約46%に見える。
    const toFiftyFive = (enemy.baseStats.maximumHp - 294_848) / 1000;
    const { events } = exerciseAgainst(enemy, [
      damageEffectAction("ACT_TEST_TO_55", toFiftyFive, "PREVENTED"),
      damageEffectAction("ACT_TEST_LETHAL", 1000, "PREVENTED"),
    ]);

    const first = events.find((event) => event.type === "HIT_POINT_REDUCED")!;
    expect(details(first).hpAfter).toBe(294_848);
    expectFiredAfterRevival(
      breakSequence(events, "HIT_POINT_REDUCED", "SKL_NINA_ZINA_FRONTRUNNER_TEX_PS1"),
    );
  });

  it("IT-R-PS-01-002 [R-PS-01, R-PS-04, R-TEX-04]: フィーのPS2定義はHP45%から一撃でブレイクしても40%の跨ぎが成立し、復活の後に発動して「勝負」が付く", () => {
    const enemy = FEE_AS_EXERCISE_ENEMY;
    const maximumHp = enemy.baseStats.maximumHp;
    const fortyFive = Math.round(maximumHp * 0.45);
    const { events } = exerciseAgainst(enemy, [
      damageEffectAction("ACT_TEST_TO_45", (maximumHp - fortyFive) / 1000, "PREVENTED"),
      damageEffectAction("ACT_TEST_LETHAL", 1000, "PREVENTED"),
    ]);

    const sequence = breakSequence(events, "HIT_POINT_REDUCED", "SKL_FEE_ORGANIZER_PS2");
    expectFiredAfterRevival(sequence);
    const shoubu = events.findIndex(
      (event, index) =>
        index > sequence.passive &&
        event.type === "MARKER_APPLIED" &&
        details(event).markerId === "MARKER_FEE_ORGANIZER_SHOUBU",
    );
    expect(shoubu).toBeGreaterThan(sequence.passive);
  });

  it("IT-R-TEX-03-001 [R-TEX-03, R-ATM-01]: 行動開始時の致死継続ダメージでHP50%から0になっても、フィーのPS2は候補から外れず、復活の後に発動して「勝負」が付く", () => {
    const enemy = FEE_AS_EXERCISE_ENEMY;
    const maximumHp = enemy.baseStats.maximumHp;
    const { events } = exerciseAgainst(enemy, [
      damageEffectAction("ACT_TEST_TO_50", (maximumHp - maximumHp / 2) / 1000, "PREVENTED"),
      lethalPoison,
    ]);

    const tick = events.find((event) => event.type === "CONTINUOUS_DAMAGE_APPLIED")!;
    expect(details(tick).hpBefore! / maximumHp).toBeCloseTo(0.5, 3);
    expect(details(tick).hpAfter).toBe(0);
    const sequence = breakSequence(events, "CONTINUOUS_DAMAGE_APPLIED", "SKL_FEE_ORGANIZER_PS2");
    expectFiredAfterRevival(sequence);
  });
});

describe("selected AS preflight on the latest board (R-ACT-02, EXECUTING #3)", () => {
  it("IT-R-ACT-02-001 [R-ACT-02, R-TEX-03]: 継続ダメージのブレイク後のPS2で「勝負」が付くと、フィーが選択済みのAS1は中断し、ダメージを与えない", () => {
    const enemy = FEE_AS_EXERCISE_ENEMY;
    const maximumHp = enemy.baseStats.maximumHp;
    const { events } = exerciseAgainst(enemy, [
      damageEffectAction("ACT_TEST_TO_50", (maximumHp - maximumHp / 2) / 1000, "PREVENTED"),
      lethalPoison,
    ]);

    expectInterrupted(firstActionOf(events, "enemy:1"), "SKL_FEE_ORGANIZER_AS1");
  });

  it("IT-R-ACT-02-002 [R-ACT-02, R-DOT-01]: 大賀真桜はAS1（自身HP60%以上）を選んだ後、行動開始時の毒で60%を下回るとAS1を中断する", () => {
    const result = runScenario({
      catalog: catalogWith(10_000_000, [halfPoison]),
      command: battleCommand({
        allyFormation: { slots: [formationSlot(MAO, 0)], memoryDefinitionIds: [] },
        enemyFormation: { slots: [formationSlot(ATTACKER, 0)], memoryDefinitionIds: [] },
        turnLimit: 1,
      }),
      randomValues: Array.from({ length: 5000 }, () => 0.5),
      battleIds: [BATTLE_ID],
    });

    const action = firstActionOf(result.events, "ally:1");
    const tick = action.find((event) => event.type === "CONTINUOUS_DAMAGE_APPLIED")!;
    // 真桜は被弾前の満タン（AS1を選べる）で、毒の1回目で半分になる。
    expect(details(tick).hpAfter! / details(tick).hpBefore!).toBeCloseTo(0.5, 3);
    expectInterrupted(action, "SKL_MAO_COMMITTEE_AS1");
  });

  it("IT-R-ACT-02-003 [R-ACT-02, R-TGT-10]: エレーナ【心色見つめるムードメーカー】のAS1は、開始前PSが唯一のHP70%未満の味方を回復すると、対象集合を最新の盤面で数え直して中断する", () => {
    const WOUNDED = "UNIT_TEST_PREFLIGHT_WOUNDED";
    const HEALER = "UNIT_TEST_PREFLIGHT_HEALER";
    const halveSelf = hpCostEffectAction("ACT_TEST_PREFLIGHT_HALVE_SELF", 0.5);
    const heal = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_TEST_PREFLIGHT_FULL_HEAL",
        kind: "HEAL",
        payload: { formula: { kind: "CONSTANT", value: 1_000_000 }, distribution: "EVEN" },
      },
      "effectAction",
    );
    const lowHpAllies = createTargetBindingId("TGT_LOW_HP_ALLIES");
    const healBeforeOtherAllySkill: SkillDefinition = {
      ...selfEffectSkill("SKL_TEST_PREFLIGHT_HEAL_PS", [heal.effectActionDefinitionId]),
      skillType: "PS",
      cost: { resource: "PP", amount: 1 },
      triggers: [
        {
          eventType: "SkillUseStarting",
          category: "TIMING",
          sourceSelector: "OTHER_ALLY",
          targetSelector: "ANY",
          condition: { kind: "TRUE" },
        },
      ],
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: lowHpAllies,
            selector: {
              kind: "SELECT",
              side: "ALLY",
              count: "ALL",
              filters: [{ kind: "HP_RATIO", op: "LT", value: 0.7 }],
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
            target: { kind: "BINDING", targetBindingId: lowHpAllies },
            actions: [{ effectActionDefinitionId: heal.effectActionDefinitionId }],
          },
        ],
      },
    };
    // 負傷役は最速で自身のHPを半分にする。回復役は最遅で、エレーナのスキル使用前に動くPSだけを持つ。
    const halveSkill = selfEffectSkill("SKL_TEST_PREFLIGHT_HALVE", [
      halveSelf.effectActionDefinitionId,
    ]);
    const catalog = new CatalogBuilder()
      .withUnit(
        ...snapshot.units.values(),
        unitDefinition(WOUNDED, {
          baseStats: { maximumHp: 100_000, defense: 1_000_000, actionSpeed: 100_000 },
          activeSkillDefinitionIds: [halveSkill.skillDefinitionId],
        }),
        unitDefinition(HEALER, {
          baseStats: { maximumHp: 100_000, defense: 1_000_000, actionSpeed: 1 },
          passiveSkillDefinitionIds: [healBeforeOtherAllySkill.skillDefinitionId],
        }),
        unitDefinition(ATTACKER, {
          baseStats: { attack: 1, defense: 1_000_000, maximumHp: 10_000_000, actionSpeed: 1 },
        }),
      )
      .withSkill(
        ...snapshot.skills.values(),
        exSkillDefinition(),
        halveSkill,
        healBeforeOtherAllySkill,
      )
      .withEffectAction(...snapshot.effectActions.values(), halveSelf, heal)
      .build();
    const result = runScenario({
      catalog,
      command: battleCommand({
        allyFormation: {
          slots: [formationSlot(ELENA, 0), formationSlot(WOUNDED, 1), formationSlot(HEALER, 2)],
          memoryDefinitionIds: [],
        },
        enemyFormation: { slots: [formationSlot(ATTACKER, 0)], memoryDefinitionIds: [] },
        turnLimit: 1,
      }),
      randomValues: Array.from({ length: 5000 }, () => 0.5),
      battleIds: [BATTLE_ID],
    });

    const action = firstActionOf(result.events, "ally:1");
    expect(action.some((event) => event.type === "HEAL_APPLIED")).toBe(true);
    expectInterrupted(action, "SKL_ELENA_MOODMAKER_AS1");
  });

  it("IT-R-ACT-02-004 [R-ACT-02, R-SKL-05]: 自身HP60%以上を条件とするチャージASも、行動開始時の毒で60%を下回ると、クールタイム設定とチャージ開始の前に中断する", () => {
    const CHARGER = "UNIT_TEST_PREFLIGHT_CHARGER";
    const releaseDamage = damageEffectAction("ACT_TEST_PREFLIGHT_RELEASE", 1, "PREVENTED");
    const charge: SkillDefinition = {
      ...chargeSkill("SKL_TEST_PREFLIGHT_CHARGE", releaseDamage.effectActionDefinitionId),
      activationCondition: {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "HP_RATIO",
        op: "GTE",
        value: 0.6,
      },
      cooldown: { unit: "ACTION", count: 2 },
    };
    const catalog = new CatalogBuilder()
      .withUnit(
        unitDefinition(CHARGER, {
          baseStats: { maximumHp: 100_000, defense: 1_000_000, actionSpeed: 10 },
          activeSkillDefinitionIds: [charge.skillDefinitionId],
        }),
        unitDefinition(ATTACKER, {
          baseStats: {
            attack: 10_000_000,
            defense: 1_000_000,
            maximumHp: 10_000_000,
            actionSpeed: 10_000,
          },
          activeSkillDefinitionIds: [createSkillDefinitionId(ATTACKER_SKILL)],
        }),
      )
      .withSkill(exSkillDefinition(), charge, scriptedSkill([halfPoison]))
      .withEffectAction(releaseDamage, halfPoison)
      .build();
    const result = runScenario({
      catalog,
      command: battleCommand({
        allyFormation: { slots: [formationSlot(CHARGER, 0)], memoryDefinitionIds: [] },
        enemyFormation: { slots: [formationSlot(ATTACKER, 0)], memoryDefinitionIds: [] },
        turnLimit: 1,
      }),
      randomValues: Array.from({ length: 5000 }, () => 0.5),
      battleIds: [BATTLE_ID],
    });

    const action = firstActionOf(result.events, "ally:1");
    const types = action.map((event) => event.type);
    expect(types).toContain("CONTINUOUS_DAMAGE_APPLIED");
    const interruption = action.find((event) => event.type === "SKILL_USE_INTERRUPTED");
    expect(interruption === undefined ? undefined : details(interruption)).toEqual(
      expect.objectContaining({
        skillDefinitionId: "SKL_TEST_PREFLIGHT_CHARGE",
        reason: "ACTIVATION_CONDITION_UNMET",
      }),
    );
    expect(types).not.toContain("COOLDOWN_STARTED");
    expect(types).not.toContain("CHARGE_STARTED");
  });
});
