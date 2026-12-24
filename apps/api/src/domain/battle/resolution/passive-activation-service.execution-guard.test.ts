import { describe, expect, it } from "vitest";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import {
  createUnitDefinitionId,
  type UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { createBattleId } from "../../shared/ids.js";
import {
  contextOf,
  definitionsOf,
  passiveSkillOf,
  recordTurnStarted,
  statusEffectAction,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import { PassiveActivationRuntime } from "../../../testing/fixtures/indexed-resolution.js";

const GRANT = statusEffectAction("ACT_GUARD_SELF_STATUS", 1);
const LIMITS = { maxPassiveDepth: 8, maxEffectsPerScope: 3, maxEffectRuntimeCounterDepth: 10 };

/**
 * 効果解決数を2件使うPS（EffectActionの完了とEffectStepの完了を1件ずつ数える）。
 * `eventType`のFACTだけを契機にする。
 */
function twoCountSkill(id: string, eventType: string): SkillDefinition {
  const step = {
    kind: "ACTION",
    stepCondition: { kind: "TRUE" },
    targetCondition: { kind: "TRUE" },
    target: { kind: "SELF" },
    actions: [{ effectActionDefinitionId: GRANT.effectActionDefinitionId }],
  } as const;
  return passiveSkillOf(id, {
    ppCost: 1,
    triggers: [
      {
        eventType,
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
    ],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps: [step] },
  });
}

function setup() {
  const first = twoCountSkill("SKL_IMMEDIATE", "TurnStarted");
  const second = twoCountSkill("SKL_DEFERRED", "TurnCompleted");
  const firstId: UnitDefinitionId = createUnitDefinitionId("UNIT_GUARD_FIRST");
  const secondId: UnitDefinitionId = createUnitDefinitionId("UNIT_GUARD_SECOND");
  const definitions = definitionsOf(
    new Map([
      [firstId, unitDefinitionOf(firstId, [first.skillDefinitionId])],
      [secondId, unitDefinitionOf(secondId, [second.skillDefinitionId])],
    ]),
    new Map([
      [first.skillDefinitionId, first],
      [second.skillDefinitionId, second],
    ]),
    new Map([[GRANT.effectActionDefinitionId, GRANT]]),
  );
  const units = [
    unit("GUARD_FIRST", "ALLY", { unitDefinitionId: firstId, currentPp: 3 }),
    unit("GUARD_SECOND", "ALLY", { unitDefinitionId: secondId, currentPp: 3 }),
  ];
  const recorder = new EventRecorder(createBattleId("B_EXECUTION_GUARD"));
  const turnStarted = recordTurnStarted(recorder);
  const newScope = () =>
    new PassiveActivationRuntime(
      { ...contextOf(recorder, definitions, turnStarted), limits: LIMITS },
      units,
    );
  const recordTurnCompleted = (): BattleDomainEvent =>
    recorder.record({
      eventType: "TurnCompleted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: turnStarted.resolutionScopeId,
      parentEventId: turnStarted.eventId,
      rootEventId: turnStarted.eventId,
      payload: { turnNumber: 1 },
    });
  const resolvedEffects = () =>
    recorder.getEvents().filter((event) => event.eventType === "EffectActionCompleted").length;
  return { units, turnStarted, newScope, recordTurnCompleted, resolvedEffects };
}

describe("PassiveActivationRuntime execution guard (決定B8)", () => {
  it("UT-GUARD-014 [R-ATM-02]: 即時連鎖の2件と保留解除後の2件を通算し、4件目で効果解決数の上限を超える", () => {
    const { units, turnStarted, newScope, recordTurnCompleted, resolvedEffects } = setup();
    const runtime = newScope();

    runtime.onFactEvent(turnStarted, units);
    expect(resolvedEffects()).toBe(1);

    runtime.beginEffectProcessingPhase();
    const completed = recordTurnCompleted();
    runtime.onFactEvent(completed, runtime.currentUnits);
    expect(resolvedEffects()).toBe(1);

    expect(() => runtime.drainEffectProcessingPhase(completed.eventId)).toThrow(
      /MAX_EFFECTS_PER_SCOPE_EXCEEDED/,
    );
  });

  it("UT-GUARD-015 [R-ATM-02]: 次の解決スコープでは効果解決数を0から数える", () => {
    const { units, turnStarted, newScope, recordTurnCompleted, resolvedEffects } = setup();
    const first = newScope();
    first.onFactEvent(turnStarted, units);

    const second = newScope();
    second.onFactEvent(recordTurnCompleted(), first.currentUnits);

    expect(resolvedEffects()).toBe(2);
  });
});
