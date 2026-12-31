import { GetBattleSimulationCatalogUseCase } from "../../application/catalog/get-battle-simulation-catalog-use-case.js";
import type { SimulateBattleCommand } from "../../application/simulation/simulate-battle-command.js";
import type { SimulateTacticalExerciseCommand } from "../../application/simulation/simulate-tactical-exercise-command.js";
import type { SimulateBattleResult } from "../../application/simulation/simulation-result-assembler.js";
import type { SimulationExecutionLimits } from "../../application/simulation/battle-execution.js";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import { SimulateTacticalExerciseUseCase } from "../../application/simulation/simulate-tactical-exercise-use-case.js";
import {
  createMemoryDefinitionId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import type { RandomSource } from "../../domain/ports/random-source.js";
import type { RandomSourceFactory } from "../../domain/ports/random-source-factory.js";
import {
  loadBattleCatalogDirectory,
  loadCatalogFromDirectory,
} from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  requireFullObservation,
  type FullObservationBattleResult,
  type FullObservationExerciseResult,
} from "./run-scenario.js";
import { ManualClock } from "../clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../id/fixed-battle-id-generator.js";

/** 枯渇しない決定的RandomSource（常に同じ値を返す）。完走の決定化にのみ使う。 */
class ConstantRandomSourceFactory implements RandomSourceFactory {
  private readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
  create(): RandomSource {
    const value = this.value;
    return { next: () => value };
  }
}

/**
 * 通常戦闘で編成可能な production Unit（`PLAYABLE`）の定義IDを全件返す。
 * R-TEX-11: `EXERCISE_ENEMY`は通常戦闘へ編成できないため、通常戦闘を完走させる
 * golden・監査・doc-schema層はこの一覧を使う。
 */
export function allProductionUnitIds(catalogDir: string): readonly string[] {
  return allProductionUnitIdsByCategory(catalogDir, "PLAYABLE");
}

/** 戦術演習の敵としてだけ編成できる production Unit（`EXERCISE_ENEMY`）の定義ID全件。 */
export function allExerciseEnemyProductionUnitIds(catalogDir: string): readonly string[] {
  return allProductionUnitIdsByCategory(catalogDir, "EXERCISE_ENEMY");
}

/** production Memoryの定義ID全件（sort済み）。 */
export function allProductionMemoryIds(catalogDir: string): readonly string[] {
  const directory = loadBattleCatalogDirectory(catalogDir);
  const result = new GetBattleSimulationCatalogUseCase({
    battleCatalogDirectory: directory,
  }).execute();
  return result.memories.map((memory) => String(memory.memoryDefinitionId)).sort();
}

function allProductionUnitIdsByCategory(catalogDir: string, category: string): readonly string[] {
  const directory = loadBattleCatalogDirectory(catalogDir);
  const result = new GetBattleSimulationCatalogUseCase({
    battleCatalogDirectory: directory,
  }).execute();
  return result.units
    .filter((unit) => unit.category === category)
    .map((unit) => String(unit.unitDefinitionId))
    .sort();
}

export interface ProductionBattleOptions {
  readonly turnLimit?: number;
  readonly randomValue?: number;
  /**
   * 乱数源そのものを差し替える。指定した場合は`randomValue`より優先する。
   * constant sourceでは踏めない「乱数値が実際に散る経路」を決定的に再現する用途。
   */
  readonly randomSourceFactory?: RandomSourceFactory;
  readonly battleId?: string;
  readonly logLevel?: SimulateBattleCommand["logLevel"];
  /**
   * `11_インフラストラクチャ設計.md`「SimulationExecutionGuard」の上限。負荷試験が
   * 「production Catalogが実際に必要とする最小の上限」を二分探索するために上書きする。
   */
  readonly executionLimits?: SimulationExecutionLimits;
}

/**
 * 戦闘に使うCatalog。ディレクトリを渡すと1戦ごとに読み込む。多数の戦闘を続けて走らせる
 * スイートは、読み込み済みのCatalogを渡して全戦闘で共有する（戦闘はCatalogを書き換えない）。
 */
export type ProductionCatalogSource = string | BattleCatalog;

function resolveCatalog(source: ProductionCatalogSource): BattleCatalog {
  return typeof source === "string" ? loadCatalogFromDirectory(source) : source;
}

/** 明示指定があればそれを、無ければ完走を決定化するconstant sourceを使う。 */
function resolveRandomSourceFactory(
  options: Pick<ProductionBattleOptions, "randomValue" | "randomSourceFactory">,
): RandomSourceFactory {
  return options.randomSourceFactory ?? new ConstantRandomSourceFactory(options.randomValue ?? 0.5);
}

/**
 * 実 `catalog/` をロードし、指定Unitを味方・敵に据えた1対1戦闘を実Formation/Battle/
 * Observationで完走させる（`kei-jackknife-...` テストの前段を汎用化）。乱数はconstant
 * sourceで決定化し、turnLimitで必ず停止する。golden battle 回帰層の実行部。
 */
export function runProductionUnitBattle(
  catalogDir: string,
  unitDefinitionId: string,
  options: ProductionBattleOptions = {},
): FullObservationBattleResult {
  const battleCatalog = loadCatalogFromDirectory(catalogDir);
  const slot = {
    unitDefinitionId: createUnitDefinitionId(unitDefinitionId),
    position: { column: 0 as const, row: "FRONT" as const },
  };
  const command: SimulateBattleCommand = {
    allyFormation: { slots: [slot], memoryDefinitionIds: [] },
    enemyFormation: { slots: [slot], memoryDefinitionIds: [] },
    turnLimit: options.turnLimit ?? 5,
    logLevel: options.logLevel ?? "DETAILED",
  };
  const useCase = new SimulateBattleUseCase({
    battleCatalog,
    battleIdGenerator: new FixedBattleIdGenerator([options.battleId ?? "B_GOLDEN"]),
    randomSourceFactory: resolveRandomSourceFactory(options),
    clock: new ManualClock(0),
  });
  return requireFullObservation(
    useCase.execute(command, {
      requestId: "golden-battle",
      deadlineEpochMs: Number.MAX_SAFE_INTEGER,
    }),
  );
}

type PartyPosition = SimulateBattleCommand["allyFormation"]["slots"][number]["position"];

/** 6スロット（前列3・後列3）を左から詰めて割り当てる。`positions`があればその配置に従う。 */
function partySlots(
  unitDefinitionIds: readonly string[],
  memoryDefinitionIds: readonly string[] = [],
  positions: readonly PartyPosition[] = [],
): SimulateBattleCommand["allyFormation"] {
  const columns = [0, 1, 2] as const;
  return {
    slots: unitDefinitionIds.map((id, index) => ({
      unitDefinitionId: createUnitDefinitionId(id),
      position: positions[index] ?? {
        column: columns[index % 3]!,
        row: index < 3 ? ("FRONT" as const) : ("REAR" as const),
      },
    })),
    memoryDefinitionIds: memoryDefinitionIds.map((id) => createMemoryDefinitionId(id)),
  };
}

/**
 * 異なる production ユニットを混成した編成同士の実戦闘。1対1ミラー戦
 * （{@link runProductionUnitBattle}）では現れない「別ユニットの定義同士が同じ盤面で
 * 噛み合うか」を通す層。行適性（`positionAptitudes`）は配置制限ではなく統計ペナルティ
 * （R-STA-01）なので、任意の組み合わせを任意の位置へ置ける。
 */
export function runProductionPartyBattle(
  catalogSource: ProductionCatalogSource,
  parties: {
    readonly ally: readonly string[];
    readonly enemy: readonly string[];
    /** 味方編成に指定するMemory（API指定順）。省略時はなし。 */
    readonly allyMemories?: readonly string[];
    /** 味方の配置（`ally`と同じ順）。編成は5体までなので、詰め方だけでは後列右を使えない。 */
    readonly allyPositions?: readonly PartyPosition[];
  },
  options: ProductionBattleOptions = {},
): FullObservationBattleResult {
  const battleCatalog = resolveCatalog(catalogSource);
  const command: SimulateBattleCommand = {
    allyFormation: partySlots(parties.ally, parties.allyMemories, parties.allyPositions),
    enemyFormation: partySlots(parties.enemy),
    turnLimit: options.turnLimit ?? 5,
    logLevel: options.logLevel ?? "DETAILED",
  };
  const useCase = new SimulateBattleUseCase({
    battleCatalog,
    battleIdGenerator: new FixedBattleIdGenerator([options.battleId ?? "B_GOLDEN_PARTY"]),
    randomSourceFactory: resolveRandomSourceFactory(options),
    clock: new ManualClock(0),
  });
  return requireFullObservation(
    useCase.execute(command, {
      requestId: "golden-party-battle",
      deadlineEpochMs: Number.MAX_SAFE_INTEGER,
    }),
  );
}

/**
 * 実 `catalog/` 上で戦術演習（`TACTICAL_EXERCISE`）を完走させる。味方は
 * {@link runProductionPartyBattle} と同じ詰め方の混成パーティ、敵は演習ユニット1体
 * （R-TEX-01 #3）。演習ユニット追加ごとの golden 回帰層の実行部。
 */
export function runProductionExerciseBattle(
  catalogSource: ProductionCatalogSource,
  matchup: {
    readonly ally: readonly string[];
    readonly enemyUnitDefinitionId: string;
    /** 味方編成に指定するMemory（API指定順）。省略時はなし。 */
    readonly allyMemories?: readonly string[];
  },
  options: Pick<
    ProductionBattleOptions,
    "randomValue" | "randomSourceFactory" | "battleId" | "logLevel"
  > = {},
): FullObservationExerciseResult {
  const battleCatalog = resolveCatalog(catalogSource);
  const command: SimulateTacticalExerciseCommand = {
    allyFormation: partySlots(matchup.ally, matchup.allyMemories),
    enemyFormation: {
      slots: [
        {
          unitDefinitionId: createUnitDefinitionId(matchup.enemyUnitDefinitionId),
          position: { column: 0 as const, row: "FRONT" as const },
        },
      ],
      memoryDefinitionIds: [],
    },
    logLevel: options.logLevel ?? "DETAILED",
  };
  const useCase = new SimulateTacticalExerciseUseCase({
    battleCatalog,
    battleIdGenerator: new FixedBattleIdGenerator([options.battleId ?? "B_GOLDEN_TEX"]),
    randomSourceFactory: resolveRandomSourceFactory(options),
    clock: new ManualClock(0),
  });
  return requireFullObservation(
    useCase.execute(command, {
      requestId: "golden-exercise-battle",
      deadlineEpochMs: Number.MAX_SAFE_INTEGER,
    }),
  );
}

/**
 * Catalogを一度だけロードし、同じ定義グラフで戦闘を繰り返し実行するrunnerを返す
 * （`11_インフラストラクチャ設計.md`「Workerごとにcatalogを一度だけ読み込む」に整合。
 * 負荷・耐久テストで1戦あたりコストからcatalogロードを除外するため）。
 */
export function createProductionBattleRunner(
  catalogDir: string,
  unitDefinitionId: string,
  options: ProductionBattleOptions = {},
): (battleId: string) => SimulateBattleResult {
  return createProductionFormationBattleRunner(
    catalogDir,
    { ally: [unitDefinitionId], enemy: [unitDefinitionId] },
    options,
  );
}

/**
 * {@link createProductionBattleRunner}の任意編成版。`11_インフラストラクチャ設計.md`
 * 「負荷試験で99ターン・DETAILEDの上限シナリオを測定する」が要求する5対5の
 * 最大規模シナリオを、catalogロードを含めずに反復実行するために使う。
 */
export function createProductionFormationBattleRunner(
  catalogDir: string,
  parties: {
    readonly ally: readonly string[];
    readonly enemy: readonly string[];
    /** 各陣営の編成に指定するMemory（API指定順）。省略時はなし。 */
    readonly allyMemories?: readonly string[];
    readonly enemyMemories?: readonly string[];
  },
  options: ProductionBattleOptions = {},
): (battleId: string) => SimulateBattleResult {
  const battleCatalog = loadCatalogFromDirectory(catalogDir);
  const command: SimulateBattleCommand = {
    allyFormation: partySlots(parties.ally, parties.allyMemories),
    enemyFormation: partySlots(parties.enemy, parties.enemyMemories),
    turnLimit: options.turnLimit ?? 5,
    logLevel: options.logLevel ?? "DETAILED",
  };
  const randomSourceFactory = resolveRandomSourceFactory(options);
  const clock = new ManualClock(0);
  return (battleId: string): FullObservationBattleResult => {
    const useCase = new SimulateBattleUseCase({
      battleCatalog,
      battleIdGenerator: new FixedBattleIdGenerator([battleId]),
      randomSourceFactory,
      clock,
      ...(options.executionLimits !== undefined
        ? { executionLimits: options.executionLimits }
        : {}),
    });
    return requireFullObservation(
      useCase.execute(command, {
        requestId: `soak-${battleId}`,
        deadlineEpochMs: Number.MAX_SAFE_INTEGER,
      }),
    );
  };
}
