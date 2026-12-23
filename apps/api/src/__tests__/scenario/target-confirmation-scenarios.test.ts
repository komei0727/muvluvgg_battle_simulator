import { describe, expect, it } from "vitest";
import type { BattleLogEvent } from "../../application/observation/battle-log-event.js";
import {
  createMemoryDefinitionId,
  createSkillDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinitionInput } from "../../domain/catalog/definitions/effect-action-definition.js";
import {
  createMemoryDefinition,
  type MemoryDefinition,
} from "../../domain/catalog/definitions/memory-definition.js";
import {
  createSkillDefinition,
  type SkillDefinition,
  type SkillDefinitionInput,
} from "../../domain/catalog/definitions/skill-definition.js";
import { CatalogBuilder } from "../../testing/scenario/catalog-builder.js";
import {
  battleCommand,
  formationSlot,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";
import { assertBattleInvariants, runScenario } from "../../testing/scenario/run-scenario.js";

/**
 * 対象の本確定（R-ATM-02、R-TGT-01）を、通常・解放・PS・メモリー・遅れて評価する束縛の経路ごとに
 * 公開ログの順序で確かめる。
 */

type SequenceInput = {
  readonly targetBindings: readonly unknown[];
  readonly steps: readonly unknown[];
};

const action = (input: EffectActionDefinitionInput) =>
  createEffectActionDefinition(input, "effectAction");

const HIT = action({
  effectActionDefinitionId: "ACT_HIT",
  kind: "DAMAGE",
  payload: {
    damageType: "PHYSICAL",
    formula: { kind: "SKILL_POWER", power: 1 },
    hitCount: 1,
    critical: { mode: "PREVENTED" },
  },
});

const STEALTH = action({
  effectActionDefinitionId: "ACT_STEALTH",
  kind: "APPLY_STATUS",
  payload: {
    status: "STEALTH",
    duration: { dispellable: true, timeLimit: { unit: "TURN", count: 1 } },
  },
});

const enemies = (targetBindingId: string, order: string, count: number | "ALL" = 1) => ({
  targetBindingId,
  selector: { kind: "SELECT", side: "ENEMY", count, order: [order] },
});

const step = (targetBindingId: string, effectActionDefinitionId: string) => ({
  kind: "ACTION",
  target: { kind: "BINDING", targetBindingId },
  actions: [{ effectActionDefinitionId }],
});

const FIRST_ENEMY: SequenceInput = {
  targetBindings: [enemies("TGT_ENEMY", "DEFAULT")],
  steps: [step("TGT_ENEMY", "ACT_HIT")],
};

const RANDOM_ENEMY: SequenceInput = {
  targetBindings: [enemies("TGT_ENEMY", "RANDOM")],
  steps: [step("TGT_ENEMY", "ACT_HIT")],
};

const STEALTH_FIRST_ENEMY: SequenceInput = {
  targetBindings: [enemies("TGT_ENEMY", "DEFAULT")],
  steps: [step("TGT_ENEMY", "ACT_STEALTH")],
};

function activeSkill(sequence: SequenceInput, charge: boolean): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: "SKL_ATTACK",
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: charge
      ? { kind: "CHARGE", targetBindings: [], steps: [], chargeRelease: sequence }
      : { kind: "IMMEDIATE", ...sequence },
    cooldown: { unit: "ACTION", count: 1 },
    traits: {},
    metadata: { displayName: "attack" },
  } as SkillDefinitionInput);
}

/** 別のユニットのAS使用前を契機にするPS。チャージ中の使用者自身は発動候補にならない（R-SKL-05）。 */
function preUsePassive(
  sequence: SequenceInput,
  sourceSelector: "OTHER_ALLY" | "ENEMY",
): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: "SKL_PRE_USE",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "SkillUseStarting",
        category: "TIMING",
        sourceSelector,
        targetSelector: "ANY",
        condition: { kind: "EVENT_PAYLOAD", field: "skillType", op: "EQ", value: "AS" },
      },
    ],
    resolution: { kind: "IMMEDIATE", ...sequence },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "pre use" },
  } as SkillDefinitionInput);
}

const body = (attack: number, maximumHp = 100000) => ({ maximumHp, attack, defense: 0 });

interface RunInput {
  readonly attack: SkillDefinition;
  /** 使用者の味方が持つPS。 */
  readonly allyPassive?: SkillDefinition;
  /** 敵3体のうち先頭だけが持つPS。 */
  readonly enemyPassive?: SkillDefinition;
  readonly memory?: MemoryDefinition;
  readonly attackerHp?: number;
  readonly randomValues?: readonly number[];
}

function run(input: RunInput) {
  const passiveIds = (passive: SkillDefinition | undefined) =>
    passive === undefined ? {} : { passiveSkillDefinitionIds: [passive.skillDefinitionId] };
  const builder = new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_ATTACKER", {
        baseStats: { ...body(1000, input.attackerHp), actionSpeed: 200, maximumAp: 1 },
        activeSkillDefinitionIds: [createSkillDefinitionId("SKL_ATTACK")],
      }),
      unitDefinition("UNIT_SUPPORT", {
        baseStats: { ...body(0), maximumAp: 0 },
        ...passiveIds(input.allyPassive),
      }),
      unitDefinition("UNIT_FIRST", {
        baseStats: { ...body(1000), maximumAp: 0 },
        ...passiveIds(input.enemyPassive),
      }),
      unitDefinition("UNIT_TARGET", { baseStats: { ...body(0), maximumAp: 0 } }),
    )
    .withSkill(
      input.attack,
      ...[input.allyPassive, input.enemyPassive].filter((passive) => passive !== undefined),
    )
    .withEffectAction(HIT, STEALTH);
  if (input.memory !== undefined) {
    builder.withMemory(input.memory);
  }
  const result = runScenario({
    catalog: builder.build(),
    command: battleCommand({
      allyFormation: {
        slots: [formationSlot("UNIT_ATTACKER", 0), formationSlot("UNIT_SUPPORT", 0, "REAR")],
        memoryDefinitionIds:
          input.memory === undefined ? [] : [createMemoryDefinitionId("MEM_TEST")],
      },
      enemyFormation: {
        slots: [
          formationSlot("UNIT_FIRST", 0),
          formationSlot("UNIT_TARGET", 1),
          formationSlot("UNIT_TARGET", 2),
        ],
        memoryDefinitionIds: [],
      },
      turnLimit: 1,
    }),
    randomValues: input.randomValues ?? [],
  });
  assertBattleInvariants(result);
  return result.events;
}

const detailsOf = (event: BattleLogEvent) => event.details as Record<string, unknown>;

/** 使用者のスキル使用に属するイベントのうち、指定した種別だけを発生順に並べる。 */
function ofAttack(events: readonly BattleLogEvent[], types: readonly string[]) {
  const starting = events.filter(
    (event) =>
      event.type === "SKILL_USE_STARTING" && detailsOf(event).skillDefinitionId === "SKL_ATTACK",
  );
  const skillUseIds = new Set(starting.map((event) => event.skillUseId));
  return events.filter((event) => skillUseIds.has(event.skillUseId) && types.includes(event.type));
}

const hitTargets = (events: readonly BattleLogEvent[]) =>
  events
    .filter((event) => event.type === "DAMAGE_APPLIED")
    .map((event) => String(detailsOf(event).targetUnitId));

const FLOW = [
  "SKILL_USE_STARTING",
  "CHARGE_RELEASED",
  "TARGETS_SELECTED",
  "EFFECT_EXPIRED",
  "SKILL_USE_STARTED",
  "SKILL_USE_INTERRUPTED",
  "CHARGE_RELEASE_INTERRUPTED",
  "DAMAGE_APPLIED",
];

describe("target confirmation order", () => {
  it.each([
    {
      kind: "immediate use",
      charge: false,
      flow: [
        "SKILL_USE_STARTING",
        "TARGETS_SELECTED",
        "EFFECT_EXPIRED",
        "SKILL_USE_STARTED",
        "DAMAGE_APPLIED",
      ],
    },
    {
      kind: "charge release",
      charge: true,
      flow: [
        "SKILL_USE_STARTING",
        "CHARGE_RELEASED",
        "TARGETS_SELECTED",
        "EFFECT_EXPIRED",
        "DAMAGE_APPLIED",
      ],
    },
  ])(
    "SCN-BTL-056 [R-ATM-02, R-TGT-08]: $kind confirms its targets after the pre-use chain and expires the Stealth the selection used up right after the record",
    ({ charge, flow }) => {
      const events = run({
        attack: activeSkill(FIRST_ENEMY, charge),
        allyPassive: preUsePassive(STEALTH_FIRST_ENEMY, "OTHER_ALLY"),
      });

      expect(ofAttack(events, FLOW).map((event) => event.type)).toEqual(flow);
      // 予備選出は連鎖前の盤面、本確定は連鎖後の盤面を見る。
      expect(ofAttack(events, ["SKILL_USE_STARTING"])[0]!.targetUnitIds).toEqual(["enemy:1"]);
      expect(ofAttack(events, ["TARGETS_SELECTED"])[0]).toMatchObject({
        targetUnitIds: ["enemy:2"],
        details: {
          skillDefinitionId: "SKL_ATTACK",
          bindings: [{ targetBindingId: "TGT_ENEMY", selectedTargetUnitIds: ["enemy:2"] }],
        },
      });
      expect(detailsOf(ofAttack(events, ["EFFECT_EXPIRED"])[0]!)).toMatchObject({
        reason: "CONSUMPTION",
      });
      expect(ofAttack(events, ["EFFECT_EXPIRED"])[0]!.targetUnitIds).toEqual(["enemy:1"]);
      if (!charge) {
        const cooldown = events.find((event) => event.type === "COOLDOWN_STARTED")!;
        expect(cooldown.sequence).toBeGreaterThan(
          ofAttack(events, ["EFFECT_EXPIRED"])[0]!.sequence,
        );
      }
      expect(hitTargets(events)).toEqual(["enemy:2"]);
    },
  );

  it.each([{ charge: false }, { charge: true }])(
    "SCN-BTL-057 [R-TGT-01, R-ATM-02]: a random selection (charge: $charge) stays undetermined before confirmation and leaves the first random value to the confirmed selection",
    ({ charge }) => {
      const events = run({ attack: activeSkill(RANDOM_ENEMY, charge), randomValues: [0.99, 0] });

      const [starting] = ofAttack(events, ["SKILL_USE_STARTING"]);
      expect(starting!.targetUnitIds).toEqual([]);
      const undetermined = [
        {
          targetBindingId: "TGT_ENEMY",
          status: "UNDETERMINED",
          allyCount: { minimum: 0, maximum: 0 },
          enemyCount: { minimum: 1, maximum: 1 },
        },
      ];
      expect(detailsOf(starting!).targetSelections).toEqual(undetermined);
      if (charge) {
        const [released] = ofAttack(events, ["CHARGE_RELEASED"]);
        expect(detailsOf(released!).targetSelections).toEqual(undetermined);
      }
      // 敵3体の並べ替えに要る2個しか乱数を用意しないため、予備選出で引けば本確定で枯渇する。
      expect(hitTargets(events)).toEqual(["enemy:3"]);
    },
  );

  it.each([{ charge: false }, { charge: true }])(
    "SCN-BTL-058 [R-SKL-05, R-ATM-02]: when the pre-use chain defeats the user (charge: $charge), no target is confirmed and no random value is drawn",
    ({ charge }) => {
      const events = run({
        attack: activeSkill(RANDOM_ENEMY, charge),
        enemyPassive: preUsePassive(FIRST_ENEMY, "ENEMY"),
        attackerHp: 500,
      });

      const flow = ofAttack(events, FLOW).map((event) => event.type);
      expect(flow).not.toContain("TARGETS_SELECTED");
      const interrupted = charge ? "CHARGE_RELEASE_INTERRUPTED" : "SKILL_USE_INTERRUPTED";
      expect(flow.at(-1)).toBe(interrupted);
      expect(detailsOf(ofAttack(events, [interrupted])[0]!)).toMatchObject({
        reason: "ACTOR_DEFEATED",
        resolvedEffectCount: 0,
        unresolvedEffectCount: 0,
      });
    },
  );

  it("SCN-BTL-059 [R-PS-05, R-ATM-02]: a PS records its own confirmation after its activation and before its effects", () => {
    const events = run({
      attack: activeSkill(FIRST_ENEMY, false),
      allyPassive: preUsePassive(STEALTH_FIRST_ENEMY, "OTHER_ALLY"),
    });

    const activated = events.find((event) => event.type === "PASSIVE_ACTIVATED")!;
    const types = events
      .filter((event) => event.skillUseId === activated.skillUseId)
      .map((event) => event.type);
    expect(types.indexOf("TARGETS_SELECTED")).toBeGreaterThan(types.indexOf("PASSIVE_ACTIVATED"));
    expect(types.indexOf("TARGETS_SELECTED")).toBeLessThan(types.indexOf("EFFECT_APPLIED"));
    expect(types.filter((type) => type === "TARGETS_SELECTED")).toHaveLength(1);
  });

  function memory(sequence: SequenceInput): MemoryDefinition {
    return createMemoryDefinition({
      memoryDefinitionId: "MEM_TEST",
      triggeredEffects: [
        {
          trigger: {
            eventType: "TurnStarted",
            category: "FACT",
            sourceSelector: "ANY",
            targetSelector: "ANY",
          },
          effectSequence: sequence,
        },
      ],
      metadata: { displayName: "memory" },
    } as Parameters<typeof createMemoryDefinition>[0]);
  }

  it("SCN-BTL-060 [R-MEM-02, R-ATM-02]: a memory records its confirmation under its own identity before MEMORY_TRIGGERED", () => {
    const events = run({
      attack: activeSkill(FIRST_ENEMY, false),
      memory: memory(STEALTH_FIRST_ENEMY),
    });

    const triggered = events.find((event) => event.type === "MEMORY_TRIGGERED")!;
    const selected = events.find(
      (event) =>
        event.type === "TARGETS_SELECTED" && detailsOf(event).memoryDefinitionId === "MEM_TEST",
    )!;
    expect(selected.sequence).toBeLessThan(triggered.sequence);
    expect(selected).toMatchObject({
      sourceSide: "ALLY",
      targetUnitIds: ["enemy:1"],
      details: {
        memoryDefinitionId: "MEM_TEST",
        triggeredEffectIndex: 0,
        bindings: [{ targetBindingId: "TGT_ENEMY", selectedTargetUnitIds: ["enemy:1"] }],
        attacks: [],
      },
    });
    expect(detailsOf(selected)).not.toHaveProperty("skillDefinitionId");
    expect(selected.skillUseId).toBe(triggered.skillUseId);
  });

  it("SCN-BTL-061 [R-MEM-02]: a memory with no target neither triggers nor records a confirmation", () => {
    const events = run({
      attack: activeSkill(FIRST_ENEMY, false),
      memory: memory({
        targetBindings: [
          {
            targetBindingId: "TGT_NONE",
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              order: ["RANDOM"],
              filters: [{ kind: "HP_RATIO", op: "LT", value: 0.5 }],
            },
          },
        ],
        steps: [step("TGT_NONE", "ACT_STEALTH")],
      }),
    });

    expect(events.some((event) => event.type === "TURN_STARTED")).toBe(true);
    expect(events.some((event) => event.type === "MEMORY_TRIGGERED")).toBe(false);
    expect(
      events.filter(
        (event) =>
          event.type === "TARGETS_SELECTED" && detailsOf(event).memoryDefinitionId !== undefined,
      ),
    ).toEqual([]);
  });

  it("SCN-BTL-062 [R-SKL-01, R-ATM-02]: a binding evaluated on first reference is recorded once at that reference and never again", () => {
    const events = run({
      attack: activeSkill(
        {
          targetBindings: [
            enemies("TGT_ENEMY", "DEFAULT"),
            { ...enemies("TGT_LATE", "RANDOM"), evaluation: "ON_FIRST_REFERENCE" },
          ],
          steps: [
            step("TGT_ENEMY", "ACT_HIT"),
            step("TGT_LATE", "ACT_STEALTH"),
            step("TGT_LATE", "ACT_STEALTH"),
          ],
        },
        false,
      ),
      randomValues: [0.99, 0],
    });

    const flow = ofAttack(events, ["TARGETS_SELECTED", "DAMAGE_APPLIED", "EFFECT_APPLIED"]);
    expect(flow.map((event) => event.type)).toEqual([
      "TARGETS_SELECTED",
      "DAMAGE_APPLIED",
      "TARGETS_SELECTED",
      "EFFECT_APPLIED",
      "EFFECT_APPLIED",
    ]);
    const recorded = flow.filter((event) => event.type === "TARGETS_SELECTED").map(detailsOf);
    expect(recorded.map((details) => details.bindings)).toEqual([
      [{ targetBindingId: "TGT_ENEMY", selectedTargetUnitIds: ["enemy:1"] }],
      [{ targetBindingId: "TGT_LATE", selectedTargetUnitIds: ["enemy:3"] }],
    ]);
  });
});
