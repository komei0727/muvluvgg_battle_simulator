import { describe, expect, it } from "vitest";
import { resolveSkillOrder } from "./skill-resolution-service.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { FormationPosition } from "../model/formation-input.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type {
  EffectStepDefinitionInput,
  TargetBindingDefinitionInput,
} from "../../catalog/definitions/effect-sequence.js";
import type { TargetReferenceInput } from "../../catalog/definitions/references.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { testBattleUnit } from "../../../testing/fixtures/index.js";
import { attractionEffect } from "../../../testing/fixtures/attraction.js";

const FRONT: FormationPosition = { column: "CENTER", row: "FRONT" };

const ACTION = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_TEST",
    kind: "APPLY_STATUS",
    payload: { status: "STUN", duration: { timeLimit: { unit: "ACTION", count: 1 } } },
  },
  "action",
);

function enemy(id: string, position: FormationPosition, attracts = false): BattleUnit {
  return testBattleUnit({
    battleUnitId: id,
    unitDefinitionId: "UNIT_A",
    side: "ENEMY",
    position,
    overrides: { appliedEffects: attracts ? [attractionEffect(id)] : [] },
  });
}

const SOURCE = testBattleUnit({
  battleUnitId: "SOURCE",
  unitDefinitionId: "UNIT_A",
  side: "ALLY",
  position: FRONT,
});

type Filters = NonNullable<TargetBindingDefinitionInput["selector"]["filters"]>;

const triggerBinding = (targetBindingId: string, filters: Filters = []) => ({
  targetBindingId,
  selector: { kind: "TRIGGER_TARGET", filters },
  optional: true,
});
const stepFor = (target: TargetReferenceInput): EffectStepDefinitionInput => ({
  kind: "ACTION",
  target,
  actions: [{ effectActionDefinitionId: "ACT_TEST" }],
});
const bound = (targetBindingId: string) => ({ kind: "BINDING", targetBindingId }) as const;

interface PassiveInput {
  readonly bindings: readonly TargetBindingDefinitionInput[];
  /** 省略時は、各指定へ1stepずつ効果を与える。 */
  readonly steps?: readonly EffectStepDefinitionInput[];
}

/** 契機の対象`triggered`へ反応するPSの、指定ごとの対象と、誘引を消費した所持者。 */
function react(
  { bindings, steps }: PassiveInput,
  triggered: readonly string[],
  enemies: readonly BattleUnit[],
) {
  const skill = createSkillDefinition({
    skillDefinitionId: "SKL_TEST_PS",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "DamageApplied",
        category: "FACT",
        sourceSelector: "SELF",
        targetSelector: "ENEMY",
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: bindings,
      steps: steps ?? bindings.map(({ targetBindingId }) => stepFor(bound(targetBindingId))),
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "PS", tags: [] },
  });
  const plan = resolveSkillOrder(
    skill,
    SOURCE,
    [SOURCE, ...enemies],
    new Map([[ACTION.effectActionDefinitionId, ACTION]]),
    { triggerTargetUnitIds: triggered.map((id) => createBattleUnitId(id)) },
  );
  return {
    targets: bindings.map(({ targetBindingId }) =>
      [...plan.resolvedBindings]
        .filter(([id]) => id === targetBindingId)
        .flatMap(([, { units }]) => units.map(({ battleUnitId }) => String(battleUnitId))),
    ),
    direct: plan.triggerContext?.triggerTargetUnitIds?.map(String),
    consumedBy: plan.attractionConsumption?.battleUnitId,
    /** 元の攻撃が命中したかを見る条件が、所持者の代わりに確かめる本来の相手。 */
    replaced: [...(plan.attractedTriggerUnitIds ?? [])].map(String),
  };
}

const row = (value: "FRONT" | "BACK") => [{ kind: "POSITION_ROW", row: value }] as const;

describe("R-TGT-14 誘引: 契機の相手を対象にするPS", () => {
  const original = enemy("ORIGINAL", { column: "RIGHT", row: "BACK" });
  const originalFront = enemy("ORIGINAL_FRONT", { column: "RIGHT", row: "FRONT" });
  const nearFront = enemy("HOLDER_FRONT", FRONT, true);
  const farBack = enemy("HOLDER_BACK", { column: "LEFT", row: "BACK" }, true);

  it("UT-R-TGT-14-022: 優先順で先の所持者が絞り込み条件に合わなければ、条件に合う次の所持者へ移る", () => {
    const enemies = [original, nearFront, farBack];
    expect(react({ bindings: [triggerBinding("TGT_ANY")] }, ["ORIGINAL"], enemies)).toMatchObject({
      targets: [["HOLDER_FRONT"]],
      direct: ["HOLDER_FRONT"],
      replaced: ["ORIGINAL"],
      consumedBy: "HOLDER_FRONT",
    });
    expect(
      react({ bindings: [triggerBinding("TGT_BACK", row("BACK"))] }, ["ORIGINAL"], enemies),
    ).toMatchObject({ targets: [["HOLDER_BACK"]], consumedBy: "HOLDER_BACK" });
  });

  it("UT-R-TGT-14-023: 絞り込み条件に合う所持者がいなければ引き付けない", () => {
    const result = react(
      { bindings: [triggerBinding("TGT_BACK", row("BACK"))] },
      ["ORIGINAL"],
      [original, nearFront],
    );
    expect(result).toEqual({
      targets: [["ORIGINAL"]],
      direct: ["ORIGINAL"],
      consumedBy: undefined,
      replaced: [],
    });
  });

  it("UT-R-TGT-14-024: 契機の相手が絞り込み条件に合わず対象が居ないPSは、所持者へも移らない", () => {
    const result = react(
      { bindings: [triggerBinding("TGT_BACK", row("BACK"))] },
      ["ORIGINAL_FRONT"],
      [originalFront, farBack],
    );
    expect(result).toMatchObject({ targets: [[]], consumedBy: undefined });
  });

  it("UT-R-TGT-14-025: 先行する指定を除く絞り込みは、解決済みの対象で判定する", () => {
    const passive = {
      bindings: [
        {
          targetBindingId: "TGT_FIRST",
          selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
        },
        triggerBinding("TGT_OTHER", [
          { kind: "EXCLUDE_RESOLVED_UNIT", reference: bound("TGT_FIRST") },
        ]),
      ],
    };
    // 盤面に誘引が無くても、参照先を解決できずに例外を投げてはならない。
    const plainFront = enemy("PLAIN_FRONT", FRONT);
    expect(react(passive, ["ORIGINAL"], [original, plainFront])).toMatchObject({
      targets: [["PLAIN_FRONT"], ["ORIGINAL"]],
      consumedBy: undefined,
    });
    // 先の指定が所持者へ移ったので、所持者を除く次の指定は元の相手のまま残る。
    expect(react(passive, ["ORIGINAL"], [original, plainFront, farBack])).toMatchObject({
      targets: [["HOLDER_BACK"], ["ORIGINAL"]],
      consumedBy: "HOLDER_BACK",
    });
  });

  it("UT-R-TGT-14-026: 同じ契機を参照する指定は、指定ごとの絞り込み条件で判定する", () => {
    const passive = {
      bindings: [
        triggerBinding("TGT_FRONT", row("FRONT")),
        triggerBinding("TGT_BACK", row("BACK")),
      ],
    };
    expect(react(passive, ["ORIGINAL"], [original, farBack])).toMatchObject({
      targets: [[], ["HOLDER_BACK"]],
      consumedBy: "HOLDER_BACK",
    });
    // 両方の指定に相手がいる契機では、条件に合う指定だけが移り、条件が指す相手は変わらない。
    expect(
      react(passive, ["ORIGINAL_FRONT", "ORIGINAL"], [originalFront, original, farBack]),
    ).toEqual({
      targets: [["ORIGINAL_FRONT"], ["HOLDER_BACK"]],
      direct: ["ORIGINAL_FRONT", "ORIGINAL"],
      consumedBy: "HOLDER_BACK",
      replaced: ["ORIGINAL"],
    });
  });

  it("UT-R-TGT-14-027: 絞り込みの無い直接の参照が所持者へ移っても、絞り込む指定は本来の相手で判定する", () => {
    const result = react(
      {
        bindings: [triggerBinding("TGT_FRONT", row("FRONT"))],
        steps: [stepFor({ kind: "TRIGGER_TARGET" }), stepFor(bound("TGT_FRONT"))],
      },
      ["ORIGINAL_FRONT"],
      [originalFront, farBack],
    );
    expect(result).toEqual({
      targets: [["ORIGINAL_FRONT"]],
      direct: ["HOLDER_BACK"],
      consumedBy: "HOLDER_BACK",
      replaced: ["ORIGINAL_FRONT"],
    });
  });

  it("UT-R-TGT-14-028: 契機の相手を基準にする指定を条件だけが参照するなら、引き付けない", () => {
    const result = react(
      {
        bindings: [
          {
            targetBindingId: "TGT_ROW",
            selector: {
              kind: "BINDING_DERIVED",
              side: "ENEMY",
              count: "ALL",
              base: { kind: "TRIGGER_TARGET" },
              area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
            },
          },
        ],
        steps: [
          {
            kind: "BRANCH",
            condition: {
              kind: "TARGET_SET_COUNT",
              target: bound("TGT_ROW"),
              countOf: "ALIVE",
              op: "GTE",
              value: 1,
            },
            thenSteps: [stepFor({ kind: "SELF" })],
            elseSteps: [],
          },
        ],
      },
      ["ORIGINAL"],
      [original, nearFront],
    );
    expect(result).toEqual({
      targets: [["ORIGINAL"]],
      direct: ["ORIGINAL"],
      consumedBy: undefined,
      replaced: [],
    });
  });
});
