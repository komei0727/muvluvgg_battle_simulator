import { describe, expect, it } from "vitest";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { CandidateDiagnostics } from "../model/candidate-diagnostics.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import {
  createSkillDefinition,
  type SkillDefinition,
} from "../../catalog/definitions/skill-definition.js";
import type { EffectSequenceInput } from "../../catalog/definitions/effect-sequence.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * 攻撃ごとの実行記録と`UnitAttacked`。敵は左前・中央前・右前・左後の4体で、既定順では
 * 攻撃者の正面（中央前）が先頭になる。会心は`PREVENTED`で抽選を消費しない。
 */
const [LEFT, CENTER, RIGHT, BACK] = ["enemy:left", "enemy:center", "enemy:right", "enemy:back"];
const HIT = "ACT_TEST_HIT";
const DEBUFF = "ACT_TEST_ATK_DOWN";
const RIDER = "ACT_TEST_RIDER";

type Step = EffectSequenceInput["steps"][number];
type Attacks = NonNullable<EffectSequenceInput["attacks"]>;
const FALSE = { kind: "NOT", condition: { kind: "TRUE" } } as const;

function binding(targetBindingId: string) {
  return { kind: "BINDING", targetBindingId } as const;
}
const ORIGIN = binding("TGT_ORIGIN");
const ALL = binding("TGT_ALL");
const OTHERS = binding("TGT_OTHERS");
const LEFT_ONLY = binding("TGT_LEFT");

function hit(target: ReturnType<typeof binding>, ...attackKeys: readonly string[]): Step {
  return {
    kind: "ACTION",
    target,
    actions: attackKeys.map((attackKey) => ({ effectActionDefinitionId: HIT, attackKey })),
  };
}
const debuff: Step = {
  kind: "ACTION",
  target: ORIGIN,
  actions: [{ effectActionDefinitionId: DEBUFF }],
};
const branch = (condition: object, thenSteps: Step[], elseSteps: Step[] = []): Step =>
  ({ kind: "BRANCH", condition, thenSteps, elseSteps }) as Step;

const single = (attackKey: string) => ({ attackKey, attackType: "SINGLE", origin: ORIGIN });
const MULTIPLE: Attacks = [
  {
    attackKey: "MAIN",
    attackType: "MULTIPLE",
    origin: { kind: "FIRST_OF_BINDING", targetBindingId: "TGT_ALL" },
  },
];
const RANGE: Attacks = [{ attackKey: "MAIN", attackType: "RANGE", origin: ORIGIN }];

function effect(id: string, holder: string, extra: Partial<AppliedEffect>): AppliedEffect {
  const definitionId = createEffectActionDefinitionId(`ACT_${id}`);
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    targetUnitId: createBattleUnitId(holder),
    magnitude: 0,
    categories: ["DEBUFF"],
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
    ...extra,
  };
}

/** 攻撃を`coverer`へ引き寄せ、50%を軽減して肩代わりする（引き寄せと肩代わりの組）。 */
function coveredBy(coverer: string): readonly AppliedEffect[] {
  const unitId = createBattleUnitId(coverer);
  return [
    effect("REDIRECT", "ally:attacker", {
      targetRedirect: { redirectToUnitId: unitId, actionKinds: ["DAMAGE"] },
    }),
    effect("COVER", "ally:attacker", {
      cover: { covererUnitId: unitId, damageShareRate: 1, guardRate: 0.5, actionKinds: ["DAMAGE"] },
    }),
  ];
}

interface Setup {
  readonly attacks: Attacks;
  readonly steps: readonly Step[];
  readonly hitCount?: number;
  readonly power?: number;
  readonly rolls?: readonly number[];
  readonly attackerEffects?: readonly AppliedEffect[];
  readonly attackerHp?: number;
  readonly enemyHp?: number;
  readonly enemyEffects?: Readonly<Record<string, readonly AppliedEffect[]>>;
  /** 敵が持つPS。 */
  readonly enemyPassive?: SkillDefinition;
}

function run(setup: Setup) {
  const attacker: BattleUnit = {
    ...testBattleUnit({
      battleUnitId: "ally:attacker",
      unitDefinitionId: "UNIT_TEST_ATTACKER",
      position: { column: "CENTER", row: "FRONT" },
      combatStats: {
        attack: 100,
        defense: 0,
        maximumHp: setup.attackerHp ?? 1000,
        criticalRate: 0,
      },
    }),
    currentAp: 2,
    appliedEffects: setup.attackerEffects ?? [],
  };
  const enemy = (
    id: string,
    column: "LEFT" | "CENTER" | "RIGHT",
    row: "FRONT" | "BACK",
  ): BattleUnit => ({
    ...testBattleUnit({
      battleUnitId: id,
      unitDefinitionId: "UNIT_TEST_ENEMY",
      side: "ENEMY",
      position: { column, row },
      combatStats: { attack: 50, defense: 0, maximumHp: setup.enemyHp ?? 1000 },
    }),
    currentPp: 1,
    appliedEffects: setup.enemyEffects?.[id] ?? [],
  });
  const units = [
    attacker,
    enemy(LEFT, "LEFT", "FRONT"),
    enemy(CENTER, "CENTER", "FRONT"),
    enemy(RIGHT, "RIGHT", "FRONT"),
    enemy(BACK, "LEFT", "BACK"),
  ];
  const skill = createSkillDefinition({
    skillDefinitionId: "SKL_TEST_ATTACK",
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: "TGT_ORIGIN",
          selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
        },
        {
          targetBindingId: "TGT_ALL",
          selector: { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
        },
        {
          targetBindingId: "TGT_LEFT",
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: 1,
            order: ["DEFAULT"],
            filters: [{ kind: "EXCLUDE_RESOLVED_UNIT", reference: ORIGIN }],
          },
        },
        {
          targetBindingId: "TGT_OTHERS",
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: "ALL",
            order: ["DEFAULT"],
            filters: [{ kind: "EXCLUDE_RESOLVED_UNIT", reference: ORIGIN }],
          },
        },
      ],
      attacks: setup.attacks,
      steps: setup.steps,
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "攻撃の実行記録" },
  });
  const actions = [
    createEffectActionDefinition(
      {
        effectActionDefinitionId: HIT,
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "SKILL_POWER", power: setup.power ?? 1 },
          hitCount: setup.hitCount ?? 1,
          critical: { mode: "PREVENTED" },
        },
      },
      "effectAction",
    ),
    createEffectActionDefinition(
      {
        effectActionDefinitionId: DEBUFF,
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: -1 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    ),
  ];
  actions.push(
    createEffectActionDefinition(
      {
        effectActionDefinitionId: RIDER,
        kind: "APPLY_FOLLOW_UP_ATTACK",
        payload: {
          damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.5 } },
          duration: {
            consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
            dispellable: true,
          },
        },
      },
      "effectAction",
    ),
  );
  const passives = setup.enemyPassive === undefined ? [] : [setup.enemyPassive];
  const unitDefinitions = [
    testUnitDefinition("UNIT_TEST_ATTACKER"),
    testUnitDefinition("UNIT_TEST_ENEMY", {
      passiveSkillDefinitionIds: passives.map((passive) => passive.skillDefinitionId),
    }),
  ];
  const candidateDiagnostics = new CandidateDiagnostics({ catalogRevision: "test" });
  const definitions: BattleDefinitions = {
    activeSkillsByUnit: new Map(),
    exSkillByUnit: new Map(),
    effectActions: new Map(actions.map((a) => [a.effectActionDefinitionId, a])),
    unitDefinitions: new Map(unitDefinitions.map((u) => [u.unitDefinitionId, u])),
    skillDefinitions: new Map([skill, ...passives].map((s) => [s.skillDefinitionId, s])),
    candidateDiagnostics,
  };
  const recorder = new EventRecorder(createBattleId("B"));
  const result = resolveSkillUse(
    attacker,
    skill,
    "AS",
    "AS",
    units,
    definitions,
    new SequenceRandomSource([...(setup.rolls ?? [])]),
    recorder,
    1,
    0,
    createActionId("B:action:1"),
    recorder.nextResolutionScopeId(),
  );
  const events = recorder.getEvents();
  return {
    events,
    candidates: candidateDiagnostics.report().entries,
    units: result.units,
    attacked: events
      .filter((event) => event.eventType === "UnitAttacked")
      .map((event) => ({ id: event.payload.attackId, target: event.payload.targetUnitId })),
    redirectedFrom: [
      ...new Set(
        events
          .filter((event) => event.eventType === "DamageRedirected")
          .filter((event) => event.payload.reason === "TARGET_REDIRECT")
          .map((event) => event.payload.originalTargetUnitId),
      ),
    ],
  };
}

const damagedUnits = (events: readonly BattleDomainEvent[]) =>
  events
    .filter((event) => event.eventType === "DamageApplied")
    .map((event) => event.payload.targetUnitId);
const indexOf = (events: readonly BattleDomainEvent[], type: string) =>
  events.findIndex((event) => event.eventType === type);
const evasion = (holder: string) =>
  effect("EVADE", holder, {
    categories: ["BUFF"],
    statusKind: "EVASION",
    statusDetails: { probability: 1 },
  });

describe("攻撃ごとの実行記録（UnitAttacked・attackId）", () => {
  it("UT-R-ATM-UA-001 [R-ATM-03]: 複数体・多段の攻撃は、全対象の処理が終わった直後に先頭の1体へ1回だけUnitAttackedを発行する", () => {
    const { events, attacked } = run({
      attacks: MULTIPLE,
      steps: [hit(ALL, "MAIN"), debuff],
      hitCount: 2,
    });

    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
    const event = events.find((candidate) => candidate.eventType === "UnitAttacked")!;
    expect(event).toMatchObject({
      category: "FACT",
      attackId: "B:attack:1",
      sourceUnitId: "ally:attacker",
      targetUnitIds: [CENTER],
      payload: {
        skillDefinitionId: "SKL_TEST_ATTACK",
        targetUnitId: CENTER,
        skillType: "AS",
        attackId: "B:attack:1",
        attackType: "MULTIPLE",
      },
    });
    expect(event.stateDelta).toBeUndefined();
    const position = events.indexOf(event);
    expect(events.findLastIndex((e) => e.eventType === "DamageApplied")).toBeLessThan(position);
    expect(position).toBeLessThan(indexOf(events, "EffectApplied"));
  });

  it("UT-R-ATM-UA-002 [R-ATM-03]: 起点と周囲を別の参照に分けた範囲攻撃は、最後の参照の後に起点へ1回だけ発行し、全ヒットが同じattackIdを持つ", () => {
    const { events, attacked } = run({
      attacks: RANGE,
      steps: [hit(ORIGIN, "MAIN"), hit(OTHERS, "MAIN")],
    });

    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
    expect(damagedUnits(events)).toHaveLength(4);
    for (const type of ["HitConfirmed", "DamageCalculated", "DamageApplied"]) {
      const ofType = events.filter((event) => event.eventType === type);
      expect(ofType).toHaveLength(4);
      expect(new Set(ofType.map((event) => event.attackId))).toEqual(new Set(["B:attack:1"]));
    }
  });

  it("UT-R-ATM-UA-003 [R-ATM-03]: 起点が全ヒットを回避しても、起点へ発行する", () => {
    const { events, attacked } = run({
      attacks: MULTIPLE,
      steps: [hit(ALL, "MAIN")],
      enemyEffects: { [CENTER]: [evasion(CENTER)] },
    });

    expect(damagedUnits(events)).not.toContain(CENTER);
    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
  });

  it("UT-R-ATM-UA-004 [R-ATM-03]: 並行して進む攻撃は、参照を処理し終えた攻撃から発行する", () => {
    const { attacked } = run({
      attacks: [single("MAIN"), single("EXTRA")],
      steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "EXTRA"), hit(ORIGIN, "MAIN")],
    });

    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:2", "B:attack:1"]);
  });

  it("UT-R-ATM-UA-005 [R-ATM-03]: 繰り返しの各回は独立した攻撃として、回ごとに採番し発行する", () => {
    const { attacked } = run({
      attacks: [single("MAIN")],
      steps: [{ kind: "REPEAT", count: 3, steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "MAIN")] }],
    });

    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:1", "B:attack:2", "B:attack:3"]);
  });

  it("UT-R-ATM-UA-006 [R-ATM-03]: 後続の参照が別分岐で不実行と確定した時点で発行し、その後の効果を待たない", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN")],
      steps: [hit(ORIGIN, "MAIN"), branch(FALSE, [hit(ORIGIN, "MAIN")], [debuff])],
    });

    expect(attacked).toHaveLength(1);
    const position = indexOf(events, "UnitAttacked");
    const branchStarting = events.findIndex(
      (event) => event.eventType === "EffectStepStarting" && event.payload.stepKind === "BRANCH",
    );
    expect(branchStarting).toBeLessThan(position);
    expect(position).toBeLessThan(indexOf(events, "EffectApplied"));
  });

  it("UT-R-ATM-UA-007 [R-ATM-03]: 実行条件を満たさない攻撃は開始せず、採番も発行もしない", () => {
    const { attacked } = run({
      attacks: [single("SKIPPED"), single("BRANCHED"), single("MAIN")],
      steps: [
        { ...hit(ORIGIN, "SKIPPED"), stepCondition: FALSE },
        branch(FALSE, [hit(ORIGIN, "BRANCHED")]),
        hit(ORIGIN, "MAIN"),
      ],
    });

    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
  });

  it("UT-R-ATM-UA-008 [R-ATM-03]: 先の攻撃で対象が戦闘不能になっていれば、後の攻撃は開始しない", () => {
    const { attacked } = run({
      attacks: [single("MAIN"), single("EXTRA")],
      steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "EXTRA")],
      enemyHp: 50,
    });

    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
  });

  it("UT-R-ATM-UA-009 [R-SKL-01]: 中断時は、開始済みで未完了の攻撃だけを開始順に1回ずつ発行し、完了済み・未開始の攻撃は発行しない", () => {
    const reflect = effect("REFLECT", CENTER, {
      categories: ["BUFF"],
      reflect: { formula: { kind: "CONSTANT", value: 40 }, allowRecursiveReflect: false },
    });
    const { events, attacked } = run({
      attacks: ["DONE", "MAIN", "EXTRA", "LATER"].map(single),
      steps: [
        hit(ORIGIN, "DONE"),
        hit(ORIGIN, "MAIN"),
        hit(ORIGIN, "EXTRA"),
        hit(ORIGIN, "EXTRA"),
        hit(ORIGIN, "MAIN"),
        hit(ORIGIN, "LATER"),
      ],
      attackerHp: 100,
      enemyEffects: { [CENTER]: [reflect] },
    });

    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:1", "B:attack:2", "B:attack:3"]);
    const interrupted = indexOf(events, "SkillUseInterrupted");
    expect(interrupted).toBeGreaterThan(
      events.findLastIndex((event) => event.eventType === "UnitAttacked"),
    );
  });

  it("UT-R-ATM-UA-010 [R-HIT-03]: 暗闇で攻撃がMISSしても、開始していた攻撃として元の対象へ1回発行する", () => {
    const blind = effect("BLIND", "ally:attacker", {
      statusKind: "BLIND",
      statusDetails: { probability: 1 },
    });
    const { events, attacked } = run({
      attacks: MULTIPLE,
      steps: [hit(ALL, "MAIN")],
      attackerEffects: [blind],
      rolls: [0],
    });

    expect(damagedUnits(events)).toEqual([]);
    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
    expect(indexOf(events, "EffectMissed")).toBeLessThan(indexOf(events, "UnitAttacked"));
  });

  it("UT-R-INT-02-UA-001 [R-INT-02]: 複数体の攻撃では、選択順の先頭の1体分だけを全ヒット肩代わりし、攻撃後は元の先頭へ発行する", () => {
    const { events, attacked, redirectedFrom } = run({
      attacks: MULTIPLE,
      steps: [hit(ALL, "MAIN")],
      hitCount: 2,
      attackerEffects: coveredBy(RIGHT),
    });

    expect(redirectedFrom).toEqual([CENTER]);
    expect(damagedUnits(events)).toEqual([RIGHT, RIGHT, LEFT, LEFT, RIGHT, RIGHT, BACK, BACK]);
    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
    const damages = events
      .filter((event) => event.eventType === "DamageApplied")
      .map((event) => event.payload.calculatedDamage);
    // 自分自身が受ける分は、別の1体分を引き受けた攻撃では軽減されない。
    expect(damages[4]).toBe(damages[2]);
    expect(damages[0]).toBeLessThan(damages[2]!);
  });

  it("UT-R-INT-02-UA-002 [R-INT-02]: 範囲攻撃では、処理順や起点ではなく前列・絶対左を優先した1体分だけを肩代わりする", () => {
    const { events, attacked, redirectedFrom } = run({
      attacks: RANGE,
      steps: [hit(ORIGIN, "MAIN"), hit(OTHERS, "MAIN")],
      attackerEffects: coveredBy(BACK),
    });

    expect(redirectedFrom).toEqual([LEFT]);
    expect(damagedUnits(events)).toContain(CENTER);
    expect(damagedUnits(events)).not.toContain(LEFT);
    expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
  });

  it("UT-R-INT-02-UA-003 [R-INT-02]: 範囲内に他の生存対象がなければ、肩代わり者は自分が受ける分を軽減する", () => {
    const { events } = run({
      attacks: RANGE,
      steps: [hit(ORIGIN, "MAIN")],
      attackerEffects: coveredBy(CENTER),
    });

    expect(
      events
        .filter((event) => event.eventType === "DamageRedirected")
        .map((event) => [event.payload.reason, event.payload.newTargetUnitId]),
    ).toEqual([["COVER", CENTER]]);
  });

  it("UT-R-INT-02-UA-004 [R-INT-03][R-LNK-01]: 反射・リンクのダメージはattackIdを持たず、UnitAttackedを増やさない", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN")],
      steps: [hit(ORIGIN, "MAIN")],
      enemyEffects: {
        [CENTER]: [
          effect("REFLECT", CENTER, {
            categories: ["BUFF"],
            reflect: { formula: { kind: "CONSTANT", value: 10 }, allowRecursiveReflect: false },
          }),
          effect("LINK", CENTER, {
            damageLink: { linkToUnitId: createBattleUnitId(LEFT), linkRate: 0.5 },
          }),
        ],
      },
    });

    expect(attacked).toHaveLength(1);
    const applied = events.filter((event) => event.eventType === "DamageApplied");
    expect(applied.map((event) => [event.payload.targetUnitId, event.attackId])).toEqual([
      [CENTER, "B:attack:1"],
      [LEFT, undefined],
      ["ally:attacker", undefined],
    ]);
  });

  it.each([
    { name: "追撃", id: "TEST_RIDER", extra: { isFollowUpAttack: true } },
    {
      name: "攻撃時追加攻撃",
      id: "TEST_BONUS",
      extra: { isAttackDamageBonus: true, magnitude: 7 },
    },
  ] as const)(
    "UT-R-INT-02-UA-005 [R-INT-02][R-FUP-01][R-DMG-06]: $nameも元の攻撃に属し、引き受けた1体分だけが肩代わりされ直す",
    ({ id, extra }) => {
      const { events, attacked } = run({
        attacks: MULTIPLE,
        steps: [hit(ALL, "MAIN")],
        attackerEffects: [
          ...coveredBy(RIGHT),
          effect(id, "ally:attacker", { categories: ["BUFF"], ...extra }),
        ],
      });

      const riding = events.filter(
        (event) =>
          event.eventType === "DamageApplied" &&
          event.payload.effectActionDefinitionId === `ACT_${id}`,
      );
      expect(riding.map((event) => event.attackId)).toEqual(new Array(4).fill("B:attack:1"));
      expect(riding.map((event) => event.targetUnitIds)).toEqual([
        [RIGHT],
        [LEFT],
        [RIGHT],
        [BACK],
      ]);
      expect(attacked).toHaveLength(1);
    },
  );

  /** 攻撃時に追加ヒットを1回加えるサブユニット。 */
  const subUnit = effect("TEST_SUBUNIT", "ally:attacker", {
    categories: ["BUFF"],
    subUnit: {
      durability: 200,
      additionalDamage: { formula: { kind: "CONSTANT", value: 60 } },
    },
  });
  const rider = effect("TEST_RIDER", "ally:attacker", {
    // 付与時の攻撃力100 × 威力0.5。
    magnitude: 50,
    categories: ["BUFF"],
    isFollowUpAttack: true,
  });
  const lastDamageOf = (events: readonly BattleDomainEvent[], attackId: string) =>
    events.findLastIndex(
      (event) => event.eventType === "DamageApplied" && event.attackId === attackId,
    );
  const attackedIndexOf = (events: readonly BattleDomainEvent[], attackId: string) =>
    events.findIndex(
      (event) => event.eventType === "UnitAttacked" && event.payload.attackId === attackId,
    );

  it.each([
    { name: "サブユニット追加ヒット", held: subUnit },
    { name: "追撃", held: rider },
  ])(
    "UT-R-ATM-UA-011 [R-ATM-03][R-SUB-02][R-FUP-01]: $nameが対象を倒す攻撃は、その撃破の後に完了を記録する",
    ({ held }) => {
      const { events, attacked } = run({
        attacks: [single("MAIN")],
        steps: [hit(ORIGIN, "MAIN"), debuff],
        enemyHp: 120,
        attackerEffects: [held],
      });

      expect(damagedUnits(events)).toEqual([CENTER, CENTER]);
      expect(attacked).toEqual([{ id: "B:attack:1", target: CENTER }]);
      expect(indexOf(events, "UnitDefeated")).toBeGreaterThan(lastDamageOf(events, "B:attack:1"));
      expect(indexOf(events, "UnitAttacked")).toBeGreaterThan(indexOf(events, "UnitDefeated"));
    },
  );

  it("UT-R-ATM-UA-012 [R-ATM-03]: 追加ヒットが残る攻撃だけ完了を待ち、残らない攻撃は先に記録する", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN"), single("EXTRA")],
      steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "EXTRA")],
      attackerEffects: [
        {
          ...rider,
          duration: {
            definition: {
              dispellable: true,
              linkedEffectGroupId: null,
              consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
            },
            consumptionRemaining: 1,
          },
        },
      ],
    });

    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:2", "B:attack:1"]);
    for (const { id } of attacked) {
      expect(attackedIndexOf(events, id)).toBeGreaterThan(lastDamageOf(events, id));
    }
  });

  it("UT-R-ATM-UA-013 [R-ATM-03]: 繰り返しの各回の攻撃は、それぞれの最後の追加ヒットの直後に、次の攻撃の追加ヒットより先に記録する", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN")],
      steps: [{ kind: "REPEAT", count: 2, steps: [hit(ORIGIN, "MAIN")] }],
      attackerEffects: [subUnit],
    });

    expect(damagedUnits(events)).toHaveLength(4);
    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:1", "B:attack:2"]);
    for (const { id } of attacked) {
      expect(attackedIndexOf(events, id)).toBeGreaterThan(lastDamageOf(events, id));
    }
    // 元のヒット2回の後は、攻撃1の追加ヒット・完了、攻撃2の追加ヒット・完了の順になる。
    expect(attackedIndexOf(events, "B:attack:1")).toBeLessThan(lastDamageOf(events, "B:attack:2"));
  });

  it("UT-R-ATM-UA-015 [R-ATM-03][R-FUP-01]: 別々の攻撃に相乗りした追撃は、それぞれの追撃の直後に元の攻撃の完了を記録する", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN"), single("EXTRA")],
      steps: [
        hit(ORIGIN, "MAIN"),
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: RIDER }],
        },
        hit(ORIGIN, "EXTRA"),
      ],
      attackerEffects: [rider],
    });

    expect(damagedUnits(events)).toHaveLength(4);
    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:1", "B:attack:2"]);
    for (const { id } of attacked) {
      expect(attackedIndexOf(events, id)).toBeGreaterThan(lastDamageOf(events, id));
    }
    expect(attackedIndexOf(events, "B:attack:1")).toBeLessThan(lastDamageOf(events, "B:attack:2"));
  });

  it("UT-R-ATM-UA-016 [R-ATM-03][R-SUB-02]: 複数体への2攻撃では、対象をまたいで残る追加ヒットを数え、各攻撃の最後の1件の直後に記録する", () => {
    const { events, attacked } = run({
      attacks: [...MULTIPLE, { ...MULTIPLE[0]!, attackKey: "EXTRA" }],
      steps: [hit(ALL, "MAIN"), hit(ALL, "EXTRA")],
      attackerEffects: [subUnit],
    });

    // 追加ヒットは対象の初出順に並び、最後の対象で攻撃1、攻撃2の順に終わる。
    const tail = events
      .filter((event) => event.eventType === "DamageApplied" || event.eventType === "UnitAttacked")
      .slice(-4)
      .map((event) => [event.eventType, event.attackId]);
    expect(tail).toEqual([
      ["DamageApplied", "B:attack:1"],
      ["UnitAttacked", "B:attack:1"],
      ["DamageApplied", "B:attack:2"],
      ["UnitAttacked", "B:attack:2"],
    ]);
    expect(attacked).toHaveLength(2);
  });

  it("UT-R-ATM-UA-017 [R-ATM-03][R-SUB-02]: 倒した対象への追加ヒットは発生しないため待たず、次の攻撃のダメージより先に記録する", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN"), { ...MULTIPLE[0]!, attackKey: "EXTRA" }],
      steps: [hit(ORIGIN, "MAIN"), hit(ALL, "EXTRA")],
      enemyHp: 100,
      attackerEffects: [subUnit],
    });

    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:1", "B:attack:2"]);
    const next = events.findIndex(
      (event) => event.eventType === "DamageApplied" && event.attackId === "B:attack:2",
    );
    expect(next).toBeGreaterThan(-1);
    expect(attackedIndexOf(events, "B:attack:1")).toBeLessThan(next);
  });

  it("UT-R-ATM-UA-014 [R-SKL-01]: 追加ヒットの途中で使用者が倒れたら、待っていた攻撃を開始順に1回ずつ記録する", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN"), single("EXTRA")],
      steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "EXTRA")],
      attackerHp: 60,
      attackerEffects: [subUnit],
      enemyEffects: {
        [CENTER]: [
          effect("REFLECT", CENTER, {
            categories: ["BUFF"],
            reflect: { formula: { kind: "CONSTANT", value: 90 }, allowRecursiveReflect: false },
          }),
        ],
      },
    });

    // 反射はサブユニットが先に吸収し、1回目の追加ヒットへの反射で使用者が倒れる。
    expect(attacked.map(({ id }) => id)).toEqual(["B:attack:1", "B:attack:2"]);
    expect(damagedUnits(events).filter((id) => id === CENTER)).toHaveLength(3);
    expect(indexOf(events, "UnitAttacked")).toBeGreaterThan(lastDamageOf(events, "B:attack:1"));
    expect(indexOf(events, "SkillUseInterrupted")).toBeGreaterThan(
      events.findLastIndex((event) => event.eventType === "UnitAttacked"),
    );
  });

  it("UT-R-EFF-07-UA-001 [R-EFF-07]: 同じ攻撃の2参照（各3ヒット）は攻撃回数の効果を参照ごとに1回ずつ減らし、UnitAttackedは1回だけ発行する", () => {
    const { events, attacked } = run({
      attacks: [single("MAIN")],
      steps: [hit(ORIGIN, "MAIN", "MAIN")],
      hitCount: 3,
      attackerEffects: [
        effect("CONSUMED", "ally:attacker", {
          duration: {
            definition: {
              dispellable: true,
              linkedEffectGroupId: null,
              consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 2 },
            },
            consumptionRemaining: 2,
          },
        }),
      ],
    });

    expect(
      events
        .filter((event) => event.eventType === "EffectConsumptionChanged")
        .map((event) => [event.payload.before, event.payload.after]),
    ).toEqual([
      [2, 1],
      [1, 0],
    ]);
    expect(attacked).toHaveLength(1);
  });

  describe("致死耐えの精算と攻撃の完了", () => {
    /** 耐えはHP1、`AFTER_ATTACK`で固定40を回復する。 */
    const survival = (holder: string, id = "SURVIVAL", count = 1) =>
      effect(id, holder, {
        categories: ["BUFF"],
        deathSurvival: {
          survivalHp: { kind: "CONSTANT", value: 1 },
          healAfterSurvival: { kind: "CONSTANT", value: 40 },
          healTiming: "AFTER_ATTACK",
        },
        duration: {
          definition: {
            dispellable: true,
            linkedEffectGroupId: null,
            consumption: { kind: "LETHAL_DAMAGE", maxCount: count },
          },
          consumptionRemaining: count,
        },
      });
    const weakSubUnit = (value: number): AppliedEffect => ({
      ...subUnit,
      subUnit: { ...subUnit.subUnit!, additionalDamage: { formula: { kind: "CONSTANT", value } } },
    });
    const attackNumber = (id: string | undefined) => id?.replace("B:attack:", "") ?? "-";
    /** HPの推移・耐えの消費・失効・攻撃の完了だけを順に並べる。 */
    const trace = (events: readonly BattleDomainEvent[]): readonly string[] =>
      events.flatMap((event) => {
        switch (event.eventType) {
          case "HitPointReduced":
            return [`hit${attackNumber(event.attackId)}:${event.payload.hpAfter}`];
          case "EffectConsumptionChanged":
            return [`consume:${event.payload.before}>${event.payload.after}`];
          case "EffectExpired":
            return ["expire"];
          case "HealApplied":
            return [`heal:${event.payload.hpAfter}`];
          case "UnitAttacked":
            return [`attacked${attackNumber(event.payload.attackId)}`];
          case "SkillUseInterrupted":
            return ["interrupted"];
          default:
            return [];
        }
      });

    it("UT-R-ATM-UA-018 [R-ATM-03][R-INT-01][R-SUB-02]: 参照の最後の追加ヒットで耐えたら、消費・失効・回復を終えてから攻撃を完了し、次の攻撃の追加ヒットへ進む", () => {
      const { events } = run({
        attacks: [single("MAIN"), single("EXTRA")],
        steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "EXTRA")],
        power: 0.45,
        enemyHp: 100,
        attackerEffects: [weakSubUnit(10)],
        enemyEffects: { [CENTER]: [survival(CENTER)] },
      });

      expect(trace(events)).toEqual([
        "hit1:55",
        "hit2:10",
        "hit1:1",
        "consume:1>0",
        "expire",
        "heal:41",
        "attacked1",
        "hit2:31",
        "attacked2",
      ]);
    });

    it("UT-R-ATM-UA-019 [R-ATM-03][R-INT-01]: 後の攻撃に追加ヒットがなくても、耐えた攻撃は同じHPで完了する", () => {
      const { events } = run({
        attacks: [single("MAIN"), single("EXTRA")],
        steps: [hit(ORIGIN, "MAIN"), branch(FALSE, [hit(ORIGIN, "EXTRA")])],
        power: 0.9,
        enemyHp: 100,
        attackerEffects: [weakSubUnit(10)],
        enemyEffects: { [CENTER]: [survival(CENTER)] },
      });

      expect(trace(events)).toEqual([
        "hit1:10",
        "hit1:1",
        "consume:1>0",
        "expire",
        "heal:41",
        "attacked1",
      ]);
    });

    it("UT-R-ATM-UA-020 [R-ATM-03][R-INT-01][R-EFF-07]: 同じ攻撃の2参照は別々に耐えて精算・回復し、完了は2参照目の精算後だけになる", () => {
      const { events } = run({
        attacks: [single("MAIN")],
        steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "MAIN")],
        hitCount: 3,
        enemyHp: 100,
        enemyEffects: { [CENTER]: [survival(CENTER, "SURVIVAL", 2)] },
      });

      expect(trace(events)).toEqual([
        "hit1:1",
        "hit1:1",
        "hit1:1",
        "consume:2>1",
        "heal:41",
        "hit1:1",
        "hit1:1",
        "hit1:1",
        "consume:1>0",
        "expire",
        "heal:41",
        "attacked1",
      ]);
    });

    it("UT-R-ATM-UA-021 [R-ATM-03][R-INT-01]: 2参照目が不実行と確定したら、精算済みの攻撃をその時点で完了する", () => {
      const { events } = run({
        attacks: [single("MAIN")],
        steps: [hit(ORIGIN, "MAIN"), branch(FALSE, [hit(ORIGIN, "MAIN")]), debuff],
        enemyHp: 100,
        enemyEffects: { [CENTER]: [survival(CENTER)] },
      });

      expect(trace(events)).toEqual(["hit1:1", "consume:1>0", "expire", "heal:41", "attacked1"]);
      expect(indexOf(events, "UnitAttacked")).toBeLessThan(indexOf(events, "EffectApplied"));
    });

    it("UT-R-ATM-UA-022 [R-ATM-03][R-INT-01][R-FUP-01]: 追加ヒットの精算、区間末の失効、追撃、ライダーの精算の順に進み、最後に元の攻撃を完了する", () => {
      const { events } = run({
        attacks: [single("MAIN")],
        steps: [hit(ORIGIN, "MAIN")],
        power: 0.9,
        enemyHp: 100,
        attackerEffects: [
          weakSubUnit(10),
          {
            ...rider,
            duration: {
              definition: {
                dispellable: true,
                linkedEffectGroupId: null,
                consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
              },
              consumptionRemaining: 1,
            },
          },
        ],
        enemyEffects: { [CENTER]: [survival(CENTER, "SURVIVAL", 2)] },
      });

      expect(trace(events)).toEqual([
        "consume:1>0",
        "hit1:10",
        "hit1:1",
        "consume:2>1",
        "heal:41",
        "expire",
        "hit1:1",
        "consume:1>0",
        "expire",
        "heal:41",
        "attacked1",
      ]);
    });

    it("UT-R-ATM-UA-023 [R-ATM-03][R-INT-01][R-FUP-01]: 複数の追撃は1件ごとに耐えを精算し、相乗りした攻撃は最後の追撃の精算後に完了する", () => {
      const { events } = run({
        attacks: [single("MAIN")],
        steps: [hit(ORIGIN, "MAIN")],
        power: 0.9,
        enemyHp: 100,
        attackerEffects: [rider, { ...rider, effectInstanceId: createEffectInstanceId("RIDER2") }],
        enemyEffects: { [CENTER]: [survival(CENTER, "SURVIVAL", 2)] },
      });

      expect(trace(events)).toEqual([
        "hit1:10",
        "hit1:1",
        "consume:2>1",
        "heal:41",
        "hit1:1",
        "consume:1>0",
        "expire",
        "heal:41",
        "attacked1",
      ]);
    });

    it("UT-R-ATM-UA-024 [R-ATM-03][R-FUP-01]: 全弾が外れて追撃が成立しなければ、DAMAGE区間の終わりに攻撃を完了する", () => {
      const { events } = run({
        attacks: [single("MAIN")],
        steps: [hit(ORIGIN, "MAIN"), debuff],
        attackerEffects: [rider],
        enemyEffects: { [CENTER]: [evasion(CENTER)] },
      });

      expect(trace(events)).toEqual(["attacked1"]);
      expect(indexOf(events, "UnitAttacked")).toBeLessThan(indexOf(events, "EffectApplied"));
    });

    it("UT-R-ATM-UA-025 [R-SKL-01][R-INT-01][R-SUB-02]: 追加ヒットの途中で使用者が倒れたら、使った耐えだけを攻撃をまたいで使用順に精算してから、攻撃を開始順に閉じる", () => {
      const { events, units } = run({
        attacks: [
          { ...MULTIPLE[0]!, attackKey: "MAIN" },
          { ...MULTIPLE[0]!, attackKey: "EXTRA" },
        ],
        steps: [hit(ALL, "MAIN", "EXTRA")],
        enemyHp: 100,
        attackerHp: 60,
        attackerEffects: [weakSubUnit(10)],
        enemyEffects: {
          [CENTER]: [
            survival(CENTER, "SURVIVAL_CENTER", 2),
            effect("REFLECT", CENTER, {
              categories: ["BUFF"],
              reflect: { formula: { kind: "CONSTANT", value: 90 }, allowRecursiveReflect: false },
            }),
          ],
          [LEFT]: [survival(LEFT, "SURVIVAL_LEFT", 2)],
          [BACK]: [survival(BACK, "SURVIVAL_BACK"), evasion(BACK)],
        },
      });

      // 反射はサブユニットが2回目まで吸収し、最初の追加ヒットへの反射で使用者が倒れる。
      expect(
        events
          .filter((event) => event.eventType === "EffectConsumptionChanged")
          .map((event) => [event.payload.effectInstanceId, event.payload.after]),
      ).toEqual([
        ["SURVIVAL_CENTER", 1],
        ["SURVIVAL_CENTER", 0],
        ["SURVIVAL_LEFT", 1],
        ["SURVIVAL_LEFT", 0],
      ]);
      expect(trace(events).slice(-4)).toEqual(["heal:81", "attacked1", "attacked2", "interrupted"]);
      const unused = units.find((unit) => unit.battleUnitId === BACK)!;
      expect(unused.appliedEffects[0]!.duration.consumptionRemaining).toBe(1);
    });

    it("UT-R-ATM-UA-026 [R-ATM-03][R-INT-01][R-SUB-02]: 次の攻撃が残りの対象を倒したら、耐えの予約を外して先の攻撃を閉じてから、次の対象へ進む", () => {
      const { events } = run({
        attacks: [
          { attackKey: "MAIN", attackType: "SINGLE", origin: LEFT_ONLY },
          { ...MULTIPLE[0]!, attackKey: "EXTRA" },
        ],
        steps: [hit(LEFT_ONLY, "MAIN"), hit(ALL, "EXTRA")],
        enemyHp: 100,
        attackerEffects: [weakSubUnit(10)],
        enemyEffects: { [LEFT]: [survival(LEFT)] },
      });

      expect(trace(events)).toEqual([
        "hit1:1",
        "hit2:0",
        "hit2:0",
        "consume:1>0",
        "expire",
        "attacked1",
        "hit2:0",
        "hit2:0",
        "attacked2",
      ]);
    });

    it("UT-R-ATM-UA-027 [R-ATM-03][R-LNK-02][R-SUB-02]: 多段の途中で派生ダメージが残りの対象を倒しても、次のヒットの前に先の攻撃を閉じる", () => {
      const { events } = run({
        attacks: [{ attackKey: "MAIN", attackType: "SINGLE", origin: LEFT_ONLY }, single("EXTRA")],
        steps: [hit(LEFT_ONLY, "MAIN"), hit(ORIGIN, "EXTRA")],
        power: 0.45,
        hitCount: 2,
        enemyHp: 100,
        attackerEffects: [weakSubUnit(10)],
        enemyEffects: {
          [CENTER]: [
            effect("LINK", CENTER, {
              damageLink: { linkToUnitId: createBattleUnitId(LEFT), linkRate: 0.5 },
            }),
          ],
        },
      });

      const order = events.flatMap((event) =>
        event.eventType === "UnitAttacked"
          ? [`attacked${attackNumber(event.payload.attackId)}`]
          : event.eventType === "DamageCalculated" && event.attackId === "B:attack:2"
            ? ["calculated2"]
            : event.eventType === "UnitDefeated"
              ? ["defeated"]
              : [],
      );
      expect(order.slice(0, 4)).toEqual(["calculated2", "defeated", "attacked1", "calculated2"]);
    });

    // 精算前（HP1）ではどちらも成立しない。HP40%以上は攻撃1の完了時（HP41）だけ成立し、攻撃2で
    // 減った後（HP31）の発動直前確認で不成立になる。HP30%以上は最後まで成立する。
    it.each([
      { ratio: 0.4, detectedAt: ["B:attack:1"], activations: 0 },
      { ratio: 0.3, detectedAt: ["B:attack:1", "B:attack:2"], activations: 1 },
    ])(
      "UT-R-ATM-UA-028 [R-ATM-01][R-ATM-03][R-INT-01]: 攻撃後のPS（残HP$ratio以上）の候補は回復まで終えた盤面で検出し、発動はスキル使用の完了後に改めて確認する",
      ({ ratio, detectedAt, activations }) => {
        const { events, candidates } = run({
          attacks: [single("MAIN"), single("EXTRA")],
          steps: [hit(ORIGIN, "MAIN"), hit(ORIGIN, "EXTRA")],
          power: 0.45,
          enemyHp: 100,
          attackerEffects: [weakSubUnit(10)],
          enemyEffects: { [CENTER]: [survival(CENTER)] },
          enemyPassive: createSkillDefinition({
            skillDefinitionId: "SKL_TEST_AFTER_ATTACK",
            skillType: "PS",
            cost: { resource: "PP", amount: 1 },
            triggers: [
              {
                eventType: "UnitAttacked",
                category: "FACT",
                sourceSelector: "ENEMY",
                targetSelector: "SELF",
                condition: {
                  kind: "TARGET_STATE",
                  target: { kind: "SELF" },
                  field: "HP_RATIO",
                  op: "GTE",
                  value: ratio,
                },
              },
            ],
            resolution: {
              kind: "IMMEDIATE",
              targetBindings: [],
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "SELF" },
                  actions: [{ effectActionDefinitionId: DEBUFF }],
                },
              ],
            },
            cooldown: { unit: "ACTION", count: 0 },
            traits: {},
            metadata: { displayName: "攻撃された後" },
          }),
        });

        const detected = candidates.filter((entry) => entry.kind === "PassiveCandidateDetected");
        expect(detected.map((entry) => entry.trigger.eventId)).toEqual(
          detectedAt.map((id) => events[attackedIndexOf(events, id)]!.eventId),
        );
        const activated = events.filter((event) => event.eventType === "PassiveActivated");
        expect(activated).toHaveLength(activations);
        for (const event of activated) {
          expect(events.indexOf(event)).toBeGreaterThan(indexOf(events, "SkillUseCompleted"));
        }
      },
    );
  });
});
