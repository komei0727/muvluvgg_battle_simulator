import { describe, expect, it } from "vitest";
import { previewTargetBindings, type TargetPreview } from "./target-preview.js";
import {
  resolveTargetsWithStealthConsumption,
  type StealthConsumption,
} from "./target-selection-policy.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import { effectKindKeyFromDefinitionId } from "../model/applied-effect.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createEffectInstanceId, type EffectInstanceId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createTargetBindingId,
  type TargetBindingId,
} from "../../catalog/definitions/catalog-ids.js";
import type { TargetBindingDefinition } from "../../catalog/definitions/effect-sequence.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { FormationPosition } from "../model/formation-input.js";
import type { Side } from "../../shared/side.js";
import { testBattleUnit } from "../../../testing/fixtures/index.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";

const FRONT_LEFT: FormationPosition = { column: "LEFT", row: "FRONT" };
const FRONT_CENTER: FormationPosition = { column: "CENTER", row: "FRONT" };
const FRONT_RIGHT: FormationPosition = { column: "RIGHT", row: "FRONT" };

function stealthOn(id: string): AppliedEffect {
  const definitionId = createEffectActionDefinitionId("ACT_STEALTH");
  return {
    effectInstanceId: createEffectInstanceId(`stealth-${id}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: createBattleUnitId(id),
    targetUnitId: createBattleUnitId(id),
    magnitude: 0,
    categories: ["BUFF"],
    statusKind: "STEALTH",
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

function unit(id: string, side: Side, position: FormationPosition, stealth = false): BattleUnit {
  return testBattleUnit({
    battleUnitId: id,
    unitDefinitionId: "UNIT_A",
    side,
    position,
    overrides: { appliedEffects: stealth ? [stealthOn(id)] : [] },
  });
}

const ACTOR = unit("ACTOR", "ALLY", FRONT_LEFT);

function selector(overrides: Partial<TargetSelectorDefinition> = {}): TargetSelectorDefinition {
  return {
    kind: "SELECT",
    side: "ENEMY",
    count: 1,
    filters: [],
    order: ["DEFAULT"],
    includeDefeated: false,
    ...overrides,
  };
}

function binding(
  id: string,
  overrides: Partial<TargetSelectorDefinition> = {},
  evaluation?: TargetBindingDefinition["evaluation"],
): TargetBindingDefinition {
  return {
    targetBindingId: createTargetBindingId(id),
    selector: selector(overrides),
    ...(evaluation !== undefined ? { evaluation } : {}),
  };
}

const NONE_EXEMPT: ReadonlySet<TargetBindingId> = new Set();

function preview(
  bindings: readonly TargetBindingDefinition[],
  units: readonly BattleUnit[],
  exempt = NONE_EXEMPT,
): readonly TargetPreview[] {
  return [...previewTargetBindings(bindings, ACTOR, units, undefined, exempt).values()];
}

/** 本確定と同じ順で束縛を解決した、束縛ごとの対象。 */
function commit(
  bindings: readonly TargetBindingDefinition[],
  units: readonly BattleUnit[],
  randomValues: readonly number[],
): readonly (readonly BattleUnit[])[] {
  const random = new SequenceRandomSource([...randomValues]);
  const resolved = new Map<TargetBindingId, readonly BattleUnit[]>();
  const consumed = new Set<EffectInstanceId>();
  for (const { targetBindingId, selector: definition } of bindings) {
    const result: {
      readonly units: readonly BattleUnit[];
      readonly stealthConsumption?: StealthConsumption;
    } = resolveTargetsWithStealthConsumption(
      definition,
      ACTOR,
      units,
      resolved,
      undefined,
      undefined,
      consumed,
      random,
    );
    resolved.set(targetBindingId, result.units);
    if (result.stealthConsumption !== undefined) {
      consumed.add(result.stealthConsumption.effectInstanceId);
    }
  }
  return [...resolved.values()];
}

const ids = (...values: string[]) => values.map((id) => createBattleUnitId(id));

describe("previewTargetBindings", () => {
  const plainA = unit("A", "ENEMY", FRONT_LEFT);
  const stealthyA = unit("A", "ENEMY", FRONT_LEFT, true);
  const b = unit("B", "ENEMY", FRONT_CENTER);
  const c = unit("C", "ENEMY", FRONT_RIGHT);

  it("UT-R-ATM-02-011 [R-ATM-02, R-TGT-08]: a Stealth a preceding selection would consume is treated as consumed by the following selections, as the confirmation does", () => {
    const bindings = [binding("TGT_1"), binding("TGT_2")];
    const units = [ACTOR, stealthyA, b];

    expect(preview(bindings, units)).toEqual([
      { status: "PREVIEW", targetUnitIds: ids("B") },
      { status: "PREVIEW", targetUnitIds: ids("A") },
    ]);
    expect(commit(bindings, units, []).map((selected) => selected[0]!.battleUnitId)).toEqual(
      ids("B", "A"),
    );
    expect(stealthyA.appliedEffects).toHaveLength(1);
  });

  it("UT-R-ATM-02-012 [R-ATM-02, R-TGT-08]: a selection only conditions reference does not plan a Stealth consumption", () => {
    const bindings = [binding("TGT_COUNT"), binding("TGT_2")];

    expect(
      preview(bindings, [ACTOR, stealthyA, b], new Set([createTargetBindingId("TGT_COUNT")]))[1],
    ).toEqual({ status: "PREVIEW", targetUnitIds: ids("B") });
  });

  it("UT-R-ATM-02-013 [R-ATM-02, R-TGT-11]: a random selection reports the side and the number of targets without any unit id", () => {
    expect(
      preview([binding("TGT_1", { order: ["RANDOM"], count: 2 })], [ACTOR, plainA, b, c]),
    ).toEqual([
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 2, maximum: 2 },
      },
    ]);
  });

  it("UT-R-ATM-02-014 [R-ATM-02, R-TGT-11]: a random selection of every candidate stays undetermined because its order is unknown", () => {
    expect(
      preview([binding("TGT_1", { order: ["RANDOM"], count: "ALL" })], [ACTOR, plainA, b])[0],
    ).toMatchObject({ status: "UNDETERMINED", enemyCount: { minimum: 2, maximum: 2 } });
  });

  it("UT-R-ATM-02-015 [R-ATM-02, R-TGT-11]: a random selection with one or no candidate needs no draw, so an empty result is distinct from an undetermined one", () => {
    const random = binding("TGT_1", { order: ["RANDOM"], count: 1 });

    expect(preview([random], [ACTOR, b])).toEqual([{ status: "PREVIEW", targetUnitIds: ids("B") }]);
    expect(preview([random], [ACTOR])).toEqual([{ status: "PREVIEW", targetUnitIds: [] }]);
  });

  it("UT-R-ATM-02-016 [R-ATM-02, R-TGT-08, R-TGT-11]: after a draw that may consume a Stealth, only the selections the consumption can change become undetermined", () => {
    const bindings = [
      binding("TGT_RANDOM", { order: ["RANDOM"] }),
      binding("TGT_NEAREST"),
      binding("TGT_ALLY", { side: "ALLY" }),
    ];
    const units = [ACTOR, stealthyA, b];

    expect(preview(bindings, units)).toEqual([
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 1, maximum: 1 },
      },
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 1, maximum: 1 },
      },
      { status: "PREVIEW", targetUnitIds: ids("ACTOR") },
    ]);
    // 抽選の先頭がステルスのAなら消費済み、Bなら未消費として後続の結果が分かれる。
    const committed = [[0], [0.99]].map((values) =>
      commit(bindings, units, values).map((selected) => selected[0]!.battleUnitId),
    );
    expect(committed).toEqual([ids("B", "A", "ACTOR"), ids("B", "B", "ACTOR")]);
  });

  it("UT-R-ATM-02-017 [R-ATM-02, R-TGT-10]: a selection excluding or based on a drawn unit is undetermined, and keeps the range of its possible number of targets", () => {
    const drawn = createTargetBindingId("TGT_RANDOM");
    const bindings = [
      binding("TGT_RANDOM", { order: ["RANDOM"] }),
      binding("TGT_OTHERS", {
        count: "ALL",
        filters: [
          {
            kind: "EXCLUDE_RESOLVED_UNIT",
            reference: { kind: "BINDING", targetBindingId: drawn },
          },
        ],
      }),
      binding("TGT_ADJACENT", {
        kind: "BINDING_DERIVED",
        base: { kind: "BINDING", targetBindingId: drawn },
        area: { kind: "ADJACENT_ORTHOGONAL" },
        count: "ALL",
      }),
    ];

    expect(preview(bindings, [ACTOR, plainA, b, c]).slice(1)).toEqual([
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 2, maximum: 2 },
      },
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 1, maximum: 2 },
      },
    ]);
  });

  it("UT-R-ATM-02-018 [R-ATM-02, R-SKL-01]: a selection evaluated on first reference is undetermined from zero to every unit it can select", () => {
    expect(
      preview([binding("TGT_LATE", { side: "ALLY" }, "ON_FIRST_REFERENCE")], [ACTOR, plainA, b]),
    ).toEqual([
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 1 },
        enemyCount: { minimum: 0, maximum: 0 },
      },
    ]);
  });

  it("UT-R-ATM-02-019 [R-ATM-02]: whatever is drawn, the confirmation on the same board agrees with every previewed selection and count range", () => {
    const bindings = [
      binding("TGT_1", { order: ["RANDOM"], count: 2 }),
      binding("TGT_2", { count: 2 }),
      binding("TGT_3", { count: "ALL", side: "ALLY" }),
    ];
    const units = [ACTOR, stealthyA, b, c];
    const previews = preview(bindings, units);

    for (const first of [0, 0.34, 0.67]) {
      for (const second of [0, 0.5]) {
        commit(bindings, units, [first, second]).forEach((selected, i) => {
          const expected = previews[i]!;
          if (expected.status === "PREVIEW") {
            expect(selected.map((target) => target.battleUnitId)).toEqual(expected.targetUnitIds);
            return;
          }
          const enemies = selected.filter((target) => target.side === "ENEMY").length;
          expect(enemies).toBeGreaterThanOrEqual(expected.enemyCount.minimum);
          expect(enemies).toBeLessThanOrEqual(expected.enemyCount.maximum);
        });
      }
    }
  });

  describe("draws whose combinations exceed the branch limit", () => {
    const REAR_LEFT: FormationPosition = { column: "LEFT", row: "BACK" };
    const REAR_CENTER: FormationPosition = { column: "CENTER", row: "BACK" };
    const REAR_RIGHT: FormationPosition = { column: "RIGHT", row: "BACK" };
    /** ステルスを持つAとC、持たない4体の敵6体。 */
    const units = [
      ACTOR,
      stealthyA,
      b,
      unit("C", "ENEMY", FRONT_RIGHT, true),
      unit("D", "ENEMY", REAR_LEFT),
      unit("E", "ENEMY", REAR_CENTER),
      unit("F", "ENEMY", REAR_RIGHT),
    ];
    const draws = Array.from({ length: 7 }, (_, i) =>
      binding(`TGT_DRAW_${i}`, { order: ["RANDOM"] }),
    );
    const excludingDraws = draws.map(({ targetBindingId }) => ({
      kind: "EXCLUDE_RESOLVED_UNIT" as const,
      reference: { kind: "BINDING" as const, targetBindingId },
    }));

    /** 乱数を変えた本確定が、どれも予備選出の対象と人数の範囲に収まることを確かめる。 */
    function expectConfirmationsToAgree(bindings: readonly TargetBindingDefinition[]): void {
      const previews = preview(bindings, units);
      // 線形合同法による再現可能な乱数列。
      let seed = 1;
      const nextValue = () => {
        seed = (seed * 48271) % 2147483647;
        return seed / 2147483647;
      };

      for (let trial = 0; trial < 300; trial += 1) {
        const values = Array.from({ length: 7 * 5 }, nextValue);
        commit(bindings, units, values).forEach((selected, i) => {
          const expected = previews[i]!;
          const selectedIds = selected.map((target) => target.battleUnitId);
          if (expected.status === "PREVIEW") {
            expect(selectedIds).toEqual(expected.targetUnitIds);
            return;
          }
          const enemies = selected.filter((target) => target.side === "ENEMY").length;
          expect(enemies).toBeGreaterThanOrEqual(expected.enemyCount.minimum);
          expect(enemies).toBeLessThanOrEqual(expected.enemyCount.maximum);
        });
      }
    }

    it("UT-R-ATM-02-020 [R-ATM-02, R-TGT-11]: seven referenced draws of one from six complete, keep every draw's exact count, and leave only what depends on them undetermined", () => {
      const previews = preview(
        [
          ...draws,
          binding("TGT_OTHERS", { count: "ALL", filters: excludingDraws }),
          binding("TGT_ALLY", { side: "ALLY" }),
        ],
        units,
      );

      expect(previews.slice(0, 7)).toEqual(
        draws.map(() => ({
          status: "UNDETERMINED",
          allyCount: { minimum: 0, maximum: 0 },
          enemyCount: { minimum: 1, maximum: 1 },
        })),
      );
      // 7回とも同じ1体なら5体、6体すべてが選ばれれば0体が残る。
      expect(previews[7]).toEqual({
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 0, maximum: 5 },
      });
      expect(previews[8]).toEqual({ status: "PREVIEW", targetUnitIds: ids("ACTOR") });
    });

    it("UT-R-ATM-02-021 [R-ATM-02, R-TGT-08]: past the limit, the confirmation on the same board still agrees with every previewed selection and count range", () => {
      const others = binding("TGT_OTHERS", { filters: excludingDraws });
      const bindings = [
        ...draws,
        others,
        binding("TGT_NEAREST"),
        binding("TGT_AROUND", {
          kind: "BINDING_DERIVED",
          base: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_NEAREST") },
          area: { kind: "ADJACENT_ORTHOGONAL" },
          count: "ALL",
        }),
        binding("TGT_LAST", { count: 2 }),
        binding("TGT_ALLY", { side: "ALLY" }),
      ];
      expectConfirmationsToAgree(bindings);
    });

    const enemyRange = (minimum: number, maximum: number) => ({
      status: "UNDETERMINED",
      allyCount: { minimum: 0, maximum: 0 },
      enemyCount: { minimum, maximum },
    });

    it("UT-R-ATM-02-022 [R-ATM-02, R-TGT-11]: two targets chosen after excluding four draws of one from six are certain to be two, because at most four units are excluded", () => {
      expect(
        preview(
          [
            ...draws.slice(0, 4),
            binding("TGT_REST", { count: 2, filters: excludingDraws.slice(0, 4) }),
          ],
          units,
        )[4],
      ).toEqual(enemyRange(2, 2));
    });

    it("UT-R-ATM-02-023 [R-ATM-02, R-TGT-11]: selections that need different draws keep the guaranteed number of targets even when their joint outcomes exceed the limit", () => {
      const pairs = [0, 2, 4].map((first) => excludingDraws.slice(first, first + 2));
      const others = pairs.map((filters, i) => binding(`TGT_PAIR_${i}`, { count: "ALL", filters }));
      const drawnPair = binding("TGT_DRAWN_PAIR", {
        count: "ALL",
        filters: [
          {
            kind: "OR",
            conditions: pairs[0]!.map((condition) => ({ kind: "NOT" as const, condition })),
          },
        ],
      });
      const bindings = [...draws, ...others, drawnPair];
      const previews = preview(bindings, units);

      expect(previews.slice(7)).toEqual([
        enemyRange(4, 5),
        enemyRange(4, 5),
        enemyRange(4, 5),
        enemyRange(1, 2),
      ]);
      expectConfirmationsToAgree(bindings);
    });
  });
});

describe("R-TGT-12: preview of a draw that picks the side by weight", () => {
  const weighted = (id: string) =>
    binding(id, { side: "ALL", order: ["RANDOM"], sideWeights: { ally: 20, enemy: 80 } });

  it("UT-R-TGT-12-007 [R-ATM-02, R-TGT-12]: neither side is certain to be a target, even when each side has a single unit", () => {
    const units = [ACTOR, unit("E1", "ENEMY", FRONT_LEFT)];

    expect(preview([weighted("TGT_DRAW")], units)).toEqual([
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 1 },
        enemyCount: { minimum: 0, maximum: 1 },
      },
    ]);
  });

  it("UT-R-TGT-12-008 [R-ATM-02, R-TGT-12]: a drawn Stealth holder that is alone on its side stays a possible outcome", () => {
    const bindings = [weighted("TGT_DRAW"), binding("TGT_NEAREST")];
    const units = [
      ACTOR,
      unit("E1", "ENEMY", FRONT_LEFT, true),
      unit("MATE", "ALLY", FRONT_CENTER, true),
    ];

    // 抽選でE1が選ばれてもステルスが消費されるだけで、敵の1体という結果は残る。
    expect(preview(bindings, units)[0]).toEqual({
      status: "UNDETERMINED",
      allyCount: { minimum: 0, maximum: 1 },
      enemyCount: { minimum: 0, maximum: 1 },
    });
    expect(preview(bindings, units)[1]).toEqual({ status: "PREVIEW", targetUnitIds: ["E1"] });
  });

  it("UT-R-TGT-12-009 [R-ATM-02, R-TGT-12]: five independent draws are examined without multiplying their outcomes", () => {
    const units = [ACTOR, ...[FRONT_LEFT, FRONT_CENTER].map((p, i) => unit(`E${i}`, "ENEMY", p))];
    const bindings = Array.from({ length: 5 }, (_, i) => weighted(`TGT_DRAW_${i}`));

    expect(new Set(preview(bindings, units).map((entry) => JSON.stringify(entry))).size).toBe(1);
  });
});
