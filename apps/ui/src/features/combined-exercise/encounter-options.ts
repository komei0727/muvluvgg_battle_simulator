// docs/ui-design/01_UI要求・画面設計.md §5.12「敵の固定編成」。
import type {
  BattleSimulationCatalogResponse,
  CatalogEncounter,
} from "../../shared/api/api-contract.js";

/** 選択欄の並び。開催中を先に置き、その中と開催が終わったものの中は一覧の順を保つ。 */
export function selectEncounterOptions(
  catalog: BattleSimulationCatalogResponse,
): readonly CatalogEncounter[] {
  const encounters = catalog.combinedExerciseEncounters ?? [];
  return [
    ...encounters.filter((encounter) => encounter.active),
    ...encounters.filter((encounter) => !encounter.active),
  ];
}

/** 利用者が選んでいないときの固定編成。開催中の先頭、無ければ並びの先頭になる。 */
export function selectDefaultEncounterId(
  catalog: BattleSimulationCatalogResponse,
): string | undefined {
  return selectEncounterOptions(catalog)[0]?.encounterId;
}

export function findEncounter(
  catalog: BattleSimulationCatalogResponse,
  encounterId: string | undefined,
): CatalogEncounter | undefined {
  return catalog.combinedExerciseEncounters?.find(
    (encounter) => encounter.encounterId === encounterId,
  );
}
