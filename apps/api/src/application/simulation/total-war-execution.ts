import {
  buildSharedBattleDefinitions,
  DEFAULT_SIMULATION_EXECUTION_LIMITS,
  runBattleToCompletion,
  toExecutionApplicationError,
  type BattleExecutionDependencies,
  type CompletedBattleRun,
} from "./battle-execution.js";
import {
  buildFormationSequence,
  collectFormationReferences,
  type FormationSequence,
} from "./formation-sequence-builder.js";
import type { FormationInput } from "./simulate-battle-command.js";
import {
  TOTAL_WAR_TURN_LIMIT,
  type SimulateTotalWarCommand,
} from "./simulate-total-war-command.js";
import { runTotalWarPreflight } from "./simulation-preflight-validator.js";
import type { SimulationExecutionContext } from "./simulation-execution-context.js";
import { createTotalWarBattle } from "../../domain/battle/lifecycle/battle.js";
import { createTurnLimit } from "../../domain/battle/model/turn-limit.js";
import { resolveReappearanceMultipliers } from "../../domain/formation/total-war-formation-policy.js";
import type { BattleId, BattleUnitId } from "../../domain/shared/ids.js";
import type { Side } from "../../domain/shared/side.js";

/** 完了した総力戦から、結果組み立て（Assembler）が必要とするものを取り出した形。 */
export interface ExecutedTotalWar extends CompletedBattleRun {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  /** R-TWR-02: 再登場ユニットとして基礎値補正を掛けた参加枠。 */
  readonly reappearanceBattleUnitIds: ReadonlySet<BattleUnitId>;
}

/** R-TWR-02 #1: 登場回数が2以上の参加枠。 */
function reappearingUnits(sequence: FormationSequence): readonly BattleUnitId[] {
  return [...sequence.appearanceNumbers].flatMap(([battleUnitId, appearanceNumber]) =>
    appearanceNumber > 1 ? [battleUnitId] : [],
  );
}

/**
 * `09_アプリケーション設計.md`「SimulateTotalWarUseCase」の実行本体: Catalogスナップショット
 * 取得 → 全編成分の参照検証 → 編成ごとの`FormationFactory` → `createTotalWarBattle` →
 * 完了までの実行。実行ループ・期限・実行保護の分類は他のモードと共有する。
 *
 * Command検証（`validateTotalWarCommandShape`）は呼び出し側の責務とする — 違反時は
 * Catalogへ一切アクセスせずに返す必要があるためである。
 */
export function executeTotalWarToCompletion(
  command: SimulateTotalWarCommand,
  context: SimulationExecutionContext,
  dependencies: BattleExecutionDependencies,
): ExecutedTotalWar {
  const { unitDefinitionIds, memoryDefinitionIds } = collectFormationReferences([
    ...command.allyFormations,
    ...command.enemyFormations,
  ]);
  const snapshot = dependencies.battleCatalog.loadSnapshot(unitDefinitionIds, memoryDefinitionIds);
  const executionLimits = dependencies.executionLimits ?? DEFAULT_SIMULATION_EXECUTION_LIMITS;

  runTotalWarPreflight(command, snapshot);

  try {
    const sequenceOf = (side: Side, formations: readonly FormationInput[], path: string) =>
      buildFormationSequence(side, formations, snapshot, path, resolveReappearanceMultipliers);
    const ally = sequenceOf("ALLY", command.allyFormations, "allyFormations");
    const enemy = sequenceOf("ENEMY", command.enemyFormations, "enemyFormations");

    const battle = createTotalWarBattle(
      dependencies.battleIdGenerator.next(),
      { ALLY: ally.units, ENEMY: enemy.units },
      createTurnLimit(TOTAL_WAR_TURN_LIMIT),
      buildSharedBattleDefinitions(snapshot, executionLimits, dependencies.candidateDiagnostics),
      { ALLY: ally.memories, ENEMY: enemy.memories },
      dependencies.triggerIndexBuilder,
    );
    const ran = runBattleToCompletion(battle, context, dependencies, executionLimits);

    return {
      battleId: battle.battleId,
      catalogRevision: snapshot.catalogRevision,
      ...ran,
      reappearanceBattleUnitIds: new Set([...reappearingUnits(ally), ...reappearingUnits(enemy)]),
    };
  } catch (error) {
    throw toExecutionApplicationError(error);
  }
}
