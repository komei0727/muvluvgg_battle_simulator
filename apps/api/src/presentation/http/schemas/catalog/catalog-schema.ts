/** `10_API設計.md`「CatalogUnitSummaryResponse」。`attribute`/`unitType`/`role`は将来値を許容するため`enum`を持たない。 */
const catalogUnitSummaryResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "unitDefinitionId",
    "displayName",
    "characterName",
    "category",
    "attribute",
    "unitType",
    "role",
    "positionAptitudes",
  ],
  properties: {
    unitDefinitionId: { type: "string" },
    displayName: { type: "string" },
    characterName: { type: "string" },
    // R-TEX-11 #1: `attribute`等と同じく将来値を許容するため`enum`を持たない。
    category: { type: "string" },
    // R-TEX-11 #4: EXERCISE_ENEMYのときだけ現れる開催中フラグ。
    exerciseActive: { type: "boolean" },
    attribute: { type: "string" },
    // R-ATR-03: サブ属性を持つユニットだけが持つ。
    subAttribute: { type: "string" },
    unitType: { type: "string" },
    role: { type: "string" },
    positionAptitudes: {
      type: "array",
      items: { type: "string", enum: ["FRONT", "BACK"] },
      minItems: 1,
    },
    // 所属を持つユニットだけが持つ。
    affiliations: { type: "array", items: { type: "string" }, minItems: 1 },
    // 所持できるユニットだけが持つ。`kind`は将来値を許容するため`enum`を持たない。
    acquisition: {
      type: "object",
      additionalProperties: false,
      required: ["releasedOn", "kind"],
      properties: {
        releasedOn: { type: "string" },
        kind: { type: "string" },
      },
    },
  },
} as const;

/** `10_API設計.md`「CatalogMemorySummaryResponse」。 */
const catalogMemorySummaryResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["memoryDefinitionId", "displayName"],
  properties: {
    memoryDefinitionId: { type: "string" },
    displayName: { type: "string" },
    acquisition: {
      type: "object",
      additionalProperties: false,
      required: ["releasedOn", "kind", "paid"],
      properties: {
        releasedOn: { type: "string" },
        kind: { type: "string" },
        paid: { type: "boolean" },
        requiredAffection: {
          type: "object",
          additionalProperties: false,
          required: ["level"],
          properties: {
            unitDefinitionId: { type: "string" },
            affiliationId: { type: "string" },
            level: { type: "integer", minimum: 1 },
          },
        },
      },
    },
  },
} as const;

/**
 * `10_API設計.md`「CatalogGearEffectResponse」。R-ENH-06の適用種別で、同じパーセント値が
 * 基本値への割合補正（`RATIO`）か、値そのものへの加算（`POINT`）かを区別する。
 * Domainの`GEAR_STAT_APPLICATION_KINDS`の写しであり、一致は`API-OPENAPI-033`が検査する。
 */
export const GEAR_STAT_APPLICATION_ENUM = ["RATIO", "POINT"] as const;

/**
 * `10_API設計.md`「CatalogGearEffectValueResponse」。`tier`/`grade`は
 * `catalogUnitSummaryResponseSchema`の`attribute`等と同じ理由で`enum`を持たない
 * （将来のランク追加を破壊的変更にしない）。
 */
const catalogGearEffectValueResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["tier", "grade", "percentagePoints"],
  properties: {
    tier: { type: "string" },
    grade: { type: "string" },
    // R-ENH-04 #3の表の値をパーセントポイントのまま公開する（内部表現の小数ではない）。
    percentagePoints: { type: "number" },
  },
} as const;

/** `10_API設計.md`「CatalogGearEffectResponse」。 */
const catalogGearEffectResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stat", "application", "values"],
  properties: {
    stat: { type: "string" },
    application: { type: "string", enum: GEAR_STAT_APPLICATION_ENUM },
    values: { type: "array", items: catalogGearEffectValueResponseSchema },
  },
} as const;

/**
 * `10_API設計.md`「CatalogSkillSummaryResponse」。`skillType`は将来値を許容するため
 * `enum`を持たない。`ownerUnitDefinitionId`/`slotLabel`は宣言ユニットがちょうど1体の
 * スキルだけが持つ。
 */
const catalogSkillSummaryResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "displayName", "skillType"],
  properties: {
    skillDefinitionId: { type: "string" },
    displayName: { type: "string" },
    skillType: { type: "string" },
    ownerUnitDefinitionId: { type: "string" },
    slotLabel: { type: "string" },
  },
} as const;

/**
 * `10_API設計.md`「CatalogEffectSummaryResponse」。分類項目はkindが宣言するものだけが
 * 現れ、いずれも将来値を許容するため`enum`を持たない。
 */
const catalogEffectSummaryResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectActionDefinitionId", "kind"],
  properties: {
    effectActionDefinitionId: { type: "string" },
    kind: { type: "string" },
    stat: { type: "string" },
    valueType: { type: "string" },
    direction: { type: "string" },
    damageType: { type: "string" },
    status: { type: "string" },
    // `MODIFY_RESOURCE_CAPACITY`だけが持つ。
    resource: { type: "string" },
    operation: { type: "string" },
    // `formula`が`CONSTANT`のときだけ現れる。`EffectApplied.magnitude`と同じ尺度。
    constantMagnitude: { type: "number" },
  },
} as const;

/** `10_API設計.md`「CombinedExerciseEncounterResponse」。 */
const combinedExerciseEncounterResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["encounterId", "displayName", "active", "units"],
  properties: {
    encounterId: { type: "string" },
    displayName: { type: "string" },
    active: { type: "boolean" },
    units: {
      type: "array",
      minItems: 1,
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["unitDefinitionId", "position", "boss"],
        properties: {
          unitDefinitionId: { type: "string" },
          // 編成入力（`FormationRequest`）の配置と同じ表記。
          position: {
            type: "object",
            additionalProperties: false,
            required: ["column", "row"],
            properties: {
              column: { type: "integer", minimum: 0, maximum: 2 },
              row: { type: "string", enum: ["FRONT", "REAR"] },
            },
          },
          boss: { type: "boolean" },
        },
      },
    },
  },
} as const;

/** `GET /api/v1/battle-simulation-catalog`の`200 OK`成功レスポンスbody schema。 */
export const battleSimulationCatalogResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "catalogRevision",
    "units",
    "memories",
    "gearEffects",
    "skills",
    "effects",
    "combinedExerciseEncounters",
  ],
  properties: {
    schemaVersion: { type: "integer" },
    catalogRevision: { type: "string" },
    units: { type: "array", items: catalogUnitSummaryResponseSchema },
    memories: { type: "array", items: catalogMemorySummaryResponseSchema },
    // R-ENH-04 #3のギア効果表。クライアントが表を持たずに上昇値を表示できるようにする。
    gearEffects: { type: "array", items: catalogGearEffectResponseSchema },
    // 戦闘ログの定義IDを表示名へ読み替えるための要約。完全定義は公開しない。
    skills: { type: "array", items: catalogSkillSummaryResponseSchema },
    effects: { type: "array", items: catalogEffectSummaryResponseSchema },
    // 複合戦術演習の固定編成（R-CEX-01）。敵の名前や属性は`units[]`から引く。
    combinedExerciseEncounters: { type: "array", items: combinedExerciseEncounterResponseSchema },
  },
} as const;
