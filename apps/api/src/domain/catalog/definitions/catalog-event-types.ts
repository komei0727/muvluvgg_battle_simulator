import {
  CONTINUOUS_DAMAGE_KINDS,
  EFFECT_ACTION_KINDS,
  GAUGE_CAPACITY_RESOURCES,
  STAT_KINDS,
  STATUS_KINDS,
  type EventCategory,
  type SkillType,
} from "./catalog-enums.js";
import { ATTACK_TYPES } from "./attack-definition.js";
import type { EventUnitRole } from "./event-unit-role.js";
import {
  BOOLEAN,
  catalogId,
  enumListOf,
  enumOf,
  NUMBER,
  optional,
  optionalFlag,
  RUNTIME_ID,
  DIAGNOSTIC,
  TEXT,
  UNCOMPARABLE,
  type EventPayloadField,
} from "./event-payload-field.js";

/** 契機を宣言する側。PSとカウンター更新は所有ユニットを持ち、メモリーは陣営だけを持つ。 */
export type TriggerOwnerKind = "UNIT" | "MEMORY";

/**
 * イベントの発生元。`SIDE`はメモリー由来でユニットを持たない発生元、`SYSTEM`は戦闘・ターンの
 * 進行そのもの。どれにも当てはまらない（ユニットも陣営も無い）記録は整合性違反とする。
 */
export type EventSourceKind = "UNIT" | "SIDE" | "SYSTEM";

/** イベントが持つ対象の数。`NONE`は対象の概念が無いことを表し、選出結果0体とは区別する。 */
export type EventTargetCount = "NONE" | "ONE" | "MANY";

/**
 * 契機の対象情報がどの段階のものか。`PREVIEW`は開始前の予備選出、`UNDETERMINED`は抽選などで
 * まだIDが定まらない指定、`CONFIRMED`は本確定後の対象を表す。
 */
export type TargetInformationState = "NONE" | "UNDETERMINED" | "PREVIEW" | "CONFIRMED";

/**
 * イベントが属するスキル使用と、通常の発動時点（R-ATM-01〜03）でのその確定状況。
 *
 * - `NONE`: スキル使用IDを持たない。
 * - `UNSETTLED`: 使用IDはあるが、その使用が完了・中断する前に候補を解決する。
 * - `SETTLED`: 使用IDがあり、候補の解決時には使用が完了・中断している。
 * - `SOMETIMES`: 経路によって使用IDを持ち、持つ経路では`SETTLED`になる。
 */
export type TriggerSkillUseState = "NONE" | "UNSETTLED" | "SETTLED" | "SOMETIMES";

/** 直接指定できない理由。違反メッセージにも使う。 */
export type NonTriggerableReason =
  | "OBSERVATION_ONLY"
  | "INTERNAL_TIMING"
  | "MATCHED_VIA_OTHER_EVENT";

export type EventTriggerUse =
  | {
      readonly kind: "ALLOWED";
      /** 指定フィールドの値で発行経路が分かれるイベントの、契機になれる経路と使用の確定状況。 */
      readonly routes?: {
        readonly field: string;
        readonly skillUseByValue: Readonly<Record<string, TriggerSkillUseState>>;
      };
    }
  | {
      readonly kind: "FORBIDDEN";
      readonly reason: NonTriggerableReason;
      /** 直接指定の代わりに、別イベントを宣言した契機へ一方向に照合する。 */
      readonly matchedAs?: {
        readonly eventType: string;
        readonly owners: readonly TriggerOwnerKind[];
      };
    };

/**
 * 発生後に変わり得るため、発行側が発生時点の値を渡し、記録側がイベントIDに結び付けて保持する
 * 情報。イベント本体（公開ログ）には含めない。
 */
export type EventTimeFact = "TARGET_MAXIMUM_HP" | "HP_OWNER_MAXIMUM_HP";

export interface EventDefinition {
  readonly category: EventCategory | "DIAGNOSTIC";
  readonly trigger: EventTriggerUse;
  readonly source: readonly EventSourceKind[];
  readonly targets: readonly EventTargetCount[];
  readonly targetStates: readonly TargetInformationState[];
  readonly skillUse: TriggerSkillUseState;
  readonly eventTimeFacts?: readonly EventTimeFact[];
  /** 発生元・対象以外の役割と、それを務めたユニットのIDを持つpayloadフィールド。 */
  readonly unitRoles?: Readonly<Partial<Record<EventUnitRole, string>>>;
  /**
   * デバフ・状態異常の付与そのものを表すイベント。`BY_CATEGORIES`はpayloadの分類で決まる。
   * メモリーが直接の付与元のとき、契機にもカウンター更新にも照合しない（R-PS-01 #2）。
   */
  readonly inflictsDebuff?: "ALWAYS" | "BY_CATEGORIES";
  /** ユニットに帰属しない発生元・対象で`SELF`の成立を許す契機の種類。 */
  readonly selfWithoutSource?: readonly TriggerOwnerKind[];
  readonly selfWithoutTarget?: readonly TriggerOwnerKind[];
  /** payloadの`skillDefinitionId`になり得るスキル。省略時は制約なし。 */
  readonly skills?: {
    readonly types?: readonly SkillType[];
    readonly resolution?: "IMMEDIATE" | "CHARGE";
  };
  /** 契機に指定できるイベントが持つpayload。指定できないイベントでは条件を評価しないため省く。 */
  readonly payload?: Readonly<Record<string, EventPayloadField>>;
}

const ALLOWED = { kind: "ALLOWED" } as const;
const OBSERVATION_ONLY = { kind: "FORBIDDEN", reason: "OBSERVATION_ONLY" } as const;
const INTERNAL_TIMING = { kind: "FORBIDDEN", reason: "INTERNAL_TIMING" } as const;

/** 被弾時の最大HPを分母にする契機条件（`DAMAGE_MAX_HP_RATIO`・`HP_RATIO_CROSSED`）が読む。 */
const WITH_TARGET_MAXIMUM_HP = { eventTimeFacts: ["TARGET_MAXIMUM_HP"] } as const;

const NO_TARGET = { targets: ["NONE"], targetStates: ["NONE"] } as const;
const ONE_TARGET = { targets: ["ONE"], targetStates: ["CONFIRMED"] } as const;
const MANY_TARGETS = { targets: ["MANY"], targetStates: ["CONFIRMED"] } as const;
/** 本確定の前に発行するため、予備選出の結果だけを持つ。 */
const PREVIEWED_TARGETS = { targets: ["MANY"], targetStates: ["PREVIEW", "UNDETERMINED"] } as const;

const FROM_UNIT = { source: ["UNIT"] } as const;
const FROM_UNIT_OR_SIDE = { source: ["UNIT", "SIDE"] } as const;
const FROM_SIDE = { source: ["SIDE"] } as const;
const FROM_SYSTEM = { source: ["SYSTEM"] } as const;

/** 契機に指定できるFACTの既定。異なる項目だけを後から上書きする。 */
const FACT = { category: "FACT", trigger: ALLOWED } as const;
const TIMING = { category: "TIMING", trigger: ALLOWED } as const;
const OBSERVED_FACT = { category: "FACT", trigger: OBSERVATION_ONLY } as const;

/** 戦闘・ターンの進行は「自身の戦闘開始時」のように、どの所有者の`SELF`でも成立させる。 */
const PHASE_SELF = {
  selfWithoutSource: ["UNIT", "MEMORY"],
  selfWithoutTarget: ["UNIT", "MEMORY"],
} as const;

const SKILL_TYPE_VALUES = ["AS", "PS", "EX"] as const;
const DAMAGE_TYPE_VALUES = ["PHYSICAL", "EN"] as const;
const RESOURCE_VALUES = ["AP", "PP", "EX_GAUGE", "HP"] as const;
const SIDE_VALUES = ["ALLY", "ENEMY"] as const;
const COOLDOWN_UNIT_VALUES = ["ACTION", "TURN"] as const;
const DURATION_UNIT_VALUES = ["ACTION", "TURN", "BATTLE", "HIT", "SKILL_USE"] as const;
const DURATION_OWNER_VALUES = ["EFFECT_TARGET", "EFFECT_SOURCE", "BATTLE"] as const;
const CONSUMPTION_VALUES = [
  "NEXT_OUTGOING_ATTACK",
  "NEXT_INCOMING_ATTACK",
  "INCOMING_HIT",
  "OUTGOING_HIT",
  "STATUS_BLOCKED",
  "LETHAL_DAMAGE",
  "ATTRACTED_SKILL",
] as const;
const EFFECT_CATEGORY_VALUES = [
  "BUFF",
  "DEBUFF",
  "STATUS",
  "MARKER",
  "DAMAGE_MOD",
  "SHIELD",
  "SUBUNIT",
  "SPECIFIC_EFFECT",
] as const;
const STAT_CHANGE_REASON_VALUES = [
  "EFFECT_APPLIED",
  "EFFECT_EXPIRED",
  "EFFECT_REMOVED",
  "BREAK_ENHANCEMENT",
] as const;
const EFFECTIVE_ACTION_VALUES = ["AS", "EX", "WAIT", "CHARGE_RELEASE"] as const;
const RUNTIME_COUNTER_SCOPE_VALUES = [
  "BATTLE",
  "BATTLE_UNIT",
  "SKILL_RUNTIME",
  "APPLIED_EFFECT",
  "EFFECT_SEQUENCE",
] as const;

const SKILL_ID = catalogId("SKILL");
const EFFECT_ACTION_ID = catalogId("EFFECT_ACTION");

const ACTION_SKILLS = { types: ["AS", "EX"] } as const;
const PASSIVE_SKILLS = { types: ["PS"] } as const;
const CHARGE_SKILLS = { types: ["AS", "EX"], resolution: "CHARGE" } as const;
const IMMEDIATE_SKILLS = { types: ["AS", "EX"], resolution: "IMMEDIATE" } as const;

/** 期間・消費の宣言を持つ効果・マーカーの付与が共有するpayload。 */
const DURATION_FIELDS = {
  durationUnit: optional(enumOf(DURATION_UNIT_VALUES)),
  durationOwner: optional(enumOf(DURATION_OWNER_VALUES)),
  initialRemaining: optional(NUMBER),
  remainingCount: optional(NUMBER),
  consumptionKind: optional(enumOf(CONSUMPTION_VALUES)),
  consumptionMaxCount: optional(NUMBER),
  consumptionRemaining: optional(NUMBER),
  expirationConditions: optional(UNCOMPARABLE),
  linkedEffectGroupId: TEXT,
} as const;

const EFFECT_END_FIELDS = {
  effectInstanceId: RUNTIME_ID,
  battleUnitId: RUNTIME_ID,
  effectActionDefinitionId: EFFECT_ACTION_ID,
  kindKey: TEXT,
  linkedEffectGroupId: TEXT,
  cascaded: BOOLEAN,
} as const;

const DAMAGE_ABSORPTION_FIELDS = {
  calculatedDamage: NUMBER,
  typedShieldAbsorbed: NUMBER,
  untypedShieldAbsorbed: NUMBER,
  subUnitAbsorbed: NUMBER,
  discardedDamage: NUMBER,
  hitPointDamage: NUMBER,
  hpBefore: NUMBER,
  hpAfter: NUMBER,
  defeated: BOOLEAN,
} as const;

const CHARGE_RELEASE_FIELDS = {
  actorUnitId: RUNTIME_ID,
  skillDefinitionId: SKILL_ID,
  chargeStartActionId: RUNTIME_ID,
  releaseActionId: RUNTIME_ID,
} as const;

/**
 * 戦闘イベントの唯一の定義表（`08_ドメインイベント.md`）。分類、発動契機にできるか、照合先、
 * 発生元、対象数、参照できる情報とその時点を種別ごとに持つ。カタログの読込検査と戦闘中の照合は
 * どちらもこの表を読み、同じ規則を別の場所へ書き写さない。
 *
 * 種別の過不足とpayloadの型は、イベントの型を持つ戦闘側
 * （`battle/triggering/event-definition-conformance.ts`）が型検査で保証する。
 */
export const EVENT_DEFINITIONS = {
  // 戦闘・ターン
  BattleStarted: {
    ...FACT,
    ...FROM_SYSTEM,
    ...NO_TARGET,
    ...PHASE_SELF,
    skillUse: "NONE",
    payload: { turnLimit: NUMBER, allySlotCount: NUMBER, enemySlotCount: NUMBER },
  },
  TurnStarted: {
    ...FACT,
    ...FROM_SYSTEM,
    ...NO_TARGET,
    ...PHASE_SELF,
    skillUse: "NONE",
    payload: { turnNumber: NUMBER },
  },
  ResourcesRecovered: { ...OBSERVED_FACT, ...FROM_SYSTEM, ...NO_TARGET, skillUse: "NONE" },
  TurnCompleting: {
    ...TIMING,
    ...FROM_SYSTEM,
    ...NO_TARGET,
    ...PHASE_SELF,
    skillUse: "NONE",
    payload: { turnNumber: NUMBER },
  },
  TurnCompleted: {
    ...FACT,
    ...FROM_SYSTEM,
    ...NO_TARGET,
    ...PHASE_SELF,
    skillUse: "NONE",
    payload: { turnNumber: NUMBER },
  },
  BattleCompleted: { ...OBSERVED_FACT, ...FROM_SYSTEM, ...NO_TARGET, skillUse: "NONE" },

  // 行動順キュー
  ActionQueueCreated: { ...OBSERVED_FACT, ...FROM_SYSTEM, ...NO_TARGET, skillUse: "NONE" },
  ActionQueueReordered: { ...OBSERVED_FACT, ...FROM_SYSTEM, ...NO_TARGET, skillUse: "NONE" },
  ActionReservationRemoved: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "NONE",
    payload: { battleUnitId: RUNTIME_ID, reason: enumOf(["DEFEATED", "INELIGIBLE"]) },
  },

  // 行動
  ActionStarted: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "NONE",
    payload: {
      actorUnitId: RUNTIME_ID,
      reservedActionType: enumOf(["AS", "EX"]),
      effectiveActionType: enumOf(EFFECTIVE_ACTION_VALUES),
      apBefore: NUMBER,
      apAfter: NUMBER,
      exBefore: NUMBER,
      exAfter: NUMBER,
      waitReason: optional(TEXT),
    },
  },
  ActionWaited: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "NONE",
    payload: {
      actorUnitId: RUNTIME_ID,
      waitReason: TEXT,
      consumedResource: enumOf(RESOURCE_VALUES),
      consumedAmount: NUMBER,
    },
  },
  ActionCompleting: {
    ...TIMING,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "NONE",
    payload: { actorUnitId: RUNTIME_ID, effectiveActionType: enumOf(EFFECTIVE_ACTION_VALUES) },
  },
  ActionCompleted: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "NONE",
    payload: { actorUnitId: RUNTIME_ID, effectiveActionType: enumOf(EFFECTIVE_ACTION_VALUES) },
  },

  // スキル
  SkillUseStarting: {
    ...TIMING,
    ...FROM_UNIT,
    ...PREVIEWED_TARGETS,
    skillUse: "UNSETTLED",
    // チャージは解放の直前に発行するため、両方の解決方式で成立する。
    skills: ACTION_SKILLS,
    payload: {
      skillDefinitionId: SKILL_ID,
      skillType: enumOf(SKILL_TYPE_VALUES),
      isAttack: BOOLEAN,
      actorUnitId: RUNTIME_ID,
      targetUnitIds: UNCOMPARABLE,
      targetSelections: UNCOMPARABLE,
      costResource: enumOf(RESOURCE_VALUES),
      costAmount: NUMBER,
    },
  },
  SkillUseStarted: {
    ...FACT,
    ...FROM_UNIT,
    ...MANY_TARGETS,
    skillUse: "UNSETTLED",
    skills: IMMEDIATE_SKILLS,
    payload: {
      skillDefinitionId: SKILL_ID,
      costResource: enumOf(RESOURCE_VALUES),
      costAmount: NUMBER,
    },
  },
  SkillUseCompleted: {
    ...FACT,
    ...FROM_UNIT,
    ...MANY_TARGETS,
    skillUse: "SETTLED",
    skills: IMMEDIATE_SKILLS,
    payload: {
      skillDefinitionId: SKILL_ID,
      skillType: enumOf(SKILL_TYPE_VALUES),
      isAttack: BOOLEAN,
      resolvedStepCount: NUMBER,
      targetUnitIds: UNCOMPARABLE,
    },
  },
  SkillUseInterrupted: {
    ...FACT,
    ...FROM_UNIT,
    ...MANY_TARGETS,
    skillUse: "SETTLED",
    skills: ACTION_SKILLS,
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      reason: enumOf(["ACTOR_DEFEATED", "ACTIVATION_CONDITION_UNMET", "STUNNED", "FROZEN"]),
      resolvedEffectCount: NUMBER,
      unresolvedEffectCount: NUMBER,
    },
  },
  TargetsSelected: {
    ...OBSERVED_FACT,
    ...FROM_UNIT_OR_SIDE,
    ...MANY_TARGETS,
    skillUse: "UNSETTLED",
  },

  // EffectSequence
  EffectStepStarting: {
    category: "TIMING",
    trigger: INTERNAL_TIMING,
    ...FROM_UNIT_OR_SIDE,
    ...NO_TARGET,
    skillUse: "UNSETTLED",
  },
  EffectStepSkipped: {
    category: "DIAGNOSTIC",
    trigger: OBSERVATION_ONLY,
    ...FROM_UNIT_OR_SIDE,
    ...NO_TARGET,
    skillUse: "UNSETTLED",
  },
  EffectStepCompleted: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...NO_TARGET,
    skillUse: "SETTLED",
    payload: { stepIndex: NUMBER, resolvedActionCount: NUMBER },
  },
  RandomBranchSelected: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...NO_TARGET,
    skillUse: "SETTLED",
    payload: {
      stepIndex: NUMBER,
      mode: enumOf(["WEIGHTED_ONE", "INDEPENDENT"]),
      branchIndex: NUMBER,
      label: optional(TEXT),
    },
  },
  EffectActionStarting: {
    category: "TIMING",
    trigger: INTERNAL_TIMING,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "UNSETTLED",
  },
  EffectActionCompleted: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectActionDefinitionId: EFFECT_ACTION_ID,
      effectActionKind: enumOf(EFFECT_ACTION_KINDS),
      targetUnitIds: UNCOMPARABLE,
      resultKind: enumOf(["APPLIED", "SKIPPED", "MISSED", "REJECTED", "INTERRUPTED"]),
      // `REMOVE_MARKER`の完了だけが持つ。1回の解除操作への反応は`removedStackCount`で判定する。
      markerId: optional(catalogId("MARKER")),
      totalStackBefore: optional(NUMBER),
      totalStackAfter: optional(NUMBER),
      stackDelta: optional(NUMBER),
      removedStackCount: optional(NUMBER),
    },
  },

  // チャージ
  ChargeStarted: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "NONE",
    skills: CHARGE_SKILLS,
    payload: { actorUnitId: RUNTIME_ID, skillDefinitionId: SKILL_ID, startedActionId: RUNTIME_ID },
  },
  ChargeReleased: {
    ...FACT,
    ...FROM_UNIT,
    ...PREVIEWED_TARGETS,
    skillUse: "UNSETTLED",
    skills: CHARGE_SKILLS,
    payload: { ...CHARGE_RELEASE_FIELDS, targetSelections: UNCOMPARABLE },
  },
  ChargeReleaseCompleted: {
    ...FACT,
    ...FROM_UNIT,
    ...MANY_TARGETS,
    skillUse: "SETTLED",
    skills: CHARGE_SKILLS,
    payload: {
      ...CHARGE_RELEASE_FIELDS,
      skillType: enumOf(SKILL_TYPE_VALUES),
      resolvedStepCount: NUMBER,
      targetUnitIds: UNCOMPARABLE,
    },
  },
  ChargeReleaseInterrupted: {
    ...FACT,
    ...FROM_UNIT,
    ...MANY_TARGETS,
    skillUse: "SETTLED",
    skills: CHARGE_SKILLS,
    payload: {
      ...CHARGE_RELEASE_FIELDS,
      reason: enumOf(["ACTOR_DEFEATED"]),
      resolvedEffectCount: NUMBER,
      unresolvedEffectCount: NUMBER,
    },
  },
  ChargeCancelled: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    skills: CHARGE_SKILLS,
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      startedActionId: RUNTIME_ID,
      reason: enumOf(["STUN"]),
    },
  },
  ChargeHeldByFreeze: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "NONE",
    skills: CHARGE_SKILLS,
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      startedActionId: RUNTIME_ID,
      freezeEffectInstanceId: RUNTIME_ID,
    },
  },

  // PS
  PassiveActivated: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "UNSETTLED",
    skills: PASSIVE_SKILLS,
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      ppBefore: NUMBER,
      ppAfter: NUMBER,
      exBefore: NUMBER,
      exAfter: NUMBER,
      triggerEventId: RUNTIME_ID,
    },
  },
  PassiveResolved: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    // 「味方のPS解決後、自身に」は、対象の無い契機へのSELF指定で書かれている。
    selfWithoutTarget: ["UNIT"],
    skillUse: "SETTLED",
    skills: PASSIVE_SKILLS,
    payload: { actorUnitId: RUNTIME_ID, skillDefinitionId: SKILL_ID, resolvedStepCount: NUMBER },
  },
  PassiveInterrupted: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "SETTLED",
    skills: PASSIVE_SKILLS,
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      reason: enumOf(["OWNER_DEFEATED"]),
      unresolvedEffectCount: NUMBER,
    },
  },

  // メモリー
  MemoryTriggered: {
    ...FACT,
    ...FROM_SIDE,
    ...NO_TARGET,
    skillUse: "UNSETTLED",
    payload: {
      memoryDefinitionId: catalogId("MEMORY"),
      triggeredEffectIndex: NUMBER,
      sourceSide: enumOf(SIDE_VALUES),
      triggerEventId: RUNTIME_ID,
    },
  },
  MemoryResolved: {
    ...FACT,
    ...FROM_SIDE,
    ...NO_TARGET,
    skillUse: "SETTLED",
    payload: {
      memoryDefinitionId: catalogId("MEMORY"),
      triggeredEffectIndex: NUMBER,
      sourceSide: enumOf(SIDE_VALUES),
      resolvedStepCount: NUMBER,
    },
  },

  // 命中・会心
  BlindnessCheckResolved: {
    ...OBSERVED_FACT,
    ...FROM_UNIT_OR_SIDE,
    ...NO_TARGET,
    skillUse: "SETTLED",
  },
  EffectMissed: {
    ...FACT,
    ...FROM_UNIT,
    ...NO_TARGET,
    skillUse: "SETTLED",
    payload: {
      skillDefinitionId: SKILL_ID,
      skillType: optional(enumOf(SKILL_TYPE_VALUES)),
      blindnessCheckGroupIndex: DIAGNOSTIC,
      effectActionDefinitionId: optional(EFFECT_ACTION_ID),
      attackId: optional(RUNTIME_ID),
      attackKey: optional(TEXT),
      blindnessGroupKey: optional(TEXT),
      checkedEffectActionDefinitionId: optional(DIAGNOSTIC),
      missedByEffectInstanceIds: UNCOMPARABLE,
    },
  },
  EvasionActivated: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectActionDefinitionId: EFFECT_ACTION_ID,
      effectInstanceId: RUNTIME_ID,
      hitIndex: NUMBER,
      targetUnitId: RUNTIME_ID,
    },
  },
  HitConfirmed: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      skillDefinitionId: SKILL_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      hitIndex: NUMBER,
      targetUnitId: RUNTIME_ID,
    },
  },
  CriticalCheckResolved: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      mode: enumOf(["NORMAL", "GUARANTEED", "PREVENTED"]),
      baseCriticalRate: NUMBER,
      effectiveCriticalRate: NUMBER,
      result: BOOLEAN,
    },
  },

  // ダメージ
  UnitBeingAttacked: {
    ...TIMING,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "UNSETTLED",
    payload: {
      skillDefinitionId: SKILL_ID,
      targetUnitId: RUNTIME_ID,
      skillType: optional(enumOf(SKILL_TYPE_VALUES)),
      damageTypes: enumListOf(DAMAGE_TYPE_VALUES),
    },
  },
  UnitAttacked: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      skillDefinitionId: SKILL_ID,
      targetUnitId: RUNTIME_ID,
      skillType: optional(enumOf(SKILL_TYPE_VALUES)),
      attackId: RUNTIME_ID,
      attackType: enumOf(ATTACK_TYPES),
    },
  },
  DamageWillBeApplied: {
    category: "TIMING",
    trigger: INTERNAL_TIMING,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "UNSETTLED",
  },
  DamageCalculated: { ...OBSERVED_FACT, ...FROM_UNIT, ...ONE_TARGET, skillUse: "SETTLED" },
  ShieldConsumed: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      effectActionDefinitionId: optional(EFFECT_ACTION_ID),
      hitIndex: optional(NUMBER),
      battleUnitId: RUNTIME_ID,
      reason: enumOf(["DAMAGE_ABSORPTION", "CONTINUOUS_DAMAGE_ABSORPTION", "DECAY"]),
      shieldType: enumOf(DAMAGE_TYPE_VALUES),
      before: NUMBER,
      after: NUMBER,
      absorbed: NUMBER,
      shieldDamageMultiplier: optional(NUMBER),
    },
  },
  SubUnitDamaged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      effectActionDefinitionId: optional(EFFECT_ACTION_ID),
      hitIndex: optional(NUMBER),
      battleUnitId: RUNTIME_ID,
      effectInstanceId: RUNTIME_ID,
      subUnitDefinitionId: EFFECT_ACTION_ID,
      reason: enumOf(["DAMAGE_ABSORPTION", "CONTINUOUS_DAMAGE_ABSORPTION"]),
      before: NUMBER,
      after: NUMBER,
      absorbed: NUMBER,
    },
  },
  HitPointReduced: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    ...WITH_TARGET_MAXIMUM_HP,
    skillUse: "SETTLED",
    payload: {
      effectActionDefinitionId: EFFECT_ACTION_ID,
      hitIndex: NUMBER,
      targetUnitId: RUNTIME_ID,
      hitPointDamage: NUMBER,
      hpBefore: NUMBER,
      hpAfter: NUMBER,
    },
  },
  DamageApplied: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    ...WITH_TARGET_MAXIMUM_HP,
    skillUse: "SETTLED",
    payload: {
      ...DAMAGE_ABSORPTION_FIELDS,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      hitIndex: NUMBER,
      targetUnitId: RUNTIME_ID,
      skillType: optional(enumOf(SKILL_TYPE_VALUES)),
      hpDirectDamage: NUMBER,
      isReflectedDamage: optionalFlag(),
      isLinkedDamage: optionalFlag(),
    },
  },
  DamageRedirected: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectActionDefinitionId: EFFECT_ACTION_ID,
      hitIndex: NUMBER,
      reason: enumOf(["TARGET_REDIRECT", "COVER"]),
      originalTargetUnitId: RUNTIME_ID,
      newTargetUnitId: RUNTIME_ID,
      effectInstanceId: RUNTIME_ID,
      causeEffectActionDefinitionId: EFFECT_ACTION_ID,
      damageShareRate: optional(NUMBER),
      guardRate: optional(NUMBER),
      isEffectRedirect: optionalFlag(),
    },
  },
  ReflectedDamageGenerated: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      sourceDamageEventId: RUNTIME_ID,
      effectInstanceId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      reflectedByUnitId: RUNTIME_ID,
      reflectToUnitId: RUNTIME_ID,
      sourceDamage: NUMBER,
      formulaResult: NUMBER,
      reflectedDamage: NUMBER,
      damageType: enumOf(DAMAGE_TYPE_VALUES),
    },
  },
  LinkedDamageGenerated: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      sourceDamageEventId: RUNTIME_ID,
      effectInstanceId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      linkedFromUnitId: RUNTIME_ID,
      linkToUnitId: RUNTIME_ID,
      sourceDamage: NUMBER,
      linkRate: NUMBER,
      linkedDamage: NUMBER,
      damageType: enumOf(DAMAGE_TYPE_VALUES),
      shieldApplicable: BOOLEAN,
    },
  },
  DamageConvertedToHeal: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectActionDefinitionId: EFFECT_ACTION_ID,
      hitIndex: NUMBER,
      targetUnitId: RUNTIME_ID,
      calculatedDamage: NUMBER,
      healRate: NUMBER,
      healAmount: NUMBER,
      appliedHeal: NUMBER,
      hpBefore: NUMBER,
      hpAfter: NUMBER,
    },
  },
  LethalDamageSurvived: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectInstanceId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      battleUnitId: RUNTIME_ID,
      lethalDamage: NUMBER,
      hpBefore: NUMBER,
      survivalHp: NUMBER,
    },
  },
  ContinuousDamageApplied: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    ...WITH_TARGET_MAXIMUM_HP,
    skillUse: "NONE",
    payload: {
      ...DAMAGE_ABSORPTION_FIELDS,
      effectInstanceId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      continuousDamageKind: enumOf(CONTINUOUS_DAMAGE_KINDS),
      damageType: enumOf(DAMAGE_TYPE_VALUES),
      targetUnitId: RUNTIME_ID,
      snapshotAttack: NUMBER,
      formulaResult: NUMBER,
      burnStackMultiplier: NUMBER,
      cappedBySnapshotAttack: BOOLEAN,
    },
  },

  // 回復
  HealApplied: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      effectActionDefinitionId: EFFECT_ACTION_ID,
      sourceUnitId: RUNTIME_ID,
      targetUnitId: RUNTIME_ID,
      formulaResult: NUMBER,
      distributionShareCount: NUMBER,
      healingModifierMultiplier: NUMBER,
      healAmount: NUMBER,
      transferredAmount: NUMBER,
      appliedAmount: NUMBER,
      discardedAmount: NUMBER,
      hpBefore: NUMBER,
      hpAfter: NUMBER,
    },
  },
  HealingTransferred: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    unitRoles: { TRANSFER_FROM: "fromUnitId" },
    payload: {
      effectInstanceId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      fromUnitId: RUNTIME_ID,
      toUnitId: RUNTIME_ID,
      transferRate: NUMBER,
      transferredAmount: NUMBER,
      appliedAmount: NUMBER,
      discardedAmount: NUMBER,
      hpBefore: NUMBER,
      hpAfter: NUMBER,
    },
  },

  // 効果
  EffectApplied: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    inflictsDebuff: "BY_CATEGORIES",
    payload: {
      ...DURATION_FIELDS,
      effectInstanceId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      sourceUnitId: optional(RUNTIME_ID),
      sourceSide: optional(enumOf(SIDE_VALUES)),
      targetUnitId: RUNTIME_ID,
      duplicate: BOOLEAN,
      kindKey: TEXT,
      effectKind: enumOf(EFFECT_ACTION_KINDS),
      categories: enumListOf(EFFECT_CATEGORY_VALUES),
      magnitude: NUMBER,
      statusKind: optional(enumOf(STATUS_KINDS)),
      continuousDamageKind: optional(enumOf(CONTINUOUS_DAMAGE_KINDS)),
      grantedActionId: optional(RUNTIME_ID),
      grantedTurnNumber: optional(NUMBER),
      snapshot: optional(UNCOMPARABLE),
    },
  },
  EffectApplicationRejected: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      battleUnitId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      effectKind: enumOf(EFFECT_ACTION_KINDS),
      categories: enumListOf(EFFECT_CATEGORY_VALUES),
      sourceUnitId: optional(RUNTIME_ID),
      sourceSide: optional(enumOf(SIDE_VALUES)),
      blockingEffectInstanceId: RUNTIME_ID,
      reason: enumOf(["IMMUNITY"]),
      statusKind: optional(enumOf(STATUS_KINDS)),
      continuousDamageKind: optional(enumOf(CONTINUOUS_DAMAGE_KINDS)),
    },
  },
  EffectMerged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    inflictsDebuff: "ALWAYS",
    payload: {
      effectInstanceId: RUNTIME_ID,
      battleUnitId: RUNTIME_ID,
      effectActionDefinitionId: EFFECT_ACTION_ID,
      reason: enumOf(["POISON_REAPPLY"]),
      magnitudeBefore: NUMBER,
      magnitudeAfter: NUMBER,
      snapshotAttackBefore: NUMBER,
      snapshotAttackAfter: NUMBER,
      tickDamageBefore: NUMBER,
      tickDamageAfter: NUMBER,
      remainingBefore: NUMBER,
      remainingAfter: NUMBER,
    },
  },
  EffectiveEffectChanged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      battleUnitId: RUNTIME_ID,
      kindKey: TEXT,
      before: optional(RUNTIME_ID),
      after: optional(RUNTIME_ID),
    },
  },
  EffectDurationReduced: {
    ...OBSERVED_FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
  },
  EffectConsumptionChanged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectInstanceId: RUNTIME_ID,
      battleUnitId: RUNTIME_ID,
      kind: enumOf(CONSUMPTION_VALUES),
      before: NUMBER,
      after: NUMBER,
    },
  },
  EffectExpired: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      ...EFFECT_END_FIELDS,
      reason: enumOf([
        "TIME_LIMIT",
        "CONSUMPTION",
        "EXPIRATION_CONDITION",
        "SHIELD_DEPLETED",
        "SUBUNIT_DEPLETED",
        "SOURCE_DEFEATED",
        "SOURCE_FORMATION_ENDED",
        "LINKED_GROUP_CASCADE",
      ]),
    },
  },
  EffectRemoved: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: { ...EFFECT_END_FIELDS, reason: enumOf(["REMOVED", "LINKED_GROUP_CASCADE"]) },
  },
  StunDurationChanged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    inflictsDebuff: "ALWAYS",
    payload: {
      effectInstanceId: RUNTIME_ID,
      battleUnitId: RUNTIME_ID,
      remainingBefore: NUMBER,
      remainingAfter: NUMBER,
      reason: enumOf(["REGRANT_EXTENDED"]),
    },
  },
  FreezeRemoved: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      effectInstanceId: RUNTIME_ID,
      battleUnitId: RUNTIME_ID,
      triggeringDamage: NUMBER,
    },
  },

  // マーカー
  MarkerApplied: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SETTLED",
    payload: {
      ...DURATION_FIELDS,
      markerInstanceId: RUNTIME_ID,
      markerId: catalogId("MARKER"),
      sourceUnitId: optional(RUNTIME_ID),
      sourceSide: optional(enumOf(SIDE_VALUES)),
      targetUnitId: RUNTIME_ID,
      stackCount: NUMBER,
      stackMax: NUMBER,
      totalStackBefore: NUMBER,
      totalStackAfter: NUMBER,
      stackDelta: NUMBER,
    },
  },
  MarkerUpdated: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      markerInstanceId: RUNTIME_ID,
      markerId: catalogId("MARKER"),
      targetUnitId: RUNTIME_ID,
      sourceUnitId: optional(RUNTIME_ID),
      sourceSide: optional(enumOf(SIDE_VALUES)),
      policy: optional(enumOf(["ADD", "KEEP_EXISTING", "REFRESH", "REPLACE"])),
      stackBefore: NUMBER,
      stackAfter: NUMBER,
      totalStackBefore: NUMBER,
      totalStackAfter: NUMBER,
      stackDelta: NUMBER,
      durationUnit: optional(enumOf(DURATION_UNIT_VALUES)),
      remainingBefore: optional(NUMBER),
      remainingAfter: optional(NUMBER),
      linkedEffectGroupId: TEXT,
    },
  },
  MarkerRemoved: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      markerInstanceId: RUNTIME_ID,
      markerId: catalogId("MARKER"),
      targetUnitId: RUNTIME_ID,
      reason: enumOf([
        "REMOVED",
        "TIME_LIMIT",
        "CONSUMPTION",
        "EXPIRATION_CONDITION",
        "SOURCE_DEFEATED",
        "SOURCE_FORMATION_ENDED",
        "STACK_DECAY",
        "SHIELD_DEPLETED",
        "SUBUNIT_DEPLETED",
        "LINKED_GROUP_CASCADE",
      ]),
      totalStackBefore: NUMBER,
      totalStackAfter: NUMBER,
      stackDelta: NUMBER,
      linkedEffectGroupId: TEXT,
      cascaded: BOOLEAN,
    },
  },

  // リソース・クールタイム
  ResourceChanged: {
    category: "FACT",
    // 消費とターン回復は観測専用であり、契機になるのは効果による変化とEXゲージの実増加だけ。
    trigger: {
      kind: "ALLOWED",
      routes: {
        field: "reason",
        skillUseByValue: { EFFECT_ACTION: "SOMETIMES", EX_GAIN: "UNSETTLED" },
      },
    },
    ...FROM_UNIT,
    ...NO_TARGET,
    // HPの変化だけが要する。対象を持たないため、`battleUnitId`のユニットの値を保持する。
    eventTimeFacts: ["HP_OWNER_MAXIMUM_HP"],
    skillUse: "SOMETIMES",
    payload: {
      battleUnitId: RUNTIME_ID,
      resource: enumOf(RESOURCE_VALUES),
      before: NUMBER,
      after: NUMBER,
      delta: NUMBER,
      baseDelta: NUMBER,
      reason: enumOf(["SKILL_COST", "WAIT_COST", "EX_GAIN", "EFFECT_ACTION", "TURN_RECOVERY"]),
      // 効果による変化だけが持つ。直接の操作と、最大値の変化に伴う調整を区別する。
      effectChangeKind: optional(
        enumOf([
          "DIRECT_MODIFICATION",
          "CAPACITY_CLAMP",
          "CAPACITY_INCREASE",
          "HP_RATIO_PRESERVATION",
        ]),
      ),
      causeEventId: RUNTIME_ID,
    },
  },
  ResourceCapacityChanged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      battleUnitId: RUNTIME_ID,
      resource: enumOf(GAUGE_CAPACITY_RESOURCES),
      before: NUMBER,
      after: NUMBER,
      reason: enumOf(STAT_CHANGE_REASON_VALUES),
    },
  },
  ExtraGaugeOverflowDiscarded: {
    category: "DIAGNOSTIC",
    trigger: OBSERVATION_ONLY,
    ...FROM_UNIT_OR_SIDE,
    ...NO_TARGET,
    skillUse: "SOMETIMES",
  },
  CooldownStarted: { ...OBSERVED_FACT, ...FROM_UNIT, ...NO_TARGET, skillUse: "SOMETIMES" },
  CooldownReduced: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    targets: ["NONE", "ONE"],
    targetStates: ["NONE", "CONFIRMED"],
    skillUse: "SOMETIMES",
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      unit: enumOf(COOLDOWN_UNIT_VALUES),
      before: NUMBER,
      after: NUMBER,
    },
  },
  CooldownCompleted: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    targets: ["NONE", "ONE"],
    targetStates: ["NONE", "CONFIRMED"],
    skillUse: "SOMETIMES",
    payload: {
      actorUnitId: RUNTIME_ID,
      skillDefinitionId: SKILL_ID,
      unit: enumOf(COOLDOWN_UNIT_VALUES),
    },
  },

  // RuntimeCounter
  RuntimeCounterChanged: {
    ...FACT,
    ...FROM_UNIT,
    // 対象とスキル使用は、更新の原因になったイベントから引き継ぐ。
    targets: ["NONE", "ONE", "MANY"],
    targetStates: ["NONE", "UNDETERMINED", "PREVIEW", "CONFIRMED"],
    skillUse: "SOMETIMES",
    payload: {
      ownerUnitId: RUNTIME_ID,
      scope: enumOf(RUNTIME_COUNTER_SCOPE_VALUES),
      counter: catalogId("COUNTER"),
      skillDefinitionId: optional(SKILL_ID),
      effectInstanceId: optional(RUNTIME_ID),
      before: NUMBER,
      after: NUMBER,
      carry: NUMBER,
      valueChanged: BOOLEAN,
    },
  },
  RuntimeCounterReset: { ...OBSERVED_FACT, ...FROM_UNIT, ...NO_TARGET, skillUse: "NONE" },

  // ユニット
  CombatStatChanged: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      battleUnitId: RUNTIME_ID,
      stat: enumOf(STAT_KINDS),
      before: NUMBER,
      after: NUMBER,
      reason: enumOf(STAT_CHANGE_REASON_VALUES),
    },
  },
  UnitDefeated: {
    ...FACT,
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: { unitId: RUNTIME_ID, causeEventId: RUNTIME_ID },
  },

  // 戦術演習・総力戦
  UnitBroken: {
    category: "FACT",
    // R-TEX-03 #2: ブレイクは撃破として扱うが、撃破はブレイクとして扱わない。
    trigger: {
      kind: "FORBIDDEN",
      reason: "MATCHED_VIA_OTHER_EVENT",
      matchedAs: { eventType: "UnitDefeated", owners: ["UNIT", "MEMORY"] },
    },
    ...FROM_UNIT_OR_SIDE,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
  },
  UnitRevived: { ...OBSERVED_FACT, ...FROM_UNIT_OR_SIDE, ...ONE_TARGET, skillUse: "SOMETIMES" },
  ExerciseScoreAccumulated: {
    ...OBSERVED_FACT,
    ...FROM_SYSTEM,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
  },
  ExerciseScoreDeducted: {
    ...OBSERVED_FACT,
    ...FROM_SYSTEM,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
  },
  FormationDefeated: { ...OBSERVED_FACT, ...FROM_SYSTEM, ...NO_TARGET, skillUse: "NONE" },
  FormationDeployed: {
    category: "FACT",
    // R-TWR-05 #2: 出撃した陣営のメモリーだけへ戦闘開始として照合し、PSには適用しない。
    trigger: {
      kind: "FORBIDDEN",
      reason: "MATCHED_VIA_OTHER_EVENT",
      matchedAs: { eventType: "BattleStarted", owners: ["MEMORY"] },
    },
    ...FROM_SYSTEM,
    ...NO_TARGET,
    selfWithoutSource: ["MEMORY"],
    selfWithoutTarget: ["MEMORY"],
    skillUse: "NONE",
  },
  FormationEnded: { ...OBSERVED_FACT, ...FROM_SYSTEM, ...NO_TARGET, skillUse: "NONE" },
} as const satisfies Readonly<Record<string, EventDefinition>>;

export type DefinedEventType = keyof typeof EVENT_DEFINITIONS;

/**
 * 戦闘イベントとしては記録しないが、契機に宣言できる通知（決定A10-3②補足③・④）。イベントと
 * 同じ規則で宣言を検査し、同じ手順で照合する。
 *
 * `MarkerReductionSettled`は、`REMOVE_MARKER`の完了結果に含まれないマーカー減少（期間満了・
 * 逓減・連動など）を、保持者・`markerId`・原因処理ごとに1件へまとめて処理の完了時に渡す。
 */
export const NOTICE_DEFINITIONS = {
  MarkerReductionSettled: {
    ...FACT,
    ...FROM_UNIT,
    ...ONE_TARGET,
    skillUse: "SOMETIMES",
    payload: {
      markerId: catalogId("MARKER"),
      targetUnitId: RUNTIME_ID,
      cause: enumOf([
        "TIME_LIMIT",
        "STACK_DECAY",
        "CONSUMPTION",
        "EXPIRATION_CONDITION",
        "SOURCE_DEFEATED",
        "SHIELD_DEPLETED",
        "SUBUNIT_DEPLETED",
        "FREEZE_REMOVED",
        "BREAK",
        "REMOVED",
      ]),
      removedStackCount: NUMBER,
    },
  },
} as const satisfies Readonly<Record<string, EventDefinition>>;

const TRIGGER_SOURCES: Readonly<Record<string, EventDefinition>> = {
  ...EVENT_DEFINITIONS,
  ...NOTICE_DEFINITIONS,
};

/** 発行時に、対象ごとの最大HPを渡さなければならないイベント。 */
export type TargetMaximumHpEventType = {
  [T in DefinedEventType]: (typeof EVENT_DEFINITIONS)[T] extends {
    readonly eventTimeFacts: readonly "TARGET_MAXIMUM_HP"[];
  }
    ? T
    : never;
}[DefinedEventType];

export function capturesTargetMaximumHp(eventType: string): boolean {
  return findEventDefinition(eventType)?.eventTimeFacts?.includes("TARGET_MAXIMUM_HP") === true;
}

/** HPの変化を記録するときに、変化したユニットの最大HPを渡さなければならないイベントか。 */
export function capturesHpOwnerMaximumHp(eventType: string): boolean {
  return findEventDefinition(eventType)?.eventTimeFacts?.includes("HP_OWNER_MAXIMUM_HP") === true;
}

/**
 * 候補の検出・抑止の診断記録。戦闘で起きた出来事ではないため、イベント定義表に入れず、
 * 発動契機にも照合対象にもしない。
 */
export const CANDIDATE_DIAGNOSTIC_TYPES: ReadonlySet<string> = new Set([
  "PassiveCandidateDetected",
  "PassiveCandidateSuppressed",
  "MemoryCandidateDetected",
  "MemoryCandidateSuppressed",
]);

/** イベント名（記録しない通知を含む）から定義を引く。未定義の名前（廃止した名前を含む）では`undefined`を返す。 */
export function findEventDefinition(eventType: string): EventDefinition | undefined {
  return Object.hasOwn(TRIGGER_SOURCES, eventType) ? TRIGGER_SOURCES[eventType] : undefined;
}

/**
 * 直接指定できないイベントが、代わりに照合される契機のイベント名。照合は一方向で、
 * 返したイベントを宣言した契機が`actualEventType`でも成立することだけを表す。
 */
export function substituteTriggerEventType(
  actualEventType: string,
  owner: TriggerOwnerKind,
): string | undefined {
  const trigger = findEventDefinition(actualEventType)?.trigger;
  return trigger?.kind === "FORBIDDEN" && trigger.matchedAs?.owners.includes(owner) === true
    ? trigger.matchedAs.eventType
    : undefined;
}

const MATCHED_TYPES_BY_OWNER = new Map<TriggerOwnerKind, Map<string, readonly string[]>>();

/**
 * `declaredEventType`を宣言した契機に照合され得る、実際のイベントの種別。宣言した種別自身と、
 * {@link substituteTriggerEventType}がそれへ読み替える種別を返す。
 */
export function eventTypesMatchedTo(
  declaredEventType: string,
  owner: TriggerOwnerKind,
): readonly string[] {
  let byDeclared = MATCHED_TYPES_BY_OWNER.get(owner);
  if (byDeclared === undefined) {
    byDeclared = new Map();
    for (const actual of Object.keys(TRIGGER_SOURCES)) {
      const declared = substituteTriggerEventType(actual, owner);
      if (declared !== undefined) {
        byDeclared.set(declared, [...(byDeclared.get(declared) ?? [declared]), actual]);
      }
    }
    MATCHED_TYPES_BY_OWNER.set(owner, byDeclared);
  }
  return byDeclared.get(declaredEventType) ?? [declaredEventType];
}

/**
 * `event`が`owner`側（PSまたはメモリー）の発動の原因になり得るか。成り立たないイベントを契機に
 * 宣言した定義は読込で拒否されるため、候補を照合する必要が無い。カウンター更新・特殊失効・
 * 使用実績は発動と別に扱い、この判定では省かない（`08_ドメインイベント.md`「発行経路と照合先」）。
 */
export function canCauseActivation(
  event: { readonly eventType: string; readonly payload: Readonly<Record<string, unknown>> },
  owner: TriggerOwnerKind,
): boolean {
  const trigger = findEventDefinition(event.eventType)?.trigger;
  if (trigger === undefined) {
    return true;
  }
  if (trigger.kind === "FORBIDDEN") {
    return trigger.matchedAs?.owners.includes(owner) === true;
  }
  const { routes } = trigger;
  return (
    routes === undefined ||
    Object.hasOwn(routes.skillUseByValue, String(event.payload[routes.field]))
  );
}

/** デバフ・状態異常（R-STS-01によりデバフの一種）の付与そのものを表す記録か。 */
export function isDebuffInfliction(event: {
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
}): boolean {
  const inflicts = findEventDefinition(event.eventType)?.inflictsDebuff;
  if (inflicts !== "BY_CATEGORIES") {
    return inflicts === "ALWAYS";
  }
  const { categories } = event.payload;
  return (
    Array.isArray(categories) && (categories.includes("DEBUFF") || categories.includes("STATUS"))
  );
}

/** ユニットに帰属しない発生元・対象のイベントで、その契機の`SELF`指定が成立し得るか。 */
export function allowsSelfWithoutUnit(
  eventType: string,
  role: "SOURCE" | "TARGET",
  owner: TriggerOwnerKind,
): boolean {
  const definition = findEventDefinition(eventType);
  const allowed = role === "SOURCE" ? definition?.selfWithoutSource : definition?.selfWithoutTarget;
  return allowed?.includes(owner) === true;
}

/**
 * `EVENT_PAYLOAD`のフィールド名を定義へ解決する。`UnitBeingAttacked`の`damageType`は
 * `damageTypes`のいずれかを指す別名（R-ATM-03 #7）で、この1件以外の別名は認めない。
 */
export function resolvePayloadField(
  eventType: string,
  field: string,
):
  | { readonly name: string; readonly anyElement: boolean; readonly type: EventPayloadField }
  | undefined {
  const payload = findEventDefinition(eventType)?.payload;
  if (payload === undefined) {
    return undefined;
  }
  if (Object.hasOwn(payload, field)) {
    return { name: field, anyElement: false, type: payload[field]! };
  }
  if (eventType === "UnitBeingAttacked" && field === "damageType") {
    return { name: "damageTypes", anyElement: true, type: enumOf(DAMAGE_TYPE_VALUES) };
  }
  return undefined;
}
