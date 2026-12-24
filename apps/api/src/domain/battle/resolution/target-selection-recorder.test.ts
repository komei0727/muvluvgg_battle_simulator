import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { describe, expect, it } from "vitest";
import { confirmTargetSelection } from "./target-selection-recorder.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createTargetBindingId,
} from "../../catalog/definitions/catalog-ids.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { unit } from "../../../testing/fixtures/effect-sequence-plan.js";
import { seedRecorder } from "../../../testing/fixtures/event-seed.js";

const HOLDER_ID = createBattleUnitId("HOLDER");
const OTHER_ID = createBattleUnitId("OTHER");
const STEALTH_ID = createEffectActionDefinitionId("ACT_STEALTH_TEST");
const SKILL_ID = createSkillDefinitionId("SKL_TEST");
const BINDING_ID = createTargetBindingId("TGT_ENEMY");

const STEALTH: AppliedEffect = {
  effectInstanceId: createEffectInstanceId("ei-stealth-1"),
  effectActionDefinitionId: STEALTH_ID,
  kindKey: effectKindKeyFromDefinitionId(STEALTH_ID),
  duplicate: true,
  sourceUnitId: HOLDER_ID,
  targetUnitId: HOLDER_ID,
  magnitude: 0,
  categories: ["BUFF"],
  statusKind: "STEALTH",
  duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
  appliedTurnNumber: 1,
};

function confirm(consumed: boolean) {
  const actor = unit("ACTOR", "ALLY");
  const holder = unit("HOLDER", "ENEMY", { appliedEffects: [STEALTH] });
  const { recorder, seed, rootEventId, resolutionScopeId } = seedRecorder("B_CONFIRM");
  const notified: ChainNotification[] = [];
  const result = confirmTargetSelection(
    {
      recorder,
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId,
      rootEventId,
      exercise: undefined,
      resolveBreak: undefined,
      onFactEventForPassiveChain: (event, units) => {
        notified.push(event);
        return units;
      },
    },
    { owner: { skillDefinitionId: SKILL_ID }, envelope: { sourceUnitId: actor.battleUnitId } },
    [actor, holder, unit("OTHER", "ENEMY")],
    {
      targetUnitIds: [OTHER_ID],
      bindings: [{ targetBindingId: BINDING_ID, selectedTargetUnitIds: [OTHER_ID] }],
      attacks: [],
      stealthConsumptions: consumed
        ? [{ battleUnitId: HOLDER_ID, effectInstanceId: STEALTH.effectInstanceId }]
        : [],
    },
    new Map(),
    seed.eventId,
  );
  return { result, notified, seed, recorded: recorder.getEvents().slice(1) };
}

describe("confirmTargetSelection", () => {
  it("UT-SKILL-RESOLUTION-SERVICE-013 [R-TGT-08, R-ATM-02]: the selection is recorded first, and the Stealth it used up expires as its child with reason CONSUMPTION", () => {
    const { result, recorded, seed } = confirm(true);

    expect(recorded.map((event) => event.eventType)).toEqual(["TargetsSelected", "EffectExpired"]);
    const [selected, expired] = recorded;
    expect(selected).toMatchObject({
      parentEventId: seed.eventId,
      targetUnitIds: [OTHER_ID],
      payload: { skillDefinitionId: SKILL_ID },
    });
    expect(expired).toMatchObject({
      parentEventId: selected!.eventId,
      payload: { effectInstanceId: STEALTH.effectInstanceId, reason: "CONSUMPTION" },
    });
    expect(result.lastEventId).toBe(expired!.eventId);
    const holder = result.units.find((candidate) => candidate.battleUnitId === HOLDER_ID)!;
    expect(holder.appliedEffects).toEqual([]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-014 [R-TGT-08]: without a consumption only the selection is recorded and Stealth is kept", () => {
    const { result, recorded } = confirm(false);

    expect(recorded.map((event) => event.eventType)).toEqual(["TargetsSelected"]);
    expect(result.lastEventId).toBe(result.targetsSelectedEventId);
    const holder = result.units.find((candidate) => candidate.battleUnitId === HOLDER_ID)!;
    expect(holder.appliedEffects).toEqual([STEALTH]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-019 [R-ATM-02]: the record is observation-only, so only the expiry reaches the passive chain", () => {
    expect(confirm(true).notified.map((event) => event.eventType)).toEqual(["EffectExpired"]);
  });
});
