import { describe, expect, it } from "vitest";
import { PreviewTacticalExerciseUseCase } from "./preview-tactical-exercise-use-case.js";
import { SimulateTacticalExerciseUseCase } from "./simulate-tactical-exercise-use-case.js";
import { toTacticalExercisePreviewResponseBody } from "./preview-tactical-exercise-response-mapper.js";
import { toTacticalExerciseResponseBody } from "./simulate-tactical-exercise-response-mapper.js";
import type { SimulateTacticalExerciseCommand } from "./simulate-tactical-exercise-command.js";
import type { BattleExecutionDependencies } from "./battle-execution.js";
import { ApplicationError } from "../contracts/application-error.js";
import { createMemoryDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import type { TestBattleCatalog } from "../../testing/scenario/catalog-builder.js";
import { formationSlot } from "../../testing/scenario/definition-builders.js";
import {
  BUFF_BINDING,
  BUFF_SKILL_ID,
  SPEED_MEMORY_ID,
  SPEED_UP_ID,
  TRIGGER_PS_ID,
  previewCatalog,
} from "../../testing/scenario/tactical-exercise-preview-fixture.js";

const CONTEXT = { requestId: "test", deadlineEpochMs: Number.MAX_SAFE_INTEGER };

function previewCommand(memoryIds: readonly string[] = []): SimulateTacticalExerciseCommand {
  return {
    allyFormation: {
      slots: [
        formationSlot("UNIT_LEADER", 0),
        formationSlot("UNIT_STRONG", 1),
        formationSlot("UNIT_SLOW", 2),
      ],
      memoryDefinitionIds: memoryIds.map((id) => createMemoryDefinitionId(id)),
    },
    enemyFormation: { slots: [formationSlot("UNIT_TARGET", 1)], memoryDefinitionIds: [] },
    logLevel: "DETAILED",
  };
}

function dependencies(catalog: TestBattleCatalog): BattleExecutionDependencies {
  return {
    battleCatalog: catalog,
    battleIdGenerator: new FixedBattleIdGenerator(["B_PREVIEW", "B_RUN"]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 2000 }, () => 0.5)),
    clock: new ManualClock(0),
  };
}

function preview(catalog: TestBattleCatalog, command: SimulateTacticalExerciseCommand) {
  return new PreviewTacticalExerciseUseCase(dependencies(catalog)).execute(command, CONTEXT);
}

function run(catalog: TestBattleCatalog, command: SimulateTacticalExerciseCommand) {
  return new SimulateTacticalExerciseUseCase(dependencies(catalog)).execute(command, CONTEXT);
}

function firstQueue(events: ReturnType<typeof run>["events"]) {
  const created = events.find((event) => event.type === "ACTION_QUEUE_CREATED");
  return (created!.details as { readonly reservations: readonly unknown[] }).reservations;
}

function firstSelection(events: ReturnType<typeof run>["events"], skillId: string) {
  const selected = events.find(
    (event) =>
      event.type === "TARGETS_SELECTED" &&
      (event.details as { readonly skillDefinitionId: string }).skillDefinitionId === skillId,
  );
  const bindings = (
    selected!.details as {
      readonly bindings: readonly {
        readonly targetBindingId: string;
        readonly selectedTargetUnitIds: readonly string[];
      }[];
    }
  ).bindings;
  return bindings.find((binding) => binding.targetBindingId === BUFF_BINDING)!
    .selectedTargetUnitIds;
}

describe("PreviewTacticalExerciseUseCase", () => {
  it("UT-TEXPREVIEW-001 [R-ORD-02, R-MEM-03]: returns the first action queue of the same run, including an opening memory speed bonus", () => {
    const catalog = previewCatalog();
    const command = previewCommand([SPEED_MEMORY_ID]);

    const result = preview(catalog, command);

    expect(result.actionQueue).toEqual(firstQueue(run(catalog, command).events));
    // メモリーで最遅の味方（3番目の枠）が最速になっている。
    expect(result.actionQueue[0]!.battleUnitId).toBe("ally:3");
    expect(result.actionQueue[0]!.actionSpeed).toBe(115);
  });

  it("UT-TEXPREVIEW-002 [R-MEM-03]: stops right before the first action, holding the opening effects in the unit state", () => {
    const result = preview(previewCatalog(), previewCommand([SPEED_MEMORY_ID]));

    expect(result.state.currentTurn).toBe(1);
    expect(result.state.status).toBe("RUNNING");
    const slow = result.state.units["ally:3" as keyof typeof result.state.units]!;
    expect(slow.effects?.map((effect) => effect.effectDefinitionId)).toEqual([SPEED_UP_ID]);
    // まだ誰も行動していない。
    for (const unit of Object.values(result.state.units)) {
      expect(unit.ap).toBe(unit.maximumAp);
    }
  });

  it("UT-TEXPREVIEW-003 [R-TGT-09, R-ATM-02]: resolves a HIGHEST_ATTACK binding to the unit the first use actually selects", () => {
    const catalog = previewCatalog();
    const command = previewCommand();

    const result = preview(catalog, command);

    const resolution = result.targetResolutions.find(
      (entry) => entry.skillDefinitionId === BUFF_SKILL_ID,
    )!;
    expect(resolution).toMatchObject({
      ownerKind: "UNIT",
      side: "ALLY",
      battleUnitId: "ally:1",
      skillType: "AS",
      sequence: "RESOLUTION",
      targetBindingId: BUFF_BINDING,
      orderKeys: ["HIGHEST_ATTACK"],
      contextDependent: false,
      candidateUnitIds: ["ally:2", "ally:3", "ally:1"],
      selectedUnitIds: ["ally:2"],
    });
    expect(resolution.selectedUnitIds).toEqual(
      firstSelection(run(catalog, command).events, BUFF_SKILL_ID),
    );
  });

  it("UT-TEXPREVIEW-004 [R-TGT-09]: breaks an attack tie the same way as the first actual use", () => {
    const catalog = previewCatalog({ tiedAttack: true });
    const command = previewCommand();

    const resolution = preview(catalog, command).targetResolutions.find(
      (entry) => entry.skillDefinitionId === BUFF_SKILL_ID,
    )!;

    expect(resolution.selectedUnitIds).toHaveLength(1);
    expect(resolution.selectedUnitIds).toEqual(
      firstSelection(run(catalog, command).events, BUFF_SKILL_ID),
    );
  });

  it("UT-TEXPREVIEW-005 [R-TGT-09]: marks a selector that needs the trigger context as contextDependent without a selection", () => {
    const resolution = preview(previewCatalog(), previewCommand()).targetResolutions.find(
      (entry) => entry.skillDefinitionId === TRIGGER_PS_ID,
    )!;

    expect(resolution).toMatchObject({ skillType: "PS", contextDependent: true });
    expect(resolution).not.toHaveProperty("candidateUnitIds");
    expect(resolution).not.toHaveProperty("selectedUnitIds");
  });

  it("UT-TEXPREVIEW-006 [R-MEM-03, R-TGT-09]: lists a memory's stat-ordered binding with its owner side and slot", () => {
    const resolution = preview(
      previewCatalog(),
      previewCommand([SPEED_MEMORY_ID]),
    ).targetResolutions.find((entry) => entry.ownerKind === "MEMORY")!;

    expect(resolution).toMatchObject({
      side: "ALLY",
      memoryDefinitionId: SPEED_MEMORY_ID,
      memoryIndex: 0,
      sequence: "TRIGGERED_EFFECT",
      triggeredEffectIndex: 0,
      targetBindingId: "TGT_SLOWEST_ALLY",
      orderKeys: ["SLOWEST"],
      contextDependent: false,
    });
    // 開幕の速度バフを受けた後の盤面で解決するため、最遅はもう3番目の枠ではない。
    expect(resolution.selectedUnitIds).toEqual(["ally:2"]);
  });

  it.each([
    ["after the opening turn-start processing", 2],
    ["after resolving the stat-ordered targets", 3],
  ])(
    "UT-TEXPREVIEW-010: a deadline crossed %s fails with EXECUTION_TIMEOUT instead of returning a result",
    (_case, crossingReading) => {
      // 指定した回数目の読み取りから期限を過ぎた時刻を返す時計。プレビューは開始前・開始処理後・
      // 結果を返す前の3回だけ時計を読む。
      let readings = 0;
      const clock = { now: () => (++readings >= crossingReading ? 100 : 0) };
      let caught: unknown;
      try {
        new PreviewTacticalExerciseUseCase({ ...dependencies(previewCatalog()), clock }).execute(
          previewCommand([SPEED_MEMORY_ID]),
          { requestId: "test", deadlineEpochMs: 50 },
        );
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ApplicationError);
      expect((caught as ApplicationError).code).toBe("EXECUTION_TIMEOUT");
      expect(readings).toBe(crossingReading);
    },
  );

  it("UT-TEXPREVIEW-007 [R-TEX-01]: rejects an enemy formation that is not exactly one unit before loading the Catalog", () => {
    const command = previewCommand();
    let caught: unknown;
    try {
      preview(previewCatalog(), {
        ...command,
        enemyFormation: {
          slots: [formationSlot("UNIT_TARGET", 0), formationSlot("UNIT_TARGET", 1)],
          memoryDefinitionIds: [],
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApplicationError);
    expect((caught as ApplicationError).code).toBe("INVALID_COMMAND");
  });
});

describe("toTacticalExercisePreviewResponseBody", () => {
  it("UT-TEXPREVIEW-009: publishes the units in the same shape as the battle state response and the queue as the trace shows it", () => {
    const catalog = previewCatalog();
    const command = previewCommand([SPEED_MEMORY_ID]);
    const result = preview(catalog, command);

    const body = toTacticalExercisePreviewResponseBody(result);

    // 開始前の状態はユニットの集合と静的項目が演習の`initialState`と一致する（効果・速度は開始時処理の分だけ異なる）。
    const initial = toTacticalExerciseResponseBody(run(catalog, command)).initialState;
    expect(body.units.map((unit) => [unit.battleUnitId, unit.unitDefinitionId, unit.side])).toEqual(
      initial.units.map((unit) => [unit.battleUnitId, unit.unitDefinitionId, unit.side]),
    );
    expect(body).toMatchObject({ schemaVersion: 1, turnNumber: 1 });
    const slow = body.units.find((unit) => unit.battleUnitId === "ally:3")!;
    expect(slow.effects.map((effect) => effect.effectDefinitionId)).toEqual([SPEED_UP_ID]);
    expect(body.actionQueue).toEqual(firstQueue(run(catalog, command).events));
    expect(body.targetResolutions).toEqual(result.targetResolutions);
  });
});
