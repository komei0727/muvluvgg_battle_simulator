import type {
  MemoryAcquisition,
  UnitAcquisition,
} from "../../domain/catalog/definitions/acquisition.js";
import type {
  Attribute,
  PositionRow,
  Role,
  UnitType,
} from "../../domain/catalog/definitions/catalog-enums.js";
import type {
  MemoryDefinitionId,
  UnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type { EncounterDefinition } from "../../domain/catalog/definitions/encounter-definition.js";
import type { MemoryDefinition } from "../../domain/catalog/definitions/memory-definition.js";
import type {
  UnitCategory,
  UnitDefinition,
} from "../../domain/catalog/definitions/unit-definition.js";
import {
  buildGearEffects,
  gearEffectsFingerprint,
  type BattleSimulationGearEffect,
} from "./gear-effect-catalog.js";
import {
  buildEffectSummaries,
  buildSkillSummaries,
  type BattleSimulationEffectSummary,
  type BattleSimulationSkillSummary,
} from "./skill-effect-summary.js";
import type {
  BattleCatalogDirectory,
  BattleCatalogDirectorySnapshot,
} from "../../domain/ports/battle-catalog-directory.js";
import { deepFreeze } from "../../domain/shared/deep-freeze.js";

export interface BattleSimulationUnitSummary {
  readonly unitDefinitionId: UnitDefinitionId;
  readonly displayName: string;
  readonly characterName: string;
  /** R-TEX-11 #1: クライアントが編成プールを分けるための区分。 */
  readonly category: UnitCategory;
  /** R-TEX-11 #4: 開催中バッジ用の表示情報。EXERCISE_ENEMYのときだけ存在する。 */
  readonly exerciseActive?: boolean;
  readonly attribute: Attribute;
  /** R-ATR-03: サブ属性を持つユニットにだけ存在する。 */
  readonly subAttribute?: Attribute;
  readonly unitType: UnitType;
  readonly role: Role;
  readonly positionAptitudes: readonly PositionRow[];
  /** 所属を持つユニットにだけ存在する。 */
  readonly affiliations?: readonly string[];
  /** 所持できるユニット（`PLAYABLE`）にだけ存在する。 */
  readonly acquisition?: UnitAcquisition;
}

export interface BattleSimulationMemorySummary {
  readonly memoryDefinitionId: MemoryDefinitionId;
  readonly displayName: string;
  readonly acquisition?: MemoryAcquisition;
}

/**
 * Catalog一覧の射影（レスポンスに何を載せるか）の版。射影を変えたら上げる。
 * Catalogファイルが同じでも射影が変わればレスポンス本文が変わるため、ETagの
 * 導出元に含めないと、旧本文を持つクライアントへ304を返し続ける
 * （`10_API設計.md`「ETag」）。
 */
export const CATALOG_PROJECTION_VERSION = 7;

export interface BattleSimulationCatalogResult {
  readonly catalogRevision: string;
  readonly units: readonly BattleSimulationUnitSummary[];
  readonly memories: readonly BattleSimulationMemorySummary[];
  /** R-ENH-04 #3のギア効果表。クライアントが表を持たずに上昇値を表示するために公開する。 */
  readonly gearEffects: readonly BattleSimulationGearEffect[];
  /** 戦闘ログの`skillDefinitionId`を表示名へ読み替えるための全Skillの要約。 */
  readonly skills: readonly BattleSimulationSkillSummary[];
  /** 戦闘ログの`effectActionDefinitionId`を表示名へ読み替えるための全EffectActionの要約。 */
  readonly effects: readonly BattleSimulationEffectSummary[];
  /** 複合戦術演習の固定編成（R-CEX-01）。開催中でないものも含む。 */
  readonly combinedExerciseEncounters: readonly EncounterDefinition[];
  /**
   * このread model全体の版。ETagの導出元であり、Catalogファイル由来の
   * `catalogRevision`とコード定数由来の効果表fingerprintの両方を含む
   * （`10_API設計.md`「ETag」。効果表だけを変えたデプロイでもETagが変わる）。
   */
  readonly representationRevision: string;
}

export interface GetBattleSimulationCatalogUseCaseDependencies {
  readonly battleCatalogDirectory: BattleCatalogDirectory;
}

function projectUnit(unit: UnitDefinition): BattleSimulationUnitSummary {
  return {
    unitDefinitionId: unit.unitDefinitionId,
    displayName: unit.metadata.displayName,
    characterName: unit.metadata.characterName,
    category: unit.category,
    ...(unit.exerciseActive === undefined ? {} : { exerciseActive: unit.exerciseActive }),
    attribute: unit.attribute,
    ...(unit.subAttribute === undefined ? {} : { subAttribute: unit.subAttribute }),
    unitType: unit.unitType,
    role: unit.role,
    positionAptitudes: unit.positionAptitudes,
    ...(unit.metadata.affiliations.length === 0
      ? {}
      : { affiliations: unit.metadata.affiliations }),
    ...(unit.metadata.acquisition === undefined ? {} : { acquisition: unit.metadata.acquisition }),
  };
}

function projectMemory(memory: MemoryDefinition): BattleSimulationMemorySummary {
  return {
    memoryDefinitionId: memory.memoryDefinitionId,
    displayName: memory.metadata.displayName,
    ...(memory.metadata.acquisition === undefined
      ? {}
      : { acquisition: memory.metadata.acquisition }),
  };
}

function buildResult(snapshot: BattleCatalogDirectorySnapshot): BattleSimulationCatalogResult {
  const units = [...snapshot.units.values()]
    .map(projectUnit)
    .sort((a, b) => a.unitDefinitionId.localeCompare(b.unitDefinitionId));

  const memories = [...snapshot.memories.values()]
    .map(projectMemory)
    .sort((a, b) => a.memoryDefinitionId.localeCompare(b.memoryDefinitionId));

  const gearEffects = buildGearEffects();
  const skills = buildSkillSummaries(snapshot.skills.values(), snapshot.units.values());
  const effects = buildEffectSummaries(snapshot.effectActions.values());
  const combinedExerciseEncounters = [...snapshot.encounters.values()].sort((a, b) =>
    a.encounterId.localeCompare(b.encounterId),
  );

  return deepFreeze({
    catalogRevision: snapshot.catalogRevision,
    units,
    memories,
    gearEffects,
    skills,
    effects,
    combinedExerciseEncounters,
    representationRevision: `${snapshot.catalogRevision}+gear.${gearEffectsFingerprint(gearEffects)}+projection.${String(CATALOG_PROJECTION_VERSION)}`,
  });
}

/**
 * `09_アプリケーション設計.md` の `GetBattleSimulationCatalogUseCase`:
 * `BattleCatalogDirectory`から取得した検証済みスナップショットを表示用へ
 * projectionする。Skill、EffectAction、Formula、Condition、triggeredEffects
 * の完全定義はResultへ公開しない。Skill・EffectActionは戦闘ログの定義IDを
 * 表示名へ読み替える分類項目だけを要約として公開する（`skill-effect-summary.ts`）。
 *
 * `11_インフラストラクチャ設計.md`「Catalog一覧read modelを起動時に1回だけ
 * 構築する」: `loadSnapshot`とprojectionはコンストラクタで1回だけ実行し、
 * `execute()`は同じResultをそのまま返す。全呼び出しが同じResultインスタンスを
 * 共有するため、`deepFreeze`でResultグラフ全体（`units`/`memories`配列と
 * 各summary）を実行時にも不変化し、一呼び出し側の変更が以後の`execute()`
 * 結果へ漏れ出さないようにする。
 */
export class GetBattleSimulationCatalogUseCase {
  private readonly result: BattleSimulationCatalogResult;

  constructor(dependencies: GetBattleSimulationCatalogUseCaseDependencies) {
    const snapshot = dependencies.battleCatalogDirectory.loadSnapshot();
    this.result = buildResult(snapshot);
  }

  execute(): BattleSimulationCatalogResult {
    return this.result;
  }
}
