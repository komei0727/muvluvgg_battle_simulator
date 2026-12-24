import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { loadBattleEventAuditPool } from "./battle-event-audit.js";
import {
  countFunctionCalls,
  loadBattleVersion,
  measureInterleaved,
  measurementOrder,
  pairedRatio,
  parsePerformanceCliRequest,
  percentile,
  summarizePerformance,
} from "./battle-version-comparison.js";

describe("battle version comparison", () => {
  it("UT-TESTING-EVTPERF-001: percentiles use the nearest rank and do not depend on the sample order", () => {
    const values = [5, 1, 4, 2, 3];
    expect(percentile(values, 0.5)).toBe(3);
    expect(percentile(values, 0.95)).toBe(5);
    expect(values).toEqual([5, 1, 4, 2, 3]);
    expect(() => percentile([], 0.5)).toThrow(RangeError);
  });

  it("UT-TESTING-EVTPERF-002: rounds are pooled, and the peak RSS is the largest round", () => {
    expect(
      summarizePerformance([
        { cpuMs: [10, 20], peakRssKb: 2048 },
        { cpuMs: [30, 40], peakRssKb: 1024 },
      ]),
    ).toEqual({ trials: 4, medianMs: 20, p95Ms: 40, trialsPerCpuSecond: 40, peakRssMb: 2 });
  });

  it("UT-TESTING-EVTPERF-003: every other round measures the versions in the reverse order", () => {
    expect(measurementOrder(["a", "b"], 0)).toEqual(["a", "b"]);
    expect(measurementOrder(["a", "b"], 1)).toEqual(["b", "a"]);
  });

  it("UT-TESTING-EVTPERF-004: only calls made while running, in the named modules, are counted", () => {
    percentile([1], 0.5);
    const counts = countFunctionCalls(["battle-version-comparison.ts"], () => {
      percentile([1], 0.5);
      percentile([1], 0.5);
    });
    expect(counts["percentile"]).toBe(2);
    expect(countFunctionCalls(["other.ts"], () => percentile([1], 0.5))).toEqual({});
  });

  it("UT-TESTING-EVTPERF-005: the command line rejects unknown conditions and a missing comparison target", () => {
    expect(parsePerformanceCliRequest(["measure", "BATTLE", "SERIES", "/a"])).toEqual({
      kind: "measure",
      checkout: "/a",
      mode: "BATTLE",
      shape: "SERIES",
    });
    expect(parsePerformanceCliRequest(["compare", "BATTLE", "4", "SERIES", "/a", "/b"])).toEqual({
      kind: "compare",
      mode: "BATTLE",
      rounds: 4,
      shapes: ["SERIES"],
      checkouts: ["/a", "/b"],
    });
    expect(parsePerformanceCliRequest(["count", "/a", "x.ts"])).toEqual({
      kind: "count",
      checkout: "/a",
      modules: ["x.ts"],
    });
    for (const args of [
      [],
      ["measure", "BATTLE"],
      ["measure", "BATTLE", "SERIES"],
      ["measure", "X", "SERIES", "/a"],
      ["compare", "BATTLE", "0", "ALL", "/a", "/b"],
      ["compare", "BATTLE", "2", "X", "/a", "/b"],
      ["compare", "BATTLE", "2", "ALL", "/a"],
      ["compare", "X", "2", "ALL", "/a", "/b"],
      ["count"],
      ["count", "/a"],
    ]) {
      expect(parsePerformanceCliRequest(args)).toEqual({ kind: "usage" });
    }
  });

  it("UT-TESTING-EVTPERF-006: versions are compared trial by trial, using each trial's fastest round", () => {
    const sample = (...cpuMs: number[]) => ({ cpuMs, peakRssKb: 0 });
    expect(
      pairedRatio(
        [sample(10, 100, 1000), sample(90, 100, 1000)],
        [sample(5, 900, 1000), sample(5, 80, 900)],
      ),
    ).toBeCloseTo(0.8);
  });

  it("UT-TESTING-EVTPERF-007: every trial is measured on all versions back to back, alternating which goes first", () => {
    const executed: string[] = [];
    const version = (checkout: string) => ({
      checkout,
      runTrial: (_mode: string, _shape: string, trial: number) => {
        executed.push(`${checkout}${trial}`);
        return 1;
      },
    });
    const measured = measureInterleaved(
      [version("a"), version("b")],
      "BATTLE",
      "SERIES",
      [0, 1],
      2,
    );
    expect(executed.slice(0, 4)).toEqual(["a0", "b0", "a1", "b1"]); // ウォームアップ
    expect(executed.slice(4)).toEqual(["a0", "b0", "b1", "a1", "b0", "a0", "a1", "b1"]);
    expect(measured.map((rounds) => rounds.map((cpuMs) => cpuMs.length))).toEqual([
      [2, 2],
      [2, 2],
    ]);
  });

  it("UT-TESTING-EVTPERF-008: a checkout is measured through its own engine and needs none of the measuring code", async () => {
    const checkout = mkdtempSync(join(tmpdir(), "battle-version-"));
    // 計測コードを持たない版を表す、エンジンの入口だけの代役。
    const evaluate = (name: string) =>
      `export class ${name} { constructor(d) { this.d = d; } execute(c) { this.d.battleCatalog.log.push(["${name}", c.cases[0].runIndices.length]); } }`;
    const modules = {
      "application/simulation/evaluate-battles-use-case.ts": evaluate("EvaluateBattlesUseCase"),
      "application/simulation/evaluate-tactical-exercises-use-case.ts": evaluate(
        "EvaluateTacticalExercisesUseCase",
      ),
      "application/simulation/evaluate-total-wars-use-case.ts": evaluate(
        "EvaluateTotalWarsUseCase",
      ),
      "infrastructure/random/seeded-random-source.ts":
        "export class Mulberry32SeededRandomSourceProvider {}",
      "infrastructure/catalog/runtime/catalog-file-loader.ts":
        "export const log = []; export const loadCatalogFromDirectory = (directory) => { log.push(directory); return { log }; };",
      "testing/audit/battle-event-audit.ts":
        'export const runBattleEventAuditInput = (catalog, input, logLevel) => { catalog.log.push([input.mode, logLevel]); return { kind: "COMPLETED" }; };',
    };
    try {
      for (const [path, source] of Object.entries(modules)) {
        const file = join(checkout, "src", path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, source);
      }
      const version = await loadBattleVersion(checkout, loadBattleEventAuditPool());
      expect(version.runTrial("BATTLE", "SINGLE_DETAILED", 0)).toBe(1);
      expect(version.runTrial("TOTAL_WAR", "SINGLE_SUMMARY", 0)).toBe(1);
      expect(version.runTrial("BATTLE", "SERIES", 0)).toBe(3);
      expect(version.runTrial("TACTICAL_EXERCISE", "SERIES", 0)).toBe(3);
      expect(version.runTrial("TOTAL_WAR", "SERIES", 0)).toBe(3);
      const { log } = (await import(
        pathToFileURL(join(checkout, "src/infrastructure/catalog/runtime/catalog-file-loader.ts"))
          .href
      )) as { readonly log: readonly unknown[] };
      expect(log).toEqual([
        join(checkout, "catalog"),
        ["BATTLE", "DETAILED"],
        ["TOTAL_WAR", "SUMMARY"],
        ["EvaluateBattlesUseCase", 3],
        ["EvaluateTacticalExercisesUseCase", 3],
        ["EvaluateTotalWarsUseCase", 3],
      ]);
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});
