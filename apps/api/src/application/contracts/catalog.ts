/**
 * `10_API設計.md`の外部JSON契約と同じ形の、ブランド型を含まないプレーンな型群。
 * Presentation層（Fastify JSON Schema・ルートハンドラ）はこのファイルだけを
 * importすればよく、domain層のbranded typeへ直接触れずに済む
 * （`no-restricted-imports`によるpresentation→domain遮断を維持するため）。
 *
 * ここに定義する型はワイヤーフォーマットの正本であり、値の生成ロジックは
 * 持たない。DTO↔Command / Result↔Responseの変換は
 * `simulate-battle-request-mapper.ts` / `simulate-battle-response-mapper.ts`
 * が担う。
 *
 * Catalog応答の外部契約型を持つ。
 */

/** `10_API設計.md`「CatalogAcquisition」。ユニットの実装日と入手区分。 */
export interface CatalogUnitAcquisitionResponseBody {
  readonly releasedOn: string;
  readonly kind: string;
}

/** `10_API設計.md`「CatalogAcquisition」。メモリーの実装日と入手区分。 */
export interface CatalogMemoryAcquisitionResponseBody {
  readonly releasedOn: string;
  readonly kind: string;
  readonly paid: boolean;
  readonly requiredAffection?: {
    readonly unitDefinitionId?: string;
    readonly affiliationId?: string;
    readonly level: number;
  };
}

/** `10_API設計.md`「CatalogUnitSummaryResponse」。 */
export interface CatalogUnitSummaryResponseBody {
  readonly unitDefinitionId: string;
  readonly displayName: string;
  readonly characterName: string;
  /** R-TEX-11 #1: 編成プールの区分（`PLAYABLE`/`EXERCISE_ENEMY`/`COMBINED_EXERCISE_ENEMY`）。 */
  readonly category: string;
  /** R-TEX-11 #4: 開催中バッジ用の表示情報。EXERCISE_ENEMYのときだけ存在する。 */
  readonly exerciseActive?: boolean;
  readonly attribute: string;
  /** R-ATR-03: サブ属性を持つユニットにだけ存在する。 */
  readonly subAttribute?: string;
  readonly unitType: string;
  readonly role: string;
  readonly positionAptitudes: readonly string[];
  /** 所属を持つユニットにだけ存在する。 */
  readonly affiliations?: readonly string[];
  /** 所持できるユニット（`PLAYABLE`）にだけ存在する。 */
  readonly acquisition?: CatalogUnitAcquisitionResponseBody;
}

/** `10_API設計.md`「CatalogMemorySummaryResponse」。 */
export interface CatalogMemorySummaryResponseBody {
  readonly memoryDefinitionId: string;
  readonly displayName: string;
  readonly acquisition?: CatalogMemoryAcquisitionResponseBody;
}

/** `10_API設計.md`「CatalogGearEffectValueResponse」。 */
export interface CatalogGearEffectValueResponseBody {
  readonly tier: string;
  readonly grade: string;
  readonly percentagePoints: number;
}

/** `10_API設計.md`「CatalogGearEffectResponse」。 */
export interface CatalogGearEffectResponseBody {
  readonly stat: string;
  readonly application: string;
  readonly values: readonly CatalogGearEffectValueResponseBody[];
}

/**
 * `10_API設計.md`「CatalogSkillSummaryResponse」。`ownerUnitDefinitionId`/`slotLabel`は
 * 宣言ユニットがちょうど1体のスキルだけが持つ。
 */
export interface CatalogSkillSummaryResponseBody {
  readonly skillDefinitionId: string;
  readonly displayName: string;
  readonly skillType: string;
  readonly ownerUnitDefinitionId?: string;
  readonly slotLabel?: string;
}

/**
 * `10_API設計.md`「CatalogEffectSummaryResponse」。分類項目はそのkindが宣言する
 * ものだけを持ち、`constantMagnitude`は`formula`が`CONSTANT`のときだけ持つ。
 */
export interface CatalogEffectSummaryResponseBody {
  readonly effectActionDefinitionId: string;
  readonly kind: string;
  readonly stat?: string;
  readonly valueType?: string;
  readonly direction?: string;
  readonly damageType?: string;
  readonly status?: string;
  readonly resource?: string;
  readonly operation?: string;
  readonly constantMagnitude?: number;
}

/** `10_API設計.md`「CombinedExerciseEncounterResponse」。複合戦術演習の固定編成（R-CEX-01）。 */
export interface CombinedExerciseEncounterResponseBody {
  readonly encounterId: string;
  readonly displayName: string;
  /** R-CEX-01 #8: 表示専用で、リクエストの受理条件に影響しない。 */
  readonly active: boolean;
  readonly units: readonly {
    readonly unitDefinitionId: string;
    readonly position: { readonly column: number; readonly row: string };
    readonly boss: boolean;
  }[];
}

/** `10_API設計.md`「BattleSimulationCatalogResponse」。 */
export interface BattleSimulationCatalogResponseBody {
  readonly schemaVersion: number;
  readonly catalogRevision: string;
  readonly units: readonly CatalogUnitSummaryResponseBody[];
  readonly memories: readonly CatalogMemorySummaryResponseBody[];
  readonly gearEffects: readonly CatalogGearEffectResponseBody[];
  readonly skills: readonly CatalogSkillSummaryResponseBody[];
  readonly effects: readonly CatalogEffectSummaryResponseBody[];
  readonly combinedExerciseEncounters: readonly CombinedExerciseEncounterResponseBody[];
}
