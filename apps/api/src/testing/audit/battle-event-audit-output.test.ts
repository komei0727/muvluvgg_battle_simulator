import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { PRODUCTION_CATALOG_DIR } from "../production-unit/skill-behaviour.js";
import {
  BATTLE_EVENT_AUDIT_MODES,
  loadBattleEventAuditPool,
  parseBattleEventAuditCliRequest,
  type AuditTrialOptions,
} from "./battle-event-audit.js";
import { createTriggerIndex } from "../../domain/battle/triggering/trigger-index.js";
import {
  captureAuditOutput,
  compareAuditOutputs,
  compareTriggerIndexWithScan,
  readAuditOutput,
  saveAuditOutputs,
  writeAuditOutput,
} from "./battle-event-audit-output.js";

const options: AuditTrialOptions = {
  catalog: loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR),
  pool: loadBattleEventAuditPool(),
  environment: { node: "test", platform: "test", arch: "test", engineRevision: "test" },
};
/** 1体ずつの編成で終わる最も軽い試行。 */
const TRIAL = 0;

describe("battle event audit outputs", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "battle-event-audit-"));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("UT-TESTING-EVTAUDIT-012: a saved output keeps the input, the events, the state and every random draw, and matches a rerun", () => {
    saveAuditOutputs(directory, ["BATTLE"], options, [TRIAL]);

    const saved = readAuditOutput(directory, "BATTLE", TRIAL);
    expect(saved?.input).toMatchObject({ mode: "BATTLE", trial: TRIAL });
    expect(saved?.randomValues.length).toBeGreaterThan(0);
    expect(saved?.outcome).toMatchObject({ kind: "COMPLETED" });
    for (const key of ["events", "stateTransitions", "finalState", "unitSummaries"]) {
      expect(saved?.outcome).toHaveProperty(["result", key]);
    }
    expect(compareAuditOutputs(directory, ["BATTLE"], options, [TRIAL])).toEqual({
      compared: 1,
      differences: [],
    });
  }, 30_000);

  it("UT-TESTING-EVTAUDIT-013: a change of one event, one random draw or a missing trial is reported with its first position", () => {
    const output = captureAuditOutput("BATTLE", TRIAL, options);
    const compare = () => compareAuditOutputs(directory, ["BATTLE"], options, [TRIAL]).differences;

    expect(compare()).toEqual([{ mode: "BATTLE", trial: TRIAL, kind: "MISSING" }]);

    writeAuditOutput(directory, {
      ...output,
      randomValues: [...output.randomValues, 0.5],
    });
    expect(compare()).toMatchObject([
      {
        kind: "DIFFERENT",
        difference: { path: `$.randomValues[${output.randomValues.length}]`, left: 0.5 },
      },
    ]);

    const outcome = structuredClone(output.outcome) as {
      result: { events: { details: unknown }[] };
    };
    outcome.result.events[1]!.details = "changed";
    writeAuditOutput(directory, { ...output, outcome });
    expect(compare()).toMatchObject([
      {
        kind: "DIFFERENT",
        difference: { path: "$.outcome.result.events[1].details", left: "changed" },
      },
    ]);
  }, 30_000);

  it("UT-TESTING-EVTAUDIT-014: save and compare take a directory and an optional mode", () => {
    expect(parseBattleEventAuditCliRequest(["save", "out"])).toEqual({
      kind: "save",
      directory: "out",
      modes: BATTLE_EVENT_AUDIT_MODES,
    });
    expect(parseBattleEventAuditCliRequest(["--", "compare", "out", "TOTAL_WAR"])).toEqual({
      kind: "compare",
      directory: "out",
      modes: ["TOTAL_WAR"],
    });
    for (const argv of [["save"], ["compare", "out", "OTHER"], ["save", "out", "BATTLE", "1"]]) {
      expect(parseBattleEventAuditCliRequest(argv)).toEqual({ kind: "usage" });
    }
  });

  it("UT-TESTING-EVTAUDIT-015 [R-PS-01, R-MEM-01, R-EFF-11]: the trigger index yields the same candidates, order, random draws, events and result as a full scan in every mode", () => {
    // 1〜3は5体編成で連鎖が多く、総力戦では途中出撃を含む。
    const trials = [0, 1, 2, 3];
    expect(compareTriggerIndexWithScan(BATTLE_EVENT_AUDIT_MODES, options, trials)).toEqual({
      compared: BATTLE_EVENT_AUDIT_MODES.length * trials.length,
      differences: [],
    });
  }, 120_000);

  it("UT-TESTING-EVTAUDIT-016 [R-PS-01, R-MEM-01, R-EFF-11]: an index that drops or reorders one kind of entry is reported as a difference", () => {
    const compareWith = (broken: Partial<ReturnType<typeof createTriggerIndex>>) =>
      compareTriggerIndexWithScan(["TOTAL_WAR"], options, [1], {
        triggerIndexBuilder: (source) => ({ ...createTriggerIndex(source), ...broken }),
      }).differences;

    expect(compareWith({})).toEqual([]);
    expect(compareWith({ passives: () => [] })).toHaveLength(1);
    expect(compareWith({ memoryEffects: () => [] })).toHaveLength(1);
    expect(compareWith({ counterUpdates: () => [] })).toHaveLength(1);
    const reversed = compareTriggerIndexWithScan(["TOTAL_WAR"], options, [1], {
      triggerIndexBuilder: (source) => {
        const index = createTriggerIndex(source);
        return { ...index, memoryEffects: (type) => [...index.memoryEffects(type)].reverse() };
      },
    });
    expect(reversed.differences).toHaveLength(1);
  }, 120_000);

  it("UT-TESTING-EVTAUDIT-017: compare-scan takes only an optional mode", () => {
    expect(parseBattleEventAuditCliRequest(["compare-scan"])).toEqual({
      kind: "compare-scan",
      modes: BATTLE_EVENT_AUDIT_MODES,
    });
    expect(parseBattleEventAuditCliRequest(["compare-scan", "TOTAL_WAR"])).toEqual({
      kind: "compare-scan",
      modes: ["TOTAL_WAR"],
    });
    for (const argv of [
      ["compare-scan", "OTHER"],
      ["compare-scan", "BATTLE", "1"],
    ]) {
      expect(parseBattleEventAuditCliRequest(argv)).toEqual({ kind: "usage" });
    }
  });
});
