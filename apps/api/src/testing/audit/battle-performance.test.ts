import { describe, expect, it } from "vitest";
import {
  countFunctionCalls,
  measureInterleaved,
  measurementOrder,
  pairedRatio,
  parsePerformanceCliRequest,
  percentile,
  summarizePerformance,
} from "./battle-performance.js";

describe("battle performance measurement", () => {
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
    const counts = countFunctionCalls(["battle-performance.ts"], () => {
      percentile([1], 0.5);
      percentile([1], 0.5);
    });
    expect(counts["percentile"]).toBe(2);
    expect(countFunctionCalls(["other.ts"], () => percentile([1], 0.5))).toEqual({});
  });

  it("UT-TESTING-EVTPERF-005: the command line rejects unknown conditions and a missing comparison target", () => {
    expect(parsePerformanceCliRequest(["measure", "BATTLE", "SERIES"])).toEqual({
      kind: "measure",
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
    expect(parsePerformanceCliRequest(["count", "x.ts"])).toEqual({
      kind: "count",
      modules: ["x.ts"],
    });
    for (const args of [
      [],
      ["measure", "BATTLE"],
      ["measure", "X", "SERIES"],
      ["compare", "BATTLE", "0", "ALL", "/a", "/b"],
      ["compare", "BATTLE", "2", "X", "/a", "/b"],
      ["compare", "BATTLE", "2", "ALL", "/a"],
      ["compare", "X", "2", "ALL", "/a", "/b"],
      ["count"],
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
});
