import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { EffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition.js";
import type { FormulaDefinition } from "../../domain/catalog/definitions/formula-definition.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  BUFF_STACKING_LEDGER,
  type BuffStacking,
} from "../../testing/production-unit/buff-stacking-ledger.js";
import {
  memoryEffectActionClosure,
  unitEffectActionClosure,
} from "../../testing/production-unit/definition-closure.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

/**
 * Q-CAT-EFF-16／R-STA-03: 原文に「重複可」の無いバフは、付与元のユニットが違っても同種の
 * 最強1件だけが有効になる。原文の写し（`BUFF_STACKING_LEDGER`）と本番Catalogの全定義を
 * 突き合わせ、`stacking.mode`の付け忘れと、台帳へ書かずに追加されたバフを検出する。
 */

function definitionIdsOf(file: string, field: string): readonly string[] {
  return (
    JSON.parse(readFileSync(join(PRODUCTION_CATALOG_DIR, file), "utf8")) as readonly Record<
      string,
      string
    >[]
  ).map((definition) => definition[field]!);
}

const UNIT_IDS = definitionIdsOf("units.json", "unitDefinitionId");
const MEMORY_IDS = definitionIdsOf("memories.json", "memoryDefinitionId");
const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, UNIT_IDS, MEMORY_IDS);

/** Formulaが取り得る値の向き。負の定数を1つでも含めば弱める式とみなす。 */
function decreases(formula: FormulaDefinition): boolean {
  const numbers = JSON.stringify(formula).match(/(?<=:)-?\d+(\.\d+)?/g) ?? [];
  return numbers.some((value) => Number(value) < 0);
}

/** 増加量（または被ダメージの減少量）を持つバフの定義か。ガードは独立倍率なので含めない。 */
function isAmountBuff(definition: EffectActionDefinition): boolean {
  switch (definition.kind) {
    case "APPLY_STAT_MOD":
    case "APPLY_HEALING_MOD":
      return !decreases(definition.payload.formula);
    case "APPLY_DAMAGE_MOD":
      return definition.payload.direction === "INCOMING"
        ? decreases(definition.payload.formula) && definition.payload.guard !== true
        : !decreases(definition.payload.formula);
    case "APPLY_SHIELD_DAMAGE_MOD":
      return decreases(definition.payload.formula);
    case "APPLY_RESOURCE_GAIN_MOD":
    case "APPLY_SKILL_POWER_MOD":
      return !decreases(definition.payload.rateDelta);
    case "APPLY_SKILL_POWER_BONUS":
      return !decreases(definition.payload.powerDelta);
    case "MODIFY_RESOURCE_CAPACITY":
      return !decreases(definition.payload.formula);
    case "APPLY_PIERCING_MOD":
      return true;
    default:
      return false;
  }
}

function amountBuffsOf(closure: ReadonlySet<string>): ReadonlyMap<string, string | undefined> {
  return new Map(
    [...snapshot.effectActions]
      .filter(([id, definition]) => closure.has(id) && isAmountBuff(definition))
      .map(([id, { payload }]) => [id, "stacking" in payload ? payload.stacking.mode : undefined]),
  );
}

function ledgerIdsOf(unitDefinitionId: string, field: keyof BuffStacking): readonly string[] {
  const entries = BUFF_STACKING_LEDGER[unitDefinitionId]?.[field] ?? [];
  const suffixes = Array.isArray(entries) ? (entries as readonly string[]) : Object.keys(entries);
  return suffixes.map((suffix) => `${unitDefinitionId.replace("UNIT_", "ACT_")}_${suffix}`);
}

describe("原文の「重複可」とバフ定義の突き合わせ（Q-CAT-EFF-16, R-STA-03）", () => {
  it("IT-CAT-BUFFSTACK-001 [R-STA-03]: 全ユニットのバフが台帳に載っており、台帳に実在しないバフが無い", () => {
    const actual = new Set(
      UNIT_IDS.flatMap((id) => [...amountBuffsOf(unitEffectActionClosure(snapshot, id)).keys()]),
    );
    const listed = Object.keys(BUFF_STACKING_LEDGER).flatMap((id) =>
      (["stacks", "strongestOnly", "neverOverlaps"] as const).flatMap((field) =>
        ledgerIdsOf(id, field),
      ),
    );
    expect(new Set(listed).size).toBe(listed.length);
    expect({
      missingFromLedger: [...actual].filter((id) => !listed.includes(id)).sort(),
      unknownInLedger: listed.filter((id) => !actual.has(id)).sort(),
    }).toEqual({ missingFromLedger: [], unknownInLedger: [] });
  });

  it("IT-CAT-BUFFSTACK-002 [R-STA-03, R-EFF-05]: 原文に「重複可」の無いバフは全て重複なし、あるバフは全て重複ありで定義されている", () => {
    const mismatches: string[] = [];
    for (const unitDefinitionId of UNIT_IDS) {
      const modes = amountBuffsOf(unitEffectActionClosure(snapshot, unitDefinitionId));
      for (const [field, expected] of [
        ["stacks", "STACKABLE"],
        ["strongestOnly", "NON_STACKABLE"],
      ] as const) {
        for (const id of ledgerIdsOf(unitDefinitionId, field)) {
          if (modes.get(id) !== expected) {
            mismatches.push(`${id}: ${String(modes.get(id))}, expected ${expected}`);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("IT-CAT-BUFFSTACK-003 [R-STA-03, R-MEM-04]: メモリーのバフは、原文に「重複可」が無くても全て重複ありで定義されている", () => {
    const modes = new Map(
      MEMORY_IDS.flatMap((id) => [...amountBuffsOf(memoryEffectActionClosure(snapshot, id))]),
    );
    expect(modes.size).toBeGreaterThan(0);
    expect([...modes].filter(([, mode]) => mode === "NON_STACKABLE")).toEqual([]);
  });
});
