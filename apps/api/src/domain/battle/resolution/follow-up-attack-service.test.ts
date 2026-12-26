import { describe, expect, it } from "vitest";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { createHitPoint } from "../model/resource-gauge.js";
import {
  effectKindKeyFromDefinitionId,
  SUBUNIT_PROVIDER_ATTACK_KEY,
  type AppliedEffect,
} from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createTargetBindingId,
} from "../../catalog/definitions/catalog-ids.js";
import { createRuntimeCounterUpdateDefinition } from "../../catalog/definitions/runtime-counter-update-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import {
  attackDamageBonusEffect,
  hitCountEvasionEffect,
} from "../../../testing/fixtures/damage-application.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";
import { createActionId } from "../../shared/event-ids.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * R-FUP-01（Issue #474）: AS/EXスキル使用単位の追撃解決。追撃がDAMAGE区間の終わり
 * （Issue #832）に1回だけ発生し、元攻撃が1発も命中しなければ発生しない
 * こと、ライダーが「次の攻撃1回」で失効することを、`resolveSkillUse`の実経路で固定する。
 */
describe("resolveFollowUpAttacksAfterSkillUse via resolveSkillUse (R-FUP-01)", () => {
  const AS_ID = "SKL_TEST_FUP_AS";
  const AS_DAMAGE_ID = "ACT_TEST_FUP_AS_DAMAGE";
  const RIDER_ID = "ACT_TEST_FUP_RIDER";
  const SPEED_DOWN_ID = "ACT_TEST_FUP_SPEED_DOWN";

  function asDamageAction(): EffectActionDefinition {
    return {
      kind: "DAMAGE",
      effectActionDefinitionId: createEffectActionDefinitionId(AS_DAMAGE_ID),
      metadata: { tags: [] },
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1 },
        hitCount: 1,
        critical: { mode: "PREVENTED" },
        accuracy: { mode: "NORMAL" },
        piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
        damageModifiers: [],
        link: { enabled: false },
      },
    };
  }

  function speedDownAction(): EffectActionDefinition {
    return {
      kind: "APPLY_STAT_MOD",
      effectActionDefinitionId: createEffectActionDefinitionId(SPEED_DOWN_ID),
      metadata: { tags: [] },
      payload: {
        stat: "ACTION_SPEED",
        valueType: "FIXED",
        formula: { kind: "CONSTANT", value: -200 },
        stacking: { mode: "STACKABLE", max: null },
        duration: {
          timeLimit: { unit: "ACTION", count: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    };
  }

  function riderDefinition(): EffectActionDefinition {
    return {
      kind: "APPLY_FOLLOW_UP_ATTACK",
      effectActionDefinitionId: createEffectActionDefinitionId(RIDER_ID),
      metadata: { tags: [] },
      payload: {
        damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.5 } },
        onHitEffects: [{ effectActionDefinitionId: createEffectActionDefinitionId(SPEED_DOWN_ID) }],
        duration: {
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    };
  }

  function attackSkill(
    actionIds: readonly string[] = [AS_DAMAGE_ID],
    skillId: string = AS_ID,
  ): SkillDefinition {
    const binding = createTargetBindingId("TGT_TEST_FUP");
    return {
      skillDefinitionId: createSkillDefinitionId(skillId),
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      activationCondition: { kind: "TRUE" },
      triggers: [],
      counterUpdates: [],
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: binding,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              filters: [],
              order: ["DEFAULT"],
              includeDefeated: false,
            },
          },
        ],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: binding },
            actions: actionIds.map((actionId) => ({
              effectActionDefinitionId: createEffectActionDefinitionId(actionId),
            })),
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {
        priorityAttack: false,
        simultaneousActivationLimited: false,
        exclusiveActivationGroupId: null,
        accuracy: { guaranteedHit: false },
        piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
      },
      metadata: { displayName: skillId, tags: [] },
    };
  }

  function riderEffect(holderId: string, instanceId = "RIDER_1"): AppliedEffect {
    const definitionId = createEffectActionDefinitionId(RIDER_ID);
    return {
      effectInstanceId: createEffectInstanceId(instanceId),
      effectActionDefinitionId: definitionId,
      kindKey: effectKindKeyFromDefinitionId(definitionId),
      duplicate: true,
      sourceUnitId: createBattleUnitId("ally:grantor"),
      targetUnitId: createBattleUnitId(holderId),
      // 付与者の付与時の攻撃力80 × 威力0.5。
      magnitude: 40,
      categories: ["BUFF"],
      isFollowUpAttack: true,
      duration: {
        definition: {
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
        consumptionRemaining: 1,
      },
      appliedTurnNumber: 1,
    };
  }

  function definitions(
    extraSkills: readonly SkillDefinition[] = [],
    actionOverrides: readonly EffectActionDefinition[] = [],
  ): BattleDefinitions {
    const skill = attackSkill();
    const overrides = new Map(actionOverrides.map((a) => [a.effectActionDefinitionId, a]));
    const attackerDefinition = testUnitDefinition("UNIT_TEST_ATTACKER");
    const enemyDefinition = testUnitDefinition("UNIT_TEST_ENEMY");
    return {
      activeSkillsByUnit: new Map(),
      exSkillByUnit: new Map(),
      effectActions: new Map([
        ...[asDamageAction(), speedDownAction(), riderDefinition()].map(
          (action) => [action.effectActionDefinitionId, action] as const,
        ),
        ...overrides,
      ]),
      unitDefinitions: new Map([
        [attackerDefinition.unitDefinitionId, attackerDefinition],
        [enemyDefinition.unitDefinitionId, enemyDefinition],
      ]),
      skillDefinitions: new Map(
        [skill, ...extraSkills].map((definition) => [definition.skillDefinitionId, definition]),
      ),
    };
  }

  function board(
    options: {
      readonly enemyEffects?: readonly AppliedEffect[];
      readonly attackerEffects?: readonly AppliedEffect[];
      readonly attackerHp?: number;
    } = {},
  ): {
    attacker: BattleUnit;
    enemy: BattleUnit;
  } {
    const attackerBase = testBattleUnit({
      battleUnitId: "ally:attacker",
      unitDefinitionId: "UNIT_TEST_ATTACKER",
      combatStats: { attack: 100, defense: 10, maximumHp: 1000, criticalRate: 0 },
      overrides: {},
    });
    const attacker: BattleUnit = {
      ...attackerBase,
      currentAp: 2,
      appliedEffects: options.attackerEffects ?? [riderEffect("ally:attacker")],
      ...(options.attackerHp !== undefined
        ? { currentHp: createHitPoint(options.attackerHp, attackerBase.combatStats.maximumHp) }
        : {}),
    };
    const enemyBase = testBattleUnit({
      battleUnitId: "enemy:1",
      unitDefinitionId: "UNIT_TEST_ENEMY",
      side: "ENEMY",
      combatStats: { attack: 50, defense: 20, maximumHp: 1000 },
    });
    const enemy: BattleUnit = {
      ...enemyBase,
      ...(options.enemyEffects !== undefined ? { appliedEffects: options.enemyEffects } : {}),
    };
    return { attacker, enemy };
  }

  function useSkill(
    attacker: BattleUnit,
    enemy: BattleUnit,
    battleDefinitions: BattleDefinitions,
    skillId: string,
    battleId: string,
  ): { result: ReturnType<typeof resolveSkillUse>; recorder: EventRecorder } {
    return resolveIn(attacker, [attacker, enemy], battleDefinitions, skillId, battleId);
  }

  function resolveIn(
    actor: BattleUnit,
    units: readonly BattleUnit[],
    battleDefinitions: BattleDefinitions,
    skillId: string,
    battleId: string,
  ): { result: ReturnType<typeof resolveSkillUse>; recorder: EventRecorder } {
    const recorder = new EventRecorder(createBattleId(battleId));
    const result = resolveSkillUse(
      actor,
      battleDefinitions.skillDefinitions.get(createSkillDefinitionId(skillId))!,
      "AS",
      "AS",
      units,
      battleDefinitions,
      new SequenceRandomSource([]),
      recorder,
      1,
      0,
      createActionId(`${battleId}:action:1`),
      recorder.nextResolutionScopeId(),
    );
    return { result, recorder };
  }

  /** 受けたダメージの100%を攻撃者へ返す反射（R-INT-03）。 */
  function reflectFollowUps(holderId: string): AppliedEffect {
    const definitionId = createEffectActionDefinitionId("ACT_TEST_FUP_REFLECT");
    return {
      effectInstanceId: createEffectInstanceId("REFLECT_1"),
      effectActionDefinitionId: definitionId,
      kindKey: effectKindKeyFromDefinitionId(definitionId),
      duplicate: true,
      targetUnitId: createBattleUnitId(holderId),
      magnitude: 0,
      categories: ["BUFF"],
      reflect: {
        formula: { kind: "DAMAGE_RECEIVED_RATIO", sourceResult: "LAST_DAMAGE_RECEIVED", ratio: 1 },
        allowRecursiveReflect: false,
      },
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
    };
  }

  /** 「次の攻撃」`maxCount`回だけ効く与ダメージ+100%の定義と、攻撃者が保持するその効果。 */
  function nextAttackBoost(maxCount: number): {
    readonly boost: EffectActionDefinition;
    readonly held: AppliedEffect;
  } {
    const boostId = createEffectActionDefinitionId("ACT_TEST_FUP_BOOST");
    const duration = {
      consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount },
      dispellable: true,
      linkedEffectGroupId: null,
    } as const;
    return {
      boost: {
        kind: "APPLY_DAMAGE_MOD",
        effectActionDefinitionId: boostId,
        metadata: { tags: [] },
        payload: {
          direction: "OUTGOING",
          damageType: null,
          formula: { kind: "CONSTANT", value: 1 },
          stacking: { mode: "STACKABLE" },
          duration,
        },
      },
      held: {
        effectInstanceId: createEffectInstanceId("BOOST_1"),
        effectActionDefinitionId: boostId,
        kindKey: effectKindKeyFromDefinitionId(boostId),
        duplicate: true,
        sourceUnitId: createBattleUnitId("ally:attacker"),
        targetUnitId: createBattleUnitId("ally:attacker"),
        magnitude: 1,
        categories: ["BUFF"],
        damageModifier: { direction: "OUTGOING", damageType: null },
        duration: { definition: duration, consumptionRemaining: maxCount },
        appliedTurnNumber: 1,
      },
    };
  }

  function followUpDamageEvents(recorder: EventRecorder): readonly BattleDomainEvent[] {
    return recorder
      .getEvents()
      .filter(
        (event) =>
          event.eventType === "DamageCalculated" &&
          (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId ===
            RIDER_ID,
      );
  }

  it("UT-R-FUP-01-008: resolves the follow-up once at the end of the DAMAGE section and before SkillUseCompleted, grants the onHitEffect, and expires the rider", () => {
    const { attacker, enemy } = board();
    const recorder = new EventRecorder(createBattleId("B_FUP"));
    const result = resolveSkillUse(
      attacker,
      definitions().skillDefinitions.get(createSkillDefinitionId(AS_ID))!,
      "AS",
      "AS",
      [attacker, enemy],
      definitions(),
      new SequenceRandomSource([]),
      recorder,
      1,
      0,
      createActionId("B_FUP:action:1"),
      recorder.nextResolutionScopeId(),
    );

    const enemyAfter = result.units.find((unit) => unit.battleUnitId === enemy.battleUnitId)!;
    // AS本体: (100 - 20) x 1.0 = 80。追撃: 付与時に確定した40（非会心継承・必中）。
    expect(enemyAfter.currentHp).toBe(1000 - 80 - 40);
    // onHitEffect（速度-200）が追撃ヒット対象へ付与される。
    expect(
      enemyAfter.appliedEffects.some(
        (effect) =>
          effect.effectActionDefinitionId === createEffectActionDefinitionId(SPEED_DOWN_ID),
      ),
    ).toBe(true);
    // ライダーは「次の攻撃1回」で消費・失効する。
    const attackerAfter = result.units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
    expect(attackerAfter.appliedEffects.some((effect) => effect.isFollowUpAttack)).toBe(false);

    // 追撃の`DamageCalculated`は、DAMAGE区間（このASでは唯一のstep）の後・
    // `SkillUseCompleted`の前に1回だけ。
    const events = recorder.getEvents();
    const followUpDamageIndices = events
      .map((event, index) => ({ event, index }))
      .filter(
        ({ event }) =>
          event.eventType === "DamageCalculated" &&
          (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId ===
            RIDER_ID,
      )
      .map(({ index }) => index);
    expect(followUpDamageIndices).toHaveLength(1);
    const lastEffectActionCompleted = events.reduce(
      (last, event, index) => (event.eventType === "EffectActionCompleted" ? index : last),
      -1,
    );
    const skillUseCompleted = events.findIndex((event) => event.eventType === "SkillUseCompleted");
    expect(followUpDamageIndices[0]!).toBeGreaterThan(lastEffectActionCompleted);
    expect(skillUseCompleted).toBeGreaterThan(followUpDamageIndices[0]!);
  });

  it("UT-R-FUP-01-015 [R-FUP-01]: grants every onHitEffect in declaration order, attributing a marker to the rider's grantor", () => {
    const markerActionId = createEffectActionDefinitionId("ACT_TEST_FUP_SCAR_MARKER");
    const damageDownId = createEffectActionDefinitionId("ACT_TEST_FUP_SCAR_DMG_DOWN");
    const scarMarker: EffectActionDefinition = {
      kind: "APPLY_MARKER",
      effectActionDefinitionId: markerActionId,
      metadata: { tags: [] },
      payload: {
        markerId: createMarkerId("MARKER_TEST_SCAR_TEMP"),
        stack: { policy: "ADD", max: null },
        duration: {
          timeLimit: { unit: "ACTION", count: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
          removeOnSourceDefeated: true,
        },
      },
    };
    const damageDown: EffectActionDefinition = {
      kind: "APPLY_DAMAGE_MOD",
      effectActionDefinitionId: damageDownId,
      metadata: { tags: [] },
      payload: {
        direction: "OUTGOING",
        damageType: null,
        formula: { kind: "CONSTANT", value: -0.05 },
        stacking: { mode: "STACKABLE" },
        duration: {
          timeLimit: { unit: "ACTION", count: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    };
    const base = riderDefinition();
    const rider: EffectActionDefinition =
      base.kind === "APPLY_FOLLOW_UP_ATTACK"
        ? {
            ...base,
            payload: {
              ...base.payload,
              onHitEffects: [
                { effectActionDefinitionId: markerActionId },
                { effectActionDefinitionId: createEffectActionDefinitionId(SPEED_DOWN_ID) },
                { effectActionDefinitionId: damageDownId },
              ],
            },
          }
        : base;
    const { attacker, enemy } = board();

    const { result, recorder } = useSkill(
      attacker,
      enemy,
      definitions([], [scarMarker, damageDown, rider]),
      AS_ID,
      "B_FUP_MULTI",
    );

    const enemyAfter = result.units.find((unit) => unit.battleUnitId === enemy.battleUnitId)!;
    const marker = enemyAfter.markers.grants.find(
      (state) => state.markerId === createMarkerId("MARKER_TEST_SCAR_TEMP"),
    );
    expect(marker?.stackCount).toBe(1);
    // 「付与者が倒れると解除」の付与者はライダーの付与者であり、攻撃した味方ではない。
    expect(marker?.sourceUnitId).toBe(createBattleUnitId("ally:grantor"));
    const damageMod = enemyAfter.appliedEffects.find(
      (effect) => effect.effectActionDefinitionId === damageDownId,
    );
    expect(damageMod?.magnitude).toBe(-0.05);
    expect(damageMod?.damageModifier?.direction).toBe("OUTGOING");
    expect(damageMod?.sourceUnitId).toBe(createBattleUnitId("ally:grantor"));

    const grantOrder = recorder
      .getEvents()
      .filter((event) => event.eventType === "MarkerApplied" || event.eventType === "EffectApplied")
      .map((event) =>
        event.eventType === "MarkerApplied"
          ? "MARKER"
          : String(
              (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId,
            ),
      );
    expect(grantOrder).toEqual(["MARKER", SPEED_DOWN_ID, damageDownId]);
  });

  it("UT-R-FUP-01-014: when every hit of the original attack misses, no follow-up occurs and the rider is still consumed", () => {
    const evasion: AppliedEffect = {
      effectInstanceId: createEffectInstanceId("EVADE_1"),
      effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_FUP_EVASION"),
      kindKey: effectKindKeyFromDefinitionId(
        createEffectActionDefinitionId("ACT_TEST_FUP_EVASION"),
      ),
      duplicate: true,
      targetUnitId: createBattleUnitId("enemy:1"),
      magnitude: 0,
      categories: ["BUFF"],
      statusKind: "EVASION",
      statusDetails: { probability: 1 },
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
    };
    const { attacker, enemy } = board({ enemyEffects: [evasion] });
    const recorder = new EventRecorder(createBattleId("B_FUP_MISS"));
    const result = resolveSkillUse(
      attacker,
      definitions().skillDefinitions.get(createSkillDefinitionId(AS_ID))!,
      "AS",
      "AS",
      [attacker, enemy],
      definitions(),
      // 回避確率1の判定1回分。
      new SequenceRandomSource([0]),
      recorder,
      1,
      0,
      createActionId("B_FUP_MISS:action:1"),
      recorder.nextResolutionScopeId(),
    );

    const enemyAfter = result.units.find((unit) => unit.battleUnitId === enemy.battleUnitId)!;
    expect(enemyAfter.currentHp).toBe(1000);
    expect(
      enemyAfter.appliedEffects.some(
        (effect) =>
          effect.effectActionDefinitionId === createEffectActionDefinitionId(SPEED_DOWN_ID),
      ),
    ).toBe(false);
    expect(
      recorder
        .getEvents()
        .filter(
          (event) =>
            event.eventType === "DamageCalculated" &&
            (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId ===
              RIDER_ID,
        ),
    ).toHaveLength(0);
    // 消費は命中判定到達時点（R-EFF-07）— 全ヒットMISSでもライダーは失効している。
    const attackerAfter = result.units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
    expect(attackerAfter.appliedEffects.some((effect) => effect.isFollowUpAttack)).toBe(false);
  });

  it("UT-R-FUP-01-009: a skill with multiple DAMAGE actions still resolves the follow-up exactly once, after the last DAMAGE action", () => {
    const MULTI_AS_ID = "SKL_TEST_FUP_AS_MULTI";
    const battleDefinitions = definitions([attackSkill([AS_DAMAGE_ID, AS_DAMAGE_ID], MULTI_AS_ID)]);
    const { attacker, enemy } = board();

    const { result, recorder } = useSkill(
      attacker,
      enemy,
      battleDefinitions,
      MULTI_AS_ID,
      "B_FUP_MULTI",
    );

    // AS本体: (100 - 20) x 2 action = 160。追撃はスキル末尾に1回だけ（40）。
    const enemyAfter = result.units.find((unit) => unit.battleUnitId === enemy.battleUnitId)!;
    expect(enemyAfter.currentHp).toBe(1000 - 80 - 80 - 40);
    const followUps = followUpDamageEvents(recorder);
    expect(followUps).toHaveLength(1);
    // 追撃は2つ目のDAMAGE actionの後 — AS本体の`DamageCalculated`2件より後に位置する。
    const events = recorder.getEvents();
    const asDamageIndices = events
      .map((event, index) => ({ event, index }))
      .filter(
        ({ event }) =>
          event.eventType === "DamageCalculated" &&
          (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId ===
            AS_DAMAGE_ID,
      )
      .map(({ index }) => index);
    expect(asDamageIndices).toHaveLength(2);
    expect(events.indexOf(followUps[0]!)).toBeGreaterThan(asDamageIndices[1]!);
  });

  it("UT-R-FUP-01-017 [R-FUP-01, R-SKL-08]: resolves the follow-up at the end of the DAMAGE section, before a later non-DAMAGE step, so that step's SUM_DAMAGE_DEALT includes the follow-up", () => {
    const SECTION_AS_ID = "SKL_TEST_FUP_AS_SECTION";
    const ABSORB_ID = "ACT_TEST_FUP_ABSORB";
    const base = attackSkill([AS_DAMAGE_ID], SECTION_AS_ID);
    if (base.resolution.kind !== "IMMEDIATE") {
      throw new Error("attackSkill builds an IMMEDIATE resolution");
    }
    const sectionSkill: SkillDefinition = {
      ...base,
      resolution: {
        ...base.resolution,
        steps: [
          ...base.resolution.steps,
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "SELF" },
            actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(ABSORB_ID) }],
          },
        ],
      },
    };
    const absorb: EffectActionDefinition = {
      kind: "HEAL",
      effectActionDefinitionId: createEffectActionDefinitionId(ABSORB_ID),
      metadata: { tags: [] },
      payload: {
        formula: { kind: "DAMAGE_DEALT_RATIO", sourceResult: "SUM_DAMAGE_DEALT", ratio: 0.5 },
        overheal: "DISCARD",
        distribution: "NONE",
      },
    };
    const battleDefinitions = definitions([sectionSkill], [absorb]);
    const { attacker, enemy } = board({ attackerHp: 500 });

    const { result, recorder } = useSkill(
      attacker,
      enemy,
      battleDefinitions,
      SECTION_AS_ID,
      "B_FUP_SECTION",
    );

    const events = recorder.getEvents();
    const followUps = followUpDamageEvents(recorder);
    expect(followUps).toHaveLength(1);
    const absorbStarted = events.findIndex(
      (event) =>
        event.eventType === "EffectActionStarting" &&
        (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId ===
          ABSORB_ID,
    );
    expect(absorbStarted).toBeGreaterThan(events.indexOf(followUps[0]!));
    // 吸収は本体80＋追撃40＝120の50%＝60。
    const attackerAfter = result.units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
    expect(attackerAfter.currentHp).toBe(500 + 60);
  });

  it("UT-R-FUP-01-010: each of two rider instances adds its own follow-up hit", () => {
    const { attacker, enemy } = board({
      attackerEffects: [
        riderEffect("ally:attacker", "RIDER_1"),
        riderEffect("ally:attacker", "RIDER_2"),
      ],
    });
    const battleDefinitions = definitions();

    const { result, recorder } = useSkill(attacker, enemy, battleDefinitions, AS_ID, "B_FUP_TWO");

    const enemyAfter = result.units.find((unit) => unit.battleUnitId === enemy.battleUnitId)!;
    expect(enemyAfter.currentHp).toBe(1000 - 80 - 40 - 40);
    const followUps = followUpDamageEvents(recorder);
    expect(followUps.map((event) => (event.payload as { hitIndex?: number }).hitIndex)).toEqual([
      0, 1,
    ]);
    const attackerAfter = result.units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
    expect(attackerAfter.appliedEffects.some((effect) => effect.isFollowUpAttack)).toBe(false);
  });

  it("UT-R-FUP-01-016 [R-FUP-01, R-EFF-07]: each rider's follow-up is a separate attack — an incoming next-attack effect is consumed once per rider and stops boosting once used up", () => {
    const vulnerabilityId = createEffectActionDefinitionId("ACT_TEST_FUP_VULN");
    const vulnerabilityDuration = {
      consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    } as const;
    const vulnerability: EffectActionDefinition = {
      kind: "APPLY_DAMAGE_MOD",
      effectActionDefinitionId: vulnerabilityId,
      metadata: { tags: [] },
      payload: {
        direction: "INCOMING",
        damageType: null,
        formula: { kind: "CONSTANT", value: 1 },
        stacking: { mode: "STACKABLE" },
        duration: vulnerabilityDuration,
      },
    };
    const { attacker, enemy } = board({
      attackerEffects: [
        riderEffect("ally:attacker", "RIDER_1"),
        riderEffect("ally:attacker", "RIDER_2"),
      ],
      enemyEffects: [
        {
          effectInstanceId: createEffectInstanceId("VULN_1"),
          effectActionDefinitionId: vulnerabilityId,
          kindKey: effectKindKeyFromDefinitionId(vulnerabilityId),
          duplicate: true,
          sourceUnitId: createBattleUnitId("ally:attacker"),
          targetUnitId: createBattleUnitId("enemy:1"),
          magnitude: 1,
          categories: ["DEBUFF"],
          damageModifier: { direction: "INCOMING", damageType: null },
          duration: { definition: vulnerabilityDuration, consumptionRemaining: 2 },
          appliedTurnNumber: 1,
        },
      ],
    });

    const { recorder } = useSkill(
      attacker,
      enemy,
      definitions([], [vulnerability]),
      AS_ID,
      "B_FUP_RIDER_ATTACKS",
    );

    const vulnerabilityConsumptions = recorder
      .getEvents()
      .filter(
        (event) =>
          event.eventType === "EffectConsumptionChanged" &&
          (event.payload as { effectInstanceId: string }).effectInstanceId === "VULN_1",
      )
      .map((event) => {
        const payload = event.payload as { before: number; after: number };
        return [payload.before, payload.after];
      });
    // 元の攻撃で2→1、1つ目の追撃で1→0。2つ目の追撃にはもう乗らない。
    expect(vulnerabilityConsumptions).toEqual([
      [2, 1],
      [1, 0],
    ]);
    expect(
      followUpDamageEvents(recorder).map(
        (event) => (event.payload as { finalDamage: number }).finalDamage,
      ),
    ).toEqual([80, 40]);
  });

  it("UT-R-FUP-01-019 [R-FUP-01, R-DMG-10]: the follow-up's base damage is the grantor's attack at the grant — changing the grantor's attack or defeating the grantor afterwards does not move it", () => {
    const GRANT_ID = "SKL_TEST_FUP_GRANT";
    const grant = attackSkill([RIDER_ID], GRANT_ID);
    const grantSkill: SkillDefinition = {
      ...grant,
      resolution: {
        ...grant.resolution,
        targetBindings: grant.resolution.targetBindings.map((binding) => ({
          ...binding,
          selector: {
            kind: "SELECT",
            side: "ALLY",
            count: "ALL",
            filters: [],
            order: ["DEFAULT"],
            includeDefeated: false,
          },
        })),
      },
    };
    const battleDefinitions = definitions([grantSkill]);
    const { attacker, enemy } = board({ attackerEffects: [] });
    const grantor: BattleUnit = {
      ...testBattleUnit({
        battleUnitId: "ally:grantor",
        unitDefinitionId: "UNIT_TEST_ATTACKER",
        combatStats: { attack: 300, defense: 10, maximumHp: 1000, criticalRate: 0 },
        overrides: {},
      }),
      currentAp: 2,
    };
    const granted = resolveIn(
      grantor,
      [grantor, attacker, enemy],
      battleDefinitions,
      GRANT_ID,
      "B_FUP_GRANT",
    ).result.units;

    for (const change of [
      (unit: BattleUnit): BattleUnit => unit,
      (unit: BattleUnit): BattleUnit => ({
        ...unit,
        combatStats: { ...unit.combatStats, attack: 900 },
      }),
      (unit: BattleUnit): BattleUnit => ({
        ...unit,
        currentHp: createHitPoint(0, unit.combatStats.maximumHp),
      }),
    ]) {
      const units = granted.map((unit) =>
        unit.battleUnitId === grantor.battleUnitId ? change(unit) : unit,
      );
      const holder = units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
      const { recorder } = resolveIn(holder, units, battleDefinitions, AS_ID, "B_FUP_RIDE");

      // 付与者300 × 威力0.5。所持者の攻撃力100は対象の防御力20を上回るため減衰しない。
      expect(followUpDamageEvents(recorder).map((event) => event.payload)).toMatchObject([
        { baseDamage: 150, finalDamage: 150 },
      ]);
    }
  });

  it.each([
    { maxCount: 1, remaining: [] },
    { maxCount: 2, remaining: [1] },
  ])(
    "UT-R-EFF-07-044 [R-EFF-07, R-DMG-10]: an outgoing modifier for the next $maxCount attack(s) boosts the attack, its bonus hit, its sub-unit hit and every follow-up, and spends a single use on all of them",
    ({ maxCount, remaining }) => {
      const { boost, held } = nextAttackBoost(maxCount);
      const subUnitId = createEffectActionDefinitionId("ACT_TEST_FUP_SUBUNIT");
      const { attacker, enemy } = board({
        attackerEffects: [
          riderEffect("ally:attacker", "RIDER_1"),
          riderEffect("ally:attacker", "RIDER_2"),
          attackDamageBonusEffect("BONUS", "ally:attacker", 30),
          {
            effectInstanceId: createEffectInstanceId("SUB"),
            effectActionDefinitionId: subUnitId,
            kindKey: effectKindKeyFromDefinitionId(subUnitId),
            duplicate: true,
            targetUnitId: createBattleUnitId("ally:attacker"),
            magnitude: 10,
            categories: ["SUBUNIT"],
            subUnit: {
              durability: 10,
              additionalDamage: {
                formula: {
                  kind: "SUBUNIT_ADDITIONAL_DAMAGE",
                  ownerAttack: "CURRENT_ATTACK",
                  providerAttack: "SOURCE_SNAPSHOT_ATTACK",
                  skillMultiplier: 0.1,
                  targetDefense: "TARGET_CURRENT_DEFENSE",
                },
              },
            },
            snapshot: { [SUBUNIT_PROVIDER_ATTACK_KEY]: 200 },
            duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
            appliedTurnNumber: 1,
          },
          held,
        ],
      });

      const { result, recorder } = useSkill(
        attacker,
        enemy,
        definitions([], [boost]),
        AS_ID,
        "B_FUP_BOOST",
      );

      expect(
        recorder
          .getEvents()
          .filter((event) => event.eventType === "DamageCalculated")
          .map((event) => {
            const payload = event.payload as {
              effectActionDefinitionId: string;
              outgoingDamageMultiplier: number;
              finalDamage: number;
            };
            return [
              payload.effectActionDefinitionId,
              payload.outgoingDamageMultiplier,
              payload.finalDamage,
            ];
          }),
      ).toEqual([
        [AS_DAMAGE_ID, 2, 160],
        ["ACT_ATTACK_DAMAGE_BONUS", 2, 60],
        ["ACT_TEST_FUP_SUBUNIT", 2, 40],
        [RIDER_ID, 2, 80],
        [RIDER_ID, 2, 80],
      ]);
      expect(
        recorder
          .getEvents()
          .filter(
            (event) =>
              event.eventType === "EffectConsumptionChanged" &&
              (event.payload as { effectInstanceId: string }).effectInstanceId === "BOOST_1",
          )
          .map((event) => event.payload),
      ).toMatchObject([{ before: maxCount, after: maxCount - 1 }]);
      const boostsAfter = result.units
        .find((unit) => unit.battleUnitId === attacker.battleUnitId)!
        .appliedEffects.filter((effect) => effect.effectInstanceId === "BOOST_1");
      expect(boostsAfter.map((effect) => effect.duration.consumptionRemaining)).toEqual(remaining);
      // 使い切った補正は、追撃まで終えてからスキル使用の中で失効する。
      const events = recorder.getEvents();
      const expired = events.findIndex(
        (event) =>
          event.eventType === "EffectExpired" &&
          (event.payload as { effectInstanceId: string }).effectInstanceId === "BOOST_1",
      );
      if (maxCount === 1) {
        const lastDamage = events.map((event) => event.eventType).lastIndexOf("DamageApplied");
        expect(expired).toBeGreaterThan(lastDamage);
        expect(expired).toBeLessThan(
          events.findIndex((event) => event.eventType === "SkillUseCompleted"),
        );
      } else {
        expect(expired).toBe(-1);
      }
    },
  );

  it.each([
    { label: "every hit was evaded", evaded: true, reflects: false, followUps: 0 },
    { label: "a follow-up defeats the attacker", evaded: false, reflects: true, followUps: 1 },
  ])(
    "UT-R-EFF-07-045 [R-EFF-07, R-DMG-10]: a spent outgoing modifier still expires within the skill use when $label",
    ({ evaded, reflects, followUps }) => {
      const { boost, held } = nextAttackBoost(1);
      const { attacker, enemy } = board({
        attackerEffects: [
          riderEffect("ally:attacker", "RIDER_1"),
          riderEffect("ally:attacker", "RIDER_2"),
          held,
        ],
      });
      const defender: BattleUnit = {
        ...enemy,
        appliedEffects: [
          ...(evaded ? [hitCountEvasionEffect("EVADE", enemy.battleUnitId, "EVASION", 1)] : []),
          ...(reflects ? [reflectFollowUps(enemy.battleUnitId)] : []),
        ],
      };
      const fragile: BattleUnit = reflects
        ? { ...attacker, currentHp: createHitPoint(200, attacker.combatStats.maximumHp) }
        : attacker;

      const { result, recorder } = useSkill(
        fragile,
        defender,
        definitions([], [boost]),
        AS_ID,
        "B_FUP_BOOST_END",
      );

      expect(followUpDamageEvents(recorder)).toHaveLength(followUps);
      const events = recorder.getEvents();
      const expired = events.filter(
        (event) =>
          event.eventType === "EffectExpired" &&
          (event.payload as { effectInstanceId: string }).effectInstanceId === "BOOST_1",
      );
      expect(expired).toHaveLength(1);
      expect(events.indexOf(expired[0]!)).toBeLessThan(
        events.findIndex((event) =>
          ["SkillUseCompleted", "SkillUseInterrupted"].includes(event.eventType),
        ),
      );
      expect(
        result.units
          .find((unit) => unit.battleUnitId === attacker.battleUnitId)!
          .appliedEffects.some((effect) => effect.effectInstanceId === "BOOST_1"),
      ).toBe(false);
    },
  );

  it("UT-R-FUP-01-011: a skill without any DAMAGE action neither consumes the rider nor triggers a follow-up", () => {
    const BUFF_AS_ID = "SKL_TEST_FUP_BUFF_AS";
    const battleDefinitions = definitions([attackSkill([SPEED_DOWN_ID], BUFF_AS_ID)]);
    const { attacker, enemy } = board();

    const { result, recorder } = useSkill(
      attacker,
      enemy,
      battleDefinitions,
      BUFF_AS_ID,
      "B_FUP_BUFF",
    );

    expect(followUpDamageEvents(recorder)).toHaveLength(0);
    // 攻撃を含まないスキルは`NEXT_OUTGOING_ATTACK`の消費点を持たない（R-EFF-07・Q-FUP-05）。
    const attackerAfter = result.units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
    const rider = attackerAfter.appliedEffects.find((effect) => effect.isFollowUpAttack);
    expect(rider?.duration?.consumptionRemaining).toBe(1);
    expect(recorder.getEvents().some((event) => event.eventType === "SkillUseCompleted")).toBe(
      true,
    );
  });

  it("UT-R-FUP-01-012: when the actor is defeated during a follow-up hit, the remaining riders stay unresolved and the skill use reports SkillUseInterrupted", () => {
    // 敵の反射（受けたダメージの100%）で、AS本体の反射80は耐え（HP100→20）、
    // 1件目の追撃40の反射で使用者が戦闘不能になる。2件目のライダーは未解決のまま
    // 中断され、完了契機PS・SKILL_USE期間減算を誤って走らせないため
    // `SkillUseCompleted`ではなく`SkillUseInterrupted`を発行する（R-SKL-01／R-FUP-01 #6）。
    const { attacker, enemy } = board({
      attackerEffects: [
        riderEffect("ally:attacker", "RIDER_1"),
        riderEffect("ally:attacker", "RIDER_2"),
      ],
      attackerHp: 100,
      enemyEffects: [reflectFollowUps("enemy:1")],
    });
    const battleDefinitions = definitions();

    const { result, recorder } = useSkill(attacker, enemy, battleDefinitions, AS_ID, "B_FUP_INT");

    const attackerAfter = result.units.find((unit) => unit.battleUnitId === attacker.battleUnitId)!;
    expect(attackerAfter.currentHp).toBe(0);
    // 1件目の追撃までは解決され、2件目は未解決のまま中断される。
    expect(followUpDamageEvents(recorder)).toHaveLength(1);
    const eventTypes = recorder.getEvents().map((event) => event.eventType);
    expect(eventTypes).not.toContain("SkillUseCompleted");
    expect(eventTypes).toContain("SkillUseInterrupted");
  });

  it("UT-R-FUP-01-013 [R-FUP-01, R-TEX-06] (R-TEX-06 #5): keeps the EffectSequence-scoped counter alive through the follow-up, so the follow-up hit's RuntimeCounterChanged precedes the RuntimeCounterReset", () => {
    // R-TEX-06 #5 が定めるフェーズ末尾の順序「全stepの解決（追撃を含む） → 保留ブレイクの解決
    // → `EffectSequence`スコープの`RuntimeCounterReset` → 完了イベントの発行」のうち、
    // 「追撃 → reset」は演習に限らない通常戦闘の挙動である。resetを追撃より前に戻すと
    // 追撃解決の時点でcounterが破棄済みになり、追撃ヒットの`DamageApplied`が
    // counter更新の対象から外れる（`RuntimeCounterChanged`が1件しか出なくなる）。
    const COUNTER_AS_ID = "SKL_TEST_FUP_AS_COUNTER";
    const counterId = createRuntimeCounterId("RUNTIME_COUNTER_FUP_HITS");
    const base = attackSkill([AS_DAMAGE_ID], COUNTER_AS_ID);
    const counterSkill: SkillDefinition = {
      ...base,
      resolution: {
        ...base.resolution,
        counterUpdates: [
          createRuntimeCounterUpdateDefinition(
            {
              kind: "INCREMENT",
              counter: counterId,
              scope: "EFFECT_SEQUENCE",
              // 元攻撃のヒットと追撃のヒットの両方が`DamageApplied`を発行するため、
              // counterは「この効果処理でこのユニットが与えたヒット数」を数える。
              trigger: {
                eventType: "DamageApplied",
                category: "FACT",
                sourceSelector: "SELF",
                targetSelector: "ANY",
              },
              amount: 1,
            },
            "counterUpdates[0]",
          ),
        ],
      },
    };

    const { attacker, enemy } = board();
    const battleDefinitions = definitions([counterSkill]);
    const { recorder } = useSkill(
      attacker,
      enemy,
      battleDefinitions,
      COUNTER_AS_ID,
      "B_FUP_COUNTER",
    );

    const events = recorder.getEvents();
    const changed = events.filter(
      (event) =>
        event.eventType === "RuntimeCounterChanged" &&
        (event.payload as { scope?: string }).scope === "EFFECT_SEQUENCE",
    );
    // 元攻撃1ヒット＋追撃1ヒットで2回更新される。追撃より前にresetすると1件になる。
    expect(changed.map((event) => (event.payload as { after: number }).after)).toEqual([1, 2]);

    const types = events.map((event) => event.eventType);
    const resetIndex = events.findIndex(
      (event) =>
        event.eventType === "RuntimeCounterReset" &&
        (event.payload as { scope?: string }).scope === "EFFECT_SEQUENCE",
    );
    expect(resetIndex).toBeGreaterThanOrEqual(0);
    const followUpDamageIndex = events.findIndex(
      (event) =>
        event.eventType === "DamageApplied" &&
        (event.payload as { effectActionDefinitionId?: string }).effectActionDefinitionId ===
          RIDER_ID,
    );
    expect(followUpDamageIndex).toBeGreaterThanOrEqual(0);
    expect(followUpDamageIndex).toBeLessThan(resetIndex);
    // resetは完了イベントの発行前に置く（EFF-006の既存契約）。
    expect(resetIndex).toBeLessThan(types.indexOf("SkillUseCompleted"));
  });
});
