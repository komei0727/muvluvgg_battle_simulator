import { describe, expect, it } from "vitest";
import { attractTriggerTargets } from "./trigger-target-attraction.js";
import { UNDECIDED_ATTRACTION } from "../targeting/attraction.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { FormationPosition } from "../model/formation-input.js";
import {
  createEffectSequence,
  type TargetBindingDefinitionInput,
} from "../../catalog/definitions/effect-sequence.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { testBattleUnit } from "../../../testing/fixtures/index.js";
import { attractionEffect } from "../../../testing/fixtures/attraction.js";

const FRONT: FormationPosition = { column: "CENTER", row: "FRONT" };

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

/** 契機の対象のうち、`filters`に合う相手だけを狙うPSを、契機の対象`triggered`で評価する。 */
function attract(
  filters: NonNullable<TargetBindingDefinitionInput["selector"]["filters"]>,
  triggered: readonly string[],
  enemies: readonly BattleUnit[],
) {
  const sequence = createEffectSequence(
    {
      targetBindings: [
        { targetBindingId: "TGT_TRIGGER", selector: { kind: "TRIGGER_TARGET", filters } },
      ],
      steps: [
        {
          kind: "ACTION",
          target: { kind: "BINDING", targetBindingId: "TGT_TRIGGER" },
          actions: [{ effectActionDefinitionId: "ACT_TEST" }],
        },
      ],
    },
    "sequence",
  );
  const { triggerContext, attraction } = attractTriggerTargets(
    sequence,
    SOURCE,
    [SOURCE, ...enemies],
    { triggerTargetUnitIds: triggered.map((id) => createBattleUnitId(id)) },
    undefined,
    UNDECIDED_ATTRACTION,
  );
  return {
    targets: triggerContext?.triggerTargetUnitIds,
    attractor: attraction.kind === "ATTRACTED" ? attraction.battleUnitId : attraction.kind,
  };
}

const BACK_ROW = [{ kind: "POSITION_ROW", row: "BACK" }] as const;

describe("attractTriggerTargets: R-TGT-14 誘引（契機の相手）", () => {
  const original = enemy("ORIGINAL", { column: "RIGHT", row: "BACK" });
  const nearFront = enemy("HOLDER_FRONT", FRONT, true);
  const farBack = enemy("HOLDER_BACK", { column: "LEFT", row: "BACK" }, true);

  it("UT-R-TGT-14-022: 優先順で先の所持者が絞り込み条件に合わなければ、条件に合う次の所持者へ移る", () => {
    expect(attract([], ["ORIGINAL"], [original, nearFront, farBack])).toEqual({
      targets: ["HOLDER_FRONT"],
      attractor: "HOLDER_FRONT",
    });
    expect(attract(BACK_ROW, ["ORIGINAL"], [original, nearFront, farBack])).toEqual({
      targets: ["HOLDER_BACK"],
      attractor: "HOLDER_BACK",
    });
  });

  it("UT-R-TGT-14-023: 絞り込み条件に合う所持者がいなければ引き付けない", () => {
    expect(attract(BACK_ROW, ["ORIGINAL"], [original, nearFront])).toEqual({
      targets: ["ORIGINAL"],
      attractor: "UNDECIDED",
    });
  });

  it("UT-R-TGT-14-024: 契機の相手が絞り込み条件に合わず対象が居ないPSは、所持者へも移らない", () => {
    const front = enemy("ORIGINAL_FRONT", { column: "RIGHT", row: "FRONT" });
    expect(attract(BACK_ROW, ["ORIGINAL_FRONT"], [front, farBack])).toEqual({
      targets: ["ORIGINAL_FRONT"],
      attractor: "UNDECIDED",
    });
  });
});
