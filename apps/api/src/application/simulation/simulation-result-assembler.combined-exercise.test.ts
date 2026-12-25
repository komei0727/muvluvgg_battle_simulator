import { describe, expect, it } from "vitest";
import { executeCombinedExerciseToCompletion } from "./combined-exercise-execution.js";
import {
  assembleCombinedExerciseResult,
  type AssembleCombinedExerciseResultInput,
} from "./simulation-result-assembler.js";
import { ApplicationError } from "../contracts/application-error.js";
import type { BattleDomainEvent } from "../../domain/battle/events/domain-event.js";
import { isCombinedExerciseBattleResult } from "../../domain/battle/events/state-delta.js";
import { createEncounterId } from "../../domain/catalog/definitions/catalog-ids.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import {
  combinedExerciseCatalog,
  PASSIVE_ENCOUNTER,
} from "../../testing/scenario/combined-exercise-catalog.js";
import { formationSlot } from "../../testing/scenario/definition-builders.js";

/** 2編成が5ターンずつ戦って終わる戦闘。1編成目はブレイクと取り巻きの撃破を起こして撤退する。 */
function executedInput(): AssembleCombinedExerciseResultInput {
  const encounterId = createEncounterId(PASSIVE_ENCOUNTER);
  const formation = { slots: [formationSlot("UNIT_STRIKER", 0)], memoryDefinitionIds: [] };
  const { result, ...executed } = executeCombinedExerciseToCompletion(
    { allyFormations: [formation, formation], encounterId, logLevel: "DETAILED" },
    { requestId: "test", deadlineEpochMs: Number.MAX_SAFE_INTEGER },
    {
      battleCatalog: combinedExerciseCatalog(),
      battleIdGenerator: new FixedBattleIdGenerator(["B_CEX"]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(0),
    },
  );
  if (!isCombinedExerciseBattleResult(result)) {
    throw new Error("expected a combined exercise result");
  }
  return { ...executed, result, encounterId, logLevel: "DETAILED" };
}

/** `eventType`のうち`index`番目のイベントだけを書き換える。 */
function withEvent(
  input: AssembleCombinedExerciseResultInput,
  eventType: BattleDomainEvent["eventType"],
  index: number,
  rewrite: (event: BattleDomainEvent) => BattleDomainEvent,
): AssembleCombinedExerciseResultInput {
  let seen = -1;
  return {
    ...input,
    events: input.events.map((event) =>
      event.eventType === eventType && ++seen === index ? rewrite(event) : event,
    ),
  };
}

function withPayload(event: BattleDomainEvent, payload: object): BattleDomainEvent {
  return { ...event, payload: { ...event.payload, ...payload } } as BattleDomainEvent;
}

function violationOf(input: AssembleCombinedExerciseResultInput): string {
  try {
    assembleCombinedExerciseResult(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ApplicationError);
    expect((error as ApplicationError).code).toBe("INTERNAL_INVARIANT_VIOLATION");
    return (error as ApplicationError).violations[0]!.reason;
  }
  expect.fail("expected INTERNAL_INVARIANT_VIOLATION");
}

describe("assembleCombinedExerciseResult", () => {
  it("UT-CEXASSEMBLER-001 [R-CEX-07]: accepts an untouched execution, so the rejections below come from the tampering", () => {
    const input = executedInput();

    expect(assembleCombinedExerciseResult(input).stages).toEqual(input.result.stages);
  });

  it.each([
    ["a FormationEnded with another score", "FormationEnded", 0, { score: 1 }],
    ["a FormationEnded with another end reason", "FormationEnded", 0, { endReason: "DEFEATED" }],
    ["a FormationDeployed in another turn", "FormationDeployed", 0, { turnNumber: 7 }],
    ["a UnitBroken credited to another formation", "UnitBroken", 0, { formationNumber: 2 }],
  ] as const)(
    "UT-CEXASSEMBLER-002 [R-CEX-07] (R-CEX-07 #6): rejects %s, because the formation results no longer match the events",
    (_, eventType, index, payload) => {
      const input = withEvent(executedInput(), eventType, index, (event) =>
        withPayload(event, payload),
      );

      expect(violationOf(input)).toContain("do not match the ones projected");
    },
  );

  it("UT-CEXASSEMBLER-003 [R-CEX-06, R-CEX-07] (R-CEX-06 #8): rejects formation results that do not add up to the total break count", () => {
    const input = executedInput();

    expect(
      violationOf({
        ...input,
        result: { ...input.result, breakCount: input.result.breakCount + 1 },
      }),
    ).toContain("do not add up");
  });

  it("UT-CEXASSEMBLER-004 [R-CEX-07] (R-CEX-07 #5): rejects a break without its formation number or overkill damage", () => {
    const input = withEvent(executedInput(), "UnitBroken", 0, (event) =>
      withPayload(event, { overkillDamage: undefined }),
    );

    expect(violationOf(input)).toContain("overkill damage");
  });

  it("UT-CEXASSEMBLER-005 [R-CEX-04] (R-CEX-04 #5): rejects a FormationEnded that does not carry the withdrawal, because the restored units stay ACTIVE", () => {
    const input = executedInput();
    const events = input.events.filter((event) => event.eventType === "FormationEnded");
    expect(events[0]!.stateDelta?.units).toEqual({
      "ally:1": { combatStatus: { before: "ACTIVE", after: "WITHDRAWN" } },
    });

    const tampered = withEvent(input, "FormationEnded", 0, (event) => ({
      ...event,
      stateDelta: { units: {} },
    }));

    expect(violationOf(tampered)).toContain("does not match finalState");
  });

  it("UT-CEXASSEMBLER-006 [R-CEX-06] (R-CEX-06 #3): rejects a final state whose running score differs from the restored one", () => {
    const input = executedInput();
    const { exercise } = input.finalState;

    expect(
      violationOf({
        ...input,
        finalState: {
          ...input.finalState,
          exercise: { ...exercise!, totalScore: exercise!.totalScore + 1 },
        },
      }),
    ).toContain("does not match finalState");
  });
});
