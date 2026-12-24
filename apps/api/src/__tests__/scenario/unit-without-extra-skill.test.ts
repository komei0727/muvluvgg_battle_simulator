import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSkillSummaries } from "../../application/catalog/skill-effect-summary.js";
import {
  buildSharedBattleDefinitions,
  DEFAULT_SIMULATION_EXECUTION_LIMITS,
} from "../../application/simulation/battle-execution.js";
import {
  advanceBattle,
  createCombinedExerciseBattle,
  startBattle,
  type Battle,
} from "../../domain/battle/lifecycle/battle.js";
import type { BattleDomainEvent } from "../../domain/battle/events/domain-event.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import type { BattleDefinitions } from "../../domain/battle/model/battle-definitions.js";
import {
  createBattleUnitsFromParty,
  type BattleUnit,
} from "../../domain/battle/model/battle-unit.js";
import type { FormationPosition } from "../../domain/battle/model/formation-input.js";
import { previewStatTargetResolutions } from "../../domain/battle/targeting/stat-target-preview.js";
import { createUnitDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createBattleParty } from "../../domain/formation/formation-factory.js";
import type { BattleCatalogSnapshot } from "../../domain/ports/battle-catalog.js";
import { createBattleId, createBattleUnitId } from "../../domain/shared/ids.js";
import type { Side } from "../../domain/shared/side.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { generateCatalogFiles } from "../../infrastructure/catalog/source/catalog-src-generator.js";
import { noMissNoCrit } from "../../testing/fixtures/index.js";

/**
 * R-CEX-01 #9: EXスキルを持たないユニットを、Catalogの生成・読み込みから戦闘の終了まで通す。
 * 取り巻き（`UNIT_ESCORT`）は、自分のEXゲージの上限と現在値を増減させるASとPSを持つ。
 */

const ESCORT = "UNIT_ESCORT";
const ESCORT_ID = createBattleUnitId("enemy:1");
const BOSS_ID = createBattleUnitId("enemy:2");

let catalogDir: string;
let snapshot: BattleCatalogSnapshot;
let definitions: BattleDefinitions;

beforeAll(async () => {
  catalogDir = mkdtempSync(join(tmpdir(), "unit-without-extra-skill-test-"));
  await generateCatalogFiles({
    catalogSrcDir: fileURLToPath(
      new URL(
        "../../infrastructure/catalog/__fixtures__/catalog-src/valid/with-encounter",
        import.meta.url,
      ),
    ),
    catalogDir,
    catalogRevision: "test-encounter.1",
  });
  snapshot = loadCatalogFromDirectory(catalogDir).loadSnapshot(
    ["UNIT_ALLY", "UNIT_BOSS", ESCORT].map((id) => createUnitDefinitionId(id)),
    [],
  );
  definitions = buildSharedBattleDefinitions(snapshot, DEFAULT_SIMULATION_EXECUTION_LIMITS);
});

afterAll(() => {
  rmSync(catalogDir, { recursive: true, force: true });
});

function party(side: Side, unitDefinitionIds: readonly string[]): readonly BattleUnit[] {
  const columns: readonly FormationPosition["column"][] = ["LEFT", "CENTER", "RIGHT"];
  return createBattleUnitsFromParty(
    createBattleParty(
      side,
      {
        slots: unitDefinitionIds.map((id, index) => ({
          unitDefinitionId: createUnitDefinitionId(id),
          position: { column: columns[index]!, row: "FRONT" },
        })),
        memoryDefinitionIds: [],
      },
      unitDefinitionIds.map((_, index) =>
        createBattleUnitId(`${side.toLowerCase()}:${(index + 1).toString()}`),
      ),
      snapshot.units,
      snapshot.memories,
    ),
    snapshot.units,
  );
}

function runToEnd(): { readonly battle: Battle; readonly events: readonly BattleDomainEvent[] } {
  const created = createCombinedExerciseBattle({
    battleId: createBattleId("B_1"),
    allyFormations: [party("ALLY", ["UNIT_ALLY"])],
    enemyUnits: party("ENEMY", [ESCORT, "UNIT_BOSS"]),
    bossUnitId: BOSS_ID,
    definitions,
  });
  const recorder = new EventRecorder(created.battleId);
  const random = noMissNoCrit();
  let battle = startBattle(created, random, recorder);
  while (battle.status === "RUNNING") {
    battle = advanceBattle(battle, random, recorder);
  }
  return { battle, events: recorder.getEvents() };
}

describe("a unit without an EX skill (R-CEX-01 #9)", () => {
  it("SCN-CEX-NOEX-001 [R-CEX-01]: fights to the end with AS and PS only, and its EX gauge never moves", () => {
    const { battle, events } = runToEnd();
    const escortActions = events.flatMap((event) =>
      event.eventType === "ActionStarted" && event.payload.actorUnitId === ESCORT_ID
        ? [event.payload]
        : [],
    );

    expect(battle.status).toBe("COMPLETED");
    // AP2×5ターン。0/0のEXゲージを満タンと扱うと、APを使い切った後もEXを予約し続ける。
    expect(escortActions).toHaveLength(10);
    expect(new Set(escortActions.map((payload) => payload.reservedActionType))).toEqual(
      new Set(["AS"]),
    );
    expect(new Set(escortActions.map((payload) => payload.effectiveActionType))).toEqual(
      new Set(["AS"]),
    );
    const gaugeEvents = events.filter(
      (event) =>
        event.sourceUnitId === ESCORT_ID &&
        (event.eventType === "ExtraGaugeOverflowDiscarded" ||
          event.eventType === "ResourceCapacityChanged" ||
          (event.eventType === "ResourceChanged" && event.payload.resource === "EX_GAUGE")),
    );
    expect(gaugeEvents).toEqual([]);
    expect(battle.enemyUnits.find((unit) => unit.battleUnitId === ESCORT_ID)).toMatchObject({
      currentExtraGauge: 0,
      maximumExtraGauge: 0,
    });
  });

  it("SCN-CEX-NOEX-002 [R-CEX-01]: the boss with an EX skill still uses it in the same battle", () => {
    const { events } = runToEnd();
    expect(
      events.some(
        (event) =>
          event.eventType === "ActionStarted" &&
          event.payload.actorUnitId === BOSS_ID &&
          event.payload.effectiveActionType === "EX",
      ),
    ).toBe(true);
  });

  it("SCN-CEX-NOEX-003 [R-CEX-01]: skill summaries and the target preview list its AS and PS without an EX slot", () => {
    const slots = buildSkillSummaries(snapshot.skills.values(), snapshot.units.values())
      .filter((skill) => skill.ownerUnitDefinitionId === ESCORT)
      .map((skill) => skill.slotLabel);
    expect(slots).toEqual(["AS1", "PS1"]);

    const units = [...party("ALLY", ["UNIT_ALLY"]), ...party("ENEMY", [ESCORT, "UNIT_BOSS"])];
    expect(() => previewStatTargetResolutions(units, definitions)).not.toThrow();
  });
});
