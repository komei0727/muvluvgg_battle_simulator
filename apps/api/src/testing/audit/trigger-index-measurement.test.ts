import { describe, expect, it } from "vitest";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { PRODUCTION_CATALOG_DIR } from "../production-unit/skill-behaviour.js";
import { measureInterleaved, percentile } from "./battle-performance.js";
import { measureTriggerIndexCost } from "./trigger-index-measurement.js";

describe("trigger index measurement", () => {
  it("UT-TESTING-EVTAUDIT-018: the index looks up as often as a full scan and hands over every matching entry, but far fewer entries in total", () => {
    const catalog = loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR);
    const cost = (variant: "INDEX" | "SCAN") =>
      measureTriggerIndexCost(catalog, "LONG_BATTLE", variant, 1);
    const index = cost("INDEX");
    const scan = cost("SCAN");

    // 編成変更の無い戦闘では、両陣営ぶんを開始前に1回ずつ作るだけになる。
    expect([index.builds, index.indexedUnits]).toEqual([2, 10]);
    expect([scan.builds, scan.indexedUnits]).toEqual([2, 10]);
    expect(index.matchingType).toBe(scan.matchingType);
    expect(index.lookups.passives.listed).toBeGreaterThan(0);
    expect(index.lookups.passives.listed).toBeLessThan(scan.lookups.passives.listed);
    expect(index.lookups.counterUpdates.count).toBe(scan.lookups.counterUpdates.count);
  }, 120_000);

  it("UT-TESTING-EVTAUDIT-019: conditions alternate within a round and swap their order between rounds, and the first round is discarded", () => {
    let clock = 0;
    const started: string[] = [];
    const workload = (name: string, singleMs: number, sweepMs: readonly number[]) => ({
      single: () => {
        started.push(name);
        clock += singleMs;
      },
      sweep: sweepMs.map((ms) => () => {
        clock += ms;
      }),
    });

    const timings = measureInterleaved(
      { A: workload("A", 5, [10, 30]), B: workload("B", 7, [20]) },
      3,
      () => clock,
    );

    expect(started.join("")).toBe("ABBAABBA");
    expect(timings).toEqual({
      A: {
        single: { samples: 3, medianMs: 5, p95Ms: 5 },
        sweep: { samples: 3, medianMs: 40, p95Ms: 40, battlesPerSweep: 2, battlesPerSecond: 50 },
      },
      B: {
        single: { samples: 3, medianMs: 7, p95Ms: 7 },
        sweep: { samples: 3, medianMs: 20, p95Ms: 20, battlesPerSweep: 1, battlesPerSecond: 50 },
      },
    });
  });

  it("UT-TESTING-EVTAUDIT-020: percentiles take the nearest rank and reject an empty sample", () => {
    const samples = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect([percentile(samples, 0.5), percentile(samples, 0.95)]).toEqual([10, 19]);
    expect(() => percentile([], 0.5)).toThrow(RangeError);
  });
});
