import { describe, expect, it } from "vitest";
import { EventRecorder } from "../events/event-recorder.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinitionInput } from "../../catalog/definitions/effect-action-definition.js";
import {
  createSkillDefinition,
  type SkillDefinitionInput,
} from "../../catalog/definitions/skill-definition.js";
import type { EffectSequenceInput } from "../../catalog/definitions/effect-sequence.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * R-HIT-03: 効果単位の暗闇判定。敵は左前・中央前・右前の3体で、既定順では攻撃者の正面
 * （中央前）が先頭になる。会心は`PREVENTED`で抽選を消費しないため、抽選値は暗闇の判定だけに
 * 使われる。暗闇の確率は50%で、`MISS`・`PASS`がその結果を決める。
 */
const [LEFT, CENTER, RIGHT] = ["enemy:left", "enemy:center", "enemy:right"];
const ATTACKER = "ally:attacker";
const MISS = 0.1;
const PASS = 0.9;

const HIT = "ACT_TEST_HIT";
const SPLASH = "ACT_TEST_SPLASH";
const DEBUFF = "ACT_TEST_DEBUFF";
const BUFF = "ACT_TEST_BUFF";
const SELF_BLIND = "ACT_TEST_SELF_BLIND";
const PARENT = "ACT_TEST_PARENT";
const CHILD = "ACT_TEST_CHILD";
const DRAIN = "ACT_TEST_DRAIN";
const HEAL = "ACT_TEST_HEAL";

type Step = EffectSequenceInput["steps"][number];
type Action = NonNullable<Step["actions"]>[number];
type Target = NonNullable<Step["target"]>;

const binding = (targetBindingId: string): Target => ({ kind: "BINDING", targetBindingId });
const ORIGIN = binding("TGT_ORIGIN");
const OTHERS = binding("TGT_OTHERS");
const ALL = binding("TGT_ALL");
const SELF: Target = { kind: "SELF" };

const MAIN = { attackKey: "MAIN" };
const ref = (effectActionDefinitionId: string, extra: Partial<Action> = {}): Action => ({
  effectActionDefinitionId,
  ...extra,
});
const act = (target: Target, ...actions: readonly Action[]): Step => ({
  kind: "ACTION",
  target,
  actions,
});
const NEVER: Partial<Step> = {
  stepCondition: { kind: "NOT", condition: { kind: "TRUE" } },
};
const whenLastResult = (field: string, value: string, thenSteps: readonly Step[]): Step => ({
  kind: "BRANCH",
  condition: { kind: "LAST_RESULT", field, op: "EQ", value },
  thenSteps,
  elseSteps: [],
});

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
const blind = (id: string): AppliedEffect =>
  effect(id, ATTACKER, { statusKind: "BLIND", statusDetails: { probability: 0.5 } });

const statMod = (
  id: string,
  value: number,
  duration: object = {},
  formula: object = { kind: "CONSTANT", value },
): EffectActionDefinitionInput => ({
  effectActionDefinitionId: id,
  kind: "APPLY_STAT_MOD",
  payload: {
    stat: "ATTACK",
    valueType: "FIXED",
    formula,
    stacking: { mode: "STACKABLE" },
    duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true, ...duration },
  },
});
const linked = (role: "PARENT" | "CHILD") => ({
  linkedEffectGroupId: "GROUP_TEST",
  linkedEffectGroupScope: "SKILL_USE",
  linkedEffectGroupRole: role,
});

interface Setup {
  readonly steps: readonly Step[];
  readonly attacks?: EffectSequenceInput["attacks"];
  readonly rolls?: readonly number[];
  readonly blinds?: number;
  readonly hitCount?: number;
  readonly attackerHp?: number;
  readonly attackerEffects?: readonly AppliedEffect[];
  readonly enemyHp?: Readonly<Record<string, number>>;
  readonly enemyEffects?: Readonly<Record<string, readonly AppliedEffect[]>>;
  readonly enemyPassives?: readonly SkillDefinitionInput[];
}

function run(setup: Setup) {
  const damage = (id: string): EffectActionDefinitionInput => ({
    effectActionDefinitionId: id,
    kind: "DAMAGE",
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: setup.hitCount ?? 1,
      critical: { mode: "PREVENTED" },
    },
  });
  const actions = [
    damage(HIT),
    damage(SPLASH),
    statMod(DEBUFF, -1),
    statMod(BUFF, 1),
    statMod(
      DRAIN,
      0,
      {},
      {
        kind: "DAMAGE_DEALT_RATIO",
        sourceResult: "LAST_DAMAGE_DEALT",
        ratio: 1,
      },
    ),
    statMod(PARENT, -1, linked("PARENT")),
    statMod(CHILD, -1, linked("CHILD")),
    {
      effectActionDefinitionId: HEAL,
      kind: "HEAL",
      payload: { formula: { kind: "CONSTANT", value: 100 } },
    } as EffectActionDefinitionInput,
    {
      effectActionDefinitionId: SELF_BLIND,
      kind: "APPLY_STATUS",
      payload: {
        status: "BLIND",
        probability: 0.5,
        duration: { timeLimit: { unit: "ACTION", count: 2 }, dispellable: true },
      },
    } as EffectActionDefinitionInput,
  ].map((input) => createEffectActionDefinition(input, "effectAction"));

  const attacker: BattleUnit = {
    ...testBattleUnit({
      battleUnitId: ATTACKER,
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
    appliedEffects: [
      ...Array.from({ length: setup.blinds ?? 1 }, (_, index) => blind(`BLIND_${index + 1}`)),
      ...(setup.attackerEffects ?? []),
    ],
  };
  const enemy = (id: string, column: "LEFT" | "CENTER" | "RIGHT"): BattleUnit => ({
    ...testBattleUnit({
      battleUnitId: id,
      unitDefinitionId: "UNIT_TEST_ENEMY",
      side: "ENEMY",
      position: { column, row: "FRONT" },
      combatStats: { attack: 50, defense: 0, maximumHp: 1000 },
    }),
    currentHp: setup.enemyHp?.[id] ?? 1000,
    currentPp: 2,
    appliedEffects: setup.enemyEffects?.[id] ?? [],
  });
  const units = [attacker, enemy(LEFT, "LEFT"), enemy(CENTER, "CENTER"), enemy(RIGHT, "RIGHT")];
  const skill = createSkillDefinition({
    skillDefinitionId: "SKL_TEST_SKILL",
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
          targetBindingId: "TGT_ALL_WITH_DEFEATED",
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: "ALL",
            order: ["DEFAULT"],
            includeDefeated: true,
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
      attacks: setup.attacks ?? [{ attackKey: "MAIN", attackType: "RANGE", origin: ORIGIN }],
      steps: setup.steps,
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "暗闇の判定" },
  });
  const passives = (setup.enemyPassives ?? []).map((passive) => createSkillDefinition(passive));
  const definitions: BattleDefinitions = {
    activeSkillsByUnit: new Map(),
    exSkillByUnit: new Map(),
    effectActions: new Map(actions.map((a) => [a.effectActionDefinitionId, a])),
    unitDefinitions: new Map(
      [
        testUnitDefinition("UNIT_TEST_ATTACKER"),
        testUnitDefinition("UNIT_TEST_ENEMY", {
          passiveSkillDefinitionIds: passives.map((passive) => passive.skillDefinitionId),
        }),
      ].map((u) => [u.unitDefinitionId, u]),
    ),
    skillDefinitions: new Map([skill, ...passives].map((s) => [s.skillDefinitionId, s])),
  };
  const recorder = new EventRecorder(createBattleId("B"));
  const random = new SequenceRandomSource([...(setup.rolls ?? [])]);
  const result = resolveSkillUse(
    attacker,
    skill,
    "AS",
    "AS",
    units,
    definitions,
    random,
    recorder,
    1,
    0,
    createActionId("B:action:1"),
    recorder.nextResolutionScopeId(),
  );
  // どのテストも、宣言した回数ちょうどだけ抽選することを同時に確かめる。
  random.assertFullyConsumed();
  const events = recorder.getEvents();
  const of = <Type extends (typeof events)[number]["eventType"]>(eventType: Type) =>
    events.filter(
      (event): event is Extract<(typeof events)[number], { eventType: Type }> =>
        event.eventType === eventType,
    );
  const settled = [...of("SkillUseCompleted"), ...of("SkillUseInterrupted")].find(
    (event) => event.payload.skillDefinitionId === skill.skillDefinitionId,
  )!;
  return {
    events,
    of,
    units: result.units,
    settled,
    damaged: of("DamageApplied").map((event) => event.payload.targetUnitId),
    granted: of("EffectApplied").map((event) => [
      event.payload.effectActionDefinitionId,
      event.payload.targetUnitId,
    ]),
    missed: of("EffectMissed").map((event) => event.payload.effectActionDefinitionId),
    checks: of("BlindnessCheckResolved").map(({ payload }) => [
      payload.blindnessCheckGroupIndex,
      payload.checkedEffectActionDefinitionId,
      payload.missed,
    ]),
    stepCounts: of("EffectStepCompleted").map((event) => event.payload.resolvedActionCount),
  };
}

describe("効果単位の暗闇判定 (R-HIT-03)", () => {
  // フィーAS1の形: 起点への攻撃と、隣接する対象への攻撃が別のDAMAGE参照。
  it.each([
    { name: "両方成功", rolls: [PASS, PASS], damaged: [CENTER, LEFT, RIGHT], missed: [] },
    { name: "隣接分だけMISS", rolls: [PASS, MISS], damaged: [CENTER], missed: [SPLASH] },
    { name: "起点分だけMISS", rolls: [MISS, PASS], damaged: [LEFT, RIGHT], missed: [HIT] },
    { name: "両方MISS", rolls: [MISS, MISS], damaged: [], missed: [HIT, SPLASH] },
  ])(
    "UT-R-HIT-03-011: 同じ攻撃でもDAMAGE参照ごとに判定し、参照の全対象で結果を共有する（$name）",
    ({ rolls, damaged, missed }) => {
      const result = run({
        steps: [act(ORIGIN, ref(HIT, MAIN)), act(OTHERS, ref(SPLASH, MAIN))],
        rolls,
      });

      expect(result.damaged).toEqual(damaged);
      expect(result.missed).toEqual(missed);
      expect(result.checks).toEqual([
        [0, HIT, rolls[0] === MISS],
        [1, SPLASH, rolls[1] === MISS],
      ]);
      expect(result.stepCounts.reduce((sum, count) => sum + count, 0)).toBe(damaged.length);
      // 攻撃は始まっているため、成否によらず元の対象へ1回だけ記録する。
      expect(result.of("UnitAttacked").map((event) => event.payload.targetUnitId)).toEqual([
        CENTER,
      ]);
    },
  );

  it("UT-R-HIT-03-012: 多段ヒットの全対象・全ヒットで1回の判定を共有し、EffectMissedは対象を持たず1回だけ記録する", () => {
    const result = run({ steps: [act(ALL, ref(HIT, MAIN))], hitCount: 3, rolls: [MISS] });

    expect(result.damaged).toEqual([]);
    const [missed, ...rest] = result.of("EffectMissed");
    expect(rest).toEqual([]);
    expect(missed!.targetUnitIds).toBeUndefined();
    expect(missed!.sourceUnitId).toBe(ATTACKER);
    expect(missed!.attackId).toBe("B:attack:1");
    expect(missed!.payload).toEqual({
      skillDefinitionId: "SKL_TEST_SKILL",
      skillType: "AS",
      blindnessCheckGroupIndex: 0,
      effectActionDefinitionId: HIT,
      attackId: "B:attack:1",
      attackKey: "MAIN",
      missedByEffectInstanceIds: ["BLIND_1"],
    });
    expect(result.stepCounts).toEqual([0]);
    expect(result.of("EffectActionStarting")).toEqual([]);
  });

  it("UT-R-HIT-03-013: 攻撃以外の効果もそれぞれ判定し、ある効果のMISSで後続の効果を省略しない", () => {
    const result = run({
      steps: [act(ORIGIN, ref(HIT, MAIN), ref(DEBUFF)), act(SELF, ref(BUFF))],
      rolls: [MISS, PASS, MISS],
    });

    expect(result.damaged).toEqual([]);
    expect(result.granted).toEqual([[DEBUFF, CENTER]]);
    expect(result.missed).toEqual([HIT, BUFF]);
    expect(result.stepCounts).toEqual([1, 0]);
    // 攻撃でない効果は攻撃の識別子を持たない。
    expect(result.of("EffectMissed")[1]!.payload).not.toHaveProperty("attackId");
  });

  it("UT-R-HIT-03-014: 命中条件を満たす対象がいない後続効果は、抽選も判定の記録もしない", () => {
    const result = run({
      steps: [
        act(
          ORIGIN,
          ref(HIT, MAIN),
          ref(DEBUFF, { hitCondition: { effectActionDefinitionIds: [HIT] } }),
        ),
      ],
      rolls: [MISS],
    });

    expect(result.granted).toEqual([]);
    expect(result.checks).toEqual([[0, HIT, true]]);
    expect(result.missed).toEqual([HIT]);
  });

  it("UT-R-HIT-03-015: 既に戦闘不能で適用できない対象では抽選せず、適用できる最初の対象で判定する", () => {
    const result = run({
      steps: [act(ORIGIN, ref(HIT, MAIN)), act(ALL, ref(DEBUFF))],
      enemyHp: { [CENTER]: 50 },
      rolls: [PASS, MISS],
    });

    expect(result.damaged).toEqual([CENTER]);
    expect(result.missed).toEqual([DEBUFF]);
    expect(
      result
        .of("EffectActionCompleted")
        .map((event) => [
          event.payload.effectActionDefinitionId,
          event.payload.targetUnitIds[0],
          event.payload.resultKind,
        ]),
    ).toEqual([
      [HIT, CENTER, "APPLIED"],
      [DEBUFF, CENTER, "SKIPPED"],
    ]);
  });

  it("UT-R-HIT-03-025 [R-HEAL-01]: 戦闘不能者を選べる指定でも、回復できない戦闘不能者では抽選せず、回復を受けられる最初の対象で判定する", () => {
    const withDefeated: Target = {
      kind: "BINDING",
      targetBindingId: "TGT_ALL_WITH_DEFEATED",
    };
    const heal = [act(withDefeated, ref(HEAL))];
    const result = run({
      steps: heal,
      attacks: [],
      enemyHp: { [CENTER]: 0, [LEFT]: 500, [RIGHT]: 500 },
      rolls: [MISS],
    });
    // 戦闘不能者は暗闇のMISSではなく、通常どおり回復できない対象として処理する。
    expect(
      result
        .of("EffectActionCompleted")
        .map((event) => [event.payload.targetUnitIds[0], event.payload.resultKind]),
    ).toEqual([[CENTER, "SKIPPED"]]);
    expect(result.missed).toEqual([HEAL]);

    const allDefeated = { [CENTER]: 0, [LEFT]: 0, [RIGHT]: 0 };
    expect(run({ steps: heal, attacks: [], enemyHp: allDefeated }).checks).toEqual([]);

    // 戦闘不能者へも適用できる効果は、同じ指定でも最初の対象で判定する。
    const debuff = run({
      steps: [act(withDefeated, ref(DEBUFF))],
      attacks: [],
      enemyHp: allDefeated,
      rolls: [PASS],
    });
    expect(debuff.checks).toEqual([[0, DEBUFF, false]]);
    expect(debuff.granted).toEqual([CENTER, LEFT, RIGHT].map((id) => [DEBUFF, id]));
  });

  it("UT-R-HIT-03-016: 複数の暗闇は1件ずつ記録し、MISSは同じ判定番号で原因の暗闇をすべて示して1回だけ記録する", () => {
    const result = run({
      steps: [act(ALL, ref(DEBUFF))],
      attacks: [],
      blinds: 3,
      rolls: [MISS, PASS, MISS],
    });

    expect(result.checks).toEqual([
      [0, DEBUFF, true],
      [0, DEBUFF, false],
      [0, DEBUFF, true],
    ]);
    expect(result.of("EffectMissed").map((event) => event.payload)).toEqual([
      expect.objectContaining({
        blindnessCheckGroupIndex: 0,
        effectActionDefinitionId: DEBUFF,
        missedByEffectInstanceIds: ["BLIND_1", "BLIND_3"],
      }),
    ]);
  });

  it("UT-R-HIT-03-017 [R-SKL-08]: 暗闇のMISSと全ヒット回避は同じMISSEDとして残り、理由で区別できる", () => {
    const follow = (reason: string, id: string) =>
      whenLastResult("missReason", reason, [act({ kind: "LAST_ACTION_TARGETS" }, ref(id))]);
    const steps = [
      act(ALL, ref(HIT, MAIN)),
      follow("BLINDNESS", DEBUFF),
      follow("EVASION", PARENT),
      whenLastResult("resultKind", "SKIPPED", [act(SELF, ref(BUFF))]),
    ];
    const byBlindness = run({ steps, rolls: [MISS, PASS] });
    const evasion = (id: string) =>
      effect(`EVASION_${id.slice(6)}`, id, {
        statusKind: "EVASION",
        statusDetails: { probability: 1 },
      });
    const byEvasion = run({
      steps,
      rolls: [PASS, PASS],
      enemyEffects: Object.fromEntries([LEFT, CENTER, RIGHT].map((id) => [id, [evasion(id)]])),
    });

    // 暗闇でMISSした対象も、直前に行動の対象となったユニットに含める。
    expect(byBlindness.granted).toEqual([CENTER, LEFT, RIGHT].map((id) => [DEBUFF, id]));
    expect(byEvasion.granted).toEqual([CENTER, LEFT, RIGHT].map((id) => [PARENT, id]));
    // 回避はヒットの処理まで進んでいるため、解決数に入る。
    expect(byBlindness.stepCounts[0]).toBe(0);
    expect(byEvasion.stepCounts[0]).toBe(3);
  });

  it("UT-R-HIT-03-024 [R-SKL-08]: MISSした攻撃の与ダメージは0として残り、後続の計算式が前の攻撃の結果を参照しない", () => {
    const result = run({
      steps: [act(ORIGIN, ref(HIT, MAIN)), act(OTHERS, ref(SPLASH, MAIN)), act(SELF, ref(DRAIN))],
      rolls: [PASS, MISS, PASS],
    });

    expect(result.of("EffectApplied").map((event) => event.payload.magnitude)).toEqual([0]);
  });

  // 対象は中央・左・右の順に処理する。右が適用できなければ、直前結果は左の結果のまま残る。
  it.each([
    { name: "全員へ適用できる", rightHp: 1000, last: RIGHT, others: [CENTER, LEFT] },
    { name: "最後の対象へ適用できない", rightHp: 0, last: LEFT, others: [CENTER, RIGHT] },
  ])(
    "UT-R-HIT-03-026 [R-SKL-08]: 共有したMISSも適用できる対象ごとに直前結果を更新し、対象には最後に外れた1体だけを残す（$name）",
    ({ rightHp, last, others }) => {
      const grantsWhenLastTargetIs = (id: string, applied: boolean) =>
        run({
          steps: [
            act(ALL, ref(DEBUFF)),
            {
              kind: "BRANCH",
              condition: { kind: "LAST_RESULT", field: "targetUnitIds", op: "CONTAINS", value: id },
              thenSteps: [act(SELF, ref(BUFF))],
              elseSteps: [],
            },
          ],
          enemyHp: { [RIGHT]: rightHp },
          rolls: applied ? [MISS, PASS] : [MISS],
        }).granted;

      expect(grantsWhenLastTargetIs(last, true)).toEqual([[BUFF, ATTACKER]]);
      for (const id of others) {
        expect(grantsWhenLastTargetIs(id, false)).toEqual([]);
      }
    },
  );

  it("UT-R-HIT-03-018: 共有を明示した参照だけが、同じ攻撃の中で1回の判定を使い回す", () => {
    const shared = { ...MAIN, blindnessGroupKey: "SPLIT" };
    const steps = [act(ORIGIN, ref(HIT, shared)), act(OTHERS, ref(SPLASH, shared))];
    const missed = run({ steps, rolls: [MISS] });

    expect(missed.damaged).toEqual([]);
    expect(missed.checks).toEqual([[0, HIT, true]]);
    // 分割前の1効果を攻撃と共有キーで示し、個別の効果は判定を始めた参照としてだけ残す。
    expect(missed.of("EffectMissed").map((event) => event.payload)).toEqual([
      {
        skillDefinitionId: "SKL_TEST_SKILL",
        skillType: "AS",
        blindnessCheckGroupIndex: 0,
        checkedEffectActionDefinitionId: HIT,
        attackId: "B:attack:1",
        attackKey: "MAIN",
        blindnessGroupKey: "SPLIT",
        missedByEffectInstanceIds: ["BLIND_1"],
      },
    ]);

    const firstSkipped = run({ steps: [{ ...steps[0]!, ...NEVER }, steps[1]!], rolls: [PASS] });
    expect(firstSkipped.checks).toEqual([[0, SPLASH, false]]);
    expect(firstSkipped.damaged).toEqual([LEFT, RIGHT]);

    const repeated = run({ steps: [{ kind: "REPEAT", count: 2, steps }], rolls: [MISS, PASS] });
    expect(repeated.checks).toEqual([
      [0, HIT, true],
      [1, HIT, false],
    ]);
    expect(repeated.damaged).toEqual([CENTER, LEFT, RIGHT]);
  });

  it("UT-R-HIT-03-019: 暗闇が無かった判定も共有し、途中で付いた暗闇はまだ判定していない効果から効く", () => {
    const shared = { ...MAIN, blindnessGroupKey: "SPLIT" };
    const result = run({
      steps: [
        act(ORIGIN, ref(HIT, shared)),
        act(SELF, ref(SELF_BLIND)),
        act(OTHERS, ref(SPLASH, shared)),
        act(ORIGIN, ref(DEBUFF)),
      ],
      blinds: 0,
      rolls: [MISS],
    });

    expect(result.damaged).toEqual([CENTER, LEFT, RIGHT]);
    expect(result.checks).toEqual([[0, DEBUFF, true]]);
  });

  it("UT-R-HIT-03-020 [R-SKL-01]: 途中で中断したら、暗闇でMISSした分は解決数にも未解決数にも入れず、順番が来なかった対象だけを未解決に数える", () => {
    const result = run({
      steps: [act(ALL, ref(DEBUFF), ref(HIT, MAIN))],
      attackerHp: 30,
      enemyHp: { [LEFT]: 0 },
      enemyEffects: {
        [CENTER]: [
          effect("REFLECT", CENTER, {
            categories: ["BUFF"],
            reflect: { formula: { kind: "CONSTANT", value: 40 }, allowRecursiveReflect: false },
          }),
        ],
      },
      rolls: [MISS, PASS],
    });

    expect(result.settled.eventType).toBe("SkillUseInterrupted");
    expect(result.settled.payload).toMatchObject({
      resolvedEffectCount: 1,
      unresolvedEffectCount: 2,
    });
    expect(result.of("UnitAttacked")).toHaveLength(1);
  });

  it("UT-R-HIT-03-021 [R-EFF-09]: 連動する親がMISSしたら、子は先の付与分へ紐づかず、判定もせずに付与されない", () => {
    const pair = act(ORIGIN, ref(PARENT), ref(CHILD));
    const result = run({ steps: [pair, pair], rolls: [PASS, PASS, MISS] });

    expect(result.granted).toEqual([
      [PARENT, CENTER],
      [CHILD, CENTER],
    ]);
    expect(result.missed).toEqual([PARENT]);
    expect(result.of("EffectActionCompleted").at(-1)!.payload).toMatchObject({
      effectActionDefinitionId: CHILD,
      resultKind: "SKIPPED",
    });
  });

  it.each([
    { name: "MISS", rolls: [MISS], redirected: 0, granted: [] },
    { name: "成功", rolls: [PASS], redirected: 1, granted: [[DEBUFF, RIGHT]] },
  ])(
    "UT-R-HIT-03-022 [R-INT-02]: 攻撃しない分岐で引き寄せ先へ向けた効果は、適用を始めるときだけ引き寄せを記録する（$name）",
    ({ rolls, redirected, granted }) => {
      const result = run({
        steps: [
          {
            kind: "BRANCH",
            condition: { kind: "NOT", condition: { kind: "TRUE" } },
            thenSteps: [act(ORIGIN, ref(HIT, MAIN))],
            elseSteps: [act(ORIGIN, ref(DEBUFF))],
          },
        ],
        attacks: [{ attackKey: "MAIN", attackType: "SINGLE", origin: ORIGIN }],
        attackerEffects: [
          effect("REDIRECT", ATTACKER, {
            targetRedirect: {
              redirectToUnitId: createBattleUnitId(RIGHT),
              actionKinds: ["DAMAGE"],
            },
          }),
        ],
        rolls,
      });

      expect(result.of("DamageRedirected")).toHaveLength(redirected);
      expect(result.granted).toEqual(granted);
      expect(result.of("UnitAttacked")).toEqual([]);
    },
  );

  it.each([
    { name: "暗闇", rolls: [MISS], evades: false, activated: ["SKL_ATTACKED"] },
    { name: "全回避", rolls: [PASS], evades: true, activated: ["SKL_ATTACKED"] },
    { name: "命中", rolls: [PASS], evades: false, activated: ["SKL_DAMAGED", "SKL_ATTACKED"] },
  ])(
    "UT-R-HIT-03-023 [R-ATM-03]: 攻撃されたことを契機とする受け手のPSは外れても発動し、被ダメージを契機とするPSは命中時だけ発動する（$name）",
    ({ rolls, evades, activated }) => {
      const passive = (id: string, eventType: string): SkillDefinitionInput =>
        ({
          skillDefinitionId: id,
          skillType: "PS",
          cost: { resource: "PP", amount: 1 },
          trigger: undefined,
          activationCondition: { kind: "TRUE" },
          triggers: [
            { eventType, category: "FACT", sourceSelector: "ENEMY", targetSelector: "SELF" },
          ],
          resolution: {
            kind: "IMMEDIATE",
            targetBindings: [],
            steps: [act(SELF, ref(BUFF))],
          },
          cooldown: { unit: "ACTION", count: 0 },
          traits: {},
          metadata: { displayName: id },
        }) as unknown as SkillDefinitionInput;
      const result = run({
        steps: [act(ORIGIN, ref(HIT, MAIN))],
        attacks: [{ attackKey: "MAIN", attackType: "SINGLE", origin: ORIGIN }],
        rolls,
        enemyEffects: evades
          ? {
              [CENTER]: [
                effect("EVADE", CENTER, {
                  statusKind: "EVASION",
                  statusDetails: { probability: 1 },
                }),
              ],
            }
          : {},
        enemyPassives: [
          passive("SKL_ATTACKED", "UnitAttacked"),
          passive("SKL_DAMAGED", "DamageApplied"),
        ],
      });

      expect(result.of("PassiveActivated").map((event) => event.payload.skillDefinitionId)).toEqual(
        activated,
      );
    },
  );
});
