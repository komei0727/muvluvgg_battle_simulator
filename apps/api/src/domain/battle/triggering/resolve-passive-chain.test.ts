import { describe, expect, it } from "vitest";
import {
  WITHOUT_TRIGGER_SKILL_USE,
  recordedTrigger,
} from "../../../testing/fixtures/passive-trigger-events.js";
import type {
  PassiveActivation,
  PassiveActivationCompletion,
  PassiveActivationStep,
} from "./resolve-passive-chain.js";
import {
  resolvePassiveChain,
  resolvePendingOpportunities,
  resolvePreAttackObservations,
  type StubbedChainDependencies,
} from "../../../testing/fixtures/passive-chain.js";
import { createEmptyPassiveActivationGuard, hasActivated } from "./passive-activation-guard.js";
import type { PassiveCandidate, PassiveCandidateGroup } from "./passive-candidate.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createMemoryDefinitionId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { MemoryCandidate } from "./memory-candidate.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { EventRecorder } from "../events/event-recorder.js";
import {
  createDomainEventId,
  createResolutionScopeId,
  type DomainEventId,
} from "../../shared/event-ids.js";
import { CandidateDiagnostics } from "../model/candidate-diagnostics.js";
import { CandidateDiagnosticScope } from "./candidate-diagnostic-scope.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };
const POSITION = { column: "LEFT", row: "FRONT" } as const;
const GENEROUS_LIMITS = {
  maxPassiveDepth: 10,
  maxEffectsPerScope: 10,
  maxEffectRuntimeCounterDepth: 10,
};

function unit(id: string): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position: POSITION,
    globalCoordinate: toGlobalCoordinate("ALLY", POSITION),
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
  return { ...createBattleUnit(member, "ALLY", LIMITS), currentPp: 3 };
}

interface SkillOverrides {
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
        eventType: "ANY",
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
      priorityAttack: false,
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

function event(eventType: string): RecordedTriggerEvent {
  return recordedTrigger({ eventType, category: "FACT", payload: {} });
}

const DONE: PassiveActivationCompletion = { interrupted: false };

/** A resolved-effect step carrying the (possibly empty) events it produced. */
function resolvedStep(events: readonly RecordedTriggerEvent[] = []): PassiveActivationStep {
  return { kind: "EFFECT_RESOLVED", events };
}

/** A pre-application TIMING step (uncounted by the effects guard). */
function timingStep(triggerEvent: RecordedTriggerEvent): PassiveActivationStep {
  return { kind: "TIMING_EVENT", event: triggerEvent };
}

/**
 * Builds a `PassiveActivation` that completes immediately without yielding any
 * step. Implemented as a plain iterator rather than `function*` because
 * `eslint(require-yield)` rejects a generator function whose body never
 * yields, and several fakes below legitimately model a PS with zero effects.
 */
function completedActivation(completion: PassiveActivationCompletion): PassiveActivation {
  let done = false;
  return {
    next: () => {
      if (done) {
        throw new Error("completedActivation generator already consumed");
      }
      done = true;
      return { done: true, value: completion };
    },
  };
}

function memoryCandidateOf(memoryDefinitionId: string, memoryIndex: number): MemoryCandidate {
  return {
    side: "ALLY",
    memoryDefinitionId: createMemoryDefinitionId(memoryDefinitionId),
    memoryIndex,
    triggeredEffectIndex: 0,
    triggeredEffect: {
      trigger: {
        eventType: "ANY",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
      effectSequence: { targetBindings: [], steps: [] },
    },
  };
}

describe("resolvePassiveChain", () => {
  it("UT-R-PS-06-007 [R-PS-06, R-PS-07] / SCN-BTL-007: a 3+ stage immediate chain resolves depth-first and returns to the parent group for its remaining candidate", () => {
    const unitA = unit("A");
    const unitB = unit("B");
    const unitC = unit("C");
    const unitD = unit("D");
    const skillA = skillOf("SKL_A");
    const skillB = skillOf("SKL_B");
    const skillC = skillOf("SKL_C");
    const skillD = skillOf("SKL_D");
    const candA = candidateOf(unitA, skillA);
    const candB = candidateOf(unitB, skillB);
    const candC = candidateOf(unitC, skillC);
    const candD = candidateOf(unitD, skillD);

    const order: string[] = [];
    // Records which event each candidate was actually activated against, so this
    // test also proves per-level causality: a nested candidate must be threaded
    // through the specific event that produced it, not the root event.
    const seenEvents: Record<string, RecordedTriggerEvent> = {};
    const units = new Map<BattleUnitId, BattleUnit>([
      [unitA.battleUnitId, unitA],
      [unitB.battleUnitId, unitB],
      [unitC.battleUnitId, unitC],
      [unitD.battleUnitId, unitD],
    ]);

    const rootEvent = event("ROOT");
    const eventFromA = event("FROM_A");
    const eventFromB = event("FROM_B");

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candA, candD]],
      [eventFromA.eventType, [candB]],
      [eventFromB.eventType, [candC]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => {
        const found = units.get(id);
        if (found === undefined) {
          throw new Error(`unknown unit ${id}`);
        }
        return found;
      },
      activate: function* (candidate, evt) {
        order.push(candidate.skillDefinition.skillDefinitionId);
        seenEvents[candidate.skillDefinition.skillDefinitionId] = evt;
        if (candidate.skillDefinition.skillDefinitionId === skillA.skillDefinitionId) {
          yield resolvedStep([eventFromA]);
        } else if (candidate.skillDefinition.skillDefinitionId === skillB.skillDefinitionId) {
          yield resolvedStep([eventFromB]);
        } else {
          yield resolvedStep();
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["SKL_A", "SKL_B", "SKL_C", "SKL_D"]);
    expect(seenEvents.SKL_A).toBe(rootEvent);
    expect(seenEvents.SKL_B).toBe(eventFromA);
    expect(seenEvents.SKL_C).toBe(eventFromB);
    expect(seenEvents.SKL_D).toBe(rootEvent);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        hasActivated(result.activationGuard, unitA.battleUnitId, skillA.skillDefinitionId),
      ).toBe(true);
      expect(
        hasActivated(result.activationGuard, unitD.battleUnitId, skillD.skillDefinitionId),
      ).toBe(true);
    }
  });

  it("UT-R-ATM-01-001 [R-ATM-01, R-PS-06]: a candidate detected mid-EffectSequence is held back until the whole effect processing finished (no interruption)", () => {
    // R-ATM-01「1回のスキル効果処理の途中に、他のスキル効果処理を開始しない」:
    // 親の効果Aが子PSの候補を生んでも、親の効果Bと親の完了までは発動しない。
    const unitParent = unit("PARENT");
    const unitChild = unit("CHILD");
    const skillParent = skillOf("SKL_PARENT");
    const skillChild = skillOf("SKL_CHILD");
    const candParent = candidateOf(unitParent, skillParent);
    const candChild = candidateOf(unitChild, skillChild);

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const effectAEvent = event("EFFECT_A");
    const effectBEvent = event("EFFECT_B");

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candParent]],
      [effectAEvent.eventType, [candChild]],
      [effectBEvent.eventType, []],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => (id === unitParent.battleUnitId ? unitParent : unitChild),
      activate: function* (candidate) {
        if (candidate.skillDefinition.skillDefinitionId === skillParent.skillDefinitionId) {
          order.push("PARENT_EFFECT_A");
          yield resolvedStep([effectAEvent]);
          order.push("PARENT_EFFECT_B");
          yield resolvedStep([effectBEvent]);
          order.push("PARENT_DONE");
          return DONE;
        }
        order.push("CHILD_ACTIVATED");
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["PARENT_EFFECT_A", "PARENT_EFFECT_B", "PARENT_DONE", "CHILD_ACTIVATED"]);
    expect(result.ok).toBe(true);
  });

  it("UT-R-ATM-02-001: pending candidates activate in event order, and the completion event's own candidates activate last", () => {
    // R-ATM-02 #3後段フェーズ: 完了イベント発行 → 保留キュー（発生順） →
    // 完了イベント自身の候補、の順で発動する。
    const unitParent = unit("PARENT");
    const unitFirst = unit("FIRST");
    const unitSecond = unit("SECOND");
    const unitCompletion = unit("COMPLETION");
    const skillParent = skillOf("SKL_PARENT");
    const skillFirst = skillOf("SKL_FIRST");
    const skillSecond = skillOf("SKL_SECOND");
    const skillCompletion = skillOf("SKL_COMPLETION");

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const effectAEvent = event("EFFECT_A");
    const effectBEvent = event("EFFECT_B");
    const resolvedEvent = event("PASSIVE_RESOLVED");
    const unitsById = new Map<BattleUnitId, BattleUnit>(
      [unitParent, unitFirst, unitSecond, unitCompletion].map((u) => [u.battleUnitId, u]),
    );

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candidateOf(unitParent, skillParent)]],
      [effectAEvent.eventType, [candidateOf(unitFirst, skillFirst)]],
      [effectBEvent.eventType, [candidateOf(unitSecond, skillSecond)]],
      [resolvedEvent.eventType, [candidateOf(unitCompletion, skillCompletion)]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => {
        const found = unitsById.get(id);
        if (found === undefined) {
          throw new Error(`unknown unit ${id}`);
        }
        return found;
      },
      activate: function* (candidate) {
        const skillId = candidate.skillDefinition.skillDefinitionId;
        order.push(skillId);
        if (skillId === skillParent.skillDefinitionId) {
          yield resolvedStep([effectAEvent]);
          yield resolvedStep([effectBEvent]);
          yield { kind: "COMPLETION_EVENT", event: resolvedEvent };
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["SKL_PARENT", "SKL_FIRST", "SKL_SECOND", "SKL_COMPLETION"]);
    expect(result.ok).toBe(true);
  });

  it("UT-R-ATM-02-002: an interrupted effect processing still drains its pending queue", () => {
    // R-ATM-02「効果処理が使用者戦闘不能で中断した場合も、後段フェーズの保留解決は
    // 行う。発生済みイベントへの反応を中断が消すことはない」。
    const unitParent = unit("PARENT");
    const unitChild = unit("CHILD");
    const skillParent = skillOf("SKL_PARENT");
    const skillChild = skillOf("SKL_CHILD");
    const candParent = candidateOf(unitParent, skillParent);

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const effectAEvent = event("EFFECT_A");
    const interruptedEvent = event("PASSIVE_INTERRUPTED");

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candParent]],
      [effectAEvent.eventType, [candidateOf(unitChild, skillChild)]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => (id === unitParent.battleUnitId ? unitParent : unitChild),
      activate: function* (candidate) {
        const skillId = candidate.skillDefinition.skillDefinitionId;
        order.push(skillId);
        if (skillId === skillParent.skillDefinitionId) {
          yield resolvedStep([effectAEvent]);
          yield { kind: "COMPLETION_EVENT", event: interruptedEvent };
          return { interrupted: true };
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["SKL_PARENT", "SKL_CHILD"]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.interruptedCandidates).toMatchObject([candParent]);
    }
  });

  it("UT-R-ATM-01-002: a pending candidate whose owner stopped qualifying is discarded by the R-PS-04 reconfirmation at activation time", () => {
    // R-ATM-01「保留した候補を発動する直前には、R-PS-04（発動直前確認）を必ず行う。
    // 保留中に前提が崩れた候補はこの再確認で破棄する」。
    const unitParent = unit("PARENT");
    const unitChild = unit("CHILD");
    const skillParent = skillOf("SKL_PARENT");
    const skillChild = skillOf("SKL_CHILD");

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const effectAEvent = event("EFFECT_A");
    const resolvedEvent = event("PASSIVE_RESOLVED");
    // 効果Aの時点では戦闘可能で候補になるが、親の効果処理の途中（効果B）で
    // 戦闘不能になる。発動直前確認はこの最新状態を見る。
    let childCurrent = unitChild;

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candidateOf(unitParent, skillParent)]],
      [effectAEvent.eventType, [candidateOf(unitChild, skillChild)]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => (id === unitParent.battleUnitId ? unitParent : childCurrent),
      activate: function* (candidate) {
        const skillId = candidate.skillDefinition.skillDefinitionId;
        order.push(skillId);
        if (skillId === skillParent.skillDefinitionId) {
          yield resolvedStep([effectAEvent]);
          childCurrent = { ...unitChild, currentHp: 0 };
          yield resolvedStep([]);
          yield { kind: "COMPLETION_EVENT", event: resolvedEvent };
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["SKL_PARENT"]);
    expect(result.ok).toBe(true);
  });

  it("UT-R-ATM-01-003: a DEFERRED_EVENT emitted at the effect-processing boundary queues its candidates instead of activating them right away", () => {
    // EffectSequenceスコープの`RuntimeCounterReset`（EFF-006）は完了イベントより前に
    // 発行されるが、候補は検出のみで発動は後段フェーズになる
    // （`08_ドメインイベント.md`「RuntimeCounterイベント」の分類表）。
    const unitParent = unit("PARENT");
    const unitWatcher = unit("WATCHER");
    const skillParent = skillOf("SKL_PARENT");
    const skillWatcher = skillOf("SKL_WATCHER");

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const counterResetEvent = event("RUNTIME_COUNTER_RESET");
    const resolvedEvent = event("PASSIVE_RESOLVED");

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candidateOf(unitParent, skillParent)]],
      [counterResetEvent.eventType, [candidateOf(unitWatcher, skillWatcher)]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => (id === unitParent.battleUnitId ? unitParent : unitWatcher),
      activate: function* (candidate) {
        const skillId = candidate.skillDefinition.skillDefinitionId;
        order.push(skillId);
        if (skillId === skillParent.skillDefinitionId) {
          yield { kind: "DEFERRED_EVENT", event: counterResetEvent };
          order.push("PARENT_TERMINAL");
          yield { kind: "COMPLETION_EVENT", event: resolvedEvent };
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["SKL_PARENT", "PARENT_TERMINAL", "SKL_WATCHER"]);
    expect(result.ok).toBe(true);
  });

  it("UT-R-ATM-02-003: a PS activated from the pending queue finishes its own post phase before the parent queue advances", () => {
    // R-ATM-02「保留候補から発動したPS/Memoryも同じ3フェーズで処理する。その効果処理中に
    // 生じた候補はその発動自身の保留キューへ入り、当該発動の後段フェーズで解決してから、
    // 親のキューの次の候補へ進む」。
    const unitParent = unit("PARENT");
    const unitFirst = unit("FIRST");
    const unitSecond = unit("SECOND");
    const unitGrandchild = unit("GRANDCHILD");
    const skillParent = skillOf("SKL_PARENT");
    const skillFirst = skillOf("SKL_FIRST");
    const skillSecond = skillOf("SKL_SECOND");
    const skillGrandchild = skillOf("SKL_GRANDCHILD");

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const effectAEvent = event("EFFECT_A");
    const effectBEvent = event("EFFECT_B");
    const nestedEvent = event("NESTED");
    const unitsById = new Map<BattleUnitId, BattleUnit>(
      [unitParent, unitFirst, unitSecond, unitGrandchild].map((u) => [u.battleUnitId, u]),
    );

    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candidateOf(unitParent, skillParent)]],
      [effectAEvent.eventType, [candidateOf(unitFirst, skillFirst)]],
      [effectBEvent.eventType, [candidateOf(unitSecond, skillSecond)]],
      [nestedEvent.eventType, [candidateOf(unitGrandchild, skillGrandchild)]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => {
        const found = unitsById.get(id);
        if (found === undefined) {
          throw new Error(`unknown unit ${id}`);
        }
        return found;
      },
      activate: function* (candidate) {
        const skillId = candidate.skillDefinition.skillDefinitionId;
        order.push(skillId);
        if (skillId === skillParent.skillDefinitionId) {
          yield resolvedStep([effectAEvent]);
          yield resolvedStep([effectBEvent]);
          yield { kind: "COMPLETION_EVENT", event: event("PARENT_RESOLVED") };
        } else if (skillId === skillFirst.skillDefinitionId) {
          yield resolvedStep([nestedEvent]);
          yield { kind: "COMPLETION_EVENT", event: event("FIRST_RESOLVED") };
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(order).toEqual(["SKL_PARENT", "SKL_FIRST", "SKL_GRANDCHILD", "SKL_SECOND"]);
    expect(result.ok).toBe(true);
  });

  it("UT-R-PS-07-005: the same BattleUnit + PS is not activated twice within one resolution scope, even if a naive detector re-surfaces it", () => {
    const unitA = unit("A");
    const unitB = unit("B");
    const skillA = skillOf("SKL_A");
    const skillB = skillOf("SKL_B");
    const candA = candidateOf(unitA, skillA);
    const candB = candidateOf(unitB, skillB);

    const activatedSkillIds: string[] = [];
    const rootEvent = event("ROOT");
    const eventFromA = event("FROM_A");
    const groupsByEvent = new Map<string, PassiveCandidateGroup>([
      [rootEvent.eventType, [candA]],
      // Deliberately re-surfaces candA (simulating a detector that has not filtered
      // already-activated PS) alongside a genuinely new candB.
      [eventFromA.eventType, [candA, candB]],
    ]);

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt.eventType) ?? [],
      getCurrentUnit: (id) => (id === unitA.battleUnitId ? unitA : unitB),
      activate: function* (candidate) {
        activatedSkillIds.push(candidate.skillDefinition.skillDefinitionId);
        if (candidate.skillDefinition.skillDefinitionId === skillA.skillDefinitionId) {
          yield resolvedStep([eventFromA]);
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(activatedSkillIds).toEqual(["SKL_A", "SKL_B"]);
    expect(result.ok).toBe(true);
  });

  it("UT-R-PS-03-007: exclusiveActivationGroupId candidates detected together only activate one", () => {
    const unitA = unit("A");
    const unitB = unit("B");
    const skillA = skillOf("SKL_A", { exclusiveActivationGroupId: "GROUP_1" });
    const skillB = skillOf("SKL_B", { exclusiveActivationGroupId: "GROUP_1" });
    const candA = candidateOf(unitA, skillA);
    const candB = candidateOf(unitB, skillB);

    const activatedSkillIds: string[] = [];
    const rootEvent = event("ROOT");

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [candA, candB],
      getCurrentUnit: (id) => (id === unitA.battleUnitId ? unitA : unitB),
      activate: (candidate) => {
        activatedSkillIds.push(candidate.skillDefinition.skillDefinitionId);
        return completedActivation(DONE);
      },
      limits: GENEROUS_LIMITS,
    });

    expect(activatedSkillIds).toEqual(["SKL_A"]);
    expect(result.ok).toBe(true);
  });

  it("UT-GUARD-005: an ever-deepening chain stops with a structured MAX_PASSIVE_DEPTH_EXCEEDED result", () => {
    const owner = unit("A");
    let counter = 0;

    const result = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      // Each detected candidate targets a distinct fresh skill id so R-PS-07 never
      // blocks re-activation; only the depth guard can stop this ever-deepening chain.
      detectCandidates: () => {
        counter += 1;
        return [candidateOf(owner, skillOf(`SKL_${counter}`))];
      },
      getCurrentUnit: () => owner,
      activate: function* () {
        yield resolvedStep([event("NEXT")]);
        return DONE;
      },
      limits: { maxPassiveDepth: 3, maxEffectsPerScope: 1000, maxEffectRuntimeCounterDepth: 10 },
    });

    expect(result).toEqual({ ok: false, reason: "MAX_PASSIVE_DEPTH_EXCEEDED" });
  });

  it("UT-GUARD-006: too many resolved effects in one scope stop with a structured MAX_EFFECTS_PER_SCOPE_EXCEEDED result, counted per effect rather than per PS activation", () => {
    const owner = unit("A");
    // A single PS candidate whose own EffectSequence resolves 5 effects (5
    // yielded steps), none of which trigger further PS candidates. The old
    // (buggy) design counted one "effect" per PS activation and would never
    // have caught this.
    const skill = skillOf("SKL_MANY_EFFECTS");
    const candidate = candidateOf(owner, skill);

    const result = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => (evt.eventType === "ROOT" ? [candidate] : []),
      getCurrentUnit: () => owner,
      activate: function* () {
        for (let i = 0; i < 5; i += 1) {
          yield resolvedStep();
        }
        return DONE;
      },
      limits: { maxPassiveDepth: 10, maxEffectsPerScope: 3, maxEffectRuntimeCounterDepth: 10 },
    });

    expect(result).toEqual({ ok: false, reason: "MAX_EFFECTS_PER_SCOPE_EXCEEDED" });
  });

  it("UT-GUARD-012 [R-ATM-02] (R-ATM-02): draining a pending queue shares the effects-resolved guard across every queued group — several groups that are each under the limit still trip it once their total exceeds it", () => {
    // `R-ATM-02`「PS深度・効果解決数の実行ガードは従来どおり1解決スコープ単位で
    // 数える」: 保留キューをグループごとに別々の解決へ分けると、各グループが
    // 上限未満のまま合計が上限を超える連鎖を検出できなくなる。
    const owner = unit("A");
    // 各グループは2効果しか解決しない（上限5の未満）。3グループで合計6となり、
    // 3グループ目の途中で上限を超える。
    const groups = ["E1", "E2", "E3"].map((eventType) => {
      const triggerEvent = event(eventType);
      return {
        event: triggerEvent,
        candidates: [{ ...candidateOf(owner, skillOf(`SKL_${eventType}`)), triggerEvent }],
        memoryCandidates: [],
      };
    });

    const activated: string[] = [];
    const result = resolvePendingOpportunities(groups, createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [],
      getCurrentUnit: () => owner,
      activate: function* (candidate) {
        activated.push(candidate.skillDefinition.skillDefinitionId);
        yield resolvedStep();
        yield resolvedStep();
        return DONE;
      },
      limits: { maxPassiveDepth: 10, maxEffectsPerScope: 5, maxEffectRuntimeCounterDepth: 10 },
    });

    expect(result).toEqual({ ok: false, reason: "MAX_EFFECTS_PER_SCOPE_EXCEEDED" });
    // 上限は3グループ目の途中（通算6件目）で超える — 1・2グループ目は完走している。
    // これが無いと「そもそも1グループしか走っていない」形でも上のexpectが通ってしまう。
    expect(activated).toEqual(["SKL_E1", "SKL_E2", "SKL_E3"]);
  });

  it("UT-GUARD-013 [R-ATM-02] (R-ATM-02): the same pending queue completes when its total stays within the limit, so the shared counter does not over-trigger", () => {
    const owner = unit("A");
    const groups = ["E1", "E2"].map((eventType) => {
      const triggerEvent = event(eventType);
      return {
        event: triggerEvent,
        candidates: [{ ...candidateOf(owner, skillOf(`SKL_${eventType}`)), triggerEvent }],
        memoryCandidates: [],
      };
    });

    const activated: string[] = [];
    const result = resolvePendingOpportunities(groups, createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [],
      getCurrentUnit: () => owner,
      activate: function* (candidate) {
        activated.push(candidate.skillDefinition.skillDefinitionId);
        yield resolvedStep();
        yield resolvedStep();
        return DONE;
      },
      limits: { maxPassiveDepth: 10, maxEffectsPerScope: 5, maxEffectRuntimeCounterDepth: 10 },
    });

    expect(result.ok).toBe(true);
    expect(activated).toEqual(["SKL_E1", "SKL_E2"]);
  });

  it("UT-GUARD-007: post-application domain events from a single EffectAction are each checked for PS candidates but counted as exactly one resolved effect", () => {
    // Mirrors a real damage EffectAction: DamageCalculated and DamageApplied
    // (FACT category, post-application) are bundled into the same resolved
    // step, so they are each checked for PS candidates but counted as exactly
    // one resolved effect.
    const owner = unit("A");
    const candidate = candidateOf(owner, skillOf("SKL_MULTI_EVENT"));
    const detectedEventTypes: string[] = [];
    const postApplicationEvents = [event("DamageCalculated"), event("DamageApplied")];

    function run(limits: StubbedChainDependencies["limits"]) {
      return resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
        detectCandidates: (evt) => {
          detectedEventTypes.push(evt.eventType);
          return evt.eventType === "ROOT" ? [candidate] : [];
        },
        getCurrentUnit: () => owner,
        activate: function* () {
          yield resolvedStep(postApplicationEvents);
          return DONE;
        },
        limits,
      });
    }

    expect(
      run({ maxPassiveDepth: 10, maxEffectsPerScope: 1, maxEffectRuntimeCounterDepth: 10 }).ok,
    ).toBe(true);
    expect(
      run({ maxPassiveDepth: 10, maxEffectsPerScope: 0, maxEffectRuntimeCounterDepth: 10 }),
    ).toEqual({
      ok: false,
      reason: "MAX_EFFECTS_PER_SCOPE_EXCEEDED",
    });
    expect(detectedEventTypes).toEqual(
      expect.arrayContaining(postApplicationEvents.map((e) => e.eventType)),
    );
  });

  it("UT-GUARD-008: a recursive PS-triggers-PS chain (each effect immediately triggering the next PS) still stops with MAX_EFFECTS_PER_SCOPE_EXCEEDED, not just the depth guard", () => {
    // Regression for a real bug: when the effect-resolved count was only
    // incremented on a *later* yield than the one carrying the triggering
    // event, a chain where every PS's single effect immediately triggers the
    // next PS never reached that later yield (each activation paused to
    // resolve its child before advancing its own generator), so the count
    // stayed at 0 no matter how deep the chain went and only the (much
    // higher, differently-purposed) depth guard could ever stop it. Counting
    // must happen atomically when a step is yielded, before recursing into
    // the events it produced.
    const owner = unit("A");
    let counter = 0;

    const result = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      detectCandidates: () => {
        counter += 1;
        return [candidateOf(owner, skillOf(`SKL_${counter}`))];
      },
      getCurrentUnit: () => owner,
      activate: function* () {
        yield resolvedStep([event("NEXT")]);
        return DONE;
      },
      // Depth is generous; only the effects guard should be able to stop this.
      limits: { maxPassiveDepth: 1000, maxEffectsPerScope: 3, maxEffectRuntimeCounterDepth: 10 },
    });

    expect(result).toEqual({ ok: false, reason: "MAX_EFFECTS_PER_SCOPE_EXCEEDED" });
  });

  it("UT-GUARD-009: a pre-application TIMING event lets a reactive PS cancel the EffectAction, which is then not counted as a resolved effect", () => {
    // Models EffectActionStarting (a TIMING event per 08_ドメインイベント.md):
    // a reactive PS (e.g. an evade/shield PS) intervenes before the attacking
    // EffectAction resolves, and the attacker's generator observes this and
    // decides not to resolve/count the cancelled action at all (no
    // EFFECT_RESOLVED step is yielded for it). Only the reactive PS's own
    // effect should be counted.
    const attacker = unit("ATTACKER");
    const defender = unit("DEFENDER");
    const skillAttack = skillOf("SKL_ATTACK");
    const skillEvade = skillOf("SKL_EVADE");
    const candAttack = candidateOf(attacker, skillAttack);
    const candEvade = candidateOf(defender, skillEvade);

    const rootEvent = event("ROOT");
    const startingEvent = event("EffectActionStarting");
    const activatedSkillIds: string[] = [];

    function run(limits: StubbedChainDependencies["limits"]) {
      return resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
        detectCandidates: (evt) => {
          if (evt.eventType === rootEvent.eventType) {
            return [candAttack];
          }
          if (evt.eventType === startingEvent.eventType) {
            return [candEvade];
          }
          return [];
        },
        getCurrentUnit: (id) => (id === attacker.battleUnitId ? attacker : defender),
        activate: function* (candidate) {
          activatedSkillIds.push(candidate.skillDefinition.skillDefinitionId);
          if (candidate.skillDefinition.skillDefinitionId === skillAttack.skillDefinitionId) {
            yield timingStep(startingEvent);
            // The reactive evade PS (resolved above, synchronously, before this
            // generator resumes) cancelled this EffectAction: it never resolves,
            // so no EFFECT_RESOLVED step is yielded for it at all.
            return DONE;
          }
          // The reactive evade PS resolves its own single effect.
          yield resolvedStep();
          return DONE;
        },
        limits,
      });
    }

    // If the cancelled attack were (incorrectly) counted, this generous-but-tight
    // limit of exactly 1 would be exceeded by the evade PS's own effect.
    expect(
      run({ maxPassiveDepth: 10, maxEffectsPerScope: 1, maxEffectRuntimeCounterDepth: 10 }).ok,
    ).toBe(true);
    // If the evade PS's own effect were (incorrectly) never counted at all, this
    // zero limit would not trip.
    expect(
      run({ maxPassiveDepth: 10, maxEffectsPerScope: 0, maxEffectRuntimeCounterDepth: 10 }),
    ).toEqual({
      ok: false,
      reason: "MAX_EFFECTS_PER_SCOPE_EXCEEDED",
    });
    expect(activatedSkillIds).toEqual(
      expect.arrayContaining([skillAttack.skillDefinitionId, skillEvade.skillDefinitionId]),
    );
  });

  it("UT-R-PS-05-005: an interrupted activation is surfaced without aborting the rest of the chain", () => {
    const unitA = unit("A");
    const unitB = unit("B");
    const skillA = skillOf("SKL_A");
    const skillB = skillOf("SKL_B");
    const candA = candidateOf(unitA, skillA);
    const candB = candidateOf(unitB, skillB);

    const result = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [candA, candB],
      getCurrentUnit: (id) => (id === unitA.battleUnitId ? unitA : unitB),
      activate: (candidate) =>
        completedActivation(
          candidate.skillDefinition.skillDefinitionId === skillA.skillDefinitionId
            ? { interrupted: true }
            : DONE,
        ),
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.interruptedCandidates).toMatchObject([{ ...candA, unit: unitA }]);
      expect(
        hasActivated(result.activationGuard, unitB.battleUnitId, skillB.skillDefinitionId),
      ).toBe(true);
    }
  });

  it("UT-R-PS-04-017: parent re-verification discards a remaining parent candidate whose owner was defeated by a nested chain", () => {
    const unitA = unit("A");
    let unitD = unit("D");
    const skillA = skillOf("SKL_A");
    const skillD = skillOf("SKL_D");
    const candA = candidateOf(unitA, skillA);
    const candD = candidateOf(unitD, skillD);

    const rootEvent = event("ROOT");
    const eventFromA = event("FROM_A");
    const activatedSkillIds: string[] = [];

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [candA, candD] : []),
      getCurrentUnit: (id) => (id === unitA.battleUnitId ? unitA : unitD),
      activate: function* (candidate) {
        activatedSkillIds.push(candidate.skillDefinition.skillDefinitionId);
        if (candidate.skillDefinition.skillDefinitionId === skillA.skillDefinitionId) {
          unitD = { ...unitD, currentHp: 0 };
          yield resolvedStep([eventFromA]);
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(activatedSkillIds).toEqual(["SKL_A"]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        hasActivated(result.activationGuard, candD.unit.battleUnitId, skillD.skillDefinitionId),
      ).toBe(false);
    }
  });

  it("UT-R-PS-04-011 (Issue #144, TRIGGER_EXCLUSION_TIMING): deps.resolutionPhase reaches reconfirmation, discarding a RESOLUTION_PHASE(negate: true)-gated candidate detected during that phase", () => {
    const unitA = unit("A");
    const skillA: SkillDefinition = {
      ...skillOf("SKL_A"),
      triggers: [
        {
          eventType: "ANY",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
          condition: { kind: "RESOLUTION_PHASE", phase: "TURN_START", negate: true },
        },
      ],
    };
    const candA = candidateOf(unitA, skillA);

    const excluded = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [candA],
      getCurrentUnit: () => unitA,
      activate: () => completedActivation(DONE),
      limits: GENEROUS_LIMITS,
      resolutionPhase: "TURN_START",
    });
    expect(excluded.ok).toBe(true);
    if (excluded.ok) {
      expect(
        hasActivated(excluded.activationGuard, unitA.battleUnitId, skillA.skillDefinitionId),
      ).toBe(false);
    }

    const includedDuringNormalAction = resolvePassiveChain(
      event("ROOT"),
      createEmptyPassiveActivationGuard(),
      {
        detectCandidates: () => [candA],
        getCurrentUnit: () => unitA,
        activate: () => completedActivation(DONE),
        limits: GENEROUS_LIMITS,
      },
    );
    expect(includedDuringNormalAction.ok).toBe(true);
    if (includedDuringNormalAction.ok) {
      expect(
        hasActivated(
          includedDuringNormalAction.activationGuard,
          unitA.battleUnitId,
          skillA.skillDefinitionId,
        ),
      ).toBe(true);
    }
  });

  it("UT-R-PS-04-018 (Issue #144): reconfirmation uses a separate findUnit lookup for POSITION_RELATION, deterministically discarding a candidate whose target no longer resolves instead of throwing (getCurrentUnit is reserved for owner lookups and throws on unknown ids in production)", () => {
    const unitA = unit("A");
    const skillA: SkillDefinition = {
      ...skillOf("SKL_A"),
      triggers: [
        {
          eventType: "ANY",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
          condition: {
            kind: "POSITION_RELATION",
            target: { kind: "TRIGGER_TARGET" },
            relation: "IN_FRONT_OF",
          },
        },
      ],
    };
    const candA = candidateOf(unitA, skillA);
    const vanishedTargetId = createBattleUnitId("GONE");
    const rootEvent = recordedTrigger({
      eventType: "ANY",
      category: "FACT",
      targetUnitIds: [vanishedTargetId],
      payload: {},
    });

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [candA],
      getCurrentUnit: (id) => {
        if (id === unitA.battleUnitId) {
          return unitA;
        }
        // Mirrors production `requireUnit`: throws on an unknown BattleUnitId.
        // POSITION_RELATION reconfirmation must never reach this lookup for a
        // vanished target — it must use `findUnit` instead.
        throw new Error(`unexpected getCurrentUnit(${id})`);
      },
      findUnit: () => undefined,
      activate: () => completedActivation(DONE),
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        hasActivated(result.activationGuard, unitA.battleUnitId, skillA.skillDefinitionId),
      ).toBe(false);
    }
  });

  it("UT-R-PS-04-013 (RES-004, Issue #171): deps.turnNumber/deps.getAllUnits reach reconfirmation for a Skill activationCondition using TURN_NUMBER/ALIVE_UNIT_COUNT", () => {
    const unitA = unit("A");
    const ally = unit("ALLY_1");
    const skillA: SkillDefinition = {
      ...skillOf("SKL_A"),
      activationCondition: {
        kind: "AND",
        conditions: [
          { kind: "TURN_NUMBER", op: "NEQ", value: 1 },
          { kind: "ALIVE_UNIT_COUNT", side: "ALLY", excludeSelf: true, op: "GT", value: 0 },
        ],
      },
    };
    const candA = candidateOf(unitA, skillA);

    const excludedOnFirstTurn = resolvePassiveChain(
      event("ROOT"),
      createEmptyPassiveActivationGuard(),
      {
        detectCandidates: () => [candA],
        getCurrentUnit: () => unitA,
        activate: () => completedActivation(DONE),
        limits: GENEROUS_LIMITS,
        turnNumber: 1,
        getAllUnits: () => [unitA, ally],
      },
    );
    expect(excludedOnFirstTurn.ok).toBe(true);
    if (excludedOnFirstTurn.ok) {
      expect(
        hasActivated(
          excludedOnFirstTurn.activationGuard,
          unitA.battleUnitId,
          skillA.skillDefinitionId,
        ),
      ).toBe(false);
    }

    const excludedWithoutAlly = resolvePassiveChain(
      event("ROOT"),
      createEmptyPassiveActivationGuard(),
      {
        detectCandidates: () => [candA],
        getCurrentUnit: () => unitA,
        activate: () => completedActivation(DONE),
        limits: GENEROUS_LIMITS,
        turnNumber: 2,
        getAllUnits: () => [unitA],
      },
    );
    expect(excludedWithoutAlly.ok).toBe(true);
    if (excludedWithoutAlly.ok) {
      expect(
        hasActivated(
          excludedWithoutAlly.activationGuard,
          unitA.battleUnitId,
          skillA.skillDefinitionId,
        ),
      ).toBe(false);
    }

    const included = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [candA],
      getCurrentUnit: () => unitA,
      activate: () => completedActivation(DONE),
      limits: GENEROUS_LIMITS,
      turnNumber: 2,
      getAllUnits: () => [unitA, ally],
    });
    expect(included.ok).toBe(true);
    if (included.ok) {
      expect(
        hasActivated(included.activationGuard, unitA.battleUnitId, skillA.skillDefinitionId),
      ).toBe(true);
    }
  });

  it("smoke: a candidate whose activation completes immediately generates no follow-ups", () => {
    const owner = unit("A");
    const candidate = candidateOf(owner, skillOf("SKL_A"));
    const result = resolvePassiveChain(event("ROOT"), createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => (evt.eventType === "ROOT" ? [candidate] : []),
      getCurrentUnit: () => owner,
      activate: () => completedActivation(DONE),
      limits: GENEROUS_LIMITS,
    });
    expect(result.ok).toBe(true);
  });

  it("UT-R-PS-06-009: nested activations threaded through resolvePassiveChain record correct rootEventId/parentEventId/sequence in a real EventRecorder", () => {
    // Addresses the review request for causality verification against the real
    // event envelope (08_ドメインイベント.md), not just the minimal
    // RecordedTriggerEvent used for trigger matching. `resolvePassiveChain`
    // itself does not assign DomainEventId/sequence/parentEventId/rootEventId
    // (that is EventRecorder's job, wired by #73's real EffectSequence
    // resolver) — what it must get right is threading the correct "immediate
    // cause" event to each nested activate() call, which is exactly what a
    // real recorder needs as `parentEventId`. This test proves that by having
    // each fake `activate()` actually call the production `EventRecorder`.
    const recorder = new EventRecorder(createBattleId("BATTLE_1"));
    const scopeId = recorder.nextResolutionScopeId();
    const recordedEventIdOf = new Map<RecordedTriggerEvent, DomainEventId>();
    // `EventRecorder.record` defaults `rootEventId` to the event's own eventId
    // when omitted, so the root call below leaves it unset and every later call
    // explicitly threads that same id through, exactly as a real nested PS
    // activation must do.
    let rootEventId: DomainEventId | undefined;

    function recordAndWrap(causeEvent: RecordedTriggerEvent | undefined): RecordedTriggerEvent {
      const parentEventId =
        causeEvent === undefined ? undefined : recordedEventIdOf.get(causeEvent);
      const recorded = recorder.record({
        eventType: "TurnStarted",
        category: "FACT",
        turnNumber: 1,
        cycleNumber: 1,
        resolutionScopeId: scopeId,
        payload: { turnNumber: 1 },
        ...(parentEventId !== undefined ? { parentEventId } : {}),
        ...(rootEventId !== undefined ? { rootEventId } : {}),
      });
      rootEventId ??= recorded.eventId;
      // `recorded.category` widens to `domain-event.ts`'s `EventCategory` (now
      // includes DIAGNOSTIC, added for `ExtraGaugeOverflowDiscarded` in #34),
      // but this helper always records with `category: "FACT"` above, and
      // `RecordedTriggerEvent.category` intentionally stays FACT/TIMING-only
      // (DIAGNOSTIC events never trigger PS/Memory candidates).
      const triggerEvent: RecordedTriggerEvent = {
        eventId: recorded.eventId,
        sequence: recorded.sequence,
        eventType: recorded.eventType,
        category: "FACT",
        payload: {},
      };
      recordedEventIdOf.set(triggerEvent, recorded.eventId);
      return triggerEvent;
    }

    const unitA = unit("A");
    const unitB = unit("B");
    const unitC = unit("C");
    const skillA = skillOf("SKL_A");
    const skillB = skillOf("SKL_B");
    const skillC = skillOf("SKL_C");
    const candA = candidateOf(unitA, skillA);
    const candB = candidateOf(unitB, skillB);
    const candC = candidateOf(unitC, skillC);

    const rootTriggerEvent = recordAndWrap(undefined);
    const groupsByEvent = new Map<RecordedTriggerEvent, PassiveCandidateGroup>([
      [rootTriggerEvent, [candA]],
    ]);

    const result = resolvePassiveChain(rootTriggerEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => groupsByEvent.get(evt) ?? [],
      getCurrentUnit: (id) => [unitA, unitB, unitC].find((u) => u.battleUnitId === id) ?? unitA,
      activate: function* (candidate, causeEvent) {
        if (candidate.skillDefinition.skillDefinitionId === skillA.skillDefinitionId) {
          const effectFromA = recordAndWrap(causeEvent);
          groupsByEvent.set(effectFromA, [candB]);
          yield resolvedStep([effectFromA]);
        } else if (candidate.skillDefinition.skillDefinitionId === skillB.skillDefinitionId) {
          const effectFromB = recordAndWrap(causeEvent);
          groupsByEvent.set(effectFromB, [candC]);
          yield resolvedStep([effectFromB]);
        }
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    const recordedEvents = recorder.getEvents();
    expect(recordedEvents).toHaveLength(3);
    const [root, fromA, fromB] = recordedEvents;
    // rootEventId defaults to the event's own eventId when omitted (EventRecorder contract)
    // and every nested event must inherit that same root, not its own eventId.
    expect(root?.rootEventId).toBe(root?.eventId);
    expect(fromA?.rootEventId).toBe(root?.eventId);
    expect(fromB?.rootEventId).toBe(root?.eventId);
    expect(root?.parentEventId).toBeUndefined();
    expect(fromA?.parentEventId).toBe(root?.eventId);
    expect(fromB?.parentEventId).toBe(fromA?.eventId);
    // sequence reflects the actual (interleaved, depth-first) recording order.
    expect(root?.sequence).toBe(1);
    expect(fromA?.sequence).toBe(2);
    expect(fromB?.sequence).toBe(3);
  });
  it("UT-R-MEM-02-004: resolves every PS candidate of an event before its Memory candidates", () => {
    const unitA = unit("A");
    const skillA = skillOf("SKL_A");
    const candA = candidateOf(unitA, skillA);
    const memoryCandidate = memoryCandidateOf("MEM_A", 0);

    const order: string[] = [];
    const rootEvent = event("ROOT");

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [candA] : []),
      detectMemoryCandidates: (evt) =>
        evt.eventType === rootEvent.eventType ? [memoryCandidate] : [],
      getCurrentUnit: () => unitA,
      activate: function* (candidate) {
        order.push(candidate.skillDefinition.skillDefinitionId);
        yield resolvedStep();
        return DONE;
      },
      activateMemory: (candidate) => {
        order.push(candidate.memoryDefinitionId);
        return completedActivation(DONE);
      },
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(["SKL_A", "MEM_A"]);
  });

  it("UT-R-MEM-02-005: resolves a Memory candidate raised during PS resolution before the parent event's own Memory candidates", () => {
    const unitA = unit("A");
    const skillA = skillOf("SKL_A");
    const candA = candidateOf(unitA, skillA);
    const parentMemory = memoryCandidateOf("MEM_PARENT", 0);
    const nestedMemory = memoryCandidateOf("MEM_NESTED", 1);

    const order: string[] = [];
    const rootEvent = event("ROOT");
    const eventFromA = event("FROM_A");

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [candA] : []),
      detectMemoryCandidates: (evt) => {
        if (evt.eventType === rootEvent.eventType) {
          return [parentMemory];
        }
        return evt.eventType === eventFromA.eventType ? [nestedMemory] : [];
      },
      getCurrentUnit: () => unitA,
      activate: function* (candidate) {
        order.push(candidate.skillDefinition.skillDefinitionId);
        yield resolvedStep([eventFromA]);
        return DONE;
      },
      activateMemory: (candidate) => {
        order.push(candidate.memoryDefinitionId);
        return completedActivation(DONE);
      },
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(["SKL_A", "MEM_NESTED", "MEM_PARENT"]);
  });

  it.each(["BattleStarted", "TurnStarted"])(
    "UT-R-MEM-02-006: resolves every Memory candidate of %s before its PS candidates",
    (eventType) => {
      const unitA = unit("A");
      const candA = candidateOf(unitA, skillOf("SKL_A"));
      const memoryA = memoryCandidateOf("MEM_A", 0);
      const memoryB = memoryCandidateOf("MEM_B", 1);

      const order: string[] = [];
      const rootEvent = event(eventType);

      const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
        detectCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [candA] : []),
        detectMemoryCandidates: (evt) =>
          evt.eventType === rootEvent.eventType ? [memoryA, memoryB] : [],
        getCurrentUnit: () => unitA,
        activate: function* (candidate) {
          order.push(candidate.skillDefinition.skillDefinitionId);
          yield resolvedStep();
          return DONE;
        },
        activateMemory: (candidate) => {
          order.push(candidate.memoryDefinitionId);
          return completedActivation(DONE);
        },
        limits: GENEROUS_LIMITS,
      });

      expect(result.ok).toBe(true);
      expect(order).toEqual(["MEM_A", "MEM_B", "SKL_A"]);
    },
  );

  it("UT-R-MEM-02-007: resolves a PS raised by a Memory of TurnStarted before the next Memory and the event's own PS", () => {
    const unitA = unit("A");
    const ownPs = candidateOf(unitA, skillOf("SKL_OWN"));
    const nestedPs = candidateOf(unitA, skillOf("SKL_NESTED"));
    const memoryA = memoryCandidateOf("MEM_A", 0);
    const memoryB = memoryCandidateOf("MEM_B", 1);

    const order: string[] = [];
    const rootEvent = event("TurnStarted");
    const eventFromMemoryA = event("FROM_MEM_A");

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => {
        if (evt.eventType === rootEvent.eventType) {
          return [ownPs];
        }
        return evt.eventType === eventFromMemoryA.eventType ? [nestedPs] : [];
      },
      detectMemoryCandidates: (evt) =>
        evt.eventType === rootEvent.eventType ? [memoryA, memoryB] : [],
      getCurrentUnit: () => unitA,
      activate: function* (candidate) {
        order.push(candidate.skillDefinition.skillDefinitionId);
        yield resolvedStep();
        return DONE;
      },
      activateMemory: function* (candidate) {
        order.push(candidate.memoryDefinitionId);
        yield resolvedStep(candidate.memoryDefinitionId === "MEM_A" ? [eventFromMemoryA] : []);
        return DONE;
      },
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(["MEM_A", "SKL_NESTED", "MEM_B", "SKL_OWN"]);
  });

  it("UT-R-MEM-02-008: keeps resolving PS candidates first for an event other than BattleStarted/TurnStarted", () => {
    const unitA = unit("A");
    const candA = candidateOf(unitA, skillOf("SKL_A"));
    const memoryA = memoryCandidateOf("MEM_A", 0);

    const order: string[] = [];
    const rootEvent = event("TurnCompleting");

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [candA] : []),
      detectMemoryCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [memoryA] : []),
      getCurrentUnit: () => unitA,
      activate: function* (candidate) {
        order.push(candidate.skillDefinition.skillDefinitionId);
        yield resolvedStep();
        return DONE;
      },
      activateMemory: (candidate) => {
        order.push(candidate.memoryDefinitionId);
        return completedActivation(DONE);
      },
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(["SKL_A", "MEM_A"]);
  });

  it("UT-R-MEM-01-007: skips a Memory candidate whose trigger condition no longer holds at activation time", () => {
    const unitA = unit("A");
    const stale = memoryCandidateOf("MEM_STALE", 0);
    const live = memoryCandidateOf("MEM_LIVE", 1);

    const order: string[] = [];
    const rootEvent = event("ROOT");

    const result = resolvePassiveChain(rootEvent, createEmptyPassiveActivationGuard(), {
      detectCandidates: () => [],
      detectMemoryCandidates: (evt) => (evt.eventType === rootEvent.eventType ? [stale, live] : []),
      getCurrentUnit: () => unitA,
      activate: () => completedActivation(DONE),
      reconfirmMemoryCandidate: (candidate) => candidate.memoryDefinitionId !== "MEM_STALE",
      activateMemory: (candidate) => {
        order.push(candidate.memoryDefinitionId);
        return completedActivation(DONE);
      },
      limits: GENEROUS_LIMITS,
    });

    expect(result.ok).toBe(true);
    expect(order).toEqual(["MEM_LIVE"]);
  });
});

describe("PassiveChainResolver: 保留フレームと実行ガード（決定B7・B8・B16）", () => {
  /** 候補を発動させると、対応表の処理段階を順に差し出す。 */
  function scripted(options: {
    readonly candidatesOf: ReadonlyMap<RecordedTriggerEvent, PassiveCandidateGroup>;
    readonly stepsOf?: ReadonlyMap<string, readonly PassiveActivationStep[]>;
    readonly currentUnitOf?: (candidateUnit: BattleUnit) => BattleUnit;
    readonly maxPassiveDepth?: number;
    readonly diagnostics?: CandidateDiagnostics;
  }) {
    const order: string[] = [];
    const units = new Map<BattleUnitId, BattleUnit>(
      [...options.candidatesOf.values()].flat().map(({ unit: u }) => [u.battleUnitId, u] as const),
    );
    const deps: StubbedChainDependencies = {
      detectCandidates: (evt) => options.candidatesOf.get(evt) ?? [],
      getCurrentUnit: (id) => {
        const found = units.get(id)!;
        return options.currentUnitOf?.(found) ?? found;
      },
      activate: function* (candidate) {
        const skillId = candidate.skillDefinition.skillDefinitionId;
        order.push(skillId);
        yield* options.stepsOf?.get(skillId) ?? [];
        order.push(`/${skillId}`);
        return DONE;
      },
      limits: { ...GENEROUS_LIMITS, maxPassiveDepth: options.maxPassiveDepth ?? 10 },
      ...(options.diagnostics !== undefined
        ? {
            diagnostics: new CandidateDiagnosticScope(
              options.diagnostics,
              createResolutionScopeId("B:scope:1"),
            ),
          }
        : {}),
    };
    return { order, deps };
  }

  function namedEvent(eventType: string, sequence: number): RecordedTriggerEvent {
    return { ...event(eventType), sequence, eventId: createDomainEventId(`B:${sequence}`) };
  }

  it("UT-R-ATM-01-011 [R-ATM-01, R-ATM-02, R-PS-06]: 親の保留中に発動した子は自分の保留分だけを排出し、親の保留分は親の完了イベントまで残る", () => {
    const root = event("ROOT");
    const parentEffect = event("PARENT_EFFECT");
    const parentTiming = event("PARENT_TIMING");
    const parentDone = event("PARENT_DONE");
    const childEffect = event("CHILD_EFFECT");
    const childDone = event("CHILD_DONE");
    const one = (id: string) => [candidateOf(unit(id), skillOf(`SKL_${id}`))];
    const { order, deps } = scripted({
      candidatesOf: new Map([
        [root, one("PARENT")],
        [parentEffect, one("ON_PARENT_EFFECT")],
        [parentTiming, one("CHILD")],
        [parentDone, one("ON_PARENT_DONE")],
        [childEffect, one("ON_CHILD_EFFECT")],
        [childDone, one("ON_CHILD_DONE")],
      ]),
      stepsOf: new Map<string, readonly PassiveActivationStep[]>([
        [
          "SKL_PARENT",
          [
            { kind: "DEFERRED_EVENT", event: parentEffect },
            timingStep(parentTiming),
            { kind: "COMPLETION_EVENT", event: parentDone },
          ],
        ],
        [
          "SKL_CHILD",
          [
            { kind: "DEFERRED_EVENT", event: childEffect },
            { kind: "COMPLETION_EVENT", event: childDone },
          ],
        ],
      ]),
    });

    resolvePassiveChain(root, createEmptyPassiveActivationGuard(), deps);

    expect(order.map((entry) => entry.replace("SKL_", ""))).toEqual([
      "PARENT",
      "CHILD",
      "ON_CHILD_EFFECT",
      "/ON_CHILD_EFFECT",
      "ON_CHILD_DONE",
      "/ON_CHILD_DONE",
      "/CHILD",
      "ON_PARENT_EFFECT",
      "/ON_PARENT_EFFECT",
      "ON_PARENT_DONE",
      "/ON_PARENT_DONE",
      "/PARENT",
    ]);
  });

  it("UT-GUARD-020 [R-PS-06]: 同じ発動機会の候補は何件でも深度1のまま順に発動し、派生した機会だけが深度を進める", () => {
    const root = event("ROOT");
    const derived = event("DERIVED");
    const ids = Array.from({ length: 200 }, (_, index) => `SKL_${index}`);
    const many = ids.map((id) => candidateOf(unit(id), skillOf(id)));
    const wide = scripted({ candidatesOf: new Map([[root, many]]), maxPassiveDepth: 1 });

    expect(resolvePassiveChain(root, createEmptyPassiveActivationGuard(), wide.deps).ok).toBe(true);
    expect(wide.order.filter((entry) => !entry.startsWith("/"))).toEqual(ids);

    const deep = scripted({
      candidatesOf: new Map([
        [root, many.slice(0, 1)],
        [derived, many.slice(1, 2)],
      ]),
      stepsOf: new Map([["SKL_0", [timingStep(derived)]]]),
      maxPassiveDepth: 1,
    });
    expect(resolvePassiveChain(root, createEmptyPassiveActivationGuard(), deep.deps)).toEqual({
      ok: false,
      reason: "MAX_PASSIVE_DEPTH_EXCEEDED",
    });
  });

  it("UT-DIAG-007 (決定B29): 保留後のPP不足と同時枠の占有を、段階・理由・先行候補の契機で区別する", () => {
    const root = namedEvent("ROOT", 7);
    const limited = { simultaneousActivationLimited: true };
    const poor = unit("POOR");
    const diagnostics = new CandidateDiagnostics({ catalogRevision: "rev" });
    const { order, deps } = scripted({
      candidatesOf: new Map([
        [
          root,
          [
            candidateOf(poor, skillOf("SKL_POOR", limited)),
            candidateOf(unit("FIRST"), skillOf("SKL_FIRST", limited)),
            candidateOf(unit("SECOND"), skillOf("SKL_SECOND", limited)),
          ],
        ],
      ]),
      currentUnitOf: (u) => (u.battleUnitId === poor.battleUnitId ? { ...u, currentPp: 0 } : u),
      diagnostics,
    });

    resolvePassiveChain(root, createEmptyPassiveActivationGuard(), deps);

    expect(order).toEqual(["SKL_FIRST", "/SKL_FIRST"]);
    expect(diagnostics.report().entries).toMatchObject([
      {
        kind: "PassiveCandidateSuppressed",
        stage: "RECONFIRMATION",
        subject: { skillDefinitionId: "SKL_POOR" },
        reason: "INSUFFICIENT_PP",
      },
      {
        kind: "PassiveCandidateSuppressed",
        stage: "SIMULTANEOUS_LIMIT",
        subject: { skillDefinitionId: "SKL_SECOND" },
        reason: "SIMULTANEOUS_LIMIT_CLAIMED",
        precedingCandidate: {
          battleUnitId: "FIRST",
          skillDefinitionId: "SKL_FIRST",
          triggerEventId: root.eventId,
        },
      },
    ]);
  });

  it("UT-DIAG-008 (決定B29・B31) [R-ATM-03]: 攻撃前観測の集約では、最初の観測を原因、候補ごとの観測を契機として記録する", () => {
    const first = namedEvent("UnitBeingAttacked", 11);
    const second = namedEvent("UnitBeingAttacked", 12);
    const guardian = candidateOf(unit("GUARDIAN"), skillOf("SKL_GUARD"));
    const diagnostics = new CandidateDiagnostics({ catalogRevision: "rev" });
    const { order, deps } = scripted({
      candidatesOf: new Map([
        [first, [guardian]],
        [second, [{ ...guardian }]],
      ]),
      diagnostics,
    });

    resolvePreAttackObservations([first, second], createEmptyPassiveActivationGuard(), deps);

    expect(order).toEqual(["SKL_GUARD", "/SKL_GUARD"]);
    expect(diagnostics.report().entries).toMatchObject([
      {
        stage: "AGGREGATION",
        reason: "DUPLICATE_IN_OPPORTUNITY",
        cause: { sequence: 11 },
        trigger: { sequence: 12 },
        precedingCandidate: { triggerEventId: first.eventId },
      },
    ]);
  });
});
