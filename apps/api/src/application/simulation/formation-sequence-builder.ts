import { resolveFormationMemories } from "./battle-execution.js";
import { toDomainFormationInput } from "./formation-input-mapper.js";
import type { FormationInput } from "./simulate-battle-command.js";
import type {
  TotalWarSideFormationMemories,
  TotalWarSideFormationUnits,
} from "../../domain/battle/lifecycle/battle.js";
import { createBattleUnitsFromParty } from "../../domain/battle/model/battle-unit.js";
import type { FormationInput as DomainFormationInput } from "../../domain/battle/model/formation-input.js";
import { createBattleParty } from "../../domain/formation/formation-factory.js";
import {
  countAppearances,
  validateTotalWarFormations,
} from "../../domain/formation/total-war-formation-policy.js";
import type {
  MemoryDefinitionId,
  UnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type { BattleCatalogSnapshot } from "../../domain/ports/battle-catalog.js";
import { createBattleUnitId, type BattleUnitId } from "../../domain/shared/ids.js";
import type { Side } from "../../domain/shared/side.js";

/** 出撃順の編成列1つ分から作った、集約へ渡すユニットとメモリー。 */
export interface FormationSequence {
  readonly units: TotalWarSideFormationUnits;
  readonly memories: TotalWarSideFormationMemories;
  /** R-TWR-02 #1・R-CEX-02 #1: 参加枠ごとの登場回数（1から）。2以上が再登場ユニット。 */
  readonly appearanceNumbers: ReadonlyMap<BattleUnitId, number>;
}

/** 編成列が参照するユニットとメモリーのID（重複を除く）。 */
export function collectFormationReferences(formations: readonly FormationInput[]): {
  readonly unitDefinitionIds: UnitDefinitionId[];
  readonly memoryDefinitionIds: MemoryDefinitionId[];
} {
  const unitDefinitionIds = new Set<UnitDefinitionId>();
  const memoryDefinitionIds = new Set<MemoryDefinitionId>();
  for (const formation of formations) {
    formation.slots.forEach((slot) => unitDefinitionIds.add(slot.unitDefinitionId));
    formation.memoryDefinitionIds.forEach((id) => memoryDefinitionIds.add(id));
  }
  return {
    unitDefinitionIds: [...unitDefinitionIds],
    memoryDefinitionIds: [...memoryDefinitionIds],
  };
}

/**
 * 1陣営の全編成を出撃順に生成する。`BattleUnitId`は陣営内で全編成を通した通し番号にする
 * （`09_アプリケーション設計.md`「編成の生成」）。再登場の係数はモードごとに異なる
 * （R-TWR-02 #2・R-CEX-02 #2）ため、決め方を`multipliersOf`で受け取る。
 */
export function buildFormationSequence(
  side: Side,
  formations: readonly FormationInput[],
  snapshot: BattleCatalogSnapshot,
  path: string,
  multipliersOf: (formations: readonly DomainFormationInput[]) => readonly (readonly number[])[],
): FormationSequence {
  const prefix = side === "ALLY" ? "ally" : "enemy";
  const domainFormations = formations.map(toDomainFormationInput);
  // Command検証と同じ規則（R-TWR-01・R-CEX-01）を、集約を作る直前の不変条件としてDomainで通す。
  validateTotalWarFormations(domainFormations, new Set(snapshot.memories.keys()), path);
  const multipliers = multipliersOf(domainFormations);
  const appearances = countAppearances(domainFormations);

  let nextNumber = 1;
  const appearanceNumbers = new Map<BattleUnitId, number>();
  const units = domainFormations.map((formation, formationIndex) => {
    const battleUnitIds = formation.slots.map(() =>
      createBattleUnitId(`${prefix}:${nextNumber++}`),
    );
    battleUnitIds.forEach((battleUnitId, slotIndex) => {
      appearanceNumbers.set(battleUnitId, appearances[formationIndex]![slotIndex]!);
    });
    const party = createBattleParty(
      side,
      formation,
      battleUnitIds,
      snapshot.units,
      snapshot.memories,
      `${path}[${formationIndex}]`,
      multipliers[formationIndex],
    );
    return createBattleUnitsFromParty(party, snapshot.units);
  });
  const memories = formations.map((formation, formationIndex) =>
    resolveFormationMemories(
      formation.memoryDefinitionIds,
      snapshot.memories,
      `${path}[${formationIndex}]`,
    ),
  );

  return { units, memories, appearanceNumbers };
}
