import { describe, expect, it } from "vitest";
import {
  passiveSkillOf,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import {
  createMemoryDefinitionId,
  createRuntimeCounterId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  createTriggerIndex,
  EMPTY_TRIGGER_INDEX,
  type TriggerIndexSource,
} from "./trigger-index.js";

const UNIT_ID = createUnitDefinitionId("UNIT_INDEXED");

function triggerOn(eventType: string): SkillDefinition["triggers"][number] {
  return {
    eventType,
    category: "FACT",
    sourceSelector: "ANY",
    targetSelector: "ANY",
    condition: { kind: "TRUE" },
  };
}

function passive(
  id: string,
  eventTypes: readonly string[],
  counterEventTypes: readonly string[] = [],
): SkillDefinition {
  return {
    ...passiveSkillOf(id, { triggers: eventTypes.map(triggerOn) }),
    counterUpdates: counterEventTypes.map((eventType, index) => ({
      kind: "INCREMENT",
      counter: createRuntimeCounterId(`CNT_${index}`),
      scope: "SKILL_RUNTIME",
      trigger: triggerOn(eventType),
      amount: 1,
    })),
  };
}

function memory(id: string, eventTypes: readonly string[]): MemoryDefinition {
  return {
    memoryDefinitionId: createMemoryDefinitionId(id),
    triggeredEffects: eventTypes.map((eventType) => ({
      trigger: triggerOn(eventType),
      effectSequence: { targetBindings: [], steps: [] },
    })),
    metadata: { displayName: id, tags: [] },
  };
}

function sourceOf(
  skills: readonly SkillDefinition[],
  overrides: Partial<TriggerIndexSource> = {},
): TriggerIndexSource {
  const ids = skills.map(({ skillDefinitionId }) => skillDefinitionId);
  return {
    side: "ALLY",
    units: [unit("A", "ALLY", { unitDefinitionId: UNIT_ID })],
    unitDefinitions: new Map([[UNIT_ID, unitDefinitionOf(UNIT_ID, ids)]]),
    skillDefinitions: new Map(skills.map((skill) => [skill.skillDefinitionId, skill])),
    memories: [],
    ...overrides,
  };
}

describe("createTriggerIndex (決定B17・B18・B64・B65)", () => {
  it("UT-R-PS-01-190 [R-PS-01]: 種別が合うPSだけを、ユニット順・PS定義順と元の定義位置を保って返す", () => {
    const skills = [
      passive("SKL_ON_TURN", ["TurnStarted"]),
      passive("SKL_ON_DAMAGE", ["DamageApplied"]),
      passive("SKL_ON_BOTH", ["DamageApplied", "TurnStarted"]),
    ];
    const index = createTriggerIndex(
      sourceOf(skills, {
        units: ["B", "A"].map((id) => unit(id, "ALLY", { unitDefinitionId: UNIT_ID })),
      }),
    );

    const listed = (eventType: string) =>
      index
        .passives(eventType)
        .map((e) => [e.ownerUnitId, e.skillDefinition.skillDefinitionId, e.definitionIndex]);
    expect(listed("TurnStarted")).toEqual([
      ["B", "SKL_ON_TURN", 0],
      ["B", "SKL_ON_BOTH", 2],
      ["A", "SKL_ON_TURN", 0],
      ["A", "SKL_ON_BOTH", 2],
    ]);
    expect(listed("DamageApplied")).toEqual([
      ["B", "SKL_ON_DAMAGE", 1],
      ["B", "SKL_ON_BOTH", 2],
      ["A", "SKL_ON_DAMAGE", 1],
      ["A", "SKL_ON_BOTH", 2],
    ]);
    expect(listed("TurnCompleted")).toEqual([]);
  });

  it("UT-R-PS-01-191 [R-PS-01]: 同じ種別の条件を複数持つPSは1回だけ現れ、元の条件一覧をそのまま持つ", () => {
    const skill = passive("SKL_TWICE", ["DamageApplied", "TurnStarted", "DamageApplied"]);

    const [entry, ...rest] = createTriggerIndex(sourceOf([skill])).passives("DamageApplied");

    expect(rest).toEqual([]);
    expect(entry?.skillDefinition).toBe(skill);
  });

  it("UT-R-TEX-03-030 [R-TEX-03]: 撃破を契機とするPS・カウンター更新はブレイクからも引け、両方を宣言しても重複しない", () => {
    const index = createTriggerIndex(
      sourceOf([passive("SKL_DEFEAT", ["UnitDefeated", "UnitBroken"], ["UnitDefeated"])]),
    );

    for (const eventType of ["UnitDefeated", "UnitBroken"]) {
      expect(index.passives(eventType), eventType).toHaveLength(1);
      expect(index.counterUpdates(eventType), eventType).toHaveLength(1);
    }
  });

  it("UT-R-TWR-05-012 [R-TWR-05]: 戦闘開始を契機とするメモリーは出撃からも引けるが、PSは引けない", () => {
    const index = createTriggerIndex(
      sourceOf([passive("SKL_START", ["BattleStarted"])], {
        memories: [memory("MEM_START", ["BattleStarted"])],
      }),
    );

    expect(index.memoryEffects("FormationDeployed")).toEqual(index.memoryEffects("BattleStarted"));
    expect(index.memoryEffects("FormationDeployed")).toHaveLength(1);
    expect(index.passives("BattleStarted")).toHaveLength(1);
    expect(index.passives("FormationDeployed")).toEqual([]);
  });

  it("UT-R-MEM-02-009 [R-MEM-02]: メモリーは装備順・効果定義順に1効果ずつ並び、同じ定義の重複装備も枠ごとに残る", () => {
    const twice = memory("MEM_TWICE", ["TurnStarted", "TurnCompleted", "TurnStarted"]);
    const index = createTriggerIndex(
      sourceOf([], { side: "ENEMY", units: [], memories: [twice, memory("MEM_X", []), twice] }),
    );

    expect(
      index
        .memoryEffects("TurnStarted")
        .map((e) => [e.side, e.memoryIndex, e.triggeredEffectIndex, e.triggeredEffect]),
    ).toEqual([
      ["ENEMY", 0, 0, twice.triggeredEffects[0]],
      ["ENEMY", 0, 2, twice.triggeredEffects[2]],
      ["ENEMY", 2, 0, twice.triggeredEffects[0]],
      ["ENEMY", 2, 2, twice.triggeredEffects[2]],
    ]);
  });

  it("UT-R-EFF-11-048 [R-EFF-11]: 同じ種別のカウンター更新は、定義ごとに分けて定義順に返す", () => {
    const skill = passive("SKL_COUNTS", [], ["DamageApplied", "TurnStarted", "DamageApplied"]);

    const entries = createTriggerIndex(sourceOf([skill])).counterUpdates("DamageApplied");

    expect(entries.map(({ update }) => update)).toEqual([
      skill.counterUpdates[0],
      skill.counterUpdates[2],
    ]);
  });

  it("UT-R-PS-01-192 [R-PS-01]: 定義の無いユニット・PSと、スキル定義に置けないスコープの更新は構築時に拒否する", () => {
    const skill = passive("SKL_COUNTS", [], ["DamageApplied"]);
    const misplaced = {
      ...skill,
      counterUpdates: skill.counterUpdates.map((u) => ({ ...u, scope: "EFFECT_SEQUENCE" })),
    } as SkillDefinition;

    for (const source of [
      sourceOf([skill], { unitDefinitions: new Map() }),
      sourceOf([skill], { skillDefinitions: new Map() }),
      sourceOf([misplaced]),
    ]) {
      expect(() => createTriggerIndex(source)).toThrow(DomainValidationError);
    }
  });

  it("UT-R-TWR-05-013 [R-TWR-05]: 空の索引は、どの種別でも候補を返さない", () => {
    for (const eventType of ["BattleStarted", "TurnStarted", "DamageApplied"]) {
      expect(EMPTY_TRIGGER_INDEX.passives(eventType)).toEqual([]);
      expect(EMPTY_TRIGGER_INDEX.memoryEffects(eventType)).toEqual([]);
      expect(EMPTY_TRIGGER_INDEX.counterUpdates(eventType)).toEqual([]);
    }
  });
});
