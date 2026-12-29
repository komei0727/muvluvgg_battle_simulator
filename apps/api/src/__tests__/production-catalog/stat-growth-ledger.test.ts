import { describe, expect, it } from "vitest";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";
import {
  GROWTH_STATS,
  STAT_GROWTH_LEDGER,
  levelGrowthFrom,
  rankGrowthFrom,
} from "../../testing/production-unit/stat-growth-ledger.js";
import { allProductionUnitIds } from "../../testing/scenario/run-production-battle.js";

/**
 * R-ENH-05・R-ENH-07: 上昇量はSSR・レベル1の能力値から計算できる。台帳の値から求めた上昇量・
 * 基本値と本番Catalogを突き合わせ、上昇量の計算違いと基本値の転記ミスを検出する。
 */

const UNIT_IDS = allProductionUnitIds(PRODUCTION_CATALOG_DIR);
const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, UNIT_IDS, []);
const BASE_STAT_KEYS = { hp: "maximumHp", attack: "attack", defense: "defense" } as const;

/**
 * 基本値（レベル200・`LR+5`）のうち、レベル1の値に比例しない部分。全ユニット共通で、
 * 表示の丸めにより中央値から前後13までぶれる。
 */
const COMMON_BASE_ADDITION = { hp: 3137, attack: 2373, defense: 1301 } as const;
const BASE_STAT_TOLERANCE = 13;

/** 基本値に含まれるレベル1の値の倍率。レベル分が20倍、ランク分が4倍。 */
const LEVEL_SHARE = 20;
const RANK_SHARE = 4;

function unitOf(unitDefinitionId: string) {
  return snapshot.units.get(unitDefinitionId as never)!;
}

describe("ユニットの能力値と上昇量（R-ENH-05・R-ENH-07）", () => {
  it("IT-CAT-PROD-018: 全プレイアブルユニットのレベル1の能力値が台帳にある", () => {
    expect(Object.keys(STAT_GROWTH_LEDGER).sort()).toEqual([...UNIT_IDS].sort());
  });

  it("IT-CAT-PROD-019 [R-ENH-05]: 1レベルの上昇量が、レベル1の能力値からの計算と一致する", () => {
    const mismatches: string[] = [];
    for (const [unitDefinitionId, entry] of Object.entries(STAT_GROWTH_LEDGER)) {
      for (const stat of GROWTH_STATS) {
        const expected =
          entry.levelGrowth?.[stat] ??
          levelGrowthFrom(entry.initial[stat] * (entry.levelScale?.[stat] ?? 1));
        const actual = unitOf(unitDefinitionId).levelGrowth?.[stat];
        if (actual !== expected) {
          mismatches.push(`${unitDefinitionId}.${stat}: ${String(actual)} → ${String(expected)}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("IT-CAT-PROD-020 [R-ENH-07]: 1ランクの上昇量が、レベル1の能力値からの計算と一致する", () => {
    const mismatches: string[] = [];
    for (const [unitDefinitionId, entry] of Object.entries(STAT_GROWTH_LEDGER)) {
      const actual = unitOf(unitDefinitionId).rankGrowth;
      const expected = {
        hp: entry.rankGrowth?.hp ?? rankGrowthFrom(entry.initial.hp),
        attack: entry.rankGrowth?.attack ?? rankGrowthFrom(entry.initial.attack),
        defense: entry.rankGrowth?.defense ?? rankGrowthFrom(entry.initial.defense),
        criticalRate: 0.01,
      };
      for (const [stat, value] of Object.entries(expected)) {
        const actualValue = actual?.[stat as keyof typeof expected];
        if (actualValue !== value) {
          mismatches.push(`${unitDefinitionId}.${stat}: ${String(actualValue)} → ${String(value)}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("IT-CAT-PROD-021 [R-ENH-05]: 基本値が、レベル1の能力値から求めた範囲に入る", () => {
    const mismatches: string[] = [];
    for (const [unitDefinitionId, entry] of Object.entries(STAT_GROWTH_LEDGER)) {
      for (const stat of GROWTH_STATS) {
        if (entry.unexplainedBaseStats?.includes(stat)) {
          continue;
        }
        const share = LEVEL_SHARE * (entry.levelScale?.[stat] ?? 1) + RANK_SHARE;
        const expected = entry.initial[stat] * share + COMMON_BASE_ADDITION[stat];
        const actual = unitOf(unitDefinitionId).baseStats[BASE_STAT_KEYS[stat]];
        if (Math.abs(actual - expected) > BASE_STAT_TOLERANCE) {
          mismatches.push(
            `${unitDefinitionId}.${stat}: ${String(actual)}（計算では約${expected}）`,
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
