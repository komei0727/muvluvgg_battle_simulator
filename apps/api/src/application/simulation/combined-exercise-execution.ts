import {
  buildSharedBattleDefinitions,
  DEFAULT_SIMULATION_EXECUTION_LIMITS,
  runBattleToCompletion,
  toExecutionApplicationError,
  type BattleExecutionDependencies,
  type CompletedBattleRun,
} from "./battle-execution.js";
import { toDomainFormationInput } from "./formation-input-mapper.js";
import {
  buildFormationSequence,
  collectFormationReferences,
} from "./formation-sequence-builder.js";
import type { SimulateCombinedExerciseCommand } from "./simulate-combined-exercise-command.js";
import { runCombinedExercisePreflight } from "./simulation-preflight-validator.js";
import type { SimulationExecutionContext } from "./simulation-execution-context.js";
import { createCombinedExerciseBattle } from "../../domain/battle/lifecycle/battle.js";
import {
  createBattleUnitsFromParty,
  type BattleUnit,
} from "../../domain/battle/model/battle-unit.js";
import type { EncounterDefinition } from "../../domain/catalog/definitions/encounter-definition.js";
import { resolveCombinedExerciseReappearanceMultipliers } from "../../domain/formation/combined-exercise-formation-policy.js";
import { createBattleParty } from "../../domain/formation/formation-factory.js";
import type {
  BattleCatalog,
  BattleCatalogSnapshot,
  EncounterCatalog,
} from "../../domain/ports/battle-catalog.js";
import { createBattleUnitId, type BattleId, type BattleUnitId } from "../../domain/shared/ids.js";

/** 他のモードの依存に、固定編成を引くPortを加えたもの。 */
export interface CombinedExerciseExecutionDependencies extends BattleExecutionDependencies {
  readonly battleCatalog: BattleCatalog & EncounterCatalog;
}

/** 完了した複合戦術演習から、結果組み立て（Assembler）が必要とするものを取り出した形。 */
export interface ExecutedCombinedExercise extends CompletedBattleRun {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  readonly bossBattleUnitId: BattleUnitId;
  /** R-CEX-02 #1: 味方の参加枠ごとの登場回数（1～3）。 */
  readonly appearanceNumbers: ReadonlyMap<BattleUnitId, number>;
}

/**
 * 固定編成の敵を、`units`の並び順に番号を振って生成する。強化とメモリーは持たない
 * （R-CEX-01 #4・#6）。同じユニット定義を複数置けるため、1編成内の重複を拒否する
 * 味方の生成（`buildFormationSequence`）とは経路を分ける。
 */
function buildEncounterUnits(
  encounter: EncounterDefinition,
  snapshot: BattleCatalogSnapshot,
): readonly BattleUnit[] {
  const formation = toDomainFormationInput({ slots: encounter.units, memoryDefinitionIds: [] });
  const party = createBattleParty(
    "ENEMY",
    formation,
    encounter.units.map((_, index) => createBattleUnitId(`enemy:${index + 1}`)),
    snapshot.units,
    snapshot.memories,
    "encounter",
  );
  return createBattleUnitsFromParty(party, snapshot.units);
}

/**
 * `09_アプリケーション設計.md`「SimulateCombinedExerciseUseCase」の実行本体: 固定編成と
 * Catalogスナップショットの取得 → 参照検証 → 味方の編成ごとと敵の`FormationFactory` →
 * `createCombinedExerciseBattle` → 完了までの実行。
 *
 * Command検証（`validateCombinedExerciseCommandShape`）は呼び出し側の責務とする — 違反時は
 * Catalogへ一切アクセスせずに返す必要があるためである。
 */
export function executeCombinedExerciseToCompletion(
  command: SimulateCombinedExerciseCommand,
  context: SimulationExecutionContext,
  dependencies: CombinedExerciseExecutionDependencies,
): ExecutedCombinedExercise {
  const found = dependencies.battleCatalog.findEncounter(command.encounterId);
  const references = collectFormationReferences(command.allyFormations);
  const enemyDefinitionIds = found?.units.map((unit) => unit.unitDefinitionId) ?? [];
  const snapshot = dependencies.battleCatalog.loadSnapshot(
    [...references.unitDefinitionIds, ...enemyDefinitionIds],
    references.memoryDefinitionIds,
  );
  const executionLimits = dependencies.executionLimits ?? DEFAULT_SIMULATION_EXECUTION_LIMITS;

  const encounter = runCombinedExercisePreflight(command, found, snapshot);

  try {
    const ally = buildFormationSequence(
      "ALLY",
      command.allyFormations,
      snapshot,
      "allyFormations",
      resolveCombinedExerciseReappearanceMultipliers,
    );
    const enemyUnits = buildEncounterUnits(encounter, snapshot);
    const bossBattleUnitId =
      enemyUnits[encounter.units.findIndex((unit) => unit.boss)]!.battleUnitId;

    const battle = createCombinedExerciseBattle({
      battleId: dependencies.battleIdGenerator.next(),
      allyFormations: ally.units,
      enemyUnits,
      bossUnitId: bossBattleUnitId,
      definitions: buildSharedBattleDefinitions(
        snapshot,
        executionLimits,
        dependencies.candidateDiagnostics,
      ),
      allyMemories: ally.memories,
      ...(dependencies.triggerIndexBuilder === undefined
        ? {}
        : { buildTriggerIndex: dependencies.triggerIndexBuilder }),
    });
    const ran = runBattleToCompletion(battle, context, dependencies, executionLimits);

    return {
      battleId: battle.battleId,
      catalogRevision: snapshot.catalogRevision,
      ...ran,
      bossBattleUnitId,
      appearanceNumbers: ally.appearanceNumbers,
    };
  } catch (error) {
    throw toExecutionApplicationError(error);
  }
}
