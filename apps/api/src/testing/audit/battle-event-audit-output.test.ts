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
import {
  captureAuditOutput,
  compareAuditOutputs,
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
});
