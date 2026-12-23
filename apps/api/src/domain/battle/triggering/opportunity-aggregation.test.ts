import { describe, expect, it } from "vitest";
import {
  resolvePassiveChain,
  resolvePreAttackObservations,
  type StubbedChainDependencies,
} from "../../../testing/fixtures/passive-chain.js";
import {
  WITHOUT_TRIGGER_SKILL_USE,
  recordedTrigger,
} from "../../../testing/fixtures/passive-trigger-events.js";
import type { PassiveActivationStep } from "./resolve-passive-chain.js";
import { createEmptyPassiveActivationGuard, hasActivated } from "./passive-activation-guard.js";
import type { PassiveCandidate, PassiveCandidateGroup } from "./passive-candidate.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";
import { aggregatePassiveCandidates } from "./opportunity-aggregation.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createBattleUnitId, type BattleUnitId } from "../../shared/ids.js";
import {
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };
const GENEROUS_LIMITS = {
  maxPassiveDepth: 10,
  maxEffectsPerScope: 10,
  maxEffectRuntimeCounterDepth: 10,
};

function unit(id: string, actionSpeed: number, currentPp = 3): BattleUnit {
  const position = { column: "LEFT", row: "FRONT" } as const;
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate("ALLY", position),
    combatStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      actionSpeed,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  return { ...createBattleUnit(member, "ALLY", LIMITS), currentPp };
}

function skillOf(
  id: string,
  traits: {
    readonly simultaneousActivationLimited?: boolean;
    readonly priorityAttack?: boolean;
    readonly firstTriggerOnly?: true;
  } = {},
): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [
      {
        eventType: "ANY",
        category: "TIMING",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
    ],
    counterUpdates: [],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps: [] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: traits.priorityAttack ?? false,
      simultaneousActivationLimited: traits.simultaneousActivationLimited ?? false,
      exclusiveActivationGroupId: null,
      ...(traits.firstTriggerOnly === undefined
        ? {}
        : { firstTriggerOnly: traits.firstTriggerOnly }),
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: id, tags: [] },
  };
}

function candidateOf(battleUnit: BattleUnit, skill: SkillDefinition): PassiveCandidate {
  return {
    unit: battleUnit,
    skillDefinition: skill,
    trigger: skill.triggers[0]!,
    definitionIndex: 0,
    ...WITHOUT_TRIGGER_SKILL_USE,
  };
}

function observation(targetUnitId: string): RecordedTriggerEvent {
  return recordedTrigger({
    eventType: "UnitBeingAttacked",
    category: "TIMING",
    targetUnitIds: [createBattleUnitId(targetUnitId)],
    payload: { targetUnitId },
  });
}

function rootEvent(eventType: string): RecordedTriggerEvent {
  return recordedTrigger({ eventType, category: "FACT", payload: {} });
}

/**
 * 候補検出を`candidatesOf`の対応表で固定し、発動順と各発動の契機イベントを記録する依存。
 * `stepsOf`が返すstep列を発動ごとに差し出す（未指定は効果なし）。
 */
function dependencies(options: {
  readonly units: readonly BattleUnit[];
  readonly candidatesOf: ReadonlyMap<RecordedTriggerEvent, PassiveCandidateGroup>;
  readonly stepsOf?: (skillId: string) => readonly PassiveActivationStep[];
  readonly interruptedSkillIds?: readonly string[];
}): {
  readonly deps: StubbedChainDependencies;
  readonly activations: { readonly skillId: string; readonly event: RecordedTriggerEvent }[];
} {
  const activations: { skillId: string; event: RecordedTriggerEvent }[] = [];
  const unitsById = new Map<BattleUnitId, BattleUnit>(
    options.units.map((candidate) => [candidate.battleUnitId, candidate]),
  );
  const deps: StubbedChainDependencies = {
    detectCandidates: (event) => options.candidatesOf.get(event) ?? [],
    getCurrentUnit: (id) => unitsById.get(id)!,
    activate: function* (candidate, event) {
      const skillId = candidate.skillDefinition.skillDefinitionId as string;
      activations.push({ skillId, event });
      for (const step of options.stepsOf?.(skillId) ?? []) {
        yield step;
      }
      return { interrupted: options.interruptedSkillIds?.includes(skillId) ?? false };
    },
    limits: GENEROUS_LIMITS,
  };
  return { deps, activations };
}

describe("aggregatePassiveCandidates", () => {
  const at = (sequence: number, targetUnitId = "T1"): RecordedTriggerEvent => ({
    ...observation(targetUnitId),
    sequence,
  });

  it("UT-R-ATM-03-012 [R-ATM-03, R-PS-02]: 同じユニット・PSが複数のイベントに一致しても、検出順によらず発行連番が最小の候補だけを残す", () => {
    const fast = unit("FAST", 30);
    const slow = unit("SLOW", 10);
    const fastCover = candidateOf(fast, skillOf("SKL_FAST"));
    const slowCover = candidateOf(slow, skillOf("SKL_SLOW"));
    const first = at(1);
    const second = at(2, "T2");
    const later = { ...slowCover, triggerEvent: second };
    const earlier = { ...slowCover, triggerEvent: first };
    const duplicates: unknown[] = [];

    const aggregated = aggregatePassiveCandidates(
      [later, { ...fastCover, triggerEvent: second }, earlier],
      (id) => (id === fast.battleUnitId ? fast : slow),
      (duplicate, kept) => duplicates.push([duplicate, kept]),
    );

    expect(
      aggregated.map((c) => [c.skillDefinition.skillDefinitionId, c.triggerEvent.sequence]),
    ).toEqual([
      ["SKL_FAST", 2],
      ["SKL_SLOW", 1],
    ]);
    expect(duplicates).toEqual([[later, earlier]]);
  });

  it("UT-R-PS-02-007 [R-PS-02]: 検出の間に行動速度が変わっても、同じユニットのPSは定義順に並べる", () => {
    const before = unit("OWNER", 30);
    const after = unit("OWNER", 5);
    const other = unit("OTHER", 10);
    const definedSecond = { ...candidateOf(before, skillOf("SKL_2ND")), definitionIndex: 1 };
    const definedFirst = candidateOf(after, skillOf("SKL_1ST"));

    const aggregated = aggregatePassiveCandidates(
      [
        { ...definedSecond, triggerEvent: at(1) },
        { ...definedFirst, triggerEvent: at(2) },
        { ...candidateOf(other, skillOf("SKL_OTHER")), triggerEvent: at(2) },
      ],
      (id) => (id === other.battleUnitId ? other : after),
    );

    expect(aggregated.map((c) => c.skillDefinition.skillDefinitionId)).toEqual([
      "SKL_OTHER",
      "SKL_1ST",
      "SKL_2ND",
    ]);
  });
});

describe("pre-attack opportunity resolution", () => {
  it("UT-R-ATM-03-015 [R-ATM-03, R-PS-07, R-EFF-11]: 直接のカウンター更新に反応したPSも攻撃ごとに発動し、派生した機会のPSは解決スコープで1回だけ発動する", () => {
    const attackerA = unit("ATTACKER_A", 40);
    const attackerB = unit("ATTACKER_B", 30);
    const guardian = unit("GUARDIAN", 10);
    const attackA = candidateOf(attackerA, skillOf("SKL_ATTACK_A", { priorityAttack: true }));
    const attackB = candidateOf(attackerB, skillOf("SKL_ATTACK_B", { priorityAttack: true }));
    const onDirect = candidateOf(guardian, skillOf("SKL_DIRECT"));
    const onDerived = candidateOf(guardian, skillOf("SKL_DERIVED"));
    const turnStarted = rootEvent("TurnStarted");
    const attacks = ["SKL_ATTACK_A", "SKL_ATTACK_B"].map((skillId) => ({
      skillId,
      observed: observation("T1"),
      direct: rootEvent("RuntimeCounterChanged"),
      derived: rootEvent("EffectExpired"),
    }));
    const { deps, activations } = dependencies({
      units: [attackerA, attackerB, guardian],
      candidatesOf: new Map<RecordedTriggerEvent, PassiveCandidateGroup>([
        [turnStarted, [attackA, attackB]],
        ...attacks.flatMap(({ direct, derived }) => [
          [direct, [onDirect]] as const,
          [derived, [onDerived]] as const,
        ]),
      ]),
      stepsOf: (skillId) =>
        attacks
          .filter((attack) => attack.skillId === skillId)
          .map(({ observed }) => ({ kind: "PRE_ATTACK_OBSERVATIONS", events: [observed] })),
    });

    resolvePassiveChain(turnStarted, createEmptyPassiveActivationGuard(), {
      ...deps,
      directUpdatesOf: (event) =>
        attacks.filter(({ observed }) => observed === event).map(({ direct }) => direct),
      derivedEventsOf: (event) =>
        attacks.filter(({ observed }) => observed === event).map(({ derived }) => derived),
    });

    expect(activations.map((a) => a.skillId)).toEqual([
      "SKL_ATTACK_A",
      "SKL_DIRECT",
      "SKL_DERIVED",
      "SKL_ATTACK_B",
      "SKL_DIRECT",
    ]);
  });

  it("UT-R-PS-07-014 [R-PS-07, R-EFF-11]: 元の機会で発動できない最初の一致は、派生した機会の一致へ振り替えない", () => {
    const guardian = unit("GUARDIAN", 10);
    const cover = candidateOf(guardian, skillOf("SKL_COVER", { firstTriggerOnly: true }));
    const cause = rootEvent("DamageApplied");
    const expired = rootEvent("EffectExpired");
    const { deps, activations } = dependencies({
      units: [guardian],
      candidatesOf: new Map<RecordedTriggerEvent, PassiveCandidateGroup>([
        [cause, [{ ...cover, ineligible: "INSUFFICIENT_PP" }]],
        [expired, [cover]],
      ]),
    });

    resolvePassiveChain(cause, createEmptyPassiveActivationGuard(), {
      ...deps,
      derivedEventsOf: (event) => (event === cause ? [expired] : []),
    });

    expect(activations).toEqual([]);
  });

  it("UT-R-PS-03-008 [R-PS-03, R-ATM-03]: 範囲攻撃の全対象を通して同時発動制限PSは1つだけ発動し、後の対象にだけ一致する速い候補が選ばれる", () => {
    const fast = unit("FAST", 30);
    const slow = unit("SLOW", 10);
    const free = unit("FREE", 5);
    const fastCover = candidateOf(
      fast,
      skillOf("SKL_FAST_COVER", { simultaneousActivationLimited: true }),
    );
    const slowCover = candidateOf(
      slow,
      skillOf("SKL_SLOW_COVER", { simultaneousActivationLimited: true }),
    );
    const unlimited = candidateOf(free, skillOf("SKL_UNLIMITED"));
    const first = observation("T1");
    const second = observation("T2");
    const { deps, activations } = dependencies({
      units: [fast, slow, free],
      candidatesOf: new Map([
        [first, [slowCover, unlimited]],
        [second, [fastCover, slowCover, unlimited]],
      ]),
    });

    const result = resolvePreAttackObservations(
      [first, second],
      createEmptyPassiveActivationGuard(),
      deps,
    );

    expect(result.ok).toBe(true);
    expect(activations).toEqual([
      { skillId: "SKL_FAST_COVER", event: second },
      { skillId: "SKL_UNLIMITED", event: first },
    ]);
    if (result.ok) {
      // 除外した候補は発動済みとして記録しない。
      expect(
        hasActivated(
          result.activationGuard,
          slow.battleUnitId,
          slowCover.skillDefinition.skillDefinitionId,
        ),
      ).toBe(false);
    }
  });

  it("UT-R-PS-03-009 [R-PS-03, R-PS-04]: 選ばれた候補が発動直前確認で不成立なら、発動開始前に次の同時発動制限PSへ繰り上げる", () => {
    const fast = unit("FAST", 30, 0);
    const slow = unit("SLOW", 10);
    const fastCover = candidateOf(
      fast,
      skillOf("SKL_FAST_COVER", { simultaneousActivationLimited: true }),
    );
    const slowCover = candidateOf(
      slow,
      skillOf("SKL_SLOW_COVER", { simultaneousActivationLimited: true }),
    );
    const target = observation("T1");
    const { deps, activations } = dependencies({
      units: [fast, slow],
      candidatesOf: new Map([[target, [fastCover, slowCover]]]),
    });

    resolvePreAttackObservations([target], createEmptyPassiveActivationGuard(), deps);

    expect(activations.map((a) => a.skillId)).toEqual(["SKL_SLOW_COVER"]);
  });

  it("UT-R-PS-03-010 [R-PS-03]: 発動を開始した候補が中断しても、別の同時発動制限PSへは繰り上げない", () => {
    const fast = unit("FAST", 30);
    const slow = unit("SLOW", 10);
    const fastCover = candidateOf(
      fast,
      skillOf("SKL_FAST_COVER", { simultaneousActivationLimited: true }),
    );
    const slowCover = candidateOf(
      slow,
      skillOf("SKL_SLOW_COVER", { simultaneousActivationLimited: true }),
    );
    const target = observation("T1");
    const { deps, activations } = dependencies({
      units: [fast, slow],
      candidatesOf: new Map([[target, [fastCover, slowCover]]]),
      interruptedSkillIds: ["SKL_FAST_COVER"],
    });

    resolvePreAttackObservations([target], createEmptyPassiveActivationGuard(), deps);

    expect(activations.map((a) => a.skillId)).toEqual(["SKL_FAST_COVER"]);
  });

  it("UT-R-PS-07-006 [R-PS-07]: 同じトップレベルイベントから独立して発動した2つの攻撃PSには、同じ攻撃前PSがそれぞれ発動する", () => {
    const attackerA = unit("ATTACKER_A", 40);
    const attackerB = unit("ATTACKER_B", 30);
    const guardian = unit("GUARDIAN", 10);
    const attackA = candidateOf(attackerA, skillOf("SKL_ATTACK_A", { priorityAttack: true }));
    const attackB = candidateOf(attackerB, skillOf("SKL_ATTACK_B", { priorityAttack: true }));
    const cover = candidateOf(
      guardian,
      skillOf("SKL_COVER", { simultaneousActivationLimited: true }),
    );
    const turnStarted = rootEvent("TurnStarted");
    const observedByA = observation("T1");
    const observedByB = observation("T1");
    const { deps, activations } = dependencies({
      units: [attackerA, attackerB, guardian],
      candidatesOf: new Map([
        [turnStarted, [attackA, attackB]],
        [observedByA, [cover]],
        [observedByB, [cover]],
      ]),
      stepsOf: (skillId) =>
        skillId === "SKL_ATTACK_A"
          ? [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [observedByA] }]
          : skillId === "SKL_ATTACK_B"
            ? [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [observedByB] }]
            : [],
    });

    const result = resolvePassiveChain(turnStarted, createEmptyPassiveActivationGuard(), deps);

    expect(activations.map((a) => a.skillId)).toEqual([
      "SKL_ATTACK_A",
      "SKL_COVER",
      "SKL_ATTACK_B",
      "SKL_COVER",
    ]);
    if (result.ok) {
      // 反応スコープの記録は最も外側の反応スコープが閉じた時点で破棄され、
      // 解決スコープの発動済み集合へは残らない。
      expect(
        hasActivated(
          result.activationGuard,
          guardian.battleUnitId,
          cover.skillDefinition.skillDefinitionId,
        ),
      ).toBe(false);
    }
  });

  it("UT-R-PS-07-007 [R-PS-07]: 攻撃前PSから派生した反撃が同じPSへ戻る循環は発動させない", () => {
    const attacker = unit("ATTACKER", 40);
    const guardian = unit("GUARDIAN", 10);
    const counterer = unit("COUNTERER", 20);
    const attack = candidateOf(attacker, skillOf("SKL_ATTACK"));
    const cover = candidateOf(
      guardian,
      skillOf("SKL_COVER", { simultaneousActivationLimited: true }),
    );
    const counter = candidateOf(counterer, skillOf("SKL_COUNTER"));
    const root = rootEvent("ROOT");
    const firstObservation = observation("T1");
    const covered = rootEvent("COVERED");
    const counterObservation = observation("T1");
    const { deps, activations } = dependencies({
      units: [attacker, guardian, counterer],
      candidatesOf: new Map([
        [root, [attack]],
        [firstObservation, [cover]],
        [covered, [counter]],
        [counterObservation, [cover]],
      ]),
      stepsOf: (skillId) =>
        skillId === "SKL_ATTACK"
          ? [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [firstObservation] }]
          : skillId === "SKL_COVER"
            ? [{ kind: "TIMING_EVENT", event: covered }]
            : [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [counterObservation] }],
    });

    resolvePassiveChain(root, createEmptyPassiveActivationGuard(), deps);

    expect(activations.map((a) => a.skillId)).toEqual(["SKL_ATTACK", "SKL_COVER", "SKL_COUNTER"]);
  });

  it("UT-R-PS-07-008 [R-PS-07]: 行動中のAS/EXへの攻撃前PSは解決スコープへ記録し、同じ行動の後続の攻撃には発動しない", () => {
    const guardian = unit("GUARDIAN", 10);
    const follower = unit("FOLLOWER", 20);
    const cover = candidateOf(
      guardian,
      skillOf("SKL_COVER", { simultaneousActivationLimited: true }),
    );
    const followUp = candidateOf(follower, skillOf("SKL_FOLLOW_UP"));
    const asObservation = observation("T1");
    const completed = rootEvent("SkillUseCompleted");
    const followUpObservation = observation("T1");
    const { deps, activations } = dependencies({
      units: [guardian, follower],
      candidatesOf: new Map([
        [asObservation, [cover]],
        [completed, [followUp]],
        [followUpObservation, [cover]],
      ]),
      stepsOf: (skillId) =>
        skillId === "SKL_FOLLOW_UP"
          ? [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [followUpObservation] }]
          : [],
    });

    const observed = resolvePreAttackObservations(
      [asObservation],
      createEmptyPassiveActivationGuard(),
      deps,
    );
    expect(observed.ok).toBe(true);
    if (!observed.ok) {
      return;
    }
    expect(
      hasActivated(
        observed.activationGuard,
        guardian.battleUnitId,
        cover.skillDefinition.skillDefinitionId,
      ),
    ).toBe(true);
    resolvePassiveChain(completed, observed.activationGuard, deps);

    expect(activations.map((a) => a.skillId)).toEqual(["SKL_COVER", "SKL_FOLLOW_UP"]);
  });

  it("UT-R-PS-07-009 [R-PS-07]: firstTriggerOnlyの攻撃前PSは発動に成功しても解決スコープへ記録し、独立した次の攻撃PSには発動しない", () => {
    const attackerA = unit("ATTACKER_A", 40);
    const attackerB = unit("ATTACKER_B", 30);
    const guardian = unit("GUARDIAN", 10);
    const attackA = candidateOf(attackerA, skillOf("SKL_ATTACK_A", { priorityAttack: true }));
    const attackB = candidateOf(attackerB, skillOf("SKL_ATTACK_B", { priorityAttack: true }));
    const cover = candidateOf(guardian, skillOf("SKL_COVER", { firstTriggerOnly: true }));
    const turnStarted = rootEvent("TurnStarted");
    const observedByA = observation("T1");
    const observedByB = observation("T1");
    const { deps, activations } = dependencies({
      units: [attackerA, attackerB, guardian],
      candidatesOf: new Map([
        [turnStarted, [attackA, attackB]],
        [observedByA, [cover]],
        [observedByB, [cover]],
      ]),
      stepsOf: (skillId) =>
        skillId === "SKL_ATTACK_A"
          ? [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [observedByA] }]
          : skillId === "SKL_ATTACK_B"
            ? [{ kind: "PRE_ATTACK_OBSERVATIONS", events: [observedByB] }]
            : [],
    });

    const result = resolvePassiveChain(turnStarted, createEmptyPassiveActivationGuard(), deps);

    expect(activations.map((a) => a.skillId)).toEqual([
      "SKL_ATTACK_A",
      "SKL_COVER",
      "SKL_ATTACK_B",
    ]);
    expect(
      result.ok &&
        hasActivated(
          result.activationGuard,
          guardian.battleUnitId,
          cover.skillDefinition.skillDefinitionId,
        ),
    ).toBe(true);
  });

  it("UT-R-PS-07-010 [R-PS-07, Issue #946]: an ineligible firstTriggerOnly candidate is recorded as using its first trigger without activating, even if its owner can pay by then", () => {
    const guardian = unit("GUARDIAN", 10);
    const cover: PassiveCandidate = {
      ...candidateOf(guardian, skillOf("SKL_COVER", { firstTriggerOnly: true })),
      ineligible: "INSUFFICIENT_PP",
    };
    const critical = rootEvent("CriticalHitOccurred");
    const { deps, activations } = dependencies({
      units: [guardian],
      candidatesOf: new Map([[critical, [cover]]]),
    });

    const result = resolvePassiveChain(critical, createEmptyPassiveActivationGuard(), deps);

    expect(activations).toEqual([]);
    expect(
      result.ok &&
        hasActivated(
          result.activationGuard,
          guardian.battleUnitId,
          cover.skillDefinition.skillDefinitionId,
        ),
    ).toBe(true);
  });

  describe("R-PS-07 (Issue #946): an ineligible firstTriggerOnly match is consumed as soon as it is detected", () => {
    const recovererUnit = unit("RECOVERER", 50);
    const guardian = unit("GUARDIAN", 30);
    const other = unit("OTHER", 10);
    const recover = candidateOf(recovererUnit, skillOf("SKL_RECOVER"));
    const coverSkill = skillOf("SKL_COVER", {
      firstTriggerOnly: true,
      simultaneousActivationLimited: true,
    });
    const ineligibleCover: PassiveCandidate = {
      ...candidateOf(guardian, coverSkill),
      ineligible: "INSUFFICIENT_PP",
    };
    const eligibleCover = candidateOf(guardian, coverSkill);
    const otherLimited = candidateOf(
      other,
      skillOf("SKL_OTHER", { simultaneousActivationLimited: true }),
    );

    it("UT-R-PS-07-011: a later trigger raised by an earlier PS's chain in the same group does not activate it", () => {
      const turnStarted = rootEvent("TurnStarted");
      const resourceChanged = rootEvent("ResourceChanged");
      const { deps, activations } = dependencies({
        units: [recovererUnit, guardian, other],
        candidatesOf: new Map([
          [turnStarted, [recover, ineligibleCover]],
          [resourceChanged, [eligibleCover, otherLimited]],
        ]),
        stepsOf: (skillId) =>
          skillId === "SKL_RECOVER" ? [{ kind: "TIMING_EVENT", event: resourceChanged }] : [],
      });

      resolvePassiveChain(turnStarted, createEmptyPassiveActivationGuard(), deps);

      // 守護PSは記録済みのため同時発動制限の枠も取らず、同じ制限を持つ別のPSが発動する。
      expect(activations.map((a) => a.skillId)).toEqual(["SKL_RECOVER", "SKL_OTHER"]);
    });

    it("UT-R-PS-07-012: a deferred ineligible match is consumed before earlier queued groups resolve", () => {
      const turnStarted = rootEvent("TurnStarted");
      const firstDeferred = rootEvent("EffectApplied");
      const secondDeferred = rootEvent("CriticalHitOccurred");
      const resourceChanged = rootEvent("ResourceChanged");
      const effectSource = candidateOf(other, skillOf("SKL_EFFECT"));
      const { deps, activations } = dependencies({
        units: [recovererUnit, guardian, other],
        candidatesOf: new Map([
          [turnStarted, [effectSource]],
          [firstDeferred, [recover]],
          [secondDeferred, [ineligibleCover]],
          [resourceChanged, [eligibleCover]],
        ]),
        stepsOf: (skillId) =>
          skillId === "SKL_EFFECT"
            ? [
                { kind: "DEFERRED_EVENT", event: firstDeferred },
                { kind: "DEFERRED_EVENT", event: secondDeferred },
              ]
            : skillId === "SKL_RECOVER"
              ? [{ kind: "TIMING_EVENT", event: resourceChanged }]
              : [],
      });

      resolvePassiveChain(turnStarted, createEmptyPassiveActivationGuard(), deps);

      expect(activations.map((a) => a.skillId)).toEqual(["SKL_EFFECT", "SKL_RECOVER"]);
    });

    it("UT-R-PS-07-013: an eligible first match held in the queue is not invalidated by a later match raised before it resolves", () => {
      const turnStarted = rootEvent("TurnStarted");
      const firstDeferred = rootEvent("EffectApplied");
      const secondDeferred = rootEvent("CriticalHitOccurred");
      const resourceChanged = rootEvent("ResourceChanged");
      const effectSource = candidateOf(other, skillOf("SKL_EFFECT"));
      const { deps, activations } = dependencies({
        units: [recovererUnit, guardian, other],
        candidatesOf: new Map([
          [turnStarted, [effectSource]],
          [firstDeferred, [recover]],
          [secondDeferred, [eligibleCover]],
          [resourceChanged, [candidateOf(guardian, coverSkill)]],
        ]),
        stepsOf: (skillId) =>
          skillId === "SKL_EFFECT"
            ? [
                { kind: "DEFERRED_EVENT", event: firstDeferred },
                { kind: "DEFERRED_EVENT", event: secondDeferred },
              ]
            : skillId === "SKL_RECOVER"
              ? [{ kind: "TIMING_EVENT", event: resourceChanged }]
              : [],
      });

      resolvePassiveChain(turnStarted, createEmptyPassiveActivationGuard(), deps);

      // 守護PSは最初の一致（会心）で保留され、回復PSの連鎖で起きた後続の一致では発動しない。
      // 保留中の最初の候補は無効にならず、自分の契機で発動する。
      expect(activations.map((a) => [a.skillId, a.event.eventType])).toEqual([
        ["SKL_EFFECT", "TurnStarted"],
        ["SKL_RECOVER", "EffectApplied"],
        ["SKL_COVER", "CriticalHitOccurred"],
      ]);
    });
  });
});
