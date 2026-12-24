import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { BattleUnit } from "../model/battle-unit.js";

/**
 * 同じ盤面を読む一連の照合が共有する、ユニットIDからの検索表（決定B19）。最初に引いた時点で
 * 一度だけ作る。更新・失効を反映した後の照合には、その時点の盤面から作り直して渡すこと。
 */
export interface UnitBoard {
  readonly units: readonly BattleUnit[];
  readonly byId: ReadonlyMap<BattleUnitId, BattleUnit>;
}

export function createUnitBoard(units: readonly BattleUnit[]): UnitBoard {
  let byId: ReadonlyMap<BattleUnitId, BattleUnit> | undefined;
  return {
    units,
    get byId() {
      return (byId ??= new Map(units.map((unit) => [unit.battleUnitId, unit] as const)));
    },
  };
}

/** 照合索引が指す所有者。戦闘不能でも盤面には残るため、居なければ索引と盤面が食い違っている。 */
export function requireEntryOwner(board: UnitBoard, ownerUnitId: BattleUnitId): BattleUnit {
  const owner = board.byId.get(ownerUnitId);
  if (owner === undefined) {
    throw new DomainValidationError(
      "units",
      `battleUnitId "${ownerUnitId}" is indexed for trigger matching but absent from the board`,
    );
  }
  return owner;
}
