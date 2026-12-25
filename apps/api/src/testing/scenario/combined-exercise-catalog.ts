import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createEncounterDefinition } from "../../domain/catalog/definitions/encounter-definition.js";
import { createMemoryDefinition } from "../../domain/catalog/definitions/memory-definition.js";
import { CatalogBuilder, type TestBattleCatalog } from "./catalog-builder.js";
import {
  attackSkill,
  damageEffectAction,
  statModEffectAction,
  unitDefinition,
} from "./definition-builders.js";

export const DEPLOY_MEMORY_ID = "MEM_DEPLOY";
export const STRIKER_ATTACK = 1_000;
export const PASSIVE_ENCOUNTER = "ENC_PASSIVE";
export const LETHAL_ENCOUNTER = "ENC_LETHAL";

/**
 * 毎ターン1回だけ敵全体を攻撃する味方と、自分の行動で数えるデバフを敵全体へ付ける味方、1ターンおきにHPが尽きるボス、1撃で倒れる取り巻き。
 * `ENC_LETHAL`のボスは毎ターン味方を全滅させる。
 */
export function combinedExerciseCatalog(): TestBattleCatalog {
  return new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_STRIKER", {
        baseStats: { maximumHp: 500, maximumAp: 1, attack: STRIKER_ATTACK, actionSpeed: 20 },
        activeSkillDefinitionIds: [createSkillDefinitionId("SKL_ATTACK")],
      }),
      unitDefinition("UNIT_ALLY", { baseStats: { maximumHp: 500, attack: 200, defense: 300 } }),
      unitDefinition("UNIT_DEBUFFER", {
        baseStats: { maximumHp: 500, maximumAp: 1, actionSpeed: 30 },
        activeSkillDefinitionIds: [createSkillDefinitionId("SKL_DEBUFF")],
      }),
      unitDefinition("UNIT_TEX", { category: "EXERCISE_ENEMY", exerciseActive: true }),
      unitDefinition("UNIT_ESCORT", {
        category: "COMBINED_EXERCISE_ENEMY",
        baseStats: { maximumHp: 100, defense: 0 },
      }),
      unitDefinition("UNIT_BOSS", {
        category: "COMBINED_EXERCISE_ENEMY",
        baseStats: { maximumHp: 1_500, defense: 0 },
      }),
      unitDefinition("UNIT_LETHAL_BOSS", {
        category: "COMBINED_EXERCISE_ENEMY",
        baseStats: { maximumHp: 1_000_000, defense: 0, maximumAp: 1, attack: 99_999 },
        activeSkillDefinitionIds: [createSkillDefinitionId("SKL_ATTACK")],
      }),
    )
    .withSkill(
      attackSkill("SKL_ATTACK", "ACT_ATTACK", { guaranteedHit: true }),
      attackSkill("SKL_DEBUFF", "ACT_DEBUFF"),
    )
    .withEffectAction(
      damageEffectAction("ACT_ATTACK", 1, "PREVENTED"),
      statModEffectAction("ACT_MEM_ATTACK_UP"),
      statModEffectAction("ACT_DEBUFF", {
        value: -1,
        timeLimit: { unit: "ACTION", count: 99, owner: "EFFECT_SOURCE" },
      }),
    )
    .withMemory(
      createMemoryDefinition({
        memoryDefinitionId: DEPLOY_MEMORY_ID,
        triggeredEffects: [
          {
            trigger: {
              eventType: "BattleStarted",
              category: "FACT",
              sourceSelector: "SELF",
              targetSelector: "SELF",
            },
            effectSequence: {
              targetBindings: [
                {
                  targetBindingId: "TGT_ALL",
                  selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
                },
              ],
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
                  actions: [{ effectActionDefinitionId: "ACT_MEM_ATTACK_UP" }],
                },
              ],
            },
          },
        ],
        metadata: { displayName: DEPLOY_MEMORY_ID },
      }),
    )
    .withEncounter(
      createEncounterDefinition({
        encounterId: PASSIVE_ENCOUNTER,
        displayName: "攻撃しないボス",
        active: true,
        units: [
          { unitDefinitionId: "UNIT_ESCORT", position: { column: 0, row: "FRONT" } },
          { unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "REAR" }, boss: true },
        ],
      }),
      createEncounterDefinition({
        encounterId: LETHAL_ENCOUNTER,
        displayName: "味方を倒すボス",
        active: false,
        units: [
          {
            unitDefinitionId: "UNIT_LETHAL_BOSS",
            position: { column: 1, row: "FRONT" },
            boss: true,
          },
        ],
      }),
    )
    .build();
}
