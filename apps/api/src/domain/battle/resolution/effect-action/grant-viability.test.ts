import { describe, expect, it } from "vitest";
import { applyEffectActionGroups } from "../effect-action-group-resolver.js";
import type { EffectActionGroupContext } from "./effect-action-group-context.js";
import { createHitPoint } from "../../model/resource-gauge.js";
import type { BattleDomainEvent } from "../../events/domain-event.js";
import {
  CONTINUOUS_DAMAGE_SOURCE_ATTACK_KEY,
  effectKindKeyFromDefinitionId,
  SUBUNIT_PROVIDER_ATTACK_KEY,
  type AppliedEffect,
  type EffectImmunityState,
} from "../../model/applied-effect.js";
import type { BattleUnit } from "../../model/battle-unit.js";
import { changeMarkers, markerHoldingsOf, markerStackTotal } from "../../model/marker-holdings.js";
import type { EffectSequencePlan } from "../../skill/skill-resolution-service.js";
import { createEffectActionDefinition } from "../../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../../../catalog/definitions/effect-action-definition.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
} from "../../../catalog/definitions/catalog-ids.js";
import { createEffectInstanceId } from "../../../shared/event-ids.js";
import { createBattleUnitId } from "../../../shared/ids.js";
import {
  contextFor,
  seedRecorder,
  singleActionStep,
  unit,
} from "../../../../testing/fixtures/effect-sequence-plan.js";
import { testMarker } from "../../../../testing/fixtures/markers.js";

/**
 * R-EFF-03・R-EFF-05・R-EFF-07・R-EFF-10・R-DOT-03・R-DOT-04: 付与は、成立可否 → 免疫 → 適用の
 * 順に判定する。同じ付与を通常の付与と命中時の追加付与の両方で行い、結果を揃える。
 */
type Route = "ACTION" | "ON_HIT";
const ROUTES = ["ACTION", "ON_HIT"] as const satisfies readonly Route[];

const TARGET = createBattleUnitId("TARGET");
const MARKER = "MARKER_TEST";
const LOWERED_HP = createHitPoint(1, 1000);

const GRANT_EVENT_TYPES = [
  "EffectApplied",
  "EffectMerged",
  "MarkerApplied",
  "MarkerUpdated",
  "EffectApplicationRejected",
  "EffectConsumptionChanged",
  "EffectExpired",
];

function define(
  id: string,
  kind: string,
  payload: Record<string, unknown>,
  kindKey?: string,
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind,
      payload,
      ...(kindKey !== undefined ? { kindKey } : {}),
    },
    "effectAction",
  );
}

const lasting = { dispellable: true, timeLimit: { unit: "TURN", count: 2 } };

function statDown(id: string, options: { max?: number; kindKey?: string } = {}) {
  return define(
    id,
    "APPLY_STAT_MOD",
    {
      stat: "ATTACK",
      valueType: "FIXED",
      formula: { kind: "CONSTANT", value: -1 },
      stacking: { mode: "STACKABLE", ...(options.max !== undefined ? { max: options.max } : {}) },
      duration: lasting,
    },
    options.kindKey,
  );
}

function marker(
  policy: "ADD" | "KEEP_EXISTING" | "REFRESH" | "REPLACE",
  max: number | null = null,
  duration: Record<string, unknown> = { dispellable: true },
) {
  return define("ACT_MARKER", "APPLY_MARKER", {
    markerId: MARKER,
    stack: { policy, max },
    duration,
  });
}

function continuousDamage(
  id: string,
  continuousDamageKind: "BURN" | "POISON" | "FIXED",
  options: { ratio?: number; actions?: number; link?: Record<string, unknown> } = {},
) {
  const { ratio = 0.1, actions = 2, link = {} } = options;
  return define(id, "APPLY_CONTINUOUS_DAMAGE", {
    continuousDamageKind,
    damageType: "PHYSICAL",
    formula:
      continuousDamageKind === "POISON"
        ? { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio }
        : { kind: "STAT_RATIO", source: { kind: "SKILL_SOURCE" }, stat: "ATTACK", ratio },
    timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
    duration: { dispellable: true, timeLimit: { unit: "ACTION", count: actions }, ...link },
  });
}

function status(id: string, statusKind: string) {
  return define(id, "APPLY_STATUS", { status: statusKind, probability: 1, duration: lasting });
}

function held(
  id: string,
  overrides: Partial<AppliedEffect> & Pick<AppliedEffect, "categories">,
  definitionId = `ACT_${id}`,
): AppliedEffect {
  const effectActionDefinitionId = createEffectActionDefinitionId(definitionId);
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId,
    kindKey: effectKindKeyFromDefinitionId(effectActionDefinitionId),
    duplicate: true,
    sourceUnitId: TARGET,
    targetUnitId: TARGET,
    magnitude: 0,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 0,
    ...overrides,
  };
}

/** `STATUS_BLOCKED` で消費する効果。回数は2から始める。 */
const consumedByBlock: Pick<AppliedEffect, "duration"> = {
  duration: {
    definition: {
      dispellable: true,
      linkedEffectGroupId: null,
      consumption: { kind: "STATUS_BLOCKED", maxCount: 2 },
    },
    consumptionRemaining: 2,
  },
};

/** 追加ダメージを与えた対象へ`debuff`を付与するサブユニット。 */
function subUnitInflicting(debuff: EffectActionDefinition): AppliedEffect {
  const { effectActionDefinitionId } = debuff;
  return held(`sub-${effectActionDefinitionId}`, {
    categories: ["SUBUNIT"],
    magnitude: 80,
    subUnit: {
      durability: 80,
      additionalDamage: {
        formula: {
          kind: "SUBUNIT_ADDITIONAL_DAMAGE",
          ownerAttack: "CURRENT_ATTACK",
          providerAttack: "SOURCE_SNAPSHOT_ATTACK",
          skillMultiplier: 0.1,
          targetDefense: "TARGET_CURRENT_DEFENSE",
        },
        debuff: { effectActionDefinitionId },
      },
    },
    snapshot: { [SUBUNIT_PROVIDER_ATTACK_KEY]: 100 },
  });
}

function immunity(
  id: string,
  state: Partial<EffectImmunityState>,
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  return held(id, {
    categories: ["BUFF"],
    immunity: { categories: ["DEBUFF"], maxBlocks: 1, blockedCount: 0, ...state },
    ...overrides,
  });
}

function burns(count: number): readonly AppliedEffect[] {
  return Array.from({ length: count }, (_, index) =>
    held(`burn-${index}`, {
      categories: ["DEBUFF", "STATUS"],
      magnitude: 1,
      continuousDamage: { continuousDamageKind: "BURN", damageType: "PHYSICAL" },
    }),
  );
}

function targetHolding(
  effects: readonly AppliedEffect[],
  markerStacks: number | undefined = undefined,
): BattleUnit {
  const base = unit("TARGET", "ENEMY", { appliedEffects: effects });
  return markerStacks === undefined
    ? base
    : {
        ...base,
        markers: markerHoldingsOf([testMarker(base, MARKER, { stackCount: markerStacks })]),
      };
}

function grant(
  route: Route | "SUB_UNIT",
  target: BattleUnit,
  grants: readonly EffectActionDefinition[],
  onFactEventForPassiveChain?: EffectActionGroupContext["onFactEventForPassiveChain"],
) {
  const actor = unit("ACTOR", "ALLY", {
    appliedEffects: route === "SUB_UNIT" ? grants.map(subUnitInflicting) : [],
  });
  const { recorder, rootEventId } = seedRecorder();
  const hit = define("ACT_HIT", "DAMAGE", {
    damageType: "PHYSICAL",
    formula: { kind: "SKILL_POWER", power: 1 },
    critical: { mode: "PREVENTED" },
    ...(route === "ON_HIT"
      ? {
          hitConfirmedEffects: grants.map(({ effectActionDefinitionId }) => ({
            effectActionDefinitionId,
          })),
        }
      : {}),
  });
  const actions = route === "ACTION" ? grants : [hit];
  const plan: EffectSequencePlan = {
    stealthConsumptions: [],
    steps: actions.map(({ effectActionDefinitionId }, index) =>
      singleActionStep(index, true, TARGET, effectActionDefinitionId),
    ),
    targetUnitIds: [TARGET],
    resolvedBindings: new Map(),
  };
  const definitions = new Map(
    [...grants, hit].map((definition) => [definition.effectActionDefinitionId, definition]),
  );
  const result = applyEffectActionGroups(plan, [actor, target], {
    ...contextFor(actor, definitions, recorder, rootEventId),
    linkedGroupGrants: new Map(),
    ...(onFactEventForPassiveChain !== undefined ? { onFactEventForPassiveChain } : {}),
  });
  const events = recorder.getEvents();
  const ofType = <T extends BattleDomainEvent["eventType"]>(eventType: T) =>
    events.filter(
      (event): event is Extract<BattleDomainEvent, { eventType: T }> =>
        event.eventType === eventType,
    );
  return {
    target: result.units.find(({ battleUnitId }) => battleUnitId === TARGET)!,
    grantEvents: events
      .map(({ eventType }) => eventType)
      .filter((eventType) => GRANT_EVENT_TYPES.includes(eventType)),
    rejections: ofType("EffectApplicationRejected").map(({ payload }) => payload),
    applied: ofType("EffectApplied").map(({ payload }) => payload),
    /** 通常の付与だけが、付与ごとの完了結果を公開する。 */
    resultKinds: ofType("EffectActionCompleted").map(({ payload }) => payload.resultKind),
    hits: ofType("DamageApplied").length,
  };
}

function immunityOf(target: BattleUnit, id: string) {
  const effect = target.appliedEffects.find(
    ({ effectInstanceId }) => effectInstanceId === createEffectInstanceId(id),
  );
  return effect === undefined
    ? undefined
    : {
        blocked: effect.immunity?.blockedCount,
        remaining: effect.duration.consumptionRemaining,
      };
}

describe.each(ROUTES)("成立可否 → 免疫 → 適用 (%s)", (route) => {
  const expectResultKinds = (
    result: ReturnType<typeof grant>,
    expected: readonly ("APPLIED" | "SKIPPED" | "REJECTED")[],
  ): void => {
    // 命中時の追加付与の成否は、元の攻撃の命中結果を変えない。
    expect(result.resultKinds).toEqual(route === "ACTION" ? expected : ["APPLIED"]);
    expect(result.hits).toBe(route === "ACTION" ? 0 : 1);
  };

  describe("マーカー (R-EFF-10)", () => {
    const guard = () => immunity("guard", { categories: ["MARKER"] });

    it.each([
      { name: "ADD at stack.max", definition: marker("ADD", 2), stacks: 2 },
      { name: "KEEP_EXISTING on a held marker", definition: marker("KEEP_EXISTING"), stacks: 1 },
    ])(
      `UT-R-EFF-10-${route === "ACTION" ? "075" : "076"} [R-EFF-03, R-EFF-10]: $name is skipped without consuming the immunity`,
      ({ definition, stacks }) => {
        const before = targetHolding([guard()], stacks);
        const result = grant(route, before, [definition]);

        expect(result.grantEvents).toEqual([]);
        expect(result.target.markers).toEqual(before.markers);
        expect(immunityOf(result.target, "guard")?.blocked).toBe(0);
        expectResultKinds(result, ["SKIPPED"]);
      },
    );

    it.each([
      { name: "ADD below stack.max", definition: marker("ADD", 2) },
      { name: "REFRESH", definition: marker("REFRESH") },
      { name: "REPLACE", definition: marker("REPLACE") },
    ])(
      `UT-R-EFF-10-${route === "ACTION" ? "077" : "078"} [R-EFF-03, R-EFF-10]: $name can be granted, so the immunity rejects it, and without the immunity it is applied`,
      ({ definition }) => {
        const rejected = grant(route, targetHolding([guard()], 1), [definition]);
        expect(rejected.grantEvents).toEqual(["EffectApplicationRejected"]);
        expect(immunityOf(rejected.target, "guard")?.blocked).toBe(1);
        expectResultKinds(rejected, ["REJECTED"]);

        const applied = grant(route, targetHolding([], 1), [definition]);
        expect(applied.grantEvents).toHaveLength(1);
        expectResultKinds(applied, ["APPLIED"]);
      },
    );

    it(`UT-R-EFF-10-${route === "ACTION" ? "079" : "080"} [R-EFF-10]: a grant of zero stacks waiting for removal does not count as held`, () => {
      const base = targetHolding([], 1);
      const [heldMarker] = base.markers.grants;
      const emptied: BattleUnit = {
        ...base,
        markers: changeMarkers(base.markers, { updated: [{ ...heldMarker!, stackCount: 0 }] }),
      };
      const result = grant(route, emptied, [marker("KEEP_EXISTING")]);
      expect(result.grantEvents).toEqual(["MarkerApplied"]);
      expect(markerStackTotal(result.target.markers, createMarkerId(MARKER))).toBe(1);
    });
  });

  it.each([
    { heldBurns: 2, guarded: false, events: ["EffectApplied"], after: 3, kind: "APPLIED" },
    {
      heldBurns: 2,
      guarded: true,
      events: ["EffectApplicationRejected", "EffectConsumptionChanged"],
      after: 2,
      kind: "REJECTED",
    },
    { heldBurns: 3, guarded: false, events: [], after: 3, kind: "SKIPPED" },
    { heldBurns: 3, guarded: true, events: [], after: 3, kind: "SKIPPED" },
  ] as const)(
    `UT-R-DOT-03-${route === "ACTION" ? "004" : "005"} [R-DOT-03, R-EFF-03]: a burn on $heldBurns held burns (immune=$guarded) is $kind`,
    ({ heldBurns, guarded, events, after, kind }) => {
      const guards = guarded
        ? [immunity("guard", { categories: ["STATUS"], maxBlocks: 2 }, consumedByBlock)]
        : [];
      const result = grant(route, targetHolding([...guards, ...burns(heldBurns)]), [
        continuousDamage("ACT_BURN", "BURN"),
      ]);

      expect(result.grantEvents).toEqual(events);
      expect(
        result.target.appliedEffects.filter(({ continuousDamage }) => continuousDamage),
      ).toHaveLength(after);
      if (guarded) {
        expect(immunityOf(result.target, "guard")).toEqual(
          kind === "REJECTED" ? { blocked: 1, remaining: 1 } : { blocked: 0, remaining: 2 },
        );
      }
      expectResultKinds(result, [kind]);
    },
  );

  it(`UT-R-EFF-05-${route === "ACTION" ? "024" : "025"} [R-EFF-03, R-EFF-05]: a stat modifier at stacking.max is skipped without consuming the immunity`, () => {
    const definition = statDown("ACT_DOWN", { max: 1 });
    const existing = held("down", { categories: ["DEBUFF"], magnitude: -1 }, "ACT_DOWN");
    const result = grant(route, targetHolding([immunity("guard", {}), existing]), [definition]);

    expect(result.grantEvents).toEqual([]);
    expect(result.target.appliedEffects).toHaveLength(2);
    expect(immunityOf(result.target, "guard")?.blocked).toBe(0);
    expectResultKinds(result, ["SKIPPED"]);
  });

  describe("毒の統合 (R-DOT-04)", () => {
    const link = { linkedEffectGroupId: "POISON_LINK", linkedEffectGroupScope: "SKILL_USE" };
    const child = define("ACT_CHILD", "APPLY_STAT_MOD", {
      stat: "DEFENSE",
      valueType: "FIXED",
      formula: { kind: "CONSTANT", value: 1 },
      stacking: { mode: "STACKABLE" },
      duration: { dispellable: true, ...link, linkedEffectGroupRole: "CHILD" },
    });
    const base = { ratio: 0.1, actions: 2 };

    it.each([
      { name: "neither", change: {}, event: undefined, kind: "SKIPPED" },
      { name: "duration only", change: { actions: 3 }, event: "EffectMerged", kind: "APPLIED" },
      { name: "magnitude only", change: { ratio: 0.2 }, event: "EffectMerged", kind: "APPLIED" },
      {
        name: "both",
        change: { actions: 3, ratio: 0.2 },
        event: "EffectMerged",
        kind: "APPLIED",
      },
    ] as const)(
      `UT-R-DOT-04-${route === "ACTION" ? "012" : "013"} [R-DOT-04, R-EFF-09]: merging a poison that updates $name is $kind, and its CHILD follows that result`,
      ({ change, event, kind }) => {
        const parent = { ...base, link: { ...link, linkedEffectGroupRole: "PARENT" } };
        const first = continuousDamage("ACT_POISON", "POISON", parent);
        const again = continuousDamage("ACT_POISON_AGAIN", "POISON", { ...parent, ...change });
        const result = grant(route, targetHolding([]), [first, again, child]);

        expect(result.grantEvents).toEqual([
          "EffectApplied",
          ...(event !== undefined ? [event, "EffectApplied"] : []),
        ]);
        expectResultKinds(result, ["APPLIED", kind, kind]);
      },
    );

    it(`UT-R-DOT-04-${route === "ACTION" ? "014" : "015"} [R-DOT-04, R-EFF-03]: the immunity is judged before merging, even when the merge would change nothing`, () => {
      const poison = held("poison", {
        categories: ["DEBUFF", "STATUS"],
        magnitude: 10,
        continuousDamage: { continuousDamageKind: "POISON", damageType: "PHYSICAL" },
        snapshot: { sourceAttack: 9999 },
      });
      const result = grant(route, targetHolding([poison, immunity("guard", {})]), [
        continuousDamage("ACT_POISON", "POISON", base),
      ]);
      expect(result.grantEvents).toEqual(["EffectApplicationRejected"]);
      expect(immunityOf(result.target, "guard")?.blocked).toBe(1);
      expectResultKinds(result, ["REJECTED"]);
    });
  });

  it(`UT-R-EFF-03-${route === "ACTION" ? "026" : "027"} [R-EFF-03]: only the first usable immunity in grant order counts the rejection, whether it matches by ID or by category`, () => {
    const [first, down, last] = ["ACT_FIRST", "ACT_DOWN", "ACT_LAST"].map((id) => statDown(id)) as [
      EffectActionDefinition,
      EffectActionDefinition,
      EffectActionDefinition,
    ];
    const used = immunity("used", { blockedCount: 1 });
    const specific = immunity("specific", {
      categories: ["SPECIFIC_EFFECT"],
      effectActionDefinitionIds: [down.effectActionDefinitionId],
    });
    const category = immunity("category", {});
    const blockedOf = ({ target }: ReturnType<typeof grant>) =>
      ["used", "specific", "category"].map((id) => immunityOf(target, id)?.blocked);

    expect(blockedOf(grant(route, targetHolding([used, specific, category]), [down]))).toEqual([
      1, 1, 0,
    ]);
    expect(blockedOf(grant(route, targetHolding([used, category, specific]), [down]))).toEqual([
      1, 0, 1,
    ]);
    expect(
      blockedOf(grant(route, targetHolding([used, category, specific]), [first, down, last])),
    ).toEqual([1, 1, 1]);
  });

  it(`UT-R-EFF-03-${route === "ACTION" ? "028" : "029"} [R-EFF-03]: a SPECIFIC_EFFECT immunity does not reject another definition of the same kindKey`, () => {
    const named = statDown("ACT_NAMED", { kindKey: "KIND_SHARED" });
    const sibling = statDown("ACT_SIBLING", { kindKey: "KIND_SHARED" });
    const guard = immunity("guard", {
      categories: ["SPECIFIC_EFFECT"],
      effectActionDefinitionIds: [named.effectActionDefinitionId],
      maxBlocks: null,
    });
    const result = grant(route, targetHolding([guard]), [sibling, named]);
    expect(result.grantEvents).toEqual(["EffectApplied", "EffectApplicationRejected"]);
    expect(result.rejections[0]?.effectActionDefinitionId).toBe(named.effectActionDefinitionId);
  });

  const ailments = [
    { kind: "BURN", definition: continuousDamage("ACT_GRANT", "BURN") },
    { kind: "POISON", definition: continuousDamage("ACT_GRANT", "POISON") },
    // 命中時の追加付与は`APPLY_STATUS`を扱わない。
    ...(route === "ACTION"
      ? (["STUN", "FREEZE", "BLIND"] as const).map((kind) => ({
          kind,
          definition: status("ACT_GRANT", kind),
        }))
      : []),
  ];

  it.each(ailments)(
    `UT-R-EFF-07-${route === "ACTION" ? "035" : "036"} [R-EFF-07, R-STS-01]: rejecting $kind consumes STATUS_BLOCKED of the immunity that blocked it, not of the unused one`,
    ({ definition }) => {
      const guards = [
        immunity("chosen", { maxBlocks: 2 }, consumedByBlock),
        immunity("unused", { categories: ["STATUS"], maxBlocks: 2 }, consumedByBlock),
        held("other", { categories: ["BUFF"], ...consumedByBlock }),
      ];
      const result = grant(route, targetHolding(guards), [definition]);

      expect(immunityOf(result.target, "chosen")).toEqual({ blocked: 1, remaining: 1 });
      expect(immunityOf(result.target, "unused")).toEqual({ blocked: 0, remaining: 2 });
      // 免疫ではない効果の消費条件は、状態異常を防いだ時に従来どおり進む。
      expect(immunityOf(result.target, "other")?.remaining).toBe(1);
    },
  );

  it(`UT-R-EFF-07-${route === "ACTION" ? "037" : "038"} [R-EFF-07]: an immunity without the STATUS_BLOCKED condition does not pass the consumption on to another immunity`, () => {
    const result = grant(
      route,
      targetHolding([
        immunity("chosen", {}),
        immunity("unused", { categories: ["STATUS"] }, consumedByBlock),
      ]),
      [continuousDamage("ACT_BURN", "BURN")],
    );
    expect(result.grantEvents).toEqual(["EffectApplicationRejected"]);
    expect(immunityOf(result.target, "unused")).toEqual({ blocked: 0, remaining: 2 });
  });

  it(`UT-R-EFF-07-${route === "ACTION" ? "039" : "040"} [R-EFF-07]: the last STATUS_BLOCKED consumption expires the immunity before the next grant is judged`, () => {
    const last = immunity(
      "guard",
      { maxBlocks: 2 },
      {
        duration: { ...consumedByBlock.duration, consumptionRemaining: 1 },
      },
    );
    const result = grant(route, targetHolding([last]), [
      continuousDamage("ACT_BURN", "BURN"),
      continuousDamage("ACT_BURN_AGAIN", "BURN"),
    ]);
    expect(result.grantEvents).toEqual([
      "EffectApplicationRejected",
      "EffectConsumptionChanged",
      "EffectExpired",
      "EffectApplied",
    ]);
  });

  it.each([
    {
      name: "fixed continuous damage",
      definition: continuousDamage("ACT_GRANT", "FIXED"),
      category: "DEBUFF",
    },
    { name: "a stat debuff", definition: statDown("ACT_GRANT"), category: "DEBUFF" },
    ...(route === "ACTION"
      ? [{ name: "stealth", definition: status("ACT_GRANT", "STEALTH"), category: "BUFF" } as const]
      : []),
  ] as const)(
    `UT-R-EFF-07-${route === "ACTION" ? "041" : "042"} [R-EFF-07, R-STS-01]: rejecting $name does not consume STATUS_BLOCKED`,
    ({ definition, category }) => {
      const guard = immunity("guard", { categories: [category], maxBlocks: 2 }, consumedByBlock);
      const result = grant(route, targetHolding([guard]), [definition]);
      expect(result.grantEvents).toEqual(["EffectApplicationRejected"]);
      expect(immunityOf(result.target, "guard")).toEqual({ blocked: 1, remaining: 2 });
    },
  );

  it.each([
    { damageKind: "BURN", categories: ["DEBUFF", "STATUS"] },
    { damageKind: "POISON", categories: ["DEBUFF", "STATUS"] },
    { damageKind: "FIXED", categories: ["DEBUFF"] },
  ] as const)(
    `UT-R-EFF-03-${route === "ACTION" ? "030" : "031"} [R-EFF-03, R-DOT-01]: applying and rejecting $damageKind record the same classification`,
    ({ damageKind, categories }) => {
      const definition = continuousDamage("ACT_GRANT", damageKind);
      const classification = {
        effectActionDefinitionId: definition.effectActionDefinitionId,
        effectKind: "APPLY_CONTINUOUS_DAMAGE",
        categories,
        continuousDamageKind: damageKind,
      };
      const applied = grant(route, targetHolding([]), [definition]).applied;
      const rejected = grant(route, targetHolding([immunity("guard", {})]), [
        definition,
      ]).rejections;
      expect(applied).toEqual([expect.objectContaining(classification)]);
      expect(rejected).toEqual([
        expect.objectContaining({
          ...classification,
          blockingEffectInstanceId: createEffectInstanceId("guard"),
          reason: "IMMUNITY",
        }),
      ]);
      expect(rejected[0]).not.toHaveProperty("statusKind");
    },
  );
});

it("UT-R-EFF-05-026 [R-EFF-03, R-EFF-05, R-SUB-02]: the debuff added by a sub-unit hit is judged in the same order", () => {
  const debuff = statDown("ACT_DOWN", { max: 1 });
  const guard = immunity("guard", {});
  const existing = held("down", { categories: ["DEBUFF"], magnitude: -1 }, "ACT_DOWN");

  const applied = grant("SUB_UNIT", targetHolding([]), [debuff]);
  expect(applied.grantEvents).toEqual(["EffectApplied"]);

  const rejected = grant("SUB_UNIT", targetHolding([guard]), [debuff]);
  expect(rejected.grantEvents).toEqual(["EffectApplicationRejected"]);
  expect(rejected.rejections[0]).toMatchObject({
    effectKind: "APPLY_STAT_MOD",
    categories: ["DEBUFF"],
  });

  const skipped = grant("SUB_UNIT", targetHolding([guard, existing]), [debuff]);
  expect(skipped.grantEvents).toEqual([]);
  expect(immunityOf(skipped.target, "guard")?.blocked).toBe(0);
});

it("UT-R-EFF-07-043 [R-EFF-07]: a chain triggered by the rejection runs before the consumption, and what it changed is kept", () => {
  const seen: (readonly [string, number | undefined])[] = [];
  const result = grant(
    "ACTION",
    targetHolding([immunity("guard", { maxBlocks: 2 }, consumedByBlock)]),
    [status("ACT_STUN", "STUN")],
    (event, units) => {
      const target = units.find(({ battleUnitId }) => battleUnitId === TARGET)!;
      seen.push([event.eventType, immunityOf(target, "guard")?.remaining]);
      return event.eventType === "EffectApplicationRejected"
        ? units.map((current) =>
            current.battleUnitId === TARGET ? { ...current, currentHp: LOWERED_HP } : current,
          )
        : units;
    },
  );
  expect(seen.filter(([eventType]) => GRANT_EVENT_TYPES.includes(eventType))).toEqual([
    ["EffectApplicationRejected", 2],
    ["EffectConsumptionChanged", 1],
  ]);
  expect(result.target.currentHp).toBe(LOWERED_HP);
  expect(immunityOf(result.target, "guard")).toEqual({ blocked: 1, remaining: 1 });
});

it("UT-R-EFF-03-032 [R-EFF-03]: a rejected status records its kind and classification without a continuous damage kind", () => {
  const { rejections } = grant("ACTION", targetHolding([immunity("guard", {})]), [
    status("ACT_STUN", "STUN"),
  ]);
  expect(rejections).toEqual([
    expect.objectContaining({
      effectKind: "APPLY_STATUS",
      categories: ["DEBUFF", "STATUS"],
      statusKind: "STUN",
    }),
  ]);
  expect(rejections[0]).not.toHaveProperty("continuousDamageKind");
});

/**
 * R-STA-04: 付与の経路が違っても、同じ付与なら同じ範囲を計算し直す。能力値を基準値と
 * ずらした盤面で付与し、計算し直された項目を結果だけから見分ける。
 */
describe.each(ROUTES)("付与後に計算し直す能力値 (%s)", (route) => {
  const damageDown = (mode: "STACKABLE" | "NON_STACKABLE") =>
    define(`ACT_DAMAGE_${mode}`, "APPLY_DAMAGE_MOD", {
      direction: "OUTGOING",
      formula: { kind: "CONSTANT", value: -0.1 },
      stacking: { mode },
      duration: lasting,
    });
  const poison = held("poison", {
    categories: ["DEBUFF", "STATUS"],
    magnitude: 1,
    continuousDamage: { continuousDamageKind: "POISON", damageType: "PHYSICAL" },
    snapshot: { [CONTINUOUS_DAMAGE_SOURCE_ATTACK_KEY]: 1 },
  });

  it.each([
    { name: "a marker", definition: marker("ADD"), event: "MarkerApplied", fields: [] },
    {
      name: "a burn",
      definition: continuousDamage("ACT_BURN", "BURN"),
      event: "EffectApplied",
      fields: [],
    },
    {
      name: "a first poison",
      definition: continuousDamage("ACT_POISON", "POISON"),
      event: "EffectApplied",
      fields: [],
    },
    {
      name: "a poison merged into the held one",
      definition: continuousDamage("ACT_POISON", "POISON", { ratio: 0.2, actions: 5 }),
      effects: [
        { ...poison, effectActionDefinitionId: createEffectActionDefinitionId("ACT_POISON") },
      ],
      event: "EffectMerged",
      fields: [],
    },
    {
      name: "a stackable damage modifier",
      definition: damageDown("STACKABLE"),
      event: "EffectApplied",
      fields: [],
    },
    {
      name: "a non-stackable damage modifier",
      definition: damageDown("NON_STACKABLE"),
      event: "EffectApplied",
      fields: [],
    },
    {
      name: "an attack modifier",
      definition: statDown("ACT_ATTACK_DOWN"),
      event: "EffectApplied",
      fields: ["attack"],
    },
  ])(
    `UT-R-STA-04-${route === "ACTION" ? "029" : "030"}: $name recomputes $fields`,
    ({ definition, effects = [], event, fields }) => {
      const base = targetHolding(effects);
      const stale: BattleUnit = {
        ...base,
        combatStats: {
          ...base.combatStats,
          attack: base.combatStats.attack + 7,
          actionSpeed: base.combatStats.actionSpeed + 7,
        },
      };

      const result = grant(route, stale, [definition]);

      expect(result.grantEvents).toEqual([event]);
      expect(
        (["attack", "actionSpeed"] as const).filter(
          (field) => result.target.combatStats[field] !== stale.combatStats[field],
        ),
      ).toEqual(fields);
    },
  );
});
