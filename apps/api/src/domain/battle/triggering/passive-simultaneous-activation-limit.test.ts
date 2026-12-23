import { describe, expect, it } from "vitest";
import {
  WITHOUT_TRIGGER_SKILL_USE,
  recordedTrigger,
} from "../../../testing/fixtures/passive-trigger-events.js";
import { simultaneousActivationLimitGroupsOf } from "./passive-simultaneous-activation-limit.js";
import type { PassiveCandidate, PassiveCandidateGroup } from "./passive-candidate.js";
import { createEmptyPassiveActivationGuard } from "./passive-activation-guard.js";
import { resolvePassiveChain } from "../../../testing/fixtures/passive-chain.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { Side } from "../../shared/side.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };
const POSITION = { column: "LEFT", row: "FRONT" } as const;

function unit(id: string, side: Side, currentPp = 3): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position: POSITION,
    globalCoordinate: toGlobalCoordinate(side, POSITION),
    combatStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  return { ...createBattleUnit(member, side, LIMITS), currentPp };
}

interface SkillOverrides {
  readonly priorityAttack?: boolean;
  readonly simultaneousActivationLimited?: boolean;
  readonly exclusiveActivationGroupId?: string | null;
}

function skillOf(id: string, overrides: SkillOverrides = {}): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [
      {
        eventType: "TurnStarted",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
    ],
    counterUpdates: [],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps: [] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: overrides.priorityAttack ?? false,
      simultaneousActivationLimited: overrides.simultaneousActivationLimited ?? false,
      exclusiveActivationGroupId: overrides.exclusiveActivationGroupId ?? null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "Test PS", tags: [] },
  };
}

function candidateOf(battleUnit: BattleUnit, skill: SkillDefinition): PassiveCandidate {
  const trigger = skill.triggers[0];
  if (trigger === undefined) {
    throw new Error("test skill must declare at least one trigger");
  }
  return {
    unit: battleUnit,
    skillDefinition: skill,
    trigger,
    definitionIndex: 0,
    ...WITHOUT_TRIGGER_SKILL_USE,
  };
}

const ROOT: RecordedTriggerEvent = recordedTrigger({
  eventType: "TurnStarted",
  category: "FACT",
  payload: {},
});

/**
 * 1つの契機の候補グループ（R-PS-02/R-PS-08順）を実際の連鎖解決へ渡し、発動を開始した
 * PSを順に返す。`interrupted`のPSは発動を開始した後に中断する。
 */
function activatedOf(
  group: PassiveCandidateGroup,
  options: { readonly interrupted?: readonly string[] } = {},
): string[] {
  const activated: string[] = [];
  const unitsById = new Map(
    group.map((candidate) => [candidate.unit.battleUnitId, candidate.unit]),
  );
  resolvePassiveChain(ROOT, createEmptyPassiveActivationGuard(), {
    detectCandidates: (event) => (event === ROOT ? group : []),
    getCurrentUnit: (id) => unitsById.get(id)!,
    activate: function* (candidate) {
      const skillId = candidate.skillDefinition.skillDefinitionId as string;
      activated.push(skillId);
      yield* [];
      return { interrupted: options.interrupted?.includes(skillId) ?? false };
    },
    limits: { maxPassiveDepth: 10, maxEffectsPerScope: 10, maxEffectRuntimeCounterDepth: 10 },
  });
  return activated;
}

describe("simultaneousActivationLimitGroupsOf", () => {
  it("UT-R-PS-03-012: simultaneousActivationLimited is one implicit group and each exclusiveActivationGroupId is its own group", () => {
    const groupsOf = (overrides: SkillOverrides) =>
      simultaneousActivationLimitGroupsOf(
        candidateOf(unit("A", "ALLY"), skillOf("SKL_A", overrides)),
      );
    expect(groupsOf({})).toEqual([]);
    expect(groupsOf({ simultaneousActivationLimited: true })).toEqual(["SIMULTANEOUS"]);
    expect(
      groupsOf({ simultaneousActivationLimited: true, exclusiveActivationGroupId: "GROUP_1" }),
    ).toEqual(["SIMULTANEOUS", "EXCLUSIVE:GROUP_1"]);
  });
});

describe("simultaneous activation limit claimed when a PS starts activating (R-PS-03)", () => {
  it("UT-R-PS-03-001: candidates without any limiting trait all activate", () => {
    const a = candidateOf(unit("A", "ALLY"), skillOf("SKL_A"));
    const b = candidateOf(unit("B", "ALLY"), skillOf("SKL_B"));
    expect(activatedOf([a, b])).toEqual(["SKL_A", "SKL_B"]);
  });

  it("UT-R-PS-03-002: among simultaneousActivationLimited candidates, only the highest-ranked (first, per R-PS-02 order) one activates", () => {
    const first = candidateOf(
      unit("FIRST", "ALLY"),
      skillOf("SKL_FIRST", { simultaneousActivationLimited: true }),
    );
    const second = candidateOf(
      unit("SECOND", "ALLY"),
      skillOf("SKL_SECOND", { simultaneousActivationLimited: true }),
    );
    const unrelated = candidateOf(unit("OTHER", "ALLY"), skillOf("SKL_OTHER"));
    expect(activatedOf([first, second, unrelated])).toEqual(["SKL_FIRST", "SKL_OTHER"]);
  });

  it("UT-R-PS-03-003 [R-PS-03, R-PS-08]: preemptive candidates already sort first, so a preemptive simultaneousActivationLimited candidate wins over a normal one", () => {
    const preemptive = candidateOf(
      unit("PRE", "ALLY"),
      skillOf("SKL_PRE", { priorityAttack: true, simultaneousActivationLimited: true }),
    );
    const normal = candidateOf(
      unit("NORMAL", "ALLY"),
      skillOf("SKL_NORMAL", { simultaneousActivationLimited: true }),
    );
    // 呼び出し側（検出）が R-PS-02/R-PS-08 順に並べたグループを渡す。
    expect(activatedOf([preemptive, normal])).toEqual(["SKL_PRE"]);
  });

  it("UT-R-PS-03-004: candidates sharing the same exclusiveActivationGroupId activate only the first, ranked one", () => {
    const first = candidateOf(
      unit("FIRST", "ALLY"),
      skillOf("SKL_FIRST", { exclusiveActivationGroupId: "GROUP_1" }),
    );
    const second = candidateOf(
      unit("SECOND", "ALLY"),
      skillOf("SKL_SECOND", { exclusiveActivationGroupId: "GROUP_1" }),
    );
    expect(activatedOf([first, second])).toEqual(["SKL_FIRST"]);
  });

  it("UT-R-PS-03-005: distinct exclusiveActivationGroupId values are independent limit groups", () => {
    const groupOneWinner = candidateOf(
      unit("G1", "ALLY"),
      skillOf("SKL_G1", { exclusiveActivationGroupId: "GROUP_1" }),
    );
    const groupOneLoser = candidateOf(
      unit("G1B", "ALLY"),
      skillOf("SKL_G1B", { exclusiveActivationGroupId: "GROUP_1" }),
    );
    const groupTwoWinner = candidateOf(
      unit("G2", "ALLY"),
      skillOf("SKL_G2", { exclusiveActivationGroupId: "GROUP_2" }),
    );
    expect(activatedOf([groupOneWinner, groupOneLoser, groupTwoWinner])).toEqual([
      "SKL_G1",
      "SKL_G2",
    ]);
  });

  it("UT-R-PS-03-006: a candidate that is both simultaneousActivationLimited and in a claimed exclusive group does not activate", () => {
    const winner = candidateOf(
      unit("WINNER", "ALLY"),
      skillOf("SKL_WINNER", {
        simultaneousActivationLimited: true,
        exclusiveActivationGroupId: "GROUP_1",
      }),
    );
    const loser = candidateOf(
      unit("LOSER", "ALLY"),
      skillOf("SKL_LOSER", {
        simultaneousActivationLimited: true,
        exclusiveActivationGroupId: "GROUP_1",
      }),
    );
    expect(activatedOf([winner, loser])).toEqual(["SKL_WINNER"]);
  });

  it("UT-R-PS-03-011 [R-PS-04, Issue #946]: a higher candidate failing its pre-activation check does not claim the slot, so the next candidate of the same trigger activates", () => {
    const broke = candidateOf(
      unit("BROKE", "ALLY", 0),
      skillOf("SKL_BROKE", { simultaneousActivationLimited: true }),
    );
    const next = candidateOf(
      unit("NEXT", "ALLY"),
      skillOf("SKL_NEXT", { simultaneousActivationLimited: true }),
    );
    const last = candidateOf(
      unit("LAST", "ALLY"),
      skillOf("SKL_LAST", { simultaneousActivationLimited: true }),
    );
    expect(activatedOf([broke, next, last])).toEqual(["SKL_NEXT"]);
  });

  it("UT-R-PS-03-013 [Issue #946]: a PS that started activating keeps the slot even if it is interrupted", () => {
    const first = candidateOf(
      unit("FIRST", "ALLY"),
      skillOf("SKL_FIRST", { simultaneousActivationLimited: true }),
    );
    const second = candidateOf(
      unit("SECOND", "ALLY"),
      skillOf("SKL_SECOND", { simultaneousActivationLimited: true }),
    );
    expect(activatedOf([first, second], { interrupted: ["SKL_FIRST"] })).toEqual(["SKL_FIRST"]);
  });
});
