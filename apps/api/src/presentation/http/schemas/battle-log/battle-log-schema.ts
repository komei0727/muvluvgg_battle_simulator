export const battleLogEventResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "sequence",
    "type",
    "category",
    "turnNumber",
    "cycleNumber",
    "rootSequence",
    "targetUnitIds",
    "details",
    "stateVersionBefore",
    "stateVersionAfter",
  ],
  properties: {
    sequence: { type: "integer", minimum: 1 },
    type: { type: "string" },
    category: { type: "string", enum: ["FACT", "TIMING", "DIAGNOSTIC"] },
    turnNumber: { type: "integer", minimum: 0, maximum: 99 },
    cycleNumber: { type: "integer", minimum: 0 },
    actionId: { type: "string" },
    skillUseId: { type: "string" },
    parentSequence: { type: "integer", minimum: 1 },
    rootSequence: { type: "integer", minimum: 1 },
    sourceUnitId: { type: "string" },
    // `08_ドメインイベント.md`「Memory由来イベントは`sourceSide`を持ち、特定ユニットを
    // 発生源にしない」（M7-006、Issue #179）。
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    targetUnitIds: { type: "array", items: { type: "string" } },
    details: {},
    stateVersionBefore: { type: "integer", minimum: 0 },
    stateVersionAfter: { type: "integer", minimum: 0 },
    stateTransitionIndex: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * `08_ドメインイベント.md`の`BattleDomainEventPayloadMap`（M3の19種別に、M5
 * （マイルストーンM5「行動ライフサイクル」）が追加する`ActionWaited`/
 * `ActionReservationRemoved`/`ActionQueueReordered`/`CooldownStarted`/
 * `CooldownReduced`/`CooldownCompleted`/`ChargeStarted`/`ChargeReleased`の
 * 8種別を加えた27種別）を外部`details`形へ写した、OpenAPI公開専用のschema群。
 * `type`（イベント種別）は`details`の兄弟プロパティであり、OpenAPI 3.0.3の
 * `discriminator`は対象schema内部のプロパティしか判別に使えないため、ここでは
 * `oneOf`ではなく`anyOf`で列挙する（`ActionCompleting`/`ActionCompleted`、
 * `TurnStarted`/`TurnCompleting`/`TurnCompleted`は構造上同一payloadを持ち、
 * `oneOf`だと「複数一致で失敗」になってしまうため）。
 *
 * 実行時の`route.schema.response`はこの詳細schemaを使わず`details: {}`の
 * ままにする（`build-server.ts`の`transform`で公開文書だけこちらへ差し替える）。
 * `details`は実データがそのまま流れる出力であり、モデル化を誤ると実際の
 * レスポンスを壊しかねないため、実行時の直列化を安全側（無制約）に保ったまま
 * 文書だけを正本へ近づける。
 */
const resourceRecoveryEntryDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "apBefore", "apAfter", "ppBefore", "ppAfter"],
  properties: {
    battleUnitId: { type: "string" },
    apBefore: { type: "integer", minimum: 0 },
    apAfter: { type: "integer", minimum: 0 },
    ppBefore: { type: "integer", minimum: 0 },
    ppAfter: { type: "integer", minimum: 0 },
  },
} as const;

const actionReservationEntryDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "reservedActionKind", "actionSpeed"],
  properties: {
    battleUnitId: { type: "string" },
    reservedActionKind: { type: "string", enum: ["AS", "EX"] },
    actionSpeed: { type: "number" },
  },
} as const;

const targetBindingSelectionDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["targetBindingId", "selectedTargetUnitIds"],
  properties: {
    targetBindingId: { type: "string" },
    selectedTargetUnitIds: { type: "array", items: { type: "string" } },
    /* 代替の指定で対象を決めた場合だけ、たどった段数を持つ。 */
    fallbackDepth: { type: "integer", minimum: 1 },
  },
} as const;

const confirmedAttackTargetsDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["attackKey", "attackType", "references"],
  properties: {
    attackKey: { type: "string" },
    attackType: { type: "string", enum: ["SINGLE", "MULTIPLE", "RANGE"] },
    originUnitId: { type: "string" },
    references: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "targetUnitIds"],
        properties: {
          path: { type: "string" },
          targetUnitIds: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;

const targetCountRangeDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["minimum", "maximum"],
  properties: {
    minimum: { type: "integer", minimum: 0 },
    maximum: { type: "integer", minimum: 0 },
  },
} as const;

/** 予備選出の対象指定1件。`targetBindingId`が無ければ使用者自身を表す。 */
const targetSelectionPreviewDetailsSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["status", "targetUnitIds"],
      properties: {
        targetBindingId: { type: "string" },
        status: { const: "PREVIEW" },
        targetUnitIds: { type: "array", items: { type: "string" } },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["status", "allyCount", "enemyCount"],
      properties: {
        targetBindingId: { type: "string" },
        status: { const: "UNDETERMINED" },
        allyCount: targetCountRangeDetailsSchema,
        enemyCount: targetCountRangeDetailsSchema,
      },
    },
  ],
} as const;

const EFFECTIVE_ACTION_TYPE_ENUM = ["AS", "EX", "WAIT", "CHARGE_RELEASE"] as const;

const battleStartedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["turnLimit", "allySlotCount", "enemySlotCount"],
  properties: {
    turnLimit: { type: "integer", minimum: 1, maximum: 99 },
    allySlotCount: { type: "integer", minimum: 1, maximum: 5 },
    enemySlotCount: { type: "integer", minimum: 1, maximum: 5 },
  },
} as const;

/** `TurnStarted`/`TurnCompleting`/`TurnCompleted`は同一payload形。 */
const turnNumberOnlyDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["turnNumber"],
  properties: { turnNumber: { type: "integer", minimum: 1, maximum: 99 } },
} as const;

const resourcesRecoveredDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["units"],
  properties: { units: { type: "array", items: resourceRecoveryEntryDetailsSchema } },
} as const;

const actionQueueCreatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["cycleNumber", "reservations"],
  properties: {
    cycleNumber: { type: "integer", minimum: 1 },
    reservations: { type: "array", items: actionReservationEntryDetailsSchema },
  },
} as const;

const actionReservationRemovedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "reason"],
  properties: {
    battleUnitId: { type: "string" },
    reason: { type: "string", enum: ["DEFEATED", "INELIGIBLE"] },
  },
} as const;

const actionStartedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "actorUnitId",
    "reservedActionType",
    "effectiveActionType",
    "apBefore",
    "apAfter",
    "exBefore",
    "exAfter",
  ],
  properties: {
    actorUnitId: { type: "string" },
    reservedActionType: { type: "string", enum: ["AS", "EX"] },
    effectiveActionType: { type: "string", enum: EFFECTIVE_ACTION_TYPE_ENUM },
    apBefore: { type: "integer", minimum: 0 },
    apAfter: { type: "integer", minimum: 0 },
    exBefore: { type: "integer", minimum: 0 },
    exAfter: { type: "integer", minimum: 0 },
    waitReason: { type: "string" },
  },
} as const;

const actionWaitedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "waitReason", "consumedResource", "consumedAmount"],
  properties: {
    actorUnitId: { type: "string" },
    waitReason: { type: "string" },
    consumedResource: { type: "string", enum: ["AP", "PP", "EX_GAUGE"] },
    consumedAmount: { type: "integer", minimum: 0 },
  },
} as const;

const targetsSelectedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "bindings"],
  properties: {
    skillDefinitionId: { type: "string" },
    bindings: { type: "array", items: targetBindingSelectionDetailsSchema },
    /* `isAttack`と同じ理由で`required`へは入れない。Response Mapperは常に値を設定する。 */
    attacks: { type: "array", items: confirmedAttackTargetsDetailsSchema },
  },
} as const;

/** メモリーの対象確定。スキルの分とは別のvariantにし、既存variantの必須項目を変えない。 */
const memoryTargetsSelectedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["memoryDefinitionId", "triggeredEffectIndex", "bindings", "attacks"],
  properties: {
    memoryDefinitionId: { type: "string" },
    triggeredEffectIndex: { type: "integer", minimum: 0 },
    bindings: { type: "array", items: targetBindingSelectionDetailsSchema },
    attacks: { type: "array", items: confirmedAttackTargetsDetailsSchema },
  },
} as const;

const RESOURCE_KIND_ENUM = ["AP", "PP", "EX_GAUGE"] as const;
/** M7-002（Issue #185）: `MODIFY_RESOURCE(resource: HP)`（HP_DIRECT_COST）は`ResourceChanged.resource`に`HP`を持ちうる。スキルコスト（`costResource`）はAP/PP/EX_GAUGEのみのまま。 */
const RESOURCE_CHANGE_KIND_ENUM = ["AP", "PP", "EX_GAUGE", "HP"] as const;

const skillUseStartingDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "skillDefinitionId",
    "skillType",
    "actorUnitId",
    "targetUnitIds",
    "costResource",
    "costAmount",
  ],
  properties: {
    skillDefinitionId: { type: "string" },
    /**
     * Issue #144 follow-up: `EVENT_PAYLOAD field: "skillType"`をこのeventType
     * へ条件付けるproduction Catalog行（SKL_SUIRAN_CHAOS_PS3等）のため、
     * `SkillUseCompleted`（Issue #143）と同じ理由で追加した。`SkillUseStarting`
     * はAS/EXの使用開始時にのみ発行される（PSはこのeventTypeを発行しない）。
     */
    skillType: { type: "string", enum: ["AS", "EX"] },
    /*
     * R-ATM-02: スキルが攻撃を含むか。「アクティブスキルで攻撃する前」のPSが
     * `EVENT_PAYLOAD`で参照する。`subUnitAbsorbed`と同じ理由で`required`へは入れない
     * （v1デコーダ互換）。Response Mapperは常に値を設定する。
     */
    isAttack: { type: "boolean" },
    actorUnitId: { type: "string" },
    targetUnitIds: { type: "array", items: { type: "string" } },
    /*
     * 対象指定ごとの予備選出の結果。`targetUnitIds`は全員と順序が分かった分だけを持つため、
     * 未確定の指定が残るかはここで見分ける。`isAttack`と同じ理由で`required`へは入れない。
     */
    targetSelections: { type: "array", items: targetSelectionPreviewDetailsSchema },
    costResource: { type: "string", enum: RESOURCE_KIND_ENUM },
    costAmount: { type: "integer", minimum: 0 },
  },
} as const;

const skillUseStartedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "costResource", "costAmount"],
  properties: {
    skillDefinitionId: { type: "string" },
    costResource: { type: "string", enum: RESOURCE_KIND_ENUM },
    costAmount: { type: "integer", minimum: 0 },
  },
} as const;

const skillUseCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "skillType", "resolvedStepCount", "targetUnitIds"],
  properties: {
    skillDefinitionId: { type: "string" },
    /** Issue #143: `SkillUseCompleted`はAS/EXの使用完了時にのみ発行される（PSはこのeventTypeを発行しない）。 */
    skillType: { type: "string", enum: ["AS", "EX"] },
    /*
     * R-ATM-02: `SkillUseStarting.isAttack`と同じ値。「アクティブスキルで攻撃した後」のPSが
     * `EVENT_PAYLOAD`で参照する。v1デコーダ互換のため`required`へは入れない。
     */
    isAttack: { type: "boolean" },
    resolvedStepCount: { type: "integer", minimum: 0 },
    targetUnitIds: { type: "array", items: { type: "string" } },
  },
} as const;

const EFFECT_STEP_KIND_ENUM = ["ACTION", "BRANCH", "RANDOM_BRANCH", "REPEAT"] as const;
/**
 * `EffectStepStarting`/`EffectStepSkipped`の`conditionKind`。値集合の正本は
 * Domainの`CONDITION_KINDS`で、ここはそれをワイヤー契約として写したもの。
 * 両者の一致は`openapi.test.ts`の`API-OPENAPI-028`が固定する — presentationは
 * domainを直接importできない（`no-restricted-imports`）ため、写し漏れは
 * テストでしか検出できない。
 */
export const CONDITION_KIND_ENUM = [
  "TRUE",
  "AND",
  "OR",
  "NOT",
  "TARGET_STATE",
  "TARGET_HAS_MARKER",
  "EVENT_PAYLOAD",
  "DAMAGE_MAX_HP_RATIO",
  "HP_RATIO_CROSSED",
  "LAST_RESULT",
  "RUNTIME_COUNTER",
  "TURN_NUMBER",
  "ALIVE_UNIT_COUNT",
  "POSITION_RELATION",
  "RESOLUTION_PHASE",
  "TARGET_SET_COUNT",
  "TARGET_HAS_EFFECT",
  "TARGET_EFFECT_COUNT",
  "SELF_MEMORY_EQUIPPED",
  "ATTRIBUTE_ADVANTAGE",
  "SELECTED_TARGET_STATE",
  "TRIGGER_SKILL_USE_HIT",
  "TRIGGER_SKILL_USE_TARGET",
  "TRIGGER_SKILL_USE_DAMAGE",
  "EVENT_UNIT",
] as const;
/**
 * `EffectActionStarting.kind`／`EffectApplied.effectKind`。値集合の正本はDomainの
 * `EFFECT_ACTION_KINDS`（一致は`API-OPENAPI-028`が固定する）。
 */
export const EFFECT_ACTION_KIND_ENUM = [
  "DAMAGE",
  "HEAL",
  "APPLY_CONTINUOUS_HEAL",
  "APPLY_CONTINUOUS_DAMAGE",
  "APPLY_STAT_MOD",
  "APPLY_DAMAGE_MOD",
  "APPLY_PIERCING_MOD",
  "APPLY_HEALING_MOD",
  "MODIFY_RESOURCE",
  "MODIFY_RESOURCE_CAPACITY",
  "APPLY_STATUS",
  "APPLY_SHIELD",
  "REMOVE_EFFECTS",
  "EFFECT_IMMUNITY",
  "APPLY_MARKER",
  "REMOVE_MARKER",
  "APPLY_DEATH_SURVIVAL",
  "APPLY_TARGET_REDIRECT",
  "APPLY_COVER",
  "APPLY_REFLECT",
  "APPLY_SUBUNIT",
  "COOLDOWN_MANIPULATION",
  "APPLY_ATTACK_DAMAGE_BONUS",
  "APPLY_FOLLOW_UP_ATTACK",
  "APPLY_HEALING_LINK",
  "APPLY_RESOURCE_GAIN_MOD",
  "APPLY_SKILL_POWER_MOD",
  "APPLY_SKILL_POWER_BONUS",
  "APPLY_SHIELD_DAMAGE_MOD",
  "APPLY_DAMAGE_LINK",
] as const;
/**
 * `EffectApplied.categories`（M7-011、Issue #265）。`catalog-enums.ts`の
 * `EffectImmunityCategory`（`REMOVE_EFFECTS`/`EFFECT_IMMUNITY`と共有する分類軸）
 * と同じ値集合。`effect-category-classifier.ts`は`SPECIFIC_EFFECT`を返さないが、
 * 分類軸そのものの列挙としては同一の集合を公開する。
 */
const EFFECT_CATEGORY_ENUM = [
  "BUFF",
  "DEBUFF",
  "STATUS",
  "MARKER",
  "DAMAGE_MOD",
  "SHIELD",
  "SUBUNIT",
  "SPECIFIC_EFFECT",
] as const;
const CONTINUOUS_DAMAGE_KIND_ENUM = ["FIXED", "BURN", "POISON"] as const;
const EFFECT_ACTION_RESULT_KIND_ENUM = [
  "APPLIED",
  "SKIPPED",
  "MISSED",
  "REJECTED",
  "INTERRUPTED",
] as const;

const effectStepStartingDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stepIndex", "stepKind", "conditionKind"],
  properties: {
    stepIndex: { type: "integer", minimum: 0 },
    stepKind: { type: "string", enum: EFFECT_STEP_KIND_ENUM },
    conditionKind: { type: "string", enum: CONDITION_KIND_ENUM },
  },
} as const;

const effectStepSkippedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stepIndex", "conditionKind", "result"],
  properties: {
    stepIndex: { type: "integer", minimum: 0 },
    conditionKind: { type: "string", enum: CONDITION_KIND_ENUM },
    result: { type: "boolean", enum: [false] },
  },
} as const;

const effectStepCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stepIndex", "resolvedActionCount"],
  properties: {
    stepIndex: { type: "integer", minimum: 0 },
    resolvedActionCount: { type: "integer", minimum: 0 },
  },
} as const;

const RANDOM_BRANCH_MODE_ENUM = ["WEIGHTED_ONE", "INDEPENDENT"] as const;

/** R-SKL-07（RES-003、Issue #173/#217）: `RandomBranchSelected`。 */
const randomBranchSelectedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stepIndex", "mode", "branchIndex"],
  properties: {
    stepIndex: { type: "integer", minimum: 0 },
    mode: { type: "string", enum: RANDOM_BRANCH_MODE_ENUM },
    branchIndex: { type: "integer", minimum: 0 },
    label: { type: "string" },
  },
} as const;

const effectActionStartingDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectActionDefinitionId", "kind", "targetUnitIds"],
  properties: {
    effectActionDefinitionId: { type: "string" },
    kind: { type: "string", enum: EFFECT_ACTION_KIND_ENUM },
    targetUnitIds: { type: "array", items: { type: "string" } },
  },
} as const;

/** 同じ保持ユニット・`markerId`の合計スタック数の変化。`stackDelta`は前後の差で、負にもなる。 */
const MARKER_TOTAL_CHANGE_PROPERTIES = {
  totalStackBefore: { type: "integer", minimum: 0 },
  totalStackAfter: { type: "integer", minimum: 0 },
  stackDelta: { type: "integer" },
} as const;
const MARKER_TOTAL_CHANGE_KEYS = ["totalStackBefore", "totalStackAfter", "stackDelta"] as const;

/**
 * 効果の種別`kindField`が`kind`のときだけ`fields`をすべて必須にし、それ以外の種別では1項目
 * でも持つことを禁じる条件。`details`直下の項目定義・共通の必須項目と同じ階層へ置き、種別
 * ごとの差だけを表す（決定一覧 B179）。
 */
function requiredOnlyFor<Kind extends string>(
  kindField: string,
  kinds: readonly Kind[],
  kind: NoInfer<Kind>,
  fields: readonly string[],
) {
  return [
    { required: [...fields], properties: { [kindField]: { type: "string", enum: [kind] } } },
    {
      properties: {
        [kindField]: {
          type: "string",
          enum: kinds.filter((other) => other !== kind),
        },
      },
      not: { anyOf: fields.map((field) => ({ required: [field] })) },
    },
  ];
}

/**
 * `markerId`以降の5項目は`REMOVE_MARKER`の完了だけが、適用を見送ったときも必ず持つ集計。前後の合計には途中で反応した
 * PSの付与・解除も含まれるため、減少の有無は`removedStackCount`（この操作自身が減らした数）
 * で判定する。
 */
const effectActionCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectActionDefinitionId", "effectActionKind", "targetUnitIds", "resultKind"],
  properties: {
    effectActionDefinitionId: { type: "string" },
    effectActionKind: { type: "string", enum: EFFECT_ACTION_KIND_ENUM },
    targetUnitIds: { type: "array", items: { type: "string" } },
    resultKind: { type: "string", enum: EFFECT_ACTION_RESULT_KIND_ENUM },
    markerId: { type: "string" },
    ...MARKER_TOTAL_CHANGE_PROPERTIES,
    removedStackCount: { type: "integer", minimum: 0 },
  },
  oneOf: requiredOnlyFor("effectActionKind", EFFECT_ACTION_KIND_ENUM, "REMOVE_MARKER", [
    "markerId",
    ...MARKER_TOTAL_CHANGE_KEYS,
    "removedStackCount",
  ]),
} as const;

const DAMAGE_TYPE_ENUM = ["PHYSICAL", "EN"] as const;

/** R-ATR-01の属性6値（DMG-012、Issue #488）。 */
const ATTRIBUTE_ENUM = ["AGGRESSIVE", "SHY", "CUTE", "SMART", "COMICAL", "CLEVER"] as const;

/**
 * `UnitBeingAttacked`（攻撃前観測、`R-ATM-03`）。対象束縛の解決後・効果処理の
 * 開始前に、DAMAGEの対象として解決された各ユニットへ1回ずつ発行する。ヒット単位で
 * 発行しなくなったため、`effectActionDefinitionId`・`hitIndex`は持たない。
 */
const unitBeingAttackedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "targetUnitId", "damageTypes"],
  properties: {
    skillDefinitionId: { type: "string" },
    targetUnitId: { type: "string" },
    /**
     * `EVENT_PAYLOAD field: "skillType"`をこのeventTypeへ条件付けるproduction
     * Catalog行（`SKL_CHIZURU_DOMESTIC_PS2`等）のため、`DamageApplied`と同じ理由で
     * 追加した。スキル種別へ帰属しない経路では欠落するため`required`へは入れない
     * （v1デコーダ互換）。PSが与えたダメージもあるため`AS`/`EX`に加えて`PS`を取りうる。
     */
    skillType: { type: "string", enum: ["AS", "PS", "EX"] },
    /** `R-ATM-03` #7: この対象へ向き得る全DAMAGE定義と捕捉済み追撃ライダーのダメージ型。 */
    damageTypes: { type: "array", items: { type: "string", enum: DAMAGE_TYPE_ENUM } },
  },
} as const;

/**
 * `UnitAttacked`（攻撃後の事実、`R-ATM-03`）。攻撃ごとに1回、元の攻撃ターゲットへ発行する。
 * 肩代わり・回避・MISSでも対象は変わらない。
 */
const unitAttackedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "targetUnitId", "attackId", "attackType"],
  properties: {
    skillDefinitionId: { type: "string" },
    targetUnitId: { type: "string" },
    skillType: { type: "string", enum: ["AS", "PS", "EX"] },
    /** 1回の攻撃の識別子。同じスキル使用の別の攻撃・繰り返しの各回とは異なる。 */
    attackId: { type: "string" },
    attackType: { type: "string", enum: ["SINGLE", "MULTIPLE", "RANGE"] },
  },
} as const;

const hitConfirmedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "effectActionDefinitionId", "hitIndex", "targetUnitId"],
  properties: {
    skillDefinitionId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
  },
} as const;

/** `EvasionActivated`（R-HIT-02、Issue #183）。特別な回避効果が成功した後、命中判定に相当する位置で発行する。 */
const evasionActivatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectActionDefinitionId", "effectInstanceId", "hitIndex", "targetUnitId"],
  properties: {
    effectActionDefinitionId: { type: "string" },
    effectInstanceId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
  },
} as const;

/** 暗闇を判定した効果の識別情報。判定結果とMISSの記録に共通する。 */
const BLINDNESS_CHECK_IDENTITY_PROPERTIES = {
  /** 同じスキル使用の中で暗闇を判定した効果の番号。判定結果とMISSを結び付ける。 */
  blindnessCheckGroupIndex: { type: "integer", minimum: 0 },
  attackId: { type: "string" },
  attackKey: { type: "string" },
  /** 判定結果を共有する組。共有する参照の判定だけが持つ。 */
  blindnessGroupKey: { type: "string" },
} as const;

/**
 * `BlindnessCheckResolved`（R-HIT-03）。暗闇1件ごとのMISS判定結果。`effectActionDefinitionId`・
 * `effectInstanceId`は原因の暗闇を指す。判定した効果の識別情報は、それを持たない旧ログも
 * 同じ種別で残るため必須にしない。
 */
const blindnessCheckResolvedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectActionDefinitionId", "effectInstanceId", "probability", "missed"],
  properties: {
    effectActionDefinitionId: { type: "string" },
    effectInstanceId: { type: "string" },
    probability: { type: "number" },
    missed: { type: "boolean" },
    checkedEffectActionDefinitionId: { type: "string" },
    ...BLINDNESS_CHECK_IDENTITY_PROPERTIES,
  },
} as const;

/**
 * `EffectMissed`（R-HIT-03）。暗闇で効果1つがMISSした時に1回。対象IDは持たない。判定を共有する
 * 組では`effectActionDefinitionId`の代わりに`blindnessGroupKey`が効果を識別する。
 */
const effectMissedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "blindnessCheckGroupIndex", "missedByEffectInstanceIds"],
  properties: {
    skillDefinitionId: { type: "string" },
    skillType: { type: "string", enum: ["AS", "PS", "EX"] },
    effectActionDefinitionId: { type: "string" },
    /** 共有する組で判定を始めた参照。調査用。 */
    checkedEffectActionDefinitionId: { type: "string" },
    missedByEffectInstanceIds: { type: "array", items: { type: "string" } },
    ...BLINDNESS_CHECK_IDENTITY_PROPERTIES,
  },
} as const;

/** 暗闇判定でスキル全体がMISSになった時。効果ごとのMISS（`EFFECT_MISSED`）へ移行する前のログ用。 */
const skillMissedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["skillDefinitionId", "missedByEffectInstanceIds"],
  properties: {
    skillDefinitionId: { type: "string" },
    missedByEffectInstanceIds: { type: "array", items: { type: "string" } },
  },
} as const;

const criticalCheckResolvedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["mode", "baseCriticalRate", "effectiveCriticalRate", "result"],
  properties: {
    mode: { type: "string", enum: ["NORMAL", "GUARANTEED", "PREVENTED"] },
    // R-CRT-01: クランプ前の値のため0-100へは制限しない（`percentage.ts`）。
    baseCriticalRate: { type: "number" },
    effectiveCriticalRate: { type: "number" },
    result: { type: "boolean" },
  },
} as const;

/**
 * `DamageWillBeApplied`（R-DMG-05 #4、DMG-001／Issue #195）。命中・会心の確定後、
 * ダメージ計算より前に発行する`TIMING`イベント。R-DMG-04の集計済みDamageModifier
 * 倍率（`outgoingDamageMultiplier`/`incomingDamageMultiplier`）は`DMG-002`
 * （Issue #192）が追加した発行時点のsnapshotで、確定値は`DamageCalculated`が持つ。
 */
const damageWillBeAppliedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "skillDefinitionId",
    "effectActionDefinitionId",
    "hitIndex",
    "targetUnitId",
    "damageType",
    "isCritical",
    "criticalMultiplier",
    "defenseIgnoreRate",
    "shieldIgnoreRate",
    "damageReductionIgnoreRate",
    "outgoingDamageMultiplier",
    "incomingDamageMultiplier",
  ],
  properties: {
    skillDefinitionId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
    damageType: { type: "string", enum: DAMAGE_TYPE_ENUM },
    isCritical: { type: "boolean" },
    criticalMultiplier: { type: "number" },
    defenseIgnoreRate: { type: "number" },
    shieldIgnoreRate: { type: "number" },
    damageReductionIgnoreRate: { type: "number" },
    outgoingDamageMultiplier: { type: "number" },
    incomingDamageMultiplier: { type: "number" },
    /**
     * R-DMG-09: 同じ時点で集計したガード倍率のsnapshot。既存イベントへ必須項目を足すのは
     * 後方互換でないため任意項目とする（Response Mapperは常に値を設定する）。
     */
    guardMultiplier: { type: "number", minimum: 0, maximum: 1 },
  },
} as const;

const damageCalculatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "skillDefinitionId",
    "effectActionDefinitionId",
    "hitIndex",
    "targetUnitId",
    "attackerAttack",
    "defenderDefense",
    "effectiveDefense",
    "defenseIgnoreRate",
    "shieldIgnoreRate",
    "damageReductionIgnoreRate",
    "skillPower",
    "attributeMultiplier",
    "criticalMultiplier",
    "outgoingDamageMultiplier",
    "incomingDamageMultiplier",
    "actionDamageMultiplier",
    "preTruncationDamage",
    "finalDamage",
    "damageType",
  ],
  properties: {
    skillDefinitionId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
    attackerAttack: { type: "number" },
    defenderDefense: { type: "number" },
    effectiveDefense: { type: "number" },
    defenseIgnoreRate: { type: "number" },
    shieldIgnoreRate: { type: "number" },
    damageReductionIgnoreRate: { type: "number" },
    /**
     * DMG-012（Issue #488）: ダメージ計算を`details`単体で再現するための監査項目。
     * `10_API設計.md`「バージョニング」に従い、`schemaVersion: 1`のまま既存イベントへ
     * **必須**項目を足すのは後方互換でないため、`confusionDamageMultiplier`
     * （DMG-009）・`subUnitAbsorbed`（DMG-005）と同じく任意項目として追加する。
     * Response Mapperは全経路で常に値を設定する。
     */
    baseDamage: { type: "number" },
    skillPower: { type: "number" },
    /**
     * `FormulaDefinition.kind`。`enum`を書かないのは、値の正本
     * （`formula-definition.ts`の`FORMULA_KINDS`）がexportされておらず、ここへ
     * 転記するとFormula種別の追加時に黙って drift するためである。
     */
    skillPowerFormulaKind: { type: "string" },
    /**
     * R-DMG-08: スキル威力へ掛けた攻撃側のスキル威力補正の倍率。`skillPower`はCatalogの
     * 威力のまま残す。既存イベントへ必須項目を足すのは後方互換でないため任意項目とする
     * （Response Mapperは常に値を設定する）。
     */
    skillPowerMultiplier: { type: "number" },
    /**
     * R-DMG-08: スキル威力へ足した攻撃側の加算値の合計（Catalogの`power`と同じ尺度）。
     * `skillPowerMultiplier`と同じく後方互換のため任意項目とする（Response Mapperは常に値を設定する）。
     */
    skillPowerBonus: { type: "number" },
    /**
     * R-DMG-08 #10: 加算と0下限を適用した直後、`skillPowerMultiplier`を掛ける前の威力。
     * 監査の恒等式はこの値を使う。後方互換のため任意項目とする（Response Mapperは常に値を設定する）。
     */
    skillPowerAfterBonus: { type: "number" },
    attributeMultiplier: { type: "number" },
    attackerAttribute: { type: "string", enum: ATTRIBUTE_ENUM },
    defenderAttribute: { type: "string", enum: ATTRIBUTE_ENUM },
    isFavorableAttribute: { type: "boolean" },
    isSubAttributeFavorable: { type: "boolean" },
    /** R-ATR-02: 有利属性の倍率が乗らない攻撃だけが`true`を持つ任意項目。 */
    attributeAffinityExcluded: { type: "boolean", enum: [true] },
    attackerAffinityBonus: { type: "number" },
    /** R-ATR-03: サブ属性を持つ攻撃側だけが、2つとも持つ任意項目。 */
    attackerSubAttribute: { type: "string", enum: ATTRIBUTE_ENUM },
    attackerSubAffinityBonus: { type: "number" },
    criticalMultiplier: { type: "number" },
    outgoingDamageMultiplier: { type: "number" },
    incomingDamageMultiplier: { type: "number" },
    actionDamageMultiplier: { type: "number" },
    /**
     * R-CFS-02（DMG-009、Issue #193）の混乱倍率。`10_API設計.md`「バージョニング」に
     * 従い、`schemaVersion: 1`のまま既存イベントへ**必須**項目を足すのは後方互換で
     * ないため、`subUnitAbsorbed`（DMG-005）と同じく任意項目として追加する
     * （Response Mapperは常に値を設定する）。
     */
    confusionDamageMultiplier: { type: "number" },
    /** 上の倍率群だけを`baseDamage`へ掛けた積（DMG-012）。 */
    rawPreTruncationDamage: { type: "number" },
    preTruncationDamage: { type: "number" },
    /** R-STS-03・R-INT-02第2項・R-DMG-07・R-DMG-02 #2の各段（DMG-012）。 */
    freezeMultiplier: { type: "number" },
    guardRate: { type: "number" },
    /**
     * R-DMG-09: 自身へのガード倍率（ガードごとの`1 + 値`の積、無ければ1）。
     * `preTruncationDamage = rawPreTruncationDamage × freezeMultiplier × (1 − guardRate) ×
     * guardMultiplier`。後方互換のため任意項目とする（Response Mapperは常に値を設定する）。
     */
    guardMultiplier: { type: "number", minimum: 0, maximum: 1 },
    /**
     * R-DMG-09: 計算に使ったガード倍率の正確な10進表記。`guardMultiplier`は`number`へ丸めた
     * 値のため、整数境界の再現にはこちらを使う。後方互換のため任意項目とする。
     */
    guardMultiplierDecimal: { type: "string", pattern: "^(0|1|0\\.\\d*[1-9])$" },
    thresholdReductionMultiplier: { type: "number" },
    /**
     * R-DMG-02 #5: 最終ダメージの上限と、上限がダメージを下げたか。上限を宣言した攻撃だけが持つ。
     */
    damageCap: { type: "integer", minimum: 1 },
    damageCapApplied: { type: "boolean" },
    damageImmunityNullified: { type: "boolean" },
    finalDamage: { type: "integer", minimum: 0 },
    damageType: { type: "string", enum: DAMAGE_TYPE_ENUM },
  },
} as const;

/**
 * `ShieldConsumed`（DMG-004、Issue #194、R-SHD-01〜03）。シールド値を減らした直後に、
 * 減らしたプール単位で発行する。`reason: DAMAGE_ABSORPTION`（R-SHD-02のダメージ吸収）
 * だけが`effectActionDefinitionId`/`hitIndex`を持ち、`DECAY`
 * （`SHIELD_DECAY_OVER_TIME`の行動ごとの漸減）は特定のヒットに属さないため持たない。
 * `shieldType`の`null`はタイプなしシールドプールを表す。
 */
const shieldConsumedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "reason", "shieldType", "before", "after", "absorbed"],
  properties: {
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    battleUnitId: { type: "string" },
    reason: {
      type: "string",
      enum: ["DAMAGE_ABSORPTION", "CONTINUOUS_DAMAGE_ABSORPTION", "DECAY"],
    },
    shieldType: { type: ["string", "null"], enum: [...DAMAGE_TYPE_ENUM, null] },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
    absorbed: { type: "integer", minimum: 0 },
    // R-SHD-04: 倍率が1でない場合だけ載る任意プロパティ（後方互換な追加）。
    shieldDamageMultiplier: { type: "number", minimum: 0 },
  },
} as const;

/**
 * `SubUnitDamaged`（DMG-005、Issue #190、R-SUB-01）。サブユニットの耐久力を減らした
 * 直後に、減らした**インスタンス単位**で発行する（`ShieldConsumed`のプール単位とは
 * 異なる — R-SUB-01第3項「内部状態は通常シールドと分ける」）。`reason:
 * DAMAGE_ABSORPTION`だけが`effectActionDefinitionId`/`hitIndex`を持つ。
 */
const subUnitDamagedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "battleUnitId",
    "effectInstanceId",
    "subUnitDefinitionId",
    "reason",
    "before",
    "after",
    "absorbed",
  ],
  properties: {
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    battleUnitId: { type: "string" },
    effectInstanceId: { type: "string" },
    subUnitDefinitionId: { type: "string" },
    reason: {
      type: "string",
      enum: ["DAMAGE_ABSORPTION", "CONTINUOUS_DAMAGE_ABSORPTION"],
    },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
    absorbed: { type: "integer", minimum: 0 },
  },
} as const;

/** `HitPointReduced`（RES-005、Issue #172）。HPを減らした後、`DamageCalculated`と`DamageApplied`の間に発行する。 */
const hitPointReducedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectActionDefinitionId",
    "hitIndex",
    "targetUnitId",
    "hitPointDamage",
    "hpBefore",
    "hpAfter",
  ],
  properties: {
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
    hitPointDamage: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    hpAfter: { type: "integer", minimum: 0 },
  },
} as const;

const damageAppliedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectActionDefinitionId",
    "hitIndex",
    "targetUnitId",
    "calculatedDamage",
    "hpDirectDamage",
    "typedShieldAbsorbed",
    "untypedShieldAbsorbed",
    "discardedDamage",
    "hitPointDamage",
    "hpBefore",
    "hpAfter",
    "defeated",
  ],
  properties: {
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
    /**
     * `EVENT_PAYLOAD field: "skillType"`をこのeventTypeへ条件付けるproduction
     * Catalog行（`SKL_AOI_GUARDIAN_PS2`等）のため、`SkillUseStarting`と同じ理由で
     * 追加した。継続ダメージのようにスキル種別へ帰属しない経路では欠落するため、
     * `subUnitAbsorbed`と同じ理由で`required`へは入れない（v1デコーダ互換）。
     * PSが与えたダメージもあるため`AS`/`EX`に加えて`PS`を取りうる。
     */
    skillType: { type: "string", enum: ["AS", "PS", "EX"] },
    calculatedDamage: { type: "integer", minimum: 0 },
    // DMG-004（Issue #194、R-SHD-02/03）: 適用先ごとの内訳。
    hpDirectDamage: { type: "integer", minimum: 0 },
    typedShieldAbsorbed: { type: "integer", minimum: 0 },
    untypedShieldAbsorbed: { type: "integer", minimum: 0 },
    /*
     * DMG-005（Issue #190、R-SHD-02 #4／R-SUB-01）: サブユニット吸収量。
     *
     * `required`へは入れない。`10_API設計.md`「バージョニング」が
     * 後方互換な追加として認めるのは**任意プロパティの追加**だけであり、`schemaVersion`が
     * 1のまま既存イベントのdetailsへ必須項目を足すと、`additionalProperties: false`の
     * v1 schemaを保持する厳密なデコーダを壊す（`markers`をv1のまま任意で足したのと
     * 同じ扱い、`response.ts`の`BattleUnitStateResponseBody.markers`参照）。
     * Domain側の`DamageApplied.payload`では必須であり、Response Mapperも常に値を
     * 設定するため、実際の応答から欠落することはない。
     */
    subUnitAbsorbed: { type: "integer", minimum: 0 },
    discardedDamage: { type: "integer", minimum: 0 },
    hitPointDamage: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    hpAfter: { type: "integer", minimum: 0 },
    /**
     * 戦術演習では`hpAfter: 0`と一致しない — ブレイクを保留中（`R-TEX-03` #5）の間は
     * 敵を戦闘不能として観測させないため`false`になる（`R-TEX-06` #4.3、
     * `08_ドメインイベント.md`「DamageApplied payload」）。演習で「撃破」を読む
     * 消費者は`defeated`ではなく`UnitBroken`を見る。schema上の型は変わらない。
     */
    defeated: { type: "boolean" },
    /**
     * DMG-006（Issue #188、R-INT-03第3項）: 反射で生じたダメージだけが`true`を持つ。
     * `subUnitAbsorbed`と同じ理由で`required`へは入れない（v1デコーダ互換）。
     */
    isReflectedDamage: { type: "boolean", enum: [true] },
    /**
     * DMG-007（Issue #187、R-LNK-03第1項）: リンクで生じたダメージだけが`true`を持つ。
     * `isReflectedDamage`と同じ理由で`required`へは入れない（v1デコーダ互換）。
     */
    isLinkedDamage: { type: "boolean", enum: [true] },
  },
} as const;

/**
 * `DamageRedirected`（DMG-006、Issue #188、R-INT-01 #1/#2・R-INT-02）。引き寄せ・
 * 肩代わりでこのヒットの防御側が変わった直後に発行する。`reason: COVER`だけが
 * `damageShareRate`/`guardRate`を持つ。
 */
const damageRedirectedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectActionDefinitionId",
    "hitIndex",
    "reason",
    "originalTargetUnitId",
    "newTargetUnitId",
    "effectInstanceId",
    "causeEffectActionDefinitionId",
  ],
  properties: {
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    reason: { type: "string", enum: ["TARGET_REDIRECT", "COVER"] },
    originalTargetUnitId: { type: "string" },
    newTargetUnitId: { type: "string" },
    effectInstanceId: { type: "string" },
    causeEffectActionDefinitionId: { type: "string" },
    damageShareRate: { type: "number", minimum: 0, maximum: 1 },
    guardRate: { type: "number", minimum: 0, maximum: 1 },
    /**
     * R-INT-02（攻撃しない分岐）: ヒットではなく効果1件（`effectActionDefinitionId`）の付与先を
     * 引き寄せで変えた場合だけ`true`で持つ。このとき`hitIndex`は0でヒットを表さない。
     */
    isEffectRedirect: { type: "boolean", enum: [true] },
  },
} as const;

/**
 * `ReflectedDamageGenerated`（DMG-006、Issue #188、R-INT-01 #4・R-INT-03）。元ダメージの
 * `DamageApplied`の後に反射量を確定させた時点で発行する。
 */
const reflectedDamageGeneratedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "sourceDamageEventId",
    "effectInstanceId",
    "effectActionDefinitionId",
    "reflectedByUnitId",
    "reflectToUnitId",
    "sourceDamage",
    "formulaResult",
    "reflectedDamage",
    "damageType",
  ],
  properties: {
    /** 元ダメージの`DAMAGE_APPLIED`イベントID（`UNIT_DEFEATED.causeEventId`と同じ規約）。 */
    sourceDamageEventId: { type: "string" },
    effectInstanceId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    reflectedByUnitId: { type: "string" },
    reflectToUnitId: { type: "string" },
    sourceDamage: { type: "integer", minimum: 0 },
    formulaResult: { type: "number" },
    reflectedDamage: { type: "integer", minimum: 0 },
    damageType: { type: "string", enum: [...DAMAGE_TYPE_ENUM] },
  },
} as const;

/**
 * `LinkedDamageGenerated`（DMG-007、Issue #187、R-INT-01 #3・R-LNK-01〜03）。元ダメージの
 * `DamageApplied`の後、反射より前にリンク量を確定させた時点で発行する。
 */
const linkedDamageGeneratedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "sourceDamageEventId",
    "effectInstanceId",
    "effectActionDefinitionId",
    "linkedFromUnitId",
    "linkToUnitId",
    "sourceDamage",
    "linkRate",
    "linkedDamage",
    "damageType",
    "shieldApplicable",
  ],
  properties: {
    /** 元ダメージの`DAMAGE_APPLIED`イベントID（`REFLECTED_DAMAGE_GENERATED`と同じ規約）。 */
    sourceDamageEventId: { type: "string" },
    effectInstanceId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    linkedFromUnitId: { type: "string" },
    linkToUnitId: { type: "string" },
    sourceDamage: { type: "integer", minimum: 0 },
    linkRate: { type: "number", minimum: 0, maximum: 1 },
    linkedDamage: { type: "integer", minimum: 0 },
    damageType: { type: "string", enum: [...DAMAGE_TYPE_ENUM] },
    shieldApplicable: { type: "boolean" },
  },
} as const;

/**
 * `DamageConvertedToHeal`（DMG-009、Issue #193、R-DTH-01）。幻惑を保持する攻撃側の
 * ヒットが、ダメージの適用の代わりに回復を適用した時に発行する。`DAMAGE_APPLIED`と
 * 排他であり、`healAmount - appliedHeal`が最大HP超過で破棄された量を表す。
 */
const damageConvertedToHealDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectActionDefinitionId",
    "hitIndex",
    "targetUnitId",
    "calculatedDamage",
    "healRate",
    "healAmount",
    "appliedHeal",
    "hpBefore",
    "hpAfter",
  ],
  properties: {
    effectActionDefinitionId: { type: "string" },
    hitIndex: { type: "integer", minimum: 0 },
    targetUnitId: { type: "string" },
    calculatedDamage: { type: "integer", minimum: 0 },
    healRate: { type: "number", minimum: 0 },
    healAmount: { type: "integer", minimum: 0 },
    appliedHeal: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    hpAfter: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * `LethalDamageSurvived`（DMG-006、Issue #188、R-INT-01 #5）。致死耐えが成立し、
 * `UnitDefeated`の代わりに発行する。
 */
const lethalDamageSurvivedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectInstanceId",
    "effectActionDefinitionId",
    "battleUnitId",
    "lethalDamage",
    "hpBefore",
    "survivalHp",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    battleUnitId: { type: "string" },
    lethalDamage: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    survivalHp: { type: "integer", minimum: 1 },
  },
} as const;

/** `HealApplied`（M7-005、Issue #184、R-HEAL-01〜03）。HP回復を適用した直後に発行する。 */
const healAppliedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectActionDefinitionId",
    "sourceUnitId",
    "targetUnitId",
    "formulaResult",
    "distributionShareCount",
    "healingModifierMultiplier",
    "healAmount",
    "appliedAmount",
    "discardedAmount",
    "hpBefore",
    "hpAfter",
  ],
  properties: {
    effectActionDefinitionId: { type: "string" },
    sourceUnitId: { type: "string" },
    targetUnitId: { type: "string" },
    formulaResult: { type: "number" },
    distributionShareCount: { type: "integer", minimum: 1 },
    healingModifierMultiplier: { type: "number", minimum: 0 },
    healAmount: { type: "integer", minimum: 0 },
    transferredAmount: { type: "integer", minimum: 0 },
    appliedAmount: { type: "integer", minimum: 0 },
    discardedAmount: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    hpAfter: { type: "integer", minimum: 0 },
  },
} as const;

/** `HealingTransferred`（M7-005-HEAL-LINK、Issue #229、R-HEAL-04）。回復リンクの転送を適用した直後に発行する。 */
const healingTransferredDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectInstanceId",
    "effectActionDefinitionId",
    "fromUnitId",
    "toUnitId",
    "transferRate",
    "transferredAmount",
    "appliedAmount",
    "discardedAmount",
    "hpBefore",
    "hpAfter",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    fromUnitId: { type: "string" },
    toUnitId: { type: "string" },
    transferRate: { type: "number", minimum: 0, maximum: 1 },
    transferredAmount: { type: "integer", minimum: 0 },
    appliedAmount: { type: "integer", minimum: 0 },
    discardedAmount: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    hpAfter: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * `ContinuousDamageApplied`（DMG-008、Issue #189、R-DOT-01〜04）。継続ダメージ
 * 1インスタンスの発生を適用した直後に発行する。攻撃ダメージ（`DAMAGE_APPLIED`）とは
 * 別種別であり、会心・貫通・与被ダメージ補正のフィールドを持たない（R-DOT-01
 * 「ダメージ軽減・増加、属性相性の影響を受けない」）。
 */
const continuousDamageAppliedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectInstanceId",
    "effectActionDefinitionId",
    "continuousDamageKind",
    "damageType",
    "targetUnitId",
    "snapshotAttack",
    "formulaResult",
    "burnStackMultiplier",
    "cappedBySnapshotAttack",
    "calculatedDamage",
    "typedShieldAbsorbed",
    "untypedShieldAbsorbed",
    "discardedDamage",
    "hitPointDamage",
    "hpBefore",
    "hpAfter",
    "defeated",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    continuousDamageKind: { type: "string", enum: CONTINUOUS_DAMAGE_KIND_ENUM },
    damageType: { type: "string", enum: ["PHYSICAL", "EN"] },
    targetUnitId: { type: "string" },
    snapshotAttack: { type: "number", minimum: 0 },
    formulaResult: { type: "number" },
    burnStackMultiplier: { type: "number", minimum: 1 },
    cappedBySnapshotAttack: { type: "boolean" },
    calculatedDamage: { type: "integer", minimum: 1 },
    typedShieldAbsorbed: { type: "integer", minimum: 0 },
    untypedShieldAbsorbed: { type: "integer", minimum: 0 },
    /*
     * DMG-005（Issue #190、R-SHD-02 #4／R-SUB-01）: サブユニット吸収量。
     *
     * `required`へは入れない。`10_API設計.md`「バージョニング」が
     * 後方互換な追加として認めるのは**任意プロパティの追加**だけであり、`schemaVersion`が
     * 1のまま既存イベントのdetailsへ必須項目を足すと、`additionalProperties: false`の
     * v1 schemaを保持する厳密なデコーダを壊す（`markers`をv1のまま任意で足したのと
     * 同じ扱い、`response.ts`の`BattleUnitStateResponseBody.markers`参照）。
     * Domain側の`DamageApplied.payload`では必須であり、Response Mapperも常に値を
     * 設定するため、実際の応答から欠落することはない。
     */
    subUnitAbsorbed: { type: "integer", minimum: 0 },
    discardedDamage: { type: "integer", minimum: 0 },
    hitPointDamage: { type: "integer", minimum: 0 },
    hpBefore: { type: "integer", minimum: 0 },
    hpAfter: { type: "integer", minimum: 0 },
    /**
     * 戦術演習では`hpAfter: 0`と一致しない — ブレイクを保留中（`R-TEX-03` #5）の間は
     * 敵を戦闘不能として観測させないため`false`になる（`R-TEX-06` #4.3、
     * `08_ドメインイベント.md`「DamageApplied payload」）。演習で「撃破」を読む
     * 消費者は`defeated`ではなく`UnitBroken`を見る。schema上の型は変わらない。
     */
    defeated: { type: "boolean" },
  },
} as const;

/**
 * `EffectMerged`（DMG-008、Issue #189、R-DOT-04）。毒など固有規則で既存効果へ
 * 統合した直後に発行する。統合先インスタンスのIDは維持されるため、`EffectApplied`は
 * 発行されない。
 */
const effectMergedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectInstanceId",
    "battleUnitId",
    "effectActionDefinitionId",
    "reason",
    "magnitudeBefore",
    "magnitudeAfter",
    "snapshotAttackBefore",
    "snapshotAttackAfter",
    "tickDamageBefore",
    "tickDamageAfter",
    "remainingBefore",
    "remainingAfter",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    reason: { type: "string", enum: ["POISON_REAPPLY"] },
    magnitudeBefore: { type: "number" },
    magnitudeAfter: { type: "number" },
    snapshotAttackBefore: { type: "number", minimum: 0 },
    snapshotAttackAfter: { type: "number", minimum: 0 },
    tickDamageBefore: { type: "number", minimum: 0 },
    tickDamageAfter: { type: "number", minimum: 0 },
    remainingBefore: { type: "integer", minimum: 0 },
    remainingAfter: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-02）。戦闘モードが
 * `TACTICAL_EXERCISE`のレスポンスにだけ現れる。
 */
const exerciseScoreAccumulatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["targetUnitId", "amount", "totalScore", "causeEventId"],
  properties: {
    targetUnitId: { type: "string" },
    amount: { type: "integer", minimum: 1 },
    totalScore: { type: "integer", minimum: 1 },
    causeEventId: { type: "string" },
  },
} as const;

/**
 * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-02 #5）。ブレイク復活以外で敵HPが
 * 増えた分の減算。`totalScore`は下限0のクランプ後の値であるため0を取り得る
 * （加算側と違い`minimum: 0`）。
 */
const exerciseScoreDeductedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["targetUnitId", "amount", "totalScore", "causeEventId"],
  properties: {
    targetUnitId: { type: "string" },
    amount: { type: "integer", minimum: 1 },
    totalScore: { type: "integer", minimum: 0 },
    causeEventId: { type: "string" },
  },
} as const;

/**
 * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-03）。演習の敵ユニットのHP0到達を
 * 戦闘不能に代えて解決した事実。`UNIT_DEFEATED`とは排他で、演習のレスポンスにだけ現れる。
 */
const unitBrokenDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["unitId", "breakNumber", "turnNumber", "totalScore", "causeEventId"],
  properties: {
    unitId: { type: "string" },
    breakNumber: { type: "integer", minimum: 1 },
    turnNumber: { type: "integer", minimum: 1 },
    totalScore: { type: "integer", minimum: 0 },
    causeEventId: { type: "string" },
    // エンベロープの発生源と同じ値を持つ（`turnNumber`と同じ理由 —— R-TEX-10 #2の
    // ブレイク履歴はpayloadだけからの投影として定義される）。攻撃由来のブレイクは
    // `sourceUnitId`だけ、メモリー由来のブレイクは`sourceSide`だけを載せる
    // （R-MEM-04）ため、どちらも必須にしない。
    sourceUnitId: { type: "string" },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
  },
} as const;

/** `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-05 #5）。解除・強化・全回復の完了。 */
const unitRevivedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["unitId", "breakNumber", "hpAfter", "baseCombatStats"],
  properties: {
    unitId: { type: "string" },
    breakNumber: { type: "integer", minimum: 1 },
    hpAfter: { type: "integer", minimum: 1 },
    // R-TEX-04の強化後の基礎戦闘ステータス。R-NUM-01どおり割合は比率のまま運ぶため
    // `CombatStatsResponse`（パーセントポイント表記）とはキー集合だけを共有する。
    baseCombatStats: {
      type: "object",
      additionalProperties: false,
      required: [
        "maximumHp",
        "attack",
        "defense",
        "criticalRate",
        "actionSpeed",
        "criticalDamageBonus",
        "affinityBonus",
      ],
      properties: {
        maximumHp: { type: "number", minimum: 0 },
        attack: { type: "number", minimum: 0 },
        defense: { type: "number", minimum: 0 },
        criticalRate: { type: "number" },
        actionSpeed: { type: "number", minimum: 0 },
        criticalDamageBonus: { type: "number" },
        affinityBonus: { type: "number" },
        subAffinityBonus: { type: "number" },
      },
    },
  },
} as const;

/**
 * `08_ドメインイベント.md`「総力戦イベント」（R-TWR-03 #7）。出撃中の編成の全滅。
 * 総力戦のレスポンスにだけ現れる。
 */
const formationDefeatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["side", "formationNumber", "turnNumber", "remainingReserveCount"],
  properties: {
    side: { type: "string", enum: ["ALLY", "ENEMY"] },
    formationNumber: { type: "integer", minimum: 1, maximum: 3 },
    turnNumber: { type: "integer", minimum: 1 },
    remainingReserveCount: { type: "integer", minimum: 0, maximum: 2 },
  },
} as const;

/**
 * `08_ドメインイベント.md`「総力戦イベント」（R-TWR-04 #2）。控えの編成の出撃。
 * 総力戦のレスポンスにだけ現れる。1番目の編成は出撃イベントを持たないため、編成番号は2以上。
 */
const formationDeployedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["side", "formationNumber", "turnNumber", "battleUnitIds"],
  properties: {
    side: { type: "string", enum: ["ALLY", "ENEMY"] },
    formationNumber: { type: "integer", minimum: 2, maximum: 3 },
    turnNumber: { type: "integer", minimum: 2 },
    battleUnitIds: { type: "array", minItems: 1, maxItems: 5, items: { type: "string" } },
  },
} as const;

const COMBINED_EXERCISE_FORMATION_END_REASON_ENUM = ["DEFEATED", "TURN_LIMIT_REACHED"] as const;

/**
 * `08_ドメインイベント.md`「複合戦術演習イベント」（R-CEX-04 #4）。控えを残した味方編成の終了。
 * 複合戦術演習のレスポンスにだけ現れる。最後の編成は発行しないため、編成番号は2以下。
 */
const formationEndedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["formationNumber", "endReason", "startTurn", "endTurn", "score", "withdrawnUnitIds"],
  properties: {
    formationNumber: { type: "integer", minimum: 1, maximum: 2 },
    endReason: { type: "string", enum: COMBINED_EXERCISE_FORMATION_END_REASON_ENUM },
    startTurn: { type: "integer", minimum: 1, maximum: 15 },
    endTurn: { type: "integer", minimum: 1, maximum: 15 },
    // R-CEX-06 #8: ボスの回復が上回った編成では負になる。
    score: { type: "integer" },
    // 全滅した編成では空。
    withdrawnUnitIds: { type: "array", maxItems: 5, items: { type: "string" } },
  },
} as const;

/** 出撃中だった編成の番号と超過ダメージを加えた`UnitBroken`（R-CEX-07 #5）。 */
const combinedExerciseUnitBrokenDetailsSchema = {
  ...unitBrokenDetailsSchema,
  properties: {
    ...unitBrokenDetailsSchema.properties,
    formationNumber: { type: "integer", minimum: 1, maximum: 3 },
    overkillDamage: { type: "integer", minimum: 0 },
  },
} as const;

const unitDefeatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["unitId", "causeEventId"],
  properties: {
    unitId: { type: "string" },
    causeEventId: { type: "string" },
  },
} as const;

/** `ActionCompleting`/`ActionCompleted`は同一payload形。 */
const actorEffectiveActionDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "effectiveActionType"],
  properties: {
    actorUnitId: { type: "string" },
    effectiveActionType: { type: "string", enum: EFFECTIVE_ACTION_TYPE_ENUM },
  },
} as const;

/**
 * 通常戦闘の結果（R-END-02）。演習の`BattleCompleted`は勝敗を持たず総スコアと
 * ブレイク回数を持つ別の形（R-TEX-10 #1）だが、このvariantを`oneOf`へ広げると
 * `outcome`必須を失う破壊的変更として公開v1契約の互換性検査に掛かる。
 * `POST /api/v1/battle-simulations`は演習結果を返さないため、演習形は演習
 * エンドポイントの文書側で定義する（TEX-006／007）。
 */
const battleCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["outcome", "completionReason", "completedTurn"],
  properties: {
    outcome: { type: "string", enum: ["ALLY_WIN", "ALLY_LOSE"] },
    completionReason: {
      type: "string",
      enum: ["ENEMY_DEFEATED", "ALLY_DEFEATED", "SIMULTANEOUS_DEFEAT", "TURN_LIMIT_REACHED"],
    },
    completedTurn: { type: "integer", minimum: 1, maximum: 99 },
  },
} as const;

/**
 * `08_ドメインイベント.md`「BattleCompleted payload」: 確定した結果そのものを運ぶため、
 * 戦闘モードによって形が異なり両者は排他とする。戦術演習は勝敗を持たず（R-TEX-10 #1）、
 * 終了理由は2つだけ（R-TEX-09 #1）で、総スコアとブレイク回数を伴う。通常戦闘用の
 * schemaは`outcome`を必須・`additionalProperties: false`とするため、演習の
 * `BattleCompleted`はそちらへ適合しない——同じ`type`で形が変わる唯一のイベントであり、
 * 演習側unionでは必ずこちらへ差し替える。
 */
const exerciseBattleCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["completionReason", "completedTurn", "totalScore", "breakCount"],
  properties: {
    completionReason: { type: "string", enum: ["TURN_LIMIT_REACHED", "ALLY_DEFEATED"] },
    completedTurn: { type: "integer", minimum: 1, maximum: 5 },
    totalScore: { type: "integer", minimum: 0 },
    breakCount: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * `08_ドメインイベント.md`「BattleCompleted payload」の総力戦版（R-TWR-06）。勝敗は引き分けを
 * とり、戦闘履歴と各陣営の撃破された編成数を伴う。通常戦闘用schemaは`DRAW`も追加の項目も
 * 拒否するため、総力戦側unionでは必ずこちらへ差し替える。
 */
const totalWarBattleCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["outcome", "completionReason", "completedTurn", "stages", "defeatedFormationCounts"],
  properties: {
    outcome: { type: "string", enum: ["ALLY_WIN", "ALLY_LOSE", "DRAW"] },
    completionReason: {
      type: "string",
      enum: ["ENEMY_DEFEATED", "ALLY_DEFEATED", "SIMULTANEOUS_DEFEAT", "TURN_LIMIT_REACHED"],
    },
    // R-TWR-01 #5: 規定ターン数は15固定。
    completedTurn: { type: "integer", minimum: 1, maximum: 15 },
    stages: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "stageNumber",
          "allyFormationNumber",
          "enemyFormationNumber",
          "startTurn",
          "endTurn",
          "defeatedSides",
        ],
        properties: {
          stageNumber: { type: "integer", minimum: 1 },
          allyFormationNumber: { type: "integer", minimum: 1, maximum: 3 },
          enemyFormationNumber: { type: "integer", minimum: 1, maximum: 3 },
          startTurn: { type: "integer", minimum: 1, maximum: 15 },
          endTurn: { type: "integer", minimum: 1, maximum: 15 },
          defeatedSides: {
            type: "array",
            maxItems: 2,
            items: { type: "string", enum: ["ALLY", "ENEMY"] },
          },
        },
      },
    },
    defeatedFormationCounts: {
      type: "object",
      additionalProperties: false,
      required: ["ally", "enemy"],
      properties: {
        ally: { type: "integer", minimum: 0, maximum: 3 },
        enemy: { type: "integer", minimum: 0, maximum: 3 },
      },
    },
  },
} as const;

/** `CombinedExerciseResultResponse`と`BattleCompleted`の複合戦術演習payloadが共有する編成別成績の要素（R-CEX-07 #6）。 */
export const combinedExerciseStageResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["formationNumber", "startTurn", "endTurn", "endReason", "score", "breakCount"],
  properties: {
    formationNumber: { type: "integer", minimum: 1, maximum: 3 },
    startTurn: { type: "integer", minimum: 1, maximum: 15 },
    endTurn: { type: "integer", minimum: 1, maximum: 15 },
    endReason: { type: "string", enum: COMBINED_EXERCISE_FORMATION_END_REASON_ENUM },
    score: { type: "integer" },
    breakCount: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * `08_ドメインイベント.md`「BattleCompleted payload」の複合戦術演習版（R-CEX-07）。戦術演習版と
 * 同じく勝敗を持たず、編成別の成績を伴う。規定ターン数は全編成の合計で最大15（R-CEX-03）。
 */
const combinedExerciseBattleCompletedDetailsSchema = {
  ...exerciseBattleCompletedDetailsSchema,
  properties: {
    ...exerciseBattleCompletedDetailsSchema.properties,
    completedTurn: { type: "integer", minimum: 1, maximum: 15 },
    stages: { type: "array", items: combinedExerciseStageResponseSchema },
  },
} as const;

/** `TotalWarResultResponse`と`BattleCompleted`の総力戦payloadが共有する戦闘履歴の要素。 */
export const totalWarStageResponseSchema =
  totalWarBattleCompletedDetailsSchema.properties.stages.items;

/** `TotalWarResultResponse.defeatedFormationCounts`と同じ形。 */
export const defeatedFormationCountsResponseSchema =
  totalWarBattleCompletedDetailsSchema.properties.defeatedFormationCounts;

const COOLDOWN_UNIT_ENUM = ["ACTION", "TURN"] as const;

const cooldownStartedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "unit", "initialRemaining"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    unit: { type: "string", enum: COOLDOWN_UNIT_ENUM },
    initialRemaining: { type: "integer", minimum: 1 },
  },
} as const;

const cooldownReducedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "unit", "before", "after"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    unit: { type: "string", enum: COOLDOWN_UNIT_ENUM },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
  },
} as const;

const cooldownCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "unit"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    unit: { type: "string", enum: COOLDOWN_UNIT_ENUM },
  },
} as const;

const chargeStartedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "startedActionId"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    startedActionId: { type: "string" },
  },
} as const;

const chargeReleasedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "chargeStartActionId", "releaseActionId"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    chargeStartActionId: { type: "string" },
    releaseActionId: { type: "string" },
    /* 直前の`SKILL_USE_STARTING`と同じ予備選出の結果。`required`へ入れない理由も同じ。 */
    targetSelections: { type: "array", items: targetSelectionPreviewDetailsSchema },
  },
} as const;

/**
 * `ChargeReleaseCompleted`（R-SKL-05）。チャージ効果のEffectSequenceとPS/Memory連鎖が
 * 解決し終わった後に発行する。AS/EX経路の `SKILL_USE_COMPLETED` に相当し、
 * `skillType`/`resolvedStepCount`/`targetUnitIds` も同じ意味で持つ。
 */
const chargeReleaseCompletedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "actorUnitId",
    "skillDefinitionId",
    "skillType",
    "chargeStartActionId",
    "releaseActionId",
    "resolvedStepCount",
    "targetUnitIds",
  ],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    skillType: { type: "string" },
    chargeStartActionId: { type: "string" },
    releaseActionId: { type: "string" },
    resolvedStepCount: { type: "integer", minimum: 0 },
    targetUnitIds: { type: "array", items: { type: "string" } },
  },
} as const;

/**
 * `ChargeReleaseInterrupted`（R-SKL-05/Q-SKL-03）。チャージ効果の解決が使用者の
 * 戦闘不能で打ち切られた後に発行する。AS/EX経路の `SKILL_USE_INTERRUPTED` に相当する。
 */
const chargeReleaseInterruptedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "actorUnitId",
    "skillDefinitionId",
    "chargeStartActionId",
    "releaseActionId",
    "reason",
    "resolvedEffectCount",
    "unresolvedEffectCount",
  ],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    chargeStartActionId: { type: "string" },
    releaseActionId: { type: "string" },
    reason: { type: "string" },
    resolvedEffectCount: { type: "integer", minimum: 0 },
    unresolvedEffectCount: { type: "integer", minimum: 0 },
  },
} as const;

/** `ChargeCancelled`（R-SKL-05/R-STS-02、Issue #180）。気絶付与時にチャージをキャンセルした後に発行する。 */
const chargeCancelledDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "startedActionId", "reason"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    startedActionId: { type: "string" },
    reason: { type: "string", enum: ["STUN"] },
  },
} as const;

/** `ChargeHeldByFreeze`（R-SKL-05/R-STS-03、Issue #180）。凍結中の行動機会でチャージを維持したまま待機した後に発行する。 */
const chargeHeldByFreezeDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "startedActionId", "freezeEffectInstanceId"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    startedActionId: { type: "string" },
    freezeEffectInstanceId: { type: "string" },
  },
} as const;

const actionOrderEntryDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "actionSpeed"],
  properties: {
    battleUnitId: { type: "string" },
    actionSpeed: { type: "number" },
  },
} as const;

/** R-ORD-04: `ActionQueueReordered`。 */
const actionQueueReorderedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["before", "after"],
  properties: {
    before: { type: "array", items: actionOrderEntryDetailsSchema },
    after: { type: "array", items: actionOrderEntryDetailsSchema },
  },
} as const;

const RESOURCE_CHANGE_REASON_ENUM = [
  "SKILL_COST",
  "WAIT_COST",
  "EX_GAIN",
  "EFFECT_ACTION",
  "TURN_RECOVERY",
] as const;

const RESOURCE_EFFECT_CHANGE_KIND_ENUM = [
  "DIRECT_MODIFICATION",
  "CAPACITY_CLAMP",
  "CAPACITY_INCREASE",
  "HP_RATIO_PRESERVATION",
] as const;

/** `effectChangeKind`は効果による変化（`reason: EFFECT_ACTION`）だけが、必ず持つ。 */
const resourceChangedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "battleUnitId",
    "resource",
    "before",
    "after",
    "delta",
    "baseDelta",
    "reason",
    "causeEventId",
  ],
  properties: {
    battleUnitId: { type: "string" },
    resource: { type: "string", enum: RESOURCE_CHANGE_KIND_ENUM },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
    delta: { type: "integer" },
    baseDelta: { type: "integer" },
    reason: { type: "string", enum: RESOURCE_CHANGE_REASON_ENUM },
    effectChangeKind: { type: "string", enum: RESOURCE_EFFECT_CHANGE_KIND_ENUM },
    causeEventId: { type: "string" },
  },
  oneOf: requiredOnlyFor("reason", RESOURCE_CHANGE_REASON_ENUM, "EFFECT_ACTION", [
    "effectChangeKind",
  ]),
} as const;

/**
 * 新しい戦闘では発行しないが、保存済みのログには残る種別。v1の公開スキーマから外すと旧ログを
 * 読む利用者の契約が壊れるため、variantだけを残す。
 */
export const LEGACY_LOG_EVENT_TYPES = [
  "PASSIVE_POINT_CONSUMED",
  "EXTRA_GAUGE_INCREASED",
  "SKILL_MISSED",
] as const;

const passivePointConsumedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "before", "after", "consumedAmount"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
    consumedAmount: { type: "integer", minimum: 0 },
  },
} as const;

const extraGaugeIncreasedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "causeResource", "before", "after", "increasedAmount"],
  properties: {
    battleUnitId: { type: "string" },
    causeResource: { type: "string", enum: ["AP", "PP"] },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
    increasedAmount: { type: "integer", minimum: 0 },
  },
} as const;

const extraGaugeOverflowDiscardedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "baseDelta", "requestedAmount", "actualAmount", "discardedAmount"],
  properties: {
    battleUnitId: { type: "string" },
    baseDelta: { type: "integer", minimum: 0 },
    requestedAmount: { type: "integer", minimum: 0 },
    actualAmount: { type: "integer", minimum: 0 },
    discardedAmount: { type: "integer", minimum: 0 },
  },
} as const;

const passiveActivatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "actorUnitId",
    "skillDefinitionId",
    "ppBefore",
    "ppAfter",
    "exBefore",
    "exAfter",
    "triggerEventId",
  ],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    ppBefore: { type: "integer", minimum: 0 },
    ppAfter: { type: "integer", minimum: 0 },
    exBefore: { type: "integer", minimum: 0 },
    exAfter: { type: "integer", minimum: 0 },
    triggerEventId: { type: "string" },
  },
} as const;

const passiveResolvedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "resolvedStepCount"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    resolvedStepCount: { type: "integer", minimum: 0 },
  },
} as const;

/**
 * Issue #217設計方針C（案1、厳密値のみを公開）: `unresolvedEffectCount`は、中断が起きた時点で実際に
 * 開いていたACTION適用一覧のうち未処理のまま残った「効果単位」数の厳密値で
 * あり、静的な見積もりや上限値ではない。計数単位は実装（`countHits`、
 * `application.hits.length`の合計）と一致させる: DAMAGEは残りヒットごとに1、
 * 非DAMAGE（`APPLY_STAT_MOD`等）は残りapplication（対象1件×EffectAction1件）
 * ごとに1として数える（DAMAGE以外は常にhits.length === 1のため、結果として
 * 「残りapplication数」と同じ値になる）。まだ開始していないstep・branch・
 * iterationは、その内容を一切見積もらず常に0として扱う（`RANDOM_BRANCH`が
 * 選択・判定前に中断した場合を含む）ため、`INTERRUPTED`かつこの値が0の
 * 組合せも正当。
 */
const UNRESOLVED_EFFECT_COUNT_DESCRIPTION =
  "Exact count of unprocessed effect units left within the ACTION step that was actually open at the moment of interruption. Each remaining hit of a DAMAGE EffectAction counts as 1; each remaining application (one target x one EffectAction) of a non-DAMAGE EffectAction also counts as 1 (non-DAMAGE EffectActions always resolve to exactly one hit per application). Steps, branches, or REPEAT iterations not yet entered (including an unresolved RANDOM_BRANCH selection) always contribute 0 rather than an estimate, so INTERRUPTED with unresolvedEffectCount: 0 is a valid combination.";

const passiveInterruptedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actorUnitId", "skillDefinitionId", "reason", "unresolvedEffectCount"],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    reason: { type: "string", enum: ["OWNER_DEFEATED"] },
    unresolvedEffectCount: {
      type: "integer",
      minimum: 0,
      description: UNRESOLVED_EFFECT_COUNT_DESCRIPTION,
    },
  },
} as const;

/** `08_ドメインイベント.md`「Memoryイベント」（M7-006、Issue #179）。 */
const memoryTriggeredDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["memoryDefinitionId", "triggeredEffectIndex", "sourceSide", "triggerEventId"],
  properties: {
    memoryDefinitionId: { type: "string" },
    triggeredEffectIndex: { type: "integer", minimum: 0 },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    triggerEventId: { type: "string" },
  },
} as const;

const memoryResolvedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["memoryDefinitionId", "triggeredEffectIndex", "sourceSide", "resolvedStepCount"],
  properties: {
    memoryDefinitionId: { type: "string" },
    triggeredEffectIndex: { type: "integer", minimum: 0 },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    resolvedStepCount: { type: "integer", minimum: 0 },
  },
} as const;

const skillUseInterruptedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "actorUnitId",
    "skillDefinitionId",
    "reason",
    "resolvedEffectCount",
    "unresolvedEffectCount",
  ],
  properties: {
    actorUnitId: { type: "string" },
    skillDefinitionId: { type: "string" },
    reason: {
      type: "string",
      enum: ["ACTOR_DEFEATED", "ACTIVATION_CONDITION_UNMET", "STUNNED", "FROZEN"],
    },
    resolvedEffectCount: { type: "integer", minimum: 0 },
    unresolvedEffectCount: {
      type: "integer",
      minimum: 0,
      description: UNRESOLVED_EFFECT_COUNT_DESCRIPTION,
    },
  },
} as const;

const RUNTIME_COUNTER_SCOPE_ENUM = [
  "BATTLE",
  "BATTLE_UNIT",
  "SKILL_RUNTIME",
  "APPLIED_EFFECT",
  "EFFECT_SEQUENCE",
] as const;

const RUNTIME_COUNTER_CHANGED_COMMON_REQUIRED = [
  "ownerUnitId",
  "scope",
  "counter",
  "before",
  "after",
  "carry",
  "valueChanged",
] as const;

/**
 * `RuntimeCounterChanged`（M6最小実装、Issue #143。`APPLIED_EFFECT`スコープは
 * EFF-005/Issue #162で追加）。`carry`は観測用の繰り越し端数。`valueChanged`
 * （`before !== after`）は、carryのみの変化でもこのイベント自体は発行される
 * （追跡性のため）ことと区別するためのフィールド（Issue #143）。`skillDefinitionId`/`effectInstanceId`は`scope`に応じて排他的に
 * 存在する（`domain-event.ts`の同名フィールドと同じ規約）。`cooldownStateResponseSchema`
 * （`10_API設計.md`「CooldownStateResponse」）と同じ理由で
 * `oneOf`によるXOR制約を強制する — 現在実際に発行されるscopeは`SKILL_RUNTIME`／
 * `APPLIED_EFFECT`のみ（`BATTLE`／`BATTLE_UNIT`／`EFFECT_SEQUENCE`はCatalogロード
 * 時点で拒否されるため発行されない）のため、`oneOf`はこの2 variantだけを列挙する。
 */
export const runtimeCounterChangedDetailsSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: [...RUNTIME_COUNTER_CHANGED_COMMON_REQUIRED, "skillDefinitionId"],
      properties: {
        ownerUnitId: { type: "string" },
        scope: { const: "SKILL_RUNTIME" },
        counter: { type: "string" },
        skillDefinitionId: { type: "string" },
        before: { type: "number" },
        after: { type: "number" },
        carry: { type: "number" },
        valueChanged: { type: "boolean" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: [...RUNTIME_COUNTER_CHANGED_COMMON_REQUIRED, "effectInstanceId"],
      properties: {
        ownerUnitId: { type: "string" },
        scope: { const: "APPLIED_EFFECT" },
        counter: { type: "string" },
        effectInstanceId: { type: "string" },
        before: { type: "number" },
        after: { type: "number" },
        carry: { type: "number" },
        valueChanged: { type: "boolean" },
      },
    },
  ],
} as const;

/** `RuntimeCounterReset`（M6最小実装、Issue #143）。解決スコープ終了後にcounterを破棄した時。 */
const runtimeCounterResetDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ownerUnitId", "scope", "counter", "skillDefinitionId", "before"],
  properties: {
    ownerUnitId: { type: "string" },
    scope: { type: "string", enum: RUNTIME_COUNTER_SCOPE_ENUM },
    counter: { type: "string" },
    skillDefinitionId: { type: "string" },
    before: { type: "number" },
  },
} as const;

const DURATION_TIME_UNIT_ENUM = ["ACTION", "TURN", "BATTLE", "HIT", "SKILL_USE"] as const;
const DURATION_OWNER_ENUM = ["EFFECT_TARGET", "EFFECT_SOURCE", "BATTLE"] as const;
const CONSUMPTION_KIND_ENUM = [
  "NEXT_OUTGOING_ATTACK",
  "NEXT_INCOMING_ATTACK",
  "INCOMING_HIT",
  "OUTGOING_HIT",
  "STATUS_BLOCKED",
  "LETHAL_DAMAGE",
  "ATTRACTED_SKILL",
] as const;

const COMPARISON_OPERATOR_ENUM = ["GT", "GTE", "LT", "LTE", "EQ", "NEQ", "IN", "CONTAINS"] as const;
// Issue #649: `TARGET_EFFECT_COUNT.op`はDomain側（`condition-definition.ts`の
// `NUMERIC_COMPARISON_OPERATORS`）が数値比較6種のみを受理するため、公開契約も揃える。
const NUMERIC_COMPARISON_OPERATOR_ENUM = ["GT", "GTE", "LT", "LTE", "EQ", "NEQ"] as const;
/** 値集合の正本はDomainの`POSITION_RELATIONS`。一致は`API-OPENAPI-028`が固定する。 */
export const POSITION_RELATION_ENUM = ["IN_FRONT_OF", "ADJACENT_ORTHOGONAL"] as const;
const jsonPrimitiveSchema = { type: ["string", "number", "boolean"] } as const;
/**
 * `references.ts`の`createTargetReference`と1:1対応する制約: `BINDING`は`targetBindingId`必須、それ以外のkindは同fieldを禁止する
 * （ドメイン側「must not be set when kind is ... (only valid when kind is
 * BINDING)」）。`targetBindingId`を常にoptionalとする単一schemaでは、
 * ドメインが拒否する組み合わせ（例: `SELF`に`targetBindingId`を付与）も
 * 有効と判定してしまうため、`oneOf`でBINDING形と非BINDING形を分ける。
 */
const STAT_KIND_ENUM = [
  "MAXIMUM_HP",
  "ATTACK",
  "DEFENSE",
  "CRITICAL_RATE",
  "CRITICAL_DAMAGE_BONUS",
  "AFFINITY_BONUS",
  "ACTION_SPEED",
] as const;

const targetReferenceDetailsSchema = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "targetBindingId"],
      properties: {
        kind: { const: "BINDING" },
        targetBindingId: { type: "string" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        kind: {
          type: "string",
          enum: [
            "SELF",
            "TRIGGER_SOURCE",
            "TRIGGER_TARGET",
            "LAST_ACTION_TARGETS",
            "LAST_DAMAGED_TARGETS",
          ],
        },
      },
    },
  ],
} as const;

/**
 * `condition-definition.ts`の`ConditionDefinition`と1:1対応するOpenAPI schema
 * （`{ type: "object" }`のような任意許容ではなく、
 * `kind`を判別子にした実際の構造を検証する）。`AND`/`OR`/`NOT`は自身を再帰的に
 * 参照するため、`$id`を持つ独立schemaとして定義し`$ref`で自己参照する
 * （fastify/@fastify/swaggerを含むこのリポジトリで初めての`$id`/`$ref`使用 —
 * `ConditionDefinition`が唯一循環構造を持つCatalog型のため）。AJVは
 * `ajv.compile()`実行時にschemaツリー内の`$id`を自動的に索引するため、
 * 個別の`addSchema`登録は不要。
 */
export const CONDITION_DEFINITION_SCHEMA_ID =
  "https://muvluvgg-battle-simulator/schemas/ConditionDefinition";
export const conditionDefinitionDetailsSchema = {
  $id: CONDITION_DEFINITION_SCHEMA_ID,
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: { kind: { const: "TRUE" } },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "conditions"],
      properties: {
        kind: { const: "AND" },
        conditions: {
          type: "array",
          minItems: 1,
          items: { $ref: CONDITION_DEFINITION_SCHEMA_ID },
        },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "conditions"],
      properties: {
        kind: { const: "OR" },
        conditions: {
          type: "array",
          minItems: 1,
          items: { $ref: CONDITION_DEFINITION_SCHEMA_ID },
        },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "condition"],
      properties: {
        kind: { const: "NOT" },
        condition: { $ref: CONDITION_DEFINITION_SCHEMA_ID },
      },
    },
    // `condition-definition.ts`の`TARGET_STATE_FIELD_TYPES`: fieldごとに`value`の型が固定されている（`IS_ALIVE`/`IS_DEFEATED`はboolean、
    // `HP_RATIO`/`RESOURCE_*`はnumber、それ以外はstringのみ）。単一の
    // `value: string | number | boolean`では、Domainが拒否する組み合わせ
    // （例: `IS_ALIVE`にstring値）も有効と判定してしまうため、fieldの型別に
    // 3つのvariantへ分ける。
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "field", "op", "value"],
      properties: {
        kind: { const: "TARGET_STATE" },
        target: targetReferenceDetailsSchema,
        field: { type: "string", enum: ["IS_ALIVE", "IS_DEFEATED"] },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: { type: "boolean" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "field", "op", "value"],
      properties: {
        kind: { const: "TARGET_STATE" },
        target: targetReferenceDetailsSchema,
        field: {
          type: "string",
          enum: ["HP_RATIO", "RESOURCE_AP", "RESOURCE_PP", "RESOURCE_EX_GAUGE"],
        },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: { type: "number" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "field", "op", "value"],
      properties: {
        kind: { const: "TARGET_STATE" },
        target: targetReferenceDetailsSchema,
        field: {
          type: "string",
          enum: [
            "ATTRIBUTE",
            "UNIT_TYPE",
            "ROLE",
            "SIDE",
            "POSITION_ROW",
            "POSITION_COLUMN",
            "HAS_STATUS",
          ],
        },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: { type: "string" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "markerId"],
      properties: {
        kind: { const: "TARGET_HAS_MARKER" },
        target: targetReferenceDetailsSchema,
        markerId: { type: "string" },
        countCondition: {
          type: "object",
          additionalProperties: false,
          required: ["op", "value"],
          properties: {
            op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
            value: { type: "number" },
          },
        },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "field", "op", "value"],
      properties: {
        kind: { const: "EVENT_PAYLOAD" },
        field: { type: "string" },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: jsonPrimitiveSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "field", "op", "value"],
      properties: {
        kind: { const: "LAST_RESULT" },
        field: { type: "string" },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: jsonPrimitiveSchema,
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "counter", "op", "value"],
      properties: {
        kind: { const: "RUNTIME_COUNTER" },
        counter: { type: "string" },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: { type: "number" },
        // `condition-definition.ts`: `assertInteger(input.modulo, ..., { min: 1 })`。
        // `TURN_NUMBER.modulo`（下のvariant、RES-004・Issue #171）も同じ制約。
        modulo: { type: "integer", minimum: 1 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "op", "value"],
      properties: {
        kind: { const: "TURN_NUMBER" },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: { type: "number" },
        // `condition-definition.ts`: `assertInteger(input.modulo, ..., { min: 1 })`
        // （RES-004、Issue #171）。
        modulo: { type: "integer", minimum: 1 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "side", "excludeSelf", "op", "value"],
      properties: {
        kind: { const: "ALIVE_UNIT_COUNT" },
        side: { type: "string", enum: ["ALLY", "ENEMY", "ALL"] },
        excludeSelf: { type: "boolean" },
        op: { type: "string", enum: COMPARISON_OPERATOR_ENUM },
        value: { type: "number" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "relation"],
      properties: {
        kind: { const: "POSITION_RELATION" },
        target: targetReferenceDetailsSchema,
        relation: { type: "string", enum: POSITION_RELATION_ENUM },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "phase", "negate"],
      properties: {
        kind: { const: "RESOLUTION_PHASE" },
        phase: { type: "string", enum: ["BATTLE_START", "TURN_START", "TURN_END"] },
        negate: { type: "boolean" },
      },
    },
    // M7-001E（Issue #248、`CAP_TARGET_EFFECT_QUERY`）: `TARGET_HAS_EFFECT`。
    // `expiration.conditions`（`EffectApplied.details.expirationConditions`）で
    // 使われうるため、Domainの`ConditionDefinition`語彙と揃えて公開する。
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "categories"],
      properties: {
        kind: { const: "TARGET_HAS_EFFECT" },
        target: targetReferenceDetailsSchema,
        categories: {
          type: "array",
          minItems: 1,
          items: {
            type: "string",
            enum: ["BUFF", "DEBUFF", "STATUS", "DAMAGE_MOD", "SHIELD", "SUBUNIT"],
          },
        },
        continuousDamageKinds: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: CONTINUOUS_DAMAGE_KIND_ENUM },
        },
        statKinds: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: STAT_KIND_ENUM },
        },
      },
    },
    // Issue #649: `TARGET_HAS_EFFECT`の個数版。narrowing系フィールドは同一で、
    // `op`/`value`（非負整数のしきい値比較）を加える。
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target", "categories", "op", "value"],
      properties: {
        kind: { const: "TARGET_EFFECT_COUNT" },
        target: targetReferenceDetailsSchema,
        categories: {
          type: "array",
          minItems: 1,
          items: {
            type: "string",
            enum: ["BUFF", "DEBUFF", "STATUS", "DAMAGE_MOD", "SHIELD", "SUBUNIT"],
          },
        },
        continuousDamageKinds: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: CONTINUOUS_DAMAGE_KIND_ENUM },
        },
        statKinds: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: STAT_KIND_ENUM },
        },
        // DMG-007（Issue #187）: `TARGET_HAS_EFFECT`と同じnarrowing規約。
        effectActionDefinitionIds: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
        },
        grantedBy: { const: "SELF" },
        op: { type: "string", enum: NUMERIC_COMPARISON_OPERATOR_ENUM },
        value: { type: "number" },
      },
    },
    // R-ATR-05: 評価しているユニット自身が`target`に対して有利属性か。
    // `SELECTED_TARGET_STATE`（R-PS-09）・`EVENT_UNIT`（R-HEAL-04）は発動判定専用で
    // `expiration.conditions`へ置けない（Catalogロード時に拒否）ため、wireに現れることはなく
    // variantを持たない。`TRIGGER_UNIT`参照と、それによる`grantedBy`も同じ。
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "target"],
      properties: {
        kind: { const: "ATTRIBUTE_ADVANTAGE" },
        target: targetReferenceDetailsSchema,
      },
    },
  ],
} as const;

/**
 * `EffectApplied`（R-EFF-01）。新しい効果インスタンス追加後に発行する。
 * `durationUnit`/`initialRemaining`は`timeLimit`を持つ場合、`consumptionKind`/
 * `consumptionMaxCount`は`consumption`を持つ場合だけ存在する。
 */
/**
 * `AppliedEffect.statusKind`（`APPLY_STATUS`由来の効果だけが持つ状態異常の種別）。
 * `EffectApplied`/`EffectApplicationRejected`の`details`と、
 * `EffectStateResponse`（`simulation-schema.ts`）が共有する。
 */
/**
 * `EffectApplied.statusKind`ほか。値集合の正本はDomainの`STATUS_KINDS`
 * （一致は`API-OPENAPI-028`が固定する）。
 */
export const STATUS_KIND_ENUM = [
  "STUN",
  "FREEZE",
  "BLIND",
  "STEALTH",
  "EVASION",
  "DAMAGE_IMMUNITY",
  "CRITICAL_GUARANTEE",
  "CRITICAL_PREVENTION",
  "GUARANTEED_HIT",
  "HIT_EVASION",
  "CONFUSION",
  "DAMAGE_TO_HEAL",
  "ATTRACTION",
] as const;

const effectAppliedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  // R-MEM-04（Issue #179）: Memory由来の付与は`sourceUnitId`を持たず`sourceSide`を
  // 持つ（`08_ドメインイベント.md`「Memoryイベントは`sourceUnitId`を持たず、
  // `sourceSide`を持つ」）ため、`sourceUnitId`は必須にしない。
  required: [
    "effectInstanceId",
    "effectActionDefinitionId",
    "targetUnitId",
    "duplicate",
    "kindKey",
    "effectKind",
    "categories",
    "magnitude",
    "linkedEffectGroupId",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    sourceUnitId: { type: "string" },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    targetUnitId: { type: "string" },
    duplicate: { type: "boolean" },
    kindKey: { type: "string" },
    // M7-011（Issue #265、`EFFECT_APPLIED_CLASSIFICATION_PAYLOAD`）: 付与した効果の
    // 分類（`domain-event.ts`の`EffectApplied.effectKind`/`categories`）。
    // `TriggerDefinition`の`EVENT_PAYLOAD`が「デバフが付与された際」等を表現する
    // ために必須で、R-STS-01により状態異常は`STATUS`と`DEBUFF`の両方を持つ。
    // 効果量0の能力値補正（呼応0個の防御低下など）はどの分類にも属さず空配列になる。
    effectKind: { type: "string", enum: EFFECT_ACTION_KIND_ENUM },
    categories: {
      type: "array",
      items: { type: "string", enum: EFFECT_CATEGORY_ENUM },
    },
    magnitude: { type: "number" },
    // TGT-004フェーズ3（Issue #167、R-ACTN-03）: `APPLY_STATUS`由来の付与だけが持つ
    // （`domain-event.ts`の`EffectApplied.statusKind`。M7-009／Issue #182で公開文書へ追記）。
    statusKind: { type: "string", enum: STATUS_KIND_ENUM },
    // 継続ダメージの付与だけが持つ。
    continuousDamageKind: { type: "string", enum: CONTINUOUS_DAMAGE_KIND_ENUM },
    durationUnit: { type: "string", enum: DURATION_TIME_UNIT_ENUM },
    durationOwner: { type: "string", enum: DURATION_OWNER_ENUM },
    initialRemaining: { type: "integer", minimum: 1 },
    remainingCount: { type: "integer", minimum: 0 },
    consumptionKind: { type: "string", enum: CONSUMPTION_KIND_ENUM },
    consumptionMaxCount: { type: "integer", minimum: 1 },
    consumptionRemaining: { type: "integer", minimum: 0 },
    expirationConditions: { type: "array", items: conditionDefinitionDetailsSchema },
    linkedEffectGroupId: { type: ["string", "null"] },
    grantedActionId: { type: "string" },
    grantedTurnNumber: { type: "integer", minimum: 1 },
    snapshot: { type: "object", additionalProperties: { type: "number" } },
  },
  oneOf: requiredOnlyFor("effectKind", EFFECT_ACTION_KIND_ENUM, "APPLY_CONTINUOUS_DAMAGE", [
    "continuousDamageKind",
  ]),
} as const;

const EFFECT_APPLICATION_REJECTION_REASON_ENUM = ["IMMUNITY"] as const;

/**
 * `EffectApplicationRejected`（R-EFF-03、M7-001B、Issue #243）。`EFFECT_IMMUNITY`
 * 由来の有効な免疫が対象カテゴリの新規付与を拒否した直後に発行する。
 * 防いだ付与の分類は`EffectApplied`と同じ規約で持つ（`statusKind`は`APPLY_STATUS`、
 * `continuousDamageKind`は継続ダメージの場合だけ）。
 */
const effectApplicationRejectedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  // R-MEM-04（Issue #179）: `EFFECT_APPLIED`と同じ理由で`sourceUnitId`は必須にしない。
  required: [
    "battleUnitId",
    "effectActionDefinitionId",
    "effectKind",
    "categories",
    "blockingEffectInstanceId",
    "reason",
  ],
  properties: {
    battleUnitId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    effectKind: { type: "string", enum: EFFECT_ACTION_KIND_ENUM },
    // 分類を持たない効果を定義IDの一致で防いだ場合は空配列になる。
    categories: {
      type: "array",
      items: { type: "string", enum: EFFECT_CATEGORY_ENUM },
    },
    sourceUnitId: { type: "string" },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    blockingEffectInstanceId: { type: "string" },
    reason: { type: "string", enum: EFFECT_APPLICATION_REJECTION_REASON_ENUM },
    statusKind: { type: "string", enum: STATUS_KIND_ENUM },
    continuousDamageKind: { type: "string", enum: CONTINUOUS_DAMAGE_KIND_ENUM },
  },
  oneOf: requiredOnlyFor("effectKind", EFFECT_ACTION_KIND_ENUM, "APPLY_CONTINUOUS_DAMAGE", [
    "continuousDamageKind",
  ]),
} as const;

/** `EffectiveEffectChanged`（R-EFF-05）。`before`/`after`はグループに1件も採用中のインスタンスが無い場合だけ省略する。 */
const effectiveEffectChangedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "kindKey"],
  properties: {
    battleUnitId: { type: "string" },
    kindKey: { type: "string" },
    before: { type: "string" },
    after: { type: "string" },
  },
} as const;

const COMBAT_STAT_CHANGE_REASON_ENUM = ["EFFECT_APPLIED", "EFFECT_EXPIRED", "EFFECT_REMOVED"];

/**
 * R-TEX-04（TEX-004、Issue #430）: 戦術演習のブレイク強化による`baseCombatStats`の
 * 書き換えを契機とする再計算。効果の増減を伴わない唯一の契機であり、通常戦闘では
 * 発生しない——`Q-TEX-08`（既存契約を変更しない）に従い、この理由を含む列挙は
 * 演習エンドポイントの公開文書だけが持つ（`EXERCISE_EVENT_DETAILS_SCHEMA_BY_TYPE`）。
 */
const EXERCISE_COMBAT_STAT_CHANGE_REASON_ENUM = [
  ...COMBAT_STAT_CHANGE_REASON_ENUM,
  "BREAK_ENHANCEMENT",
];

/** `CombatStatChanged`（R-STA-04）。実際に値が変わったstatごとに発行する。 */
const combatStatChangedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "stat", "before", "after", "reason"],
  properties: {
    battleUnitId: { type: "string" },
    stat: { type: "string", enum: STAT_KIND_ENUM },
    before: { type: "number" },
    after: { type: "number" },
    reason: { type: "string", enum: COMBAT_STAT_CHANGE_REASON_ENUM },
  },
} as const;

/** 演習だけが発行し得る`BREAK_ENHANCEMENT`を加えた`CombatStatChanged`（上の注記参照）。 */
const exerciseCombatStatChangedDetailsSchema = {
  ...combatStatChangedDetailsSchema,
  properties: {
    ...combatStatChangedDetailsSchema.properties,
    reason: { type: "string", enum: EXERCISE_COMBAT_STAT_CHANGE_REASON_ENUM },
  },
} as const;

/**
 * `ResourceCapacityChanged`（G-09、M7-002A／Issue #255）。`MODIFY_RESOURCE_CAPACITY`
 * 由来のAppliedEffectの付与・失効・解除でAP/PP/EXゲージの最大値が実際に変わった時だけ
 * 発行する。`resource: HP`の上限は`MAXIMUM_HP` CombatStatであり`COMBAT_STAT_CHANGED`が
 * 表すため、この`resource`はゲージ3種（`RESOURCE_KIND_ENUM`）だけを取る。
 */
const resourceCapacityChangedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "resource", "before", "after", "reason"],
  properties: {
    battleUnitId: { type: "string" },
    resource: { type: "string", enum: RESOURCE_KIND_ENUM },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
    reason: { type: "string", enum: COMBAT_STAT_CHANGE_REASON_ENUM },
  },
} as const;

/** 演習だけが発行し得る`BREAK_ENHANCEMENT`を加えた`ResourceCapacityChanged`。 */
const exerciseResourceCapacityChangedDetailsSchema = {
  ...resourceCapacityChangedDetailsSchema,
  properties: {
    ...resourceCapacityChangedDetailsSchema.properties,
    reason: { type: "string", enum: EXERCISE_COMBAT_STAT_CHANGE_REASON_ENUM },
  },
} as const;

/** `EffectDurationReduced`（R-EFF-04/06、EFF-003。TGT-004フェーズ1/Issue #167でSKILL_USE単位を追加）。行動・ターン・スキル使用単位効果の残り回数を1減らすたびに発行する。 */
export const effectDurationReducedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectInstanceId", "battleUnitId", "unit", "before", "after"],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    unit: { type: "string", enum: ["ACTION", "TURN", "SKILL_USE"] },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
  },
} as const;

/** `StunDurationChanged`（R-STS-02、Issue #180）。気絶の既存インスタンスへ、より長い残り回数の再付与が到達し差し替えた時に発行する。 */
const stunDurationChangedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectInstanceId", "battleUnitId", "remainingBefore", "remainingAfter", "reason"],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    remainingBefore: { type: "integer", minimum: 0 },
    remainingAfter: { type: "integer", minimum: 0 },
    reason: { type: "string", enum: ["REGRANT_EXTENDED"] },
  },
} as const;

/** `FreezeRemoved`（R-STS-03、Issue #183）。対象の凍結中にDAMAGE EffectActionのヒットが確定した直後、増幅済み最終ダメージとともに発行する。 */
const freezeRemovedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectInstanceId", "battleUnitId", "triggeringDamage"],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    triggeringDamage: { type: "integer", minimum: 0 },
  },
} as const;

/** `EffectConsumptionChanged`（R-EFF-07、EFF-003）。消費条件の成立ごとに消費残り回数の変化を発行する。 */
const effectConsumptionChangedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["effectInstanceId", "battleUnitId", "kind", "before", "after"],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    kind: { type: "string", enum: CONSUMPTION_KIND_ENUM },
    before: { type: "integer", minimum: 0 },
    after: { type: "integer", minimum: 0 },
  },
} as const;

const EFFECT_EXPIRATION_REASON_ENUM = [
  "TIME_LIMIT",
  "CONSUMPTION",
  "EXPIRATION_CONDITION",
  // R-SHD-01第3項（DMG-004、Issue #194）／R-SUB-01（DMG-005、Issue #190）の個別
  // 消滅条件。`domain-event.ts`の`EffectExpirationReason`が持つ値をこの公開enumが
  // 落としていると、シールド枯渇・サブユニット枯渇による失効ログがschema検証で
  // 弾かれる（DMG-005で`SUBUNIT_DEPLETED`を追加するのに合わせ、DMG-004時点で
  // 追加漏れだった`SHIELD_DEPLETED`もここで揃える）。
  "SHIELD_DEPLETED",
  "SUBUNIT_DEPLETED",
  // R-EFF-10（`APPLY_SHIELD`拡張、Issue #660）: 当初`MarkerRemoved`専用だった
  // 付与者戦闘不能による解除契機を`AppliedEffect`（Shield等）へ拡張したもの。
  "SOURCE_DEFEATED",
  "LINKED_GROUP_CASCADE",
] as const;

/** `EffectExpired`（R-EFF-04/06/07/08/09、EFF-003）。効果インスタンスの失効直後に発行する。 */
const effectExpiredDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectInstanceId",
    "battleUnitId",
    "effectActionDefinitionId",
    "kindKey",
    "reason",
    "linkedEffectGroupId",
    "cascaded",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    kindKey: { type: "string" },
    reason: { type: "string", enum: EFFECT_EXPIRATION_REASON_ENUM },
    linkedEffectGroupId: { type: ["string", "null"] },
    cascaded: { type: "boolean" },
  },
} as const;

const EFFECT_REMOVAL_REASON_ENUM = ["REMOVED", "LINKED_GROUP_CASCADE"] as const;

/** `EffectRemoved`（R-EFF-02/R-EFF-09、M7-001）。`REMOVE_EFFECTS`で`AppliedEffect`を解除した直後に発行する。`EffectExpired`と同じ形だが`reason`が解除固有。 */
const effectRemovedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "effectInstanceId",
    "battleUnitId",
    "effectActionDefinitionId",
    "kindKey",
    "reason",
    "linkedEffectGroupId",
    "cascaded",
  ],
  properties: {
    effectInstanceId: { type: "string" },
    battleUnitId: { type: "string" },
    effectActionDefinitionId: { type: "string" },
    kindKey: { type: "string" },
    reason: { type: "string", enum: EFFECT_REMOVAL_REASON_ENUM },
    linkedEffectGroupId: { type: ["string", "null"] },
    cascaded: { type: "boolean" },
  },
} as const;

const MARKER_STACK_POLICY_ENUM = ["ADD", "KEEP_EXISTING", "REFRESH", "REPLACE"] as const;

/** `MarkerApplied`（R-EFF-10）。新しい`MarkerState`インスタンス追加後に発行する。`EffectApplied`と同じ「持つ場合だけ対応フィールドを持つ」規約。 */
const markerAppliedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "markerInstanceId",
    "markerId",
    "targetUnitId",
    "stackCount",
    "stackMax",
    "linkedEffectGroupId",
    ...MARKER_TOTAL_CHANGE_KEYS,
  ],
  properties: {
    markerInstanceId: { type: "string" },
    markerId: { type: "string" },
    // R-MEM-04（REL-008、Issue #263）: Memory由来の付与は`sourceUnitId`を持たず
    // `sourceSide`を持つ（`EFFECT_APPLIED`と同じ規約）。
    sourceUnitId: { type: "string" },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    targetUnitId: { type: "string" },
    stackCount: { type: "integer", minimum: 0 },
    stackMax: { type: ["integer", "null"], minimum: 1 },
    durationUnit: { type: "string", enum: DURATION_TIME_UNIT_ENUM },
    durationOwner: { type: "string", enum: DURATION_OWNER_ENUM },
    initialRemaining: { type: "integer", minimum: 1 },
    remainingCount: { type: "integer", minimum: 0 },
    consumptionKind: { type: "string", enum: CONSUMPTION_KIND_ENUM },
    consumptionMaxCount: { type: "integer", minimum: 1 },
    consumptionRemaining: { type: "integer", minimum: 0 },
    expirationConditions: { type: "array", items: { $ref: CONDITION_DEFINITION_SCHEMA_ID } },
    linkedEffectGroupId: { type: ["string", "null"] },
    ...MARKER_TOTAL_CHANGE_PROPERTIES,
  },
} as const;

/** `MarkerUpdated`（R-EFF-10）。既存`MarkerState`のスタック数・Duration変更後に発行する。`policy`はAPPLY_MARKER経由の更新だけ持つ（`domain-event.ts`の`MarkerUpdated`コメント参照）。 */
const markerUpdatedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "markerInstanceId",
    "markerId",
    "targetUnitId",
    "stackBefore",
    "stackAfter",
    "linkedEffectGroupId",
    ...MARKER_TOTAL_CHANGE_KEYS,
  ],
  properties: {
    markerInstanceId: { type: "string" },
    markerId: { type: "string" },
    targetUnitId: { type: "string" },
    // R-MEM-04（REL-008、Issue #263）: `MARKER_APPLIED`と同じexactly-one union。
    sourceUnitId: { type: "string" },
    sourceSide: { type: "string", enum: ["ALLY", "ENEMY"] },
    policy: { type: "string", enum: MARKER_STACK_POLICY_ENUM },
    stackBefore: { type: "integer", minimum: 0 },
    stackAfter: { type: "integer", minimum: 0 },
    durationUnit: { type: "string", enum: ["ACTION", "TURN"] },
    remainingBefore: { type: "integer", minimum: 0 },
    remainingAfter: { type: "integer", minimum: 0 },
    linkedEffectGroupId: { type: ["string", "null"] },
    ...MARKER_TOTAL_CHANGE_PROPERTIES,
  },
} as const;

/**
 * `SOURCE_DEFEATED`は`duration.removeOnSourceDefeated`による解除契機
 * （R-EFF-10／M7-020／Issue #279）。当初`MarkerRemoved`専用だったが、
 * `APPLY_SHIELD`拡張（Issue #660）により`EFFECT_EXPIRATION_REASON_ENUM`にも
 * 含む（`EffectExpired`が運ぶ）。
 */
const MARKER_REMOVAL_REASON_ENUM = [
  "REMOVED",
  "TIME_LIMIT",
  "CONSUMPTION",
  "EXPIRATION_CONDITION",
  "SOURCE_DEFEATED",
  "SHIELD_DEPLETED",
  "SUBUNIT_DEPLETED",
  "LINKED_GROUP_CASCADE",
  "STACK_DECAY",
] as const;

/** `MarkerRemoved`（R-EFF-10/R-EFF-09）。`MarkerState`を除去した直後に発行する。`EffectExpired`と同じcascade表現。 */
const markerRemovedDetailsSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "markerInstanceId",
    "markerId",
    "targetUnitId",
    "reason",
    "linkedEffectGroupId",
    "cascaded",
    ...MARKER_TOTAL_CHANGE_KEYS,
  ],
  properties: {
    markerInstanceId: { type: "string" },
    markerId: { type: "string" },
    targetUnitId: { type: "string" },
    reason: { type: "string", enum: MARKER_REMOVAL_REASON_ENUM },
    linkedEffectGroupId: { type: ["string", "null"] },
    cascaded: { type: "boolean" },
    ...MARKER_TOTAL_CHANGE_PROPERTIES,
  },
} as const;

/**
 * R-CEX-05・R-TWR-05 #5: 付与した編成が終了したことによる解除。編成が交代する複合戦術演習と
 * 総力戦だけで起こるため、他のエンドポイントの列挙へは足さない（`Q-TEX-08`）。
 */
const SOURCE_FORMATION_ENDED_REASON = "SOURCE_FORMATION_ENDED";

const formationChangeEffectExpiredDetailsSchema = {
  ...effectExpiredDetailsSchema,
  properties: {
    ...effectExpiredDetailsSchema.properties,
    reason: {
      type: "string",
      enum: [...EFFECT_EXPIRATION_REASON_ENUM, SOURCE_FORMATION_ENDED_REASON],
    },
  },
} as const;

const formationChangeMarkerRemovedDetailsSchema = {
  ...markerRemovedDetailsSchema,
  properties: {
    ...markerRemovedDetailsSchema.properties,
    reason: {
      type: "string",
      enum: [...MARKER_REMOVAL_REASON_ENUM, SOURCE_FORMATION_ENDED_REASON],
    },
  },
} as const;

/**
 * 種別ごとの`details`。同じ種別が排他的な複数の形を持つ場合だけ配列で並べ、それぞれを独立した
 * variantとして公開する。
 */
type EventDetailsSchemas = Readonly<Record<string, object | readonly object[]>>;

/**
 * `type`（大文字スネークケースのイベント種別、`toUpperSnakeCase`の変換結果）
 * から、対応する`details`schemaへのlookup。`ActionCompleting`/
 * `ActionCompleted`、`TurnStarted`/`TurnCompleting`/`TurnCompleted`は
 * 構造上同一payloadだが、`type`ごとに別エントリを持つ（`oneOf`側で`type`を
 * `const`固定するための discriminator は`type`自身であり、`details`の形が
 * 同じでも判別に問題はない）。
 *
 * 戦術演習だけが発行するイベント（`EXERCISE_EVENT_DETAILS_SCHEMA_BY_TYPE`）はここに
 * 含めない。通常戦闘のレスポンスに現れ得ないvariantを既存エンドポイントの公開Schema
 * へ足すと、生成クライアントのunionが変わり`Q-TEX-08`（既存契約を変更しない）に反する。
 */
const EVENT_DETAILS_SCHEMA_BY_TYPE: EventDetailsSchemas = {
  BATTLE_STARTED: battleStartedDetailsSchema,
  TURN_STARTED: turnNumberOnlyDetailsSchema,
  RESOURCES_RECOVERED: resourcesRecoveredDetailsSchema,
  ACTION_QUEUE_CREATED: actionQueueCreatedDetailsSchema,
  ACTION_RESERVATION_REMOVED: actionReservationRemovedDetailsSchema,
  ACTION_QUEUE_REORDERED: actionQueueReorderedDetailsSchema,
  ACTION_STARTED: actionStartedDetailsSchema,
  ACTION_WAITED: actionWaitedDetailsSchema,
  TARGETS_SELECTED: [targetsSelectedDetailsSchema, memoryTargetsSelectedDetailsSchema],
  SKILL_USE_STARTING: skillUseStartingDetailsSchema,
  SKILL_USE_STARTED: skillUseStartedDetailsSchema,
  SKILL_USE_COMPLETED: skillUseCompletedDetailsSchema,
  EFFECT_STEP_STARTING: effectStepStartingDetailsSchema,
  EFFECT_STEP_SKIPPED: effectStepSkippedDetailsSchema,
  EFFECT_STEP_COMPLETED: effectStepCompletedDetailsSchema,
  RANDOM_BRANCH_SELECTED: randomBranchSelectedDetailsSchema,
  EFFECT_ACTION_STARTING: effectActionStartingDetailsSchema,
  EFFECT_ACTION_COMPLETED: effectActionCompletedDetailsSchema,
  UNIT_BEING_ATTACKED: unitBeingAttackedDetailsSchema,
  UNIT_ATTACKED: unitAttackedDetailsSchema,
  HIT_CONFIRMED: hitConfirmedDetailsSchema,
  EVASION_ACTIVATED: evasionActivatedDetailsSchema,
  BLINDNESS_CHECK_RESOLVED: blindnessCheckResolvedDetailsSchema,
  EFFECT_MISSED: effectMissedDetailsSchema,
  SKILL_MISSED: skillMissedDetailsSchema,
  CRITICAL_CHECK_RESOLVED: criticalCheckResolvedDetailsSchema,
  DAMAGE_WILL_BE_APPLIED: damageWillBeAppliedDetailsSchema,
  DAMAGE_CALCULATED: damageCalculatedDetailsSchema,
  SHIELD_CONSUMED: shieldConsumedDetailsSchema,
  SUB_UNIT_DAMAGED: subUnitDamagedDetailsSchema,
  HIT_POINT_REDUCED: hitPointReducedDetailsSchema,
  DAMAGE_APPLIED: damageAppliedDetailsSchema,
  DAMAGE_CONVERTED_TO_HEAL: damageConvertedToHealDetailsSchema,
  LINKED_DAMAGE_GENERATED: linkedDamageGeneratedDetailsSchema,
  DAMAGE_REDIRECTED: damageRedirectedDetailsSchema,
  REFLECTED_DAMAGE_GENERATED: reflectedDamageGeneratedDetailsSchema,
  LETHAL_DAMAGE_SURVIVED: lethalDamageSurvivedDetailsSchema,
  HEAL_APPLIED: healAppliedDetailsSchema,
  HEALING_TRANSFERRED: healingTransferredDetailsSchema,
  CONTINUOUS_DAMAGE_APPLIED: continuousDamageAppliedDetailsSchema,
  UNIT_DEFEATED: unitDefeatedDetailsSchema,
  ACTION_COMPLETING: actorEffectiveActionDetailsSchema,
  ACTION_COMPLETED: actorEffectiveActionDetailsSchema,
  COOLDOWN_STARTED: cooldownStartedDetailsSchema,
  COOLDOWN_REDUCED: cooldownReducedDetailsSchema,
  COOLDOWN_COMPLETED: cooldownCompletedDetailsSchema,
  CHARGE_STARTED: chargeStartedDetailsSchema,
  CHARGE_RELEASED: chargeReleasedDetailsSchema,
  CHARGE_RELEASE_COMPLETED: chargeReleaseCompletedDetailsSchema,
  CHARGE_RELEASE_INTERRUPTED: chargeReleaseInterruptedDetailsSchema,
  CHARGE_CANCELLED: chargeCancelledDetailsSchema,
  CHARGE_HELD_BY_FREEZE: chargeHeldByFreezeDetailsSchema,
  TURN_COMPLETING: turnNumberOnlyDetailsSchema,
  TURN_COMPLETED: turnNumberOnlyDetailsSchema,
  BATTLE_COMPLETED: battleCompletedDetailsSchema,
  RESOURCE_CHANGED: resourceChangedDetailsSchema,
  PASSIVE_POINT_CONSUMED: passivePointConsumedDetailsSchema,
  EXTRA_GAUGE_INCREASED: extraGaugeIncreasedDetailsSchema,
  EXTRA_GAUGE_OVERFLOW_DISCARDED: extraGaugeOverflowDiscardedDetailsSchema,
  PASSIVE_ACTIVATED: passiveActivatedDetailsSchema,
  PASSIVE_RESOLVED: passiveResolvedDetailsSchema,
  PASSIVE_INTERRUPTED: passiveInterruptedDetailsSchema,
  MEMORY_TRIGGERED: memoryTriggeredDetailsSchema,
  MEMORY_RESOLVED: memoryResolvedDetailsSchema,
  SKILL_USE_INTERRUPTED: skillUseInterruptedDetailsSchema,
  RUNTIME_COUNTER_CHANGED: runtimeCounterChangedDetailsSchema,
  RUNTIME_COUNTER_RESET: runtimeCounterResetDetailsSchema,
  EFFECT_APPLIED: effectAppliedDetailsSchema,
  EFFECT_MERGED: effectMergedDetailsSchema,
  EFFECT_APPLICATION_REJECTED: effectApplicationRejectedDetailsSchema,
  EFFECTIVE_EFFECT_CHANGED: effectiveEffectChangedDetailsSchema,
  COMBAT_STAT_CHANGED: combatStatChangedDetailsSchema,
  RESOURCE_CAPACITY_CHANGED: resourceCapacityChangedDetailsSchema,
  EFFECT_DURATION_REDUCED: effectDurationReducedDetailsSchema,
  STUN_DURATION_CHANGED: stunDurationChangedDetailsSchema,
  FREEZE_REMOVED: freezeRemovedDetailsSchema,
  EFFECT_CONSUMPTION_CHANGED: effectConsumptionChangedDetailsSchema,
  EFFECT_EXPIRED: effectExpiredDetailsSchema,
  EFFECT_REMOVED: effectRemovedDetailsSchema,
  MARKER_APPLIED: markerAppliedDetailsSchema,
  MARKER_UPDATED: markerUpdatedDetailsSchema,
  MARKER_REMOVED: markerRemovedDetailsSchema,
} as const;

/**
 * `events[].type`と`details`の対応をOpenAPI公開文書へ固定する。`details`だけを
 * `anyOf`で列挙すると、`type`とは無関係にどれか一つの形へ一致すればよくなり、
 * 実際には存在しない組み合わせ（例: `type: "DAMAGE_APPLIED"`に
 * `TurnStarted`の`details`）を検証が通してしまう。ここではイベント全体
 * （`type`を`const`で固定した各variant）を`oneOf`にすることで、`type`と
 * `details`の組み合わせ自体を検証対象にする。各variantは`type`の値で
 * 一意に排他となるため（`details`の形が複数variant間で重複していても）、
 * `oneOf`が「複数一致で失敗」になることはない。
 *
 * この`oneOf`は「今のAPI v1が発行し得る種別の全量」（と旧ログだけに残る
 * `LEGACY_LOG_EVENT_TYPES`）を文書化したものであり、
 * ワイヤー契約としての閉じた集合ではない。`10_API設計.md`「バージョニング」は
 * 新しいイベント種別の追加を後方互換な変更と定めており、実行時schemaの`type`は
 * `{ type: "string" }` のまま（このファイル冒頭の`battleLogEventResponseSchema`）。
 * その非対称性は`description`で公開文書にも明示する。
 */
const UNKNOWN_EVENT_TYPE_TOLERANCE_DESCRIPTION =
  "Battle log event. The listed type values are the complete set this API version can currently emit; " +
  "adding a new event type is a backward-compatible change under the v1 contract " +
  "(10_API設計.md「バージョニング」). Clients must not reject the whole response solely because " +
  "an event carries an unrecognized type — skip or generically render the event instead.";

/**
 * 戦術演習（`POST /api/v1/tactical-exercises`）のレスポンスだけに現れるイベント種別と、
 * 演習だけが取り得る`reason`を持つ差し替え版（R-TEX-02〜04）。通常戦闘の
 * `EVENT_DETAILS_SCHEMA_BY_TYPE`へは足さず、ここで重ねる。
 */
const EXERCISE_EVENT_DETAILS_SCHEMA_BY_TYPE: EventDetailsSchemas = {
  ...EVENT_DETAILS_SCHEMA_BY_TYPE,
  BATTLE_COMPLETED: exerciseBattleCompletedDetailsSchema,
  COMBAT_STAT_CHANGED: exerciseCombatStatChangedDetailsSchema,
  RESOURCE_CAPACITY_CHANGED: exerciseResourceCapacityChangedDetailsSchema,
  EXERCISE_SCORE_ACCUMULATED: exerciseScoreAccumulatedDetailsSchema,
  EXERCISE_SCORE_DEDUCTED: exerciseScoreDeductedDetailsSchema,
  UNIT_BROKEN: unitBrokenDetailsSchema,
  UNIT_REVIVED: unitRevivedDetailsSchema,
};

function toEventDocSchema(detailsSchemaByType: EventDetailsSchemas) {
  return {
    description: UNKNOWN_EVENT_TYPE_TOLERANCE_DESCRIPTION,
    oneOf: Object.entries(detailsSchemaByType).flatMap(([type, detailsSchemas]) =>
      [detailsSchemas].flat().map((detailsSchema: object) => ({
        ...battleLogEventResponseSchema,
        properties: {
          ...battleLogEventResponseSchema.properties,
          type: { const: type },
          details: detailsSchema,
        },
      })),
    ),
  };
}

/** `POST /api/v1/battle-simulations`の公開文書が使うイベントunion（演習専用variantを含まない）。 */
export const battleLogEventResponseDocSchema = toEventDocSchema(EVENT_DETAILS_SCHEMA_BY_TYPE);

/** `POST /api/v1/tactical-exercises`の公開文書が使うイベントunion（演習専用variantを含む）。 */
export const exerciseBattleLogEventResponseDocSchema = toEventDocSchema(
  EXERCISE_EVENT_DETAILS_SCHEMA_BY_TYPE,
);

/** 演習のレスポンスにだけ現れるイベント種別。エンドポイント別unionの差分を機械照合するために公開する。 */
export const EXERCISE_ONLY_EVENT_TYPES = [
  "EXERCISE_SCORE_ACCUMULATED",
  "EXERCISE_SCORE_DEDUCTED",
  "UNIT_BROKEN",
  "UNIT_REVIVED",
] as const;

/**
 * 総力戦のレスポンスだけに現れるイベント種別（R-TWR-03・04）。通常戦闘と戦術演習の
 * unionへは足さず、既存エンドポイントの契約を変えない。
 */
const TOTAL_WAR_ONLY_EVENT_DETAILS_SCHEMA_BY_TYPE: EventDetailsSchemas = {
  FORMATION_DEFEATED: formationDefeatedDetailsSchema,
  FORMATION_DEPLOYED: formationDeployedDetailsSchema,
};

/** 総力戦のレスポンスが使うイベントunion（総力戦専用variantを含み、演習専用variantを含まない）。 */
export const totalWarBattleLogEventResponseDocSchema = toEventDocSchema({
  ...EVENT_DETAILS_SCHEMA_BY_TYPE,
  BATTLE_COMPLETED: totalWarBattleCompletedDetailsSchema,
  EFFECT_EXPIRED: formationChangeEffectExpiredDetailsSchema,
  MARKER_REMOVED: formationChangeMarkerRemovedDetailsSchema,
  ...TOTAL_WAR_ONLY_EVENT_DETAILS_SCHEMA_BY_TYPE,
});

/** 総力戦のレスポンスにだけ現れるイベント種別。エンドポイント別unionの差分を機械照合するために公開する。 */
export const TOTAL_WAR_ONLY_EVENT_TYPES = ["FORMATION_DEFEATED", "FORMATION_DEPLOYED"] as const;

/**
 * 複合戦術演習のレスポンスが使うイベントunion（R-CEX-04～07）。演習専用・総力戦専用のvariantを
 * どちらも含み、複合戦術演習だけの種別と`reason`を重ねる。
 */
export const combinedExerciseBattleLogEventResponseDocSchema = toEventDocSchema({
  ...EXERCISE_EVENT_DETAILS_SCHEMA_BY_TYPE,
  ...TOTAL_WAR_ONLY_EVENT_DETAILS_SCHEMA_BY_TYPE,
  BATTLE_COMPLETED: combinedExerciseBattleCompletedDetailsSchema,
  UNIT_BROKEN: combinedExerciseUnitBrokenDetailsSchema,
  EFFECT_EXPIRED: formationChangeEffectExpiredDetailsSchema,
  MARKER_REMOVED: formationChangeMarkerRemovedDetailsSchema,
  FORMATION_ENDED: formationEndedDetailsSchema,
});

/** 複合戦術演習のレスポンスにだけ現れるイベント種別。エンドポイント別unionの差分を機械照合するために公開する。 */
export const COMBINED_EXERCISE_ONLY_EVENT_TYPES = ["FORMATION_ENDED"] as const;
